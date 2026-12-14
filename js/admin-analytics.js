/**
 * NUQTHA — Admin-Only Users & View Analytics Module
 * Powers:
 *  - Admin "Users" tab (summary cards, cursor pagination 25/page, search/sort/paid filter, CSV export, backfill, user detail + privacy deletion)
 *  - Top 10 Articles & Top 10 Chapters (7d / 30d / all) + "Most Active Users" in Analytics tab
 *  - Article row & Book/Chapter view badges + 7d/30d chart & logged-in viewers modal
 */

import {
    db,
    collection,
    doc,
    getDoc,
    getDocs,
    limit,
    orderBy,
    query,
    startAfter
} from "../firebase-config.js";
import { APPROVED_ADMIN_EMAILS, loadFirebaseAuth } from "./auth-system.js";
import { assertApprovedAdmin, runAction } from "./admin-actions.js";
import { getStoryUrl, parseTimestampMillis } from "../schema-validator.js";
import {
    USERS_PAGE_SIZE,
    escapeAdminAnalyticsHtml,
    isAdminAnalyticsRecord,
    resolveUserLastLoginMs,
    resolveUserFirstLoginMs,
    computeUsersSummaryMetrics,
    filterSortPaginateUsers,
    buildUsersCsv,
    getDateKeysForWindow,
    rankTopStatsItems,
    computeBookStatsSummary
} from "./analytics-core.js";

export {
    escapeAdminAnalyticsHtml,
    isAdminAnalyticsRecord,
    resolveUserLastLoginMs,
    resolveUserFirstLoginMs,
    computeUsersSummaryMetrics,
    filterSortPaginateUsers,
    buildUsersCsv,
    getDateKeysForWindow,
    rankTopStatsItems,
    computeBookStatsSummary
};

function getSafeStoryHref(item = {}) {
    try {
        return getStoryUrl(item) || "#";
    } catch (_) {
        const id = item?.itemId || item?.id || "";
        return id ? `/article.html?id=${encodeURIComponent(id)}` : "#";
    }
}

function formatDateTimeShort(ms) {
    if (!ms) return "—";
    try {
        return new Date(ms).toLocaleDateString("en-GB", {
            day: "2-digit",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit"
        });
    } catch (_) {
        return "—";
    }
}

function showAdminToast(message, type = "info") {
    if (typeof document === "undefined") return;
    let toast = document.getElementById("admin-action-toast");
    if (!toast) {
        toast = document.createElement("div");
        toast.id = "admin-action-toast";
        toast.setAttribute("role", "status");
        toast.setAttribute("aria-live", "polite");
        toast.style.cssText = "position:fixed;top:16px;right:16px;z-index:10000;max-width:min(92vw,480px);padding:14px 18px;border:1px solid;border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,.18);font:700 13px/1.5 system-ui,sans-serif;display:none";
        document.body.append(toast);
    }
    toast.textContent = message;
    toast.style.display = "block";
    toast.style.background = type === "success" ? "#ecfdf5" : type === "error" ? "#fff1f2" : "#fffbeb";
    toast.style.borderColor = type === "success" ? "#86efac" : type === "error" ? "#fda4af" : "#fcd34d";
    toast.style.color = type === "success" ? "#065f46" : type === "error" ? "#9f1239" : "#92400e";
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
        toast.style.display = "none";
    }, 4500);
}

// ═══════════ RUNTIME ADMIN ANALYTICS STORE ═══════════
const analyticsState = {
    initialized: false,
    loading: false,
    users: [],
    purchases: [],
    purchasesByUid: new Map(),
    statsById: new Map(),
    dailyByStatId: new Map(),
    articlesById: new Map(),
    timeframe: "7d",
    // Users tab state
    userSearch: "",
    userSort: "lastLogin",
    userFilter: "all",
    userCursorIndex: 0,
    cursorMode: "memory", // uses Firestore real startAfter cursor page tracking when unfiltered
    firestorePageDocs: [],
    firestoreCursorStack: [null],
    firestorePageIdx: 0,
    firestoreHasNext: false
};

export function setAnalyticsArticlesIndex(articles = []) {
    analyticsState.articlesById.clear();
    for (const a of Array.isArray(articles) ? articles : []) {
        if (a && a.id) analyticsState.articlesById.set(a.id, a);
    }
}

export function getItemViewStats(itemType, itemId) {
    if (!itemId) return { totalViews: 0, uniqueViewers: 0, loggedInViews: 0, paidViews: 0, freeViews: 0 };
    const direct = analyticsState.statsById.get(`${itemType}_${itemId}`);
    const alt = !direct && itemType === "article"
        ? analyticsState.statsById.get(`chapter_${itemId}`)
        : (!direct && itemType === "chapter" ? analyticsState.statsById.get(`article_${itemId}`) : null);
    const stat = direct || alt;
    return {
        totalViews: Number(stat?.totalViews || 0),
        uniqueViewers: Number(stat?.uniqueViewers || 0),
        loggedInViews: Number(stat?.loggedInViews || 0),
        paidViews: Number(stat?.paidViews || 0),
        freeViews: Number(stat?.freeViews || 0),
        lastViewedAt: stat?.lastViewedAt || null
    };
}

export function getBookTotalViewsSummary(bookDoc, chapters = []) {
    return computeBookStatsSummary(bookDoc, chapters, analyticsState.statsById);
}

async function getAdminBearerToken() {
    const adminUser = await assertApprovedAdmin();
    return adminUser.getIdToken();
}

async function fetchStatsAndPurchasesAndUsers({ showErrors = false } = {}) {
    if (analyticsState.loading) return;
    analyticsState.loading = true;
    try {
        const [statsSnap, purchasesSnap, usersSnap] = await Promise.all([
            getDocs(collection(db, "stats")),
            getDocs(collection(db, "purchases")),
            getDocs(collection(db, "users"))
        ]);

        const nextStats = new Map();
        statsSnap.forEach((d) => {
            const data = { id: d.id, ...d.data() };
            nextStats.set(d.id, data);
        });
        analyticsState.statsById = nextStats;

        const nextPurchases = [];
        const nextPurchasesByUid = new Map();
        purchasesSnap.forEach((d) => {
            const p = { id: d.id, ...d.data() };
            nextPurchases.push(p);
            if (p.status === "completed" || p.verified === true) {
                const uid = String(p.userId || p.uid || "").trim();
                if (uid) {
                    const arr = nextPurchasesByUid.get(uid) || [];
                    arr.push(p);
                    nextPurchasesByUid.set(uid, arr);
                }
            }
        });
        analyticsState.purchases = nextPurchases;
        analyticsState.purchasesByUid = nextPurchasesByUid;

        const nextUsers = [];
        usersSnap.forEach((d) => {
            const u = { id: d.id, uid: d.id, ...d.data() };
            if (!isAdminAnalyticsRecord(u)) {
                nextUsers.push(u);
            }
        });
        analyticsState.users = nextUsers;

        // Preload daily series for top stats items (top 35) so 7d / 30d leaderboards are accurate
        const sortedStats = Array.from(nextStats.values())
            .sort((a, b) => Number(b.totalViews || 0) - Number(a.totalViews || 0))
            .slice(0, 35);

        await Promise.all(
            sortedStats.map(async (stat) => {
                const statId = stat.statId || stat.id;
                try {
                    const dailySnap = await getDocs(collection(db, "stats", statId, "daily"));
                    const rows = [];
                    dailySnap.forEach((ds) => rows.push({ id: ds.id, ...ds.data() }));
                    analyticsState.dailyByStatId.set(statId, rows);
                } catch (_) {}
            })
        );

        renderUsersTab();
        renderTopAnalyticsDashboard();
        if (typeof window.refreshAdminViewBadges === "function") {
            window.refreshAdminViewBadges();
        }
    } catch (err) {
        console.warn("[AdminAnalytics] Failed loading analytics:", err);
        if (showErrors) {
            showAdminToast(`Failed to load analytics: ${err?.message || "Permission or network error."}`, "error");
        }
        renderUsersErrorState(err?.message || "Unable to load users directory.");
    } finally {
        analyticsState.loading = false;
    }
}

/**
 * Cursor-based Firestore page fetch for default unfiltered 25/page Users listing,
 * with seamless fallback to local filtered directory when searching/filtering paid vs free.
 */
async function fetchFirestoreUsersCursorPage(direction = "reset") {
    const tbody = document.getElementById("users-table-tbody");
    const cardsEl = document.getElementById("users-mobile-cards");
    const pageInfoEl = document.getElementById("users-pagination-info");
    if (!tbody && !cardsEl) return;

    // When search or paid/free filter is active, use deterministic filtered slice (still 25/page)
    if (analyticsState.userSearch.trim() || analyticsState.userFilter !== "all") {
        if (direction === "next") analyticsState.userCursorIndex += USERS_PAGE_SIZE;
        else if (direction === "prev") analyticsState.userCursorIndex = Math.max(0, analyticsState.userCursorIndex - USERS_PAGE_SIZE);
        else analyticsState.userCursorIndex = 0;
        renderUsersListFromMemory();
        return;
    }

    try {
        if (direction === "reset") {
            analyticsState.firestoreCursorStack = [null];
            analyticsState.firestorePageIdx = 0;
        } else if (direction === "next" && analyticsState.firestoreHasNext) {
            analyticsState.firestorePageIdx += 1;
        } else if (direction === "prev" && analyticsState.firestorePageIdx > 0) {
            analyticsState.firestorePageIdx -= 1;
        }

        const sortField = analyticsState.userSort === "newest"
            ? "createdAt"
            : (analyticsState.userSort === "mostActive" ? "loginCount" : "lastLoginAt");

        const cursorDoc = analyticsState.firestoreCursorStack[analyticsState.firestorePageIdx] || null;
        const constraints = [orderBy(sortField, "desc"), limit(USERS_PAGE_SIZE + 1)];
        if (cursorDoc) constraints.splice(1, 0, startAfter(cursorDoc));

        const q = query(collection(db, "users"), ...constraints);
        const snap = await getDocs(q);
        const rawDocs = snap.docs || [];

        const pageDocs = [];
        let lastSnapshot = null;
        for (let i = 0; i < Math.min(rawDocs.length, USERS_PAGE_SIZE); i += 1) {
            lastSnapshot = rawDocs[i];
            const data = { id: rawDocs[i].id, uid: rawDocs[i].id, ...rawDocs[i].data() };
            if (!isAdminAnalyticsRecord(data)) {
                pageDocs.push(data);
            }
        }

        // If collection is empty for that orderBy field (e.g. legacy docs lacking lastLoginAt), fallback cleanly
        if (pageDocs.length === 0 && analyticsState.users.length > 0 && analyticsState.firestorePageIdx === 0) {
            analyticsState.userCursorIndex = 0;
            renderUsersListFromMemory();
            return;
        }

        analyticsState.firestoreHasNext = rawDocs.length > USERS_PAGE_SIZE;
        if (analyticsState.firestoreHasNext && lastSnapshot) {
            analyticsState.firestoreCursorStack[analyticsState.firestorePageIdx + 1] = lastSnapshot;
        }

        renderUsersRows(pageDocs, {
            pageLabel: `Page ${analyticsState.firestorePageIdx + 1} (Cursor • ${pageDocs.length} shown)`,
            hasPrev: analyticsState.firestorePageIdx > 0,
            hasNext: analyticsState.firestoreHasNext
        });
        if (pageInfoEl) {
            pageInfoEl.textContent = `Page ${analyticsState.firestorePageIdx + 1} (${pageDocs.length} users)`;
        }
    } catch (err) {
        console.warn("[AdminAnalytics] Cursor pagination fallback to sorted list:", err?.message || err);
        renderUsersListFromMemory();
    }
}

function renderUsersErrorState(message) {
    const tbody = document.getElementById("users-table-tbody");
    const cardsEl = document.getElementById("users-mobile-cards");
    const html = `<div class="p-6 text-center text-xs text-rose-700 bg-rose-50 rounded-2xl border border-rose-200 font-english">${escapeAdminAnalyticsHtml(message)}</div>`;
    if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="p-4">${html}</td></tr>`;
    if (cardsEl) cardsEl.innerHTML = html;
}

function renderUsersListFromMemory() {
    const res = filterSortPaginateUsers(analyticsState.users, analyticsState.purchasesByUid, {
        search: analyticsState.userSearch,
        sort: analyticsState.userSort,
        filter: analyticsState.userFilter,
        cursorIndex: analyticsState.userCursorIndex,
        pageSize: USERS_PAGE_SIZE
    });
    const startNum = res.totalMatched === 0 ? 0 : analyticsState.userCursorIndex + 1;
    const endNum = analyticsState.userCursorIndex + res.items.length;
    renderUsersRows(res.items, {
        pageLabel: `Showing ${startNum}–${endNum} of ${res.totalMatched} users`,
        hasPrev: res.hasPrevPage,
        hasNext: res.hasNextPage
    });
}

function getProviderBadgeMarkup(providerRaw) {
    const p = String(providerRaw || "google").toLowerCase();
    if (p.includes("phone")) {
        return `<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 text-emerald-800 font-english uppercase">Phone</span>`;
    }
    if (p.includes("email") || p.includes("password")) {
        return `<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-800 font-english uppercase">Email</span>`;
    }
    return `<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-100 text-blue-800 font-english uppercase">Google</span>`;
}

function renderUsersRows(users = [], { pageLabel = "", hasPrev = false, hasNext = false } = {}) {
    const tbody = document.getElementById("users-table-tbody");
    const cardsEl = document.getElementById("users-mobile-cards");
    const infoEl = document.getElementById("users-pagination-info");
    const prevBtn = document.getElementById("users-prev-page-btn");
    const nextBtn = document.getElementById("users-next-page-btn");

    if (infoEl) infoEl.textContent = pageLabel;
    if (prevBtn) prevBtn.disabled = !hasPrev;
    if (nextBtn) nextBtn.disabled = !hasNext;

    if (!users.length) {
        const empty = `
            <div class="py-10 text-center text-xs text-[#8c7a6b] font-english space-y-1">
                <div class="text-2xl">👥</div>
                <p class="font-bold text-[#1e1b18]">No matching reader accounts found.</p>
                <p>Try clearing filters or click Backfill Existing Users if migrating legacy readers.</p>
            </div>
        `;
        if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="p-4">${empty}</td></tr>`;
        if (cardsEl) cardsEl.innerHTML = empty;
        return;
    }

    if (tbody) {
        tbody.innerHTML = users.map((u) => {
            const uid = String(u.uid || u.id || "");
            const name = u.displayName || u.name || "Reader";
            const email = u.email || u.phoneNumber || "—";
            const photo = u.photoURL || u.avatar || "";
            const fallback = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=b4532c&color=fff&size=64`;
            const paidCount = (analyticsState.purchasesByUid.get(uid) || []).length;
            const firstLogin = formatDateTimeShort(resolveUserFirstLoginMs(u));
            const lastLogin = formatDateTimeShort(resolveUserLastLoginMs(u));
            const loginCount = Number(u.loginCount || 1);
            const lastViewed = u.lastViewedItem?.title ? `${u.lastViewedItem.title}` : "—";

            return `
                <tr class="hover:bg-[#fbf7ee]/80 transition cursor-pointer" data-open-user-uid="${escapeAdminAnalyticsHtml(uid)}" tabindex="0">
                    <td class="py-3 px-3">
                        <div class="flex items-center gap-2.5">
                            <img src="${escapeAdminAnalyticsHtml(photo || fallback)}" alt="${escapeAdminAnalyticsHtml(name)}" class="w-8 h-8 rounded-full object-cover border border-[#ebdccb]" onerror="this.onerror=null;this.src='${escapeAdminAnalyticsHtml(fallback)}'">
                            <div class="min-w-0">
                                <div class="font-bold text-[#1e1b18] truncate max-w-[160px]">${escapeAdminAnalyticsHtml(name)}</div>
                                <div class="text-[10px] text-[#8c7a6b] truncate max-w-[160px] font-english">${escapeAdminAnalyticsHtml(u.lastDevice || "")}</div>
                            </div>
                        </div>
                    </td>
                    <td class="py-3 px-3 text-[#4a3c33] font-english truncate max-w-[180px]">${escapeAdminAnalyticsHtml(email)}</td>
                    <td class="py-3 px-3">${getProviderBadgeMarkup(u.provider || u.providerId)}</td>
                    <td class="py-3 px-3 text-[11px] text-[#8c7a6b] font-english whitespace-nowrap">${escapeAdminAnalyticsHtml(firstLogin)}</td>
                    <td class="py-3 px-3 text-[11px] text-[#1e1b18] font-medium font-english whitespace-nowrap">${escapeAdminAnalyticsHtml(lastLogin)}</td>
                    <td class="py-3 px-3 text-center font-bold text-[#b4532c] font-english">${loginCount}</td>
                    <td class="py-3 px-3 text-center">
                        ${paidCount > 0
                            ? `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 font-english">${paidCount} Paid</span>`
                            : `<span class="text-[10px] text-[#8c7a6b] font-english">Free</span>`}
                    </td>
                    <td class="py-3 px-3 text-[11px] text-[#5a4b41] truncate max-w-[170px]" title="${escapeAdminAnalyticsHtml(lastViewed)}">${escapeAdminAnalyticsHtml(lastViewed)}</td>
                </tr>
            `;
        }).join("");
    }

    if (cardsEl) {
        cardsEl.innerHTML = users.map((u) => {
            const uid = String(u.uid || u.id || "");
            const name = u.displayName || u.name || "Reader";
            const email = u.email || u.phoneNumber || "—";
            const photo = u.photoURL || u.avatar || "";
            const fallback = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=b4532c&color=fff&size=64`;
            const paidCount = (analyticsState.purchasesByUid.get(uid) || []).length;
            const firstLogin = formatDateTimeShort(resolveUserFirstLoginMs(u));
            const lastLogin = formatDateTimeShort(resolveUserLastLoginMs(u));
            const loginCount = Number(u.loginCount || 1);
            const lastViewed = u.lastViewedItem?.title ? u.lastViewedItem.title : "—";

            return `
                <button type="button" data-open-user-uid="${escapeAdminAnalyticsHtml(uid)}" class="w-full text-left p-4 rounded-2xl bg-[#fbf7ee]/60 hover:bg-[#fbf7ee] border border-[#ebdccb] transition space-y-2.5 cursor-pointer">
                    <div class="flex items-center justify-between gap-2">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <img src="${escapeAdminAnalyticsHtml(photo || fallback)}" alt="${escapeAdminAnalyticsHtml(name)}" class="w-9 h-9 rounded-full object-cover border border-[#ebdccb]" onerror="this.onerror=null;this.src='${escapeAdminAnalyticsHtml(fallback)}'">
                            <div class="min-w-0">
                                <div class="text-xs font-bold text-[#1e1b18] truncate">${escapeAdminAnalyticsHtml(name)}</div>
                                <div class="text-[11px] text-[#8c7a6b] truncate font-english">${escapeAdminAnalyticsHtml(email)}</div>
                            </div>
                        </div>
                        ${getProviderBadgeMarkup(u.provider || u.providerId)}
                    </div>
                    <div class="grid grid-cols-2 gap-2 text-[11px] font-english pt-1 border-t border-[#ebdccb]/70">
                        <div><span class="text-[#8c7a6b]">Logins:</span> <strong class="text-[#b4532c]">${loginCount}</strong></div>
                        <div><span class="text-[#8c7a6b]">Paid:</span> <strong>${paidCount}</strong></div>
                        <div class="truncate"><span class="text-[#8c7a6b]">First:</span> ${escapeAdminAnalyticsHtml(firstLogin)}</div>
                        <div class="truncate"><span class="text-[#8c7a6b]">Last:</span> ${escapeAdminAnalyticsHtml(lastLogin)}</div>
                    </div>
                    <div class="text-[11px] text-[#5a4b41] truncate"><span class="text-[#8c7a6b] font-english">Last viewed:</span> ${escapeAdminAnalyticsHtml(lastViewed)}</div>
                </button>
            `;
        }).join("");
    }
}

export function renderUsersTab() {
    const metrics = computeUsersSummaryMetrics(analyticsState.users, analyticsState.purchasesByUid);
    const setText = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(val);
    };
    setText("users-stat-total", metrics.totalUsers);
    setText("users-stat-today", metrics.newToday);
    setText("users-stat-new7d", metrics.newIn7Days);
    setText("users-stat-active7d", metrics.activeIn7Days);
    setText("users-stat-paid", metrics.usersWithPurchases);
    setText("tab-users-badge", metrics.totalUsers);

    void fetchFirestoreUsersCursorPage("reset");
}

export function renderTopAnalyticsDashboard() {
    const articlesEl = document.getElementById("top-articles-list");
    const chaptersEl = document.getElementById("top-chapters-list");
    const activeUsersEl = document.getElementById("most-active-users-list");

    const topArticles = rankTopStatsItems(analyticsState.statsById, analyticsState.dailyByStatId, {
        itemType: "article",
        timeframe: analyticsState.timeframe,
        limitCount: 10,
        articlesById: analyticsState.articlesById
    });
    const topChapters = rankTopStatsItems(analyticsState.statsById, analyticsState.dailyByStatId, {
        itemType: "chapter",
        timeframe: analyticsState.timeframe,
        limitCount: 10,
        articlesById: analyticsState.articlesById
    });

    if (articlesEl) {
        articlesEl.innerHTML = topArticles.length === 0
            ? `<p class="text-xs text-[#8c7a6b] py-6 text-center font-english">No article views recorded for this period yet.</p>`
            : topArticles.map((item, idx) => `
                <div class="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#fbf7ee]/60 border border-[#ebdccb]/70 hover:border-[#b4532c]/40 transition">
                    <div class="flex items-center gap-2.5 min-w-0">
                        <span class="w-6 h-6 rounded-lg bg-[#b4532c]/10 text-[#b4532c] font-black text-xs flex items-center justify-center flex-shrink-0 font-english">${idx + 1}</span>
                        <div class="min-w-0">
                            <a href="${escapeAdminAnalyticsHtml(getSafeStoryHref({ id: item.itemId, slug: item.slug }))}" target="_blank" class="text-xs font-bold text-[#1e1b18] hover:text-[#b4532c] truncate block">${escapeAdminAnalyticsHtml(item.title)}</a>
                            <span class="text-[10px] text-[#8c7a6b] font-english">${item.unique} unique &bull; ${item.loggedIn} logged-in</span>
                        </div>
                    </div>
                    <div class="flex items-center gap-2 flex-shrink-0">
                        <span class="text-xs font-black text-[#1e1b18] font-english">${item.views} views</span>
                        <button type="button" data-action="view-item-stats" data-type="article" data-id="${escapeAdminAnalyticsHtml(item.itemId)}" data-title="${escapeAdminAnalyticsHtml(item.title)}" class="px-2 py-1 rounded-lg bg-white border border-[#ebdccb] hover:border-[#b4532c] text-[10px] font-bold text-[#b4532c] font-english cursor-pointer">Details</button>
                    </div>
                </div>
            `).join("");
    }

    if (chaptersEl) {
        chaptersEl.innerHTML = topChapters.length === 0
            ? `<p class="text-xs text-[#8c7a6b] py-6 text-center font-english">No chapter views recorded for this period yet.</p>`
            : topChapters.map((item, idx) => {
                const parentBook = item.bookId ? analyticsState.articlesById.get(item.bookId) : null;
                const bookTitle = parentBook?.title || parentBook?.bookName || "";
                return `
                    <div class="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#fbf7ee]/60 border border-[#ebdccb]/70 hover:border-[#b4532c]/40 transition">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <span class="w-6 h-6 rounded-lg bg-indigo-100 text-indigo-800 font-black text-xs flex items-center justify-center flex-shrink-0 font-english">${idx + 1}</span>
                            <div class="min-w-0">
                                <div class="text-xs font-bold text-[#1e1b18] truncate">${escapeAdminAnalyticsHtml(item.title)}</div>
                                <span class="text-[10px] text-[#8c7a6b] font-english truncate block">${bookTitle ? escapeAdminAnalyticsHtml(bookTitle) + " • " : ""}${item.unique} unique &bull; ${item.paidViews} paid / ${item.freeViews} free</span>
                            </div>
                        </div>
                        <div class="flex items-center gap-2 flex-shrink-0">
                            <span class="text-xs font-black text-[#1e1b18] font-english">${item.views} views</span>
                            <button type="button" data-action="view-item-stats" data-type="chapter" data-id="${escapeAdminAnalyticsHtml(item.itemId)}" data-title="${escapeAdminAnalyticsHtml(item.title)}" class="px-2 py-1 rounded-lg bg-white border border-[#ebdccb] hover:border-indigo-500 text-[10px] font-bold text-indigo-700 font-english cursor-pointer">Details</button>
                        </div>
                    </div>
                `;
            }).join("");
    }

    if (activeUsersEl) {
        const activeTop = filterSortPaginateUsers(analyticsState.users, analyticsState.purchasesByUid, {
            sort: "mostActive",
            pageSize: 10
        }).items;
        activeUsersEl.innerHTML = activeTop.length === 0
            ? `<p class="text-xs text-[#8c7a6b] py-6 text-center font-english">No active non-admin reader accounts yet.</p>`
            : activeTop.map((u, idx) => {
                const uid = String(u.uid || u.id || "");
                const name = u.displayName || u.name || "Reader";
                const paidCount = (analyticsState.purchasesByUid.get(uid) || []).length;
                const recentCount = Array.isArray(u.recentViews) ? u.recentViews.length : 0;
                return `
                    <button type="button" data-open-user-uid="${escapeAdminAnalyticsHtml(uid)}" class="w-full text-left flex items-center justify-between gap-3 p-3 rounded-xl bg-[#fbf7ee]/60 hover:bg-[#fbf7ee] border border-[#ebdccb]/70 transition cursor-pointer">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <span class="w-6 h-6 rounded-lg bg-emerald-100 text-emerald-800 font-black text-xs flex items-center justify-center flex-shrink-0 font-english">${idx + 1}</span>
                            <div class="min-w-0">
                                <div class="text-xs font-bold text-[#1e1b18] truncate">${escapeAdminAnalyticsHtml(name)}</div>
                                <div class="text-[10px] text-[#8c7a6b] font-english truncate">${escapeAdminAnalyticsHtml(u.email || u.provider || "Reader")} &bull; ${recentCount} recent reads${paidCount ? ` &bull; ${paidCount} paid` : ""}</div>
                            </div>
                        </div>
                        <span class="text-xs font-black text-[#b4532c] font-english flex-shrink-0">${Number(u.loginCount || 1)} logins</span>
                    </button>
                `;
            }).join("");
    }
}

function closeUserDetailModal() {
    document.getElementById("admin-user-detail-modal")?.classList.add("hidden");
}

function closeItemStatsModal() {
    document.getElementById("admin-item-stats-modal")?.classList.add("hidden");
}

async function openUserDetailModal(uid) {
    const modal = document.getElementById("admin-user-detail-modal");
    const bodyEl = document.getElementById("user-detail-modal-body");
    const titleEl = document.getElementById("user-detail-modal-title");
    if (!modal || !bodyEl) return;

    modal.classList.remove("hidden");
    if (titleEl) titleEl.textContent = "Loading user details...";
    bodyEl.innerHTML = `<div class="py-10 text-center text-xs text-[#8c7a6b] font-english">Loading user profile, purchases &amp; history...</div>`;

    try {
        let userDoc = analyticsState.users.find((u) => String(u.uid || u.id) === String(uid)) || null;
        try {
            const freshSnap = await getDoc(doc(db, "users", uid));
            if (freshSnap.exists()) {
                userDoc = { id: freshSnap.id, uid: freshSnap.id, ...freshSnap.data() };
            }
        } catch (_) {}

        if (!userDoc || isAdminAnalyticsRecord(userDoc)) {
            bodyEl.innerHTML = `<p class="text-xs text-rose-600 text-center py-8 font-english">User record unavailable or excluded.</p>`;
            return;
        }

        const name = userDoc.displayName || userDoc.name || "Reader";
        const email = userDoc.email || "—";
        const photo = userDoc.photoURL || userDoc.avatar || "";
        const fallback = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=b4532c&color=fff&size=96`;
        const purchases = analyticsState.purchasesByUid.get(uid) || [];
        const recentViews = Array.isArray(userDoc.recentViews) ? userDoc.recentViews.slice(0, 20) : [];

        if (titleEl) titleEl.textContent = name;

        bodyEl.innerHTML = `
            <div class="space-y-5">
                <div class="flex items-center justify-between flex-wrap gap-3 p-4 rounded-2xl bg-[#fbf7ee] border border-[#ebdccb]">
                    <div class="flex items-center gap-3">
                        <img src="${escapeAdminAnalyticsHtml(photo || fallback)}" alt="${escapeAdminAnalyticsHtml(name)}" class="w-12 h-12 rounded-full object-cover border border-[#ebdccb]" onerror="this.onerror=null;this.src='${escapeAdminAnalyticsHtml(fallback)}'">
                        <div>
                            <div class="text-sm font-black text-[#1e1b18]">${escapeAdminAnalyticsHtml(name)}</div>
                            <div class="text-xs text-[#5a4b41] font-english">${escapeAdminAnalyticsHtml(email)}</div>
                            <div class="text-[10px] text-[#8c7a6b] font-mono mt-0.5">UID: ${escapeAdminAnalyticsHtml(uid)}</div>
                        </div>
                    </div>
                    <div class="flex items-center gap-2">${getProviderBadgeMarkup(userDoc.provider || userDoc.providerId)}</div>
                </div>

                <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-english">
                    <div class="p-3 rounded-xl bg-white border border-[#ebdccb]">
                        <div class="text-[10px] text-[#8c7a6b] uppercase font-bold">First Login</div>
                        <div class="font-bold text-[#1e1b18] mt-1">${escapeAdminAnalyticsHtml(formatDateTimeShort(resolveUserFirstLoginMs(userDoc)))}</div>
                    </div>
                    <div class="p-3 rounded-xl bg-white border border-[#ebdccb]">
                        <div class="text-[10px] text-[#8c7a6b] uppercase font-bold">Last Login</div>
                        <div class="font-bold text-[#1e1b18] mt-1">${escapeAdminAnalyticsHtml(formatDateTimeShort(resolveUserLastLoginMs(userDoc)))}</div>
                    </div>
                    <div class="p-3 rounded-xl bg-white border border-[#ebdccb]">
                        <div class="text-[10px] text-[#8c7a6b] uppercase font-bold">Login Count</div>
                        <div class="font-black text-[#b4532c] text-base mt-0.5">${Number(userDoc.loginCount || 1)}</div>
                    </div>
                    <div class="p-3 rounded-xl bg-white border border-[#ebdccb]">
                        <div class="text-[10px] text-[#8c7a6b] uppercase font-bold">Device</div>
                        <div class="font-bold text-[#1e1b18] mt-1 truncate">${escapeAdminAnalyticsHtml(userDoc.lastDevice || userDoc.sessionDeviceLabel || "Web Browser")}</div>
                    </div>
                </div>

                <div class="space-y-2">
                    <h4 class="text-xs font-black uppercase tracking-wider text-[#4a3c33] font-english">Purchases (${purchases.length})</h4>
                    ${purchases.length === 0
                        ? `<p class="text-xs text-[#8c7a6b] p-3 rounded-xl bg-slate-50 border border-slate-200 font-english">No paid book purchases yet.</p>`
                        : `<div class="space-y-2">${purchases.map((p) => `
                            <div class="flex items-center justify-between p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 text-xs font-english">
                                <div>
                                    <div class="font-bold text-emerald-950">${escapeAdminAnalyticsHtml(p.bookTitle || p.bookId || "Paid Book")}</div>
                                    <div class="text-[10px] text-emerald-800 mt-0.5">
                                        👤 ${escapeAdminAnalyticsHtml(p.buyerName || name)} &bull; 📞 ${escapeAdminAnalyticsHtml(p.buyerMobile || "—")} &bull; 📍 ${escapeAdminAnalyticsHtml(p.buyerPlace || "—")}${p.buyerDistrict ? `, ${escapeAdminAnalyticsHtml(p.buyerDistrict)}` : ""}
                                    </div>
                                    <div class="text-[10px] text-emerald-800 mt-0.5">Payment: ${escapeAdminAnalyticsHtml(p.paymentId || "Verified")} &bull; ${escapeAdminAnalyticsHtml(formatDateTimeShort(parseTimestampMillis(p.createdAt)))}</div>
                                </div>
                                <span class="font-black text-emerald-800">₹${Number(p.amount || 0)}</span>
                            </div>
                        `).join("")}</div>`
                    }
                </div>

                <div class="space-y-2">
                    <h4 class="text-xs font-black uppercase tracking-wider text-[#4a3c33] font-english">Recently Viewed Articles &amp; Chapters (Last 20)</h4>
                    ${recentViews.length === 0
                        ? `<p class="text-xs text-[#8c7a6b] p-3 rounded-xl bg-slate-50 border border-slate-200 font-english">No recent views recorded yet.</p>`
                        : `<div class="max-h-56 overflow-y-auto space-y-1.5 pr-1">${recentViews.map((rv) => `
                            <div class="flex items-center justify-between p-2.5 rounded-xl bg-[#fbf7ee]/60 border border-[#ebdccb]/70 text-xs">
                                <div class="min-w-0">
                                    <a href="${escapeAdminAnalyticsHtml(getSafeStoryHref({ id: rv.itemId, slug: rv.slug }))}" target="_blank" class="font-bold text-[#1e1b18] hover:text-[#b4532c] truncate block">${escapeAdminAnalyticsHtml(rv.title || rv.itemId)}</a>
                                    <span class="text-[10px] text-[#8c7a6b] font-english uppercase">${escapeAdminAnalyticsHtml(rv.itemType || "article")}${rv.paid ? " • Paid" : ""}</span>
                                </div>
                                <span class="text-[10px] text-[#8c7a6b] font-english flex-shrink-0">${escapeAdminAnalyticsHtml(formatDateTimeShort(Number(rv.viewedAtMs || 0)))}</span>
                            </div>
                        `).join("")}</div>`
                    }
                </div>

                <div class="pt-3 border-t border-[#f0e6d6] flex items-center justify-between flex-wrap gap-3">
                    <span class="text-[11px] text-[#8c7a6b] font-english">Deletes login/view analytics data while preserving Razorpay unlocks.</span>
                    <button type="button" id="delete-user-analytics-btn" data-uid="${escapeAdminAnalyticsHtml(uid)}" class="px-4 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold font-english transition cursor-pointer">
                        🗑️ Delete User Analytics Data
                    </button>
                </div>
            </div>
        `;

        const delBtn = bodyEl.querySelector("#delete-user-analytics-btn");
        if (delBtn) {
            delBtn.addEventListener("click", async () => {
                if (!confirm(`Delete analytics data (login history & view logs) for "${name}"? Paid book unlocks will remain intact.`)) {
                    return;
                }
                await runAction(delBtn, async () => {
                    const token = await getAdminBearerToken();
                    const res = await fetch("/api/admin-analytics", {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            Authorization: `Bearer ${token}`
                        },
                        body: JSON.stringify({ action: "delete_user_analytics", targetUid: uid })
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
                    closeUserDetailModal();
                    await fetchStatsAndPurchasesAndUsers({ showErrors: true });
                }, {
                    loadingText: "Deleting...",
                    successMsg: "User analytics data deleted.",
                    rethrow: false
                });
            });
        }
    } catch (err) {
        showAdminToast(`Could not load user details: ${err?.message || "Unknown error"}`, "error");
        bodyEl.innerHTML = `<p class="text-xs text-rose-600 text-center py-8 font-english">${escapeAdminAnalyticsHtml(err?.message || "Failed to load details.")}</p>`;
    }
}

export async function openItemStatsModal(itemType = "article", itemId = "", itemTitle = "") {
    const modal = document.getElementById("admin-item-stats-modal");
    const bodyEl = document.getElementById("item-stats-modal-body");
    const titleEl = document.getElementById("item-stats-modal-title");
    if (!modal || !bodyEl || !itemId) return;

    modal.classList.remove("hidden");
    const resolvedDoc = analyticsState.articlesById.get(itemId);
    const displayTitle = itemTitle || resolvedDoc?.title || "Content Views";
    if (titleEl) titleEl.textContent = displayTitle;
    bodyEl.innerHTML = `<div class="py-10 text-center text-xs text-[#8c7a6b] font-english">Loading views chart and logged-in viewers...</div>`;

    try {
        const statId = `${itemType}_${itemId}`;
        const [statSnap, dailySnap, viewersSnap] = await Promise.all([
            getDoc(doc(db, "stats", statId)),
            getDocs(collection(db, "stats", statId, "daily")),
            getDocs(collection(db, "stats", statId, "viewers"))
        ]);

        const stat = statSnap.exists() ? statSnap.data() : { totalViews: 0, uniqueViewers: 0, loggedInViews: 0, paidViews: 0, freeViews: 0 };
        const dailyDocs = [];
        dailySnap.forEach((d) => dailyDocs.push({ id: d.id, ...d.data() }));
        analyticsState.dailyByStatId.set(statId, dailyDocs);

        const dailyMap = new Map(dailyDocs.map((d) => [String(d.date || d.id), Number(d.views || 0)]));
        const viewers = [];
        viewersSnap.forEach((d) => viewers.push({ id: d.id, ...d.data() }));
        viewers.sort((a, b) => (parseTimestampMillis(b.lastViewedAt) || 0) - (parseTimestampMillis(a.lastViewedAt) || 0));

        let chartDays = 7;
        const renderChartHtml = (days) => {
            const keys = getDateKeysForWindow(days);
            const vals = keys.map((k) => ({ date: k, views: dailyMap.get(k) || 0 }));
            const maxVal = Math.max(1, ...vals.map((v) => v.views));
            return `
                <div class="flex items-end gap-1 h-28 pt-4 pb-1 px-2 bg-[#fbf7ee]/60 rounded-2xl border border-[#ebdccb]">
                    ${vals.map((v) => {
                        const pct = Math.max(4, Math.round((v.views / maxVal) * 100));
                        const shortDate = v.date.slice(5);
                        return `
                            <div class="flex-1 flex flex-col items-center justify-end h-full gap-1 group" title="${escapeAdminAnalyticsHtml(v.date)}: ${v.views} views">
                                <div class="w-full rounded-t bg-[#b4532c] group-hover:bg-[#7f2f11] transition-all" style="height: ${v.views > 0 ? pct : 3}%"></div>
                                <span class="text-[8px] text-[#8c7a6b] font-mono hidden sm:block">${days <= 14 ? escapeAdminAnalyticsHtml(shortDate) : ""}</span>
                            </div>
                        `;
                    }).join("")}
                </div>
            `;
        };

        bodyEl.innerHTML = `
            <div class="space-y-5">
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 font-english">
                    <div class="p-3 rounded-xl bg-white border border-[#ebdccb]">
                        <div class="text-[10px] font-bold text-[#8c7a6b] uppercase">Total Views</div>
                        <div class="text-xl font-black text-[#1e1b18]">${Number(stat.totalViews || 0)}</div>
                    </div>
                    <div class="p-3 rounded-xl bg-white border border-[#ebdccb]">
                        <div class="text-[10px] font-bold text-[#8c7a6b] uppercase">Unique Viewers</div>
                        <div class="text-xl font-black text-[#b4532c]">${Number(stat.uniqueViewers || 0)}</div>
                    </div>
                    <div class="p-3 rounded-xl bg-white border border-[#ebdccb]">
                        <div class="text-[10px] font-bold text-[#8c7a6b] uppercase">Logged-In Views</div>
                        <div class="text-xl font-black text-indigo-700">${Number(stat.loggedInViews || 0)}</div>
                    </div>
                    <div class="p-3 rounded-xl bg-white border border-[#ebdccb]">
                        <div class="text-[10px] font-bold text-[#8c7a6b] uppercase">${itemType === "chapter" ? "Paid / Free" : "Anonymous"}</div>
                        <div class="text-sm font-black text-emerald-700 mt-1">${itemType === "chapter"
                            ? `${Number(stat.paidViews || 0)} Paid / ${Number(stat.freeViews || 0)} Free`
                            : `${Math.max(0, Number(stat.totalViews || 0) - Number(stat.loggedInViews || 0))}`
                        }</div>
                    </div>
                </div>

                <div class="space-y-2">
                    <div class="flex items-center justify-between">
                        <h4 class="text-xs font-black uppercase tracking-wider text-[#4a3c33] font-english">Daily Views Trend</h4>
                        <div class="flex gap-1.5 font-english">
                            <button type="button" data-chart-days="7" class="item-chart-range-btn px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#b4532c] text-white cursor-pointer">7 Days</button>
                            <button type="button" data-chart-days="30" class="item-chart-range-btn px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white border border-[#ebdccb] text-[#4a3c33] cursor-pointer">30 Days</button>
                        </div>
                    </div>
                    <div id="item-stats-chart-box">${renderChartHtml(chartDays)}</div>
                </div>

                <div class="space-y-2">
                    <h4 class="text-xs font-black uppercase tracking-wider text-[#4a3c33] font-english">Logged-In Viewers (${viewers.length})</h4>
                    ${viewers.length === 0
                        ? `<p class="text-xs text-[#8c7a6b] p-3 rounded-xl bg-slate-50 border border-slate-200 font-english">No signed-in readers recorded yet (anonymous views are counted in totals above).</p>`
                        : `<div class="max-h-56 overflow-y-auto space-y-1.5 pr-1">${viewers.map((v) => {
                            const vName = v.displayName || "Reader";
                            const fb = `https://ui-avatars.com/api/?name=${encodeURIComponent(vName)}&background=4f46e5&color=fff&size=64`;
                            const lastMs = parseTimestampMillis(v.lastViewedAt) || 0;
                            return `
                                <div class="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-[#fbf7ee]/60 border border-[#ebdccb]/70 text-xs">
                                    <div class="flex items-center gap-2.5 min-w-0">
                                        <img src="${escapeAdminAnalyticsHtml(v.photoURL || fb)}" alt="${escapeAdminAnalyticsHtml(vName)}" class="w-7 h-7 rounded-full object-cover border border-[#ebdccb]" onerror="this.onerror=null;this.src='${escapeAdminAnalyticsHtml(fb)}'">
                                        <div class="min-w-0">
                                            <div class="font-bold text-[#1e1b18] truncate">${escapeAdminAnalyticsHtml(vName)}</div>
                                            <div class="text-[10px] text-[#8c7a6b] font-english">${escapeAdminAnalyticsHtml(formatDateTimeShort(lastMs))}${v.paid ? " • Paid" : ""}</div>
                                        </div>
                                    </div>
                                    <span class="text-xs font-black text-[#b4532c] font-english">${Number(v.count || 1)}x</span>
                                </div>
                            `;
                        }).join("")}</div>`
                    }
                </div>
            </div>
        `;

        bodyEl.querySelectorAll(".item-chart-range-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
                chartDays = Number(btn.dataset.chartDays) === 30 ? 30 : 7;
                bodyEl.querySelectorAll(".item-chart-range-btn").forEach((b) => {
                    const active = Number(b.dataset.chartDays) === chartDays;
                    b.className = active
                        ? "item-chart-range-btn px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#b4532c] text-white cursor-pointer"
                        : "item-chart-range-btn px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white border border-[#ebdccb] text-[#4a3c33] cursor-pointer";
                });
                const box = bodyEl.querySelector("#item-stats-chart-box");
                if (box) box.innerHTML = renderChartHtml(chartDays);
            });
        });
    } catch (err) {
        showAdminToast(`Could not load view stats: ${err?.message || "Unknown error"}`, "error");
        bodyEl.innerHTML = `<p class="text-xs text-rose-600 text-center py-8 font-english">${escapeAdminAnalyticsHtml(err?.message || "Failed to load stats.")}</p>`;
    }
}

export function initAdminUsersAndViewAnalytics() {
    if (analyticsState.initialized) return;
    analyticsState.initialized = true;

    // Search / Sort / Paid Filter listeners
    let searchTimer = 0;
    document.getElementById("users-search-input")?.addEventListener("input", (e) => {
        analyticsState.userSearch = e.target.value || "";
        analyticsState.userCursorIndex = 0;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            void fetchFirestoreUsersCursorPage("reset");
        }, 180);
    });

    document.getElementById("users-sort-select")?.addEventListener("change", (e) => {
        analyticsState.userSort = e.target.value || "lastLogin";
        analyticsState.userCursorIndex = 0;
        void fetchFirestoreUsersCursorPage("reset");
    });

    document.getElementById("users-filter-select")?.addEventListener("change", (e) => {
        analyticsState.userFilter = e.target.value || "all";
        analyticsState.userCursorIndex = 0;
        void fetchFirestoreUsersCursorPage("reset");
    });

    document.getElementById("users-prev-page-btn")?.addEventListener("click", () => {
        void fetchFirestoreUsersCursorPage("prev");
    });
    document.getElementById("users-next-page-btn")?.addEventListener("click", () => {
        void fetchFirestoreUsersCursorPage("next");
    });

    document.getElementById("export-users-csv-btn")?.addEventListener("click", () => {
        const res = filterSortPaginateUsers(analyticsState.users, analyticsState.purchasesByUid, {
            search: analyticsState.userSearch,
            sort: analyticsState.userSort,
            filter: analyticsState.userFilter,
            cursorIndex: 0,
            pageSize: Math.max(1000, analyticsState.users.length)
        });
        const csv = buildUsersCsv(res.items, analyticsState.purchasesByUid);
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `nuqtha-users-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showAdminToast(`Exported ${res.items.length} reader records to CSV.`, "success");
    });

    const backfillBtn = document.getElementById("backfill-users-btn");
    backfillBtn?.addEventListener("click", async () => {
        if (!confirm("Import existing reader accounts from Firebase Auth, Purchases, and Reading History into the Users directory? Admin accounts are skipped automatically.")) {
            return;
        }
        await runAction(backfillBtn, async () => {
            const token = await getAdminBearerToken();
            const res = await fetch("/api/admin-analytics", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`
                },
                body: JSON.stringify({ action: "backfill_users" })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
            await fetchStatsAndPurchasesAndUsers({ showErrors: true });
            showAdminToast(
                `Backfill complete: Created ${data.created || 0}, Updated ${data.updated || 0} (Auth: ${data.scannedAuth || 0}, Purchases: ${data.scannedPurchases || 0}).`,
                "success"
            );
        }, {
            loadingText: "Backfilling...",
            successMsg: "Backfill complete.",
            rethrow: false
        });
    });

    document.getElementById("refresh-users-btn")?.addEventListener("click", () => {
        void fetchStatsAndPurchasesAndUsers({ showErrors: true });
    });

    // Analytics timeframe pills (7d / 30d / all)
    document.querySelectorAll("[data-analytics-timeframe]").forEach((btn) => {
        btn.addEventListener("click", () => {
            analyticsState.timeframe = btn.dataset.analyticsTimeframe || "7d";
            document.querySelectorAll("[data-analytics-timeframe]").forEach((b) => {
                const isActive = b.dataset.analyticsTimeframe === analyticsState.timeframe;
                b.className = isActive
                    ? "px-3 py-1.5 rounded-xl bg-[#b4532c] text-white text-xs font-bold font-english cursor-pointer"
                    : "px-3 py-1.5 rounded-xl bg-white border border-[#ebdccb] text-[#4a3c33] text-xs font-bold font-english cursor-pointer hover:border-[#b4532c]";
            });
            renderTopAnalyticsDashboard();
        });
    });

    // Global delegated clicks for opening User Detail or Item Views modal
    document.addEventListener("click", (e) => {
        const userTrigger = e.target?.closest?.("[data-open-user-uid]");
        if (userTrigger) {
            const uid = userTrigger.getAttribute("data-open-user-uid");
            if (uid) void openUserDetailModal(uid);
            return;
        }
        const statsTrigger = e.target?.closest?.('[data-action="view-item-stats"]');
        if (statsTrigger) {
            const type = statsTrigger.getAttribute("data-type") || "article";
            const id = statsTrigger.getAttribute("data-id") || "";
            const title = statsTrigger.getAttribute("data-title") || "";
            if (id) void openItemStatsModal(type, id, title);
        }
    });

    document.getElementById("close-user-detail-modal-btn")?.addEventListener("click", closeUserDetailModal);
    document.getElementById("admin-user-detail-modal")?.addEventListener("click", (e) => {
        if (e.target?.id === "admin-user-detail-modal") closeUserDetailModal();
    });
    document.getElementById("close-item-stats-modal-btn")?.addEventListener("click", closeItemStatsModal);
    document.getElementById("admin-item-stats-modal")?.addEventListener("click", (e) => {
        if (e.target?.id === "admin-item-stats-modal") closeItemStatsModal();
    });

    // Wait until admin auth is confirmed before querying protected stats/users
    loadFirebaseAuth().then(({ auth }) => {
        if (auth.currentUser) {
            void fetchStatsAndPurchasesAndUsers({ showErrors: false });
        }
    }).catch(() => {});

    // Analytics Backup & Reset Wiring
    let backupDownloaded = false;
    const downloadBackupBtn = document.getElementById("download-analytics-backup-btn");
    const triggerResetBtn = document.getElementById("trigger-analytics-reset-btn");
    const resetModal = document.getElementById("analytics-reset-modal");
    const resetConfirmInput = document.getElementById("analytics-reset-confirm-input");
    const confirmResetBtn = document.getElementById("confirm-execute-reset-btn");
    const resetStatusHint = document.getElementById("reset-status-hint");

    downloadBackupBtn?.addEventListener("click", async () => {
        await runAction(downloadBackupBtn, async () => {
            const token = await getAdminBearerToken();
            const res = await fetch("/api/admin-reset-analytics", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`
                },
                body: JSON.stringify({ action: "backup" })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);

            const jsonStr = JSON.stringify(data.backup, null, 2);
            const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8;" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `nuqtha-analytics-backup-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);

            backupDownloaded = true;
            if (triggerResetBtn) {
                triggerResetBtn.disabled = false;
                triggerResetBtn.className = "px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold font-english transition cursor-pointer shadow-sm";
            }
            if (resetStatusHint) {
                resetStatusHint.textContent = "Backup downloaded successfully. Ready to execute reset.";
                resetStatusHint.className = "text-[11px] text-emerald-700 font-english font-bold";
            }
            showAdminToast("Analytics backup JSON downloaded successfully.", "success");
        }, {
            loadingText: "Downloading backup...",
            successMsg: "Backup downloaded.",
            rethrow: false
        });
    });

    triggerResetBtn?.addEventListener("click", () => {
        if (!backupDownloaded) {
            showAdminToast("Please download the analytics backup first.", "error");
            return;
        }
        if (resetModal) {
            resetModal.classList.remove("hidden");
            if (resetConfirmInput) resetConfirmInput.value = "";
            if (confirmResetBtn) confirmResetBtn.disabled = true;
        }
    });

    const closeResetModal = () => resetModal?.classList.add("hidden");
    document.getElementById("close-reset-modal-btn")?.addEventListener("click", closeResetModal);
    document.getElementById("cancel-reset-modal-btn")?.addEventListener("click", closeResetModal);
    resetModal?.addEventListener("click", (e) => {
        if (e.target?.id === "analytics-reset-modal") closeResetModal();
    });

    resetConfirmInput?.addEventListener("input", (e) => {
        const val = String(e.target?.value || "").trim().toUpperCase();
        if (confirmResetBtn) {
            confirmResetBtn.disabled = val !== "RESET";
        }
    });

    confirmResetBtn?.addEventListener("click", async () => {
        if (resetConfirmInput?.value?.trim().toUpperCase() !== "RESET") return;
        await runAction(confirmResetBtn, async () => {
            const token = await getAdminBearerToken();
            const res = await fetch("/api/admin-reset-analytics", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`
                },
                body: JSON.stringify({ action: "reset", confirmation: "RESET", backupDownloaded })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);

            closeResetModal();
            backupDownloaded = false;
            if (triggerResetBtn) {
                triggerResetBtn.disabled = true;
                triggerResetBtn.className = "px-4 py-2.5 rounded-xl bg-rose-600 text-white text-xs font-bold font-english transition opacity-50 cursor-not-allowed shadow-sm";
            }
            if (resetStatusHint) {
                resetStatusHint.textContent = "Disabled until backup JSON is downloaded. Requires typing 'RESET' to confirm.";
                resetStatusHint.className = "text-[11px] text-rose-800 font-english";
            }

            const rep = data.report || {};
            showAdminToast(`Analytics reset complete: Deleted ${rep.deletedStatsCount || 0} stats, ${rep.deletedHistoryCount || 0} history logs, reset ${rep.resetUsersCount || 0} users.`, "success");
            await fetchStatsAndPurchasesAndUsers({ showErrors: true });
        }, {
            loadingText: "Resetting analytics...",
            successMsg: "Analytics reset successfully.",
            rethrow: false
        });
    });
}

export async function refreshAdminAnalyticsData() {
    await fetchStatsAndPurchasesAndUsers({ showErrors: true });
}

if (typeof window !== "undefined") {
    window.NUQTHA_ADMIN_ANALYTICS = {
        initAdminUsersAndViewAnalytics,
        refreshAdminAnalyticsData,
        setAnalyticsArticlesIndex,
        getItemViewStats,
        getBookTotalViewsSummary,
        openItemStatsModal,
        openUserDetailModal
    };
}
