/**
 * NUQTHA — Pure Node/Browser Shared Analytics Core
 * Zero CDN/Firebase SDK imports so both browser bundles and Node test suites can import cleanly.
 */

export const ANALYTICS_ADMIN_EMAILS = [
    "sayyidsalman314@gmail.com",
    "aboobakersiddeequliyil@gmail.com",
    "admin@nuqtha.com",
    "nuqtha.editor@gmail.com"
];

export const USERS_PAGE_SIZE = 25;

export function parseAnalyticsTimestampMs(val) {
    if (!val) return 0;
    if (typeof val === "number") return Number.isFinite(val) ? val : 0;
    if (typeof val?.toMillis === "function") return val.toMillis();
    if (typeof val?.seconds === "number") return val.seconds * 1000;
    if (typeof val?._seconds === "number") return val._seconds * 1000;
    const ms = Date.parse(String(val));
    return Number.isFinite(ms) ? ms : 0;
}

export function isApprovedAnalyticsAdminEmail(email, adminEmails = ANALYTICS_ADMIN_EMAILS) {
    const clean = String(email || "").trim().toLowerCase();
    if (!clean) return false;
    return Array.isArray(adminEmails) && adminEmails.some((e) => String(e || "").trim().toLowerCase() === clean);
}

export function isAdminAnalyticsExcluded(user, adminEmails = ANALYTICS_ADMIN_EMAILS) {
    if (!user || typeof user !== "object") return false;
    if (user.isAdmin === true || String(user.role || "").toLowerCase().trim() === "admin") return true;
    const email = String(user.email || "").trim().toLowerCase();
    if (email && isApprovedAnalyticsAdminEmail(email, adminEmails)) {
        return user.emailVerified === undefined ? true : user.emailVerified === true;
    }
    return false;
}

export function getCoarseDeviceLabel(userAgentInput) {
    const ua = String(
        userAgentInput !== undefined
            ? userAgentInput
            : (typeof navigator !== "undefined" ? navigator.userAgent : "")
    );
    if (!ua) return "Web Browser";

    let browser = "Browser";
    if (/Edg\//i.test(ua)) browser = "Edge";
    else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
    else if (/SamsungBrowser/i.test(ua)) browser = "Samsung Internet";
    else if (/CriOS|Chrome\//i.test(ua)) browser = "Chrome";
    else if (/FxiOS|Firefox\//i.test(ua)) browser = "Firefox";
    else if (/Safari\//i.test(ua) && !/Chrome|Chromium/i.test(ua)) browser = "Safari";

    let os = "Web";
    if (/Android/i.test(ua)) os = "Android";
    else if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
    else if (/Windows NT/i.test(ua)) os = "Windows";
    else if (/Macintosh|Mac OS X/i.test(ua)) os = "macOS";
    else if (/Linux/i.test(ua)) os = "Linux";

    return `${browser} • ${os}`;
}

export function normalizeLoginProvider(providerId = "") {
    const raw = String(providerId || "").trim().toLowerCase();
    if (!raw) return "google";
    if (raw.includes("google")) return "google";
    if (raw.includes("password") || raw.includes("email")) return "email";
    if (raw.includes("phone")) return "phone";
    return raw.replace(/\.com$/i, "") || "google";
}

export function escapeAdminAnalyticsHtml(val) {
    return String(val ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function isAdminAnalyticsRecord(userDoc, adminEmails = ANALYTICS_ADMIN_EMAILS) {
    if (!userDoc || typeof userDoc !== "object") return true;
    if (String(userDoc.role || "").toLowerCase().trim() === "admin") return true;
    const email = String(userDoc.email || "").trim().toLowerCase();
    if (email && Array.isArray(adminEmails)) {
        if (adminEmails.some((a) => String(a || "").trim().toLowerCase() === email)) {
            return true;
        }
    }
    const hasIdentity = Boolean(
        email ||
        String(userDoc.displayName || userDoc.name || "").trim() ||
        Number(userDoc.loginCount || 0) > 0 ||
        userDoc.createdAt ||
        userDoc.lastLoginAt ||
        userDoc.lastLogin
    );
    return !hasIdentity;
}

export function resolveUserLastLoginMs(userDoc) {
    return (
        parseAnalyticsTimestampMs(userDoc?.lastLoginAt) ||
        parseAnalyticsTimestampMs(userDoc?.lastLogin) ||
        parseAnalyticsTimestampMs(userDoc?.lastActive) ||
        parseAnalyticsTimestampMs(userDoc?.createdAt) ||
        0
    );
}

export function resolveUserFirstLoginMs(userDoc) {
    return (
        parseAnalyticsTimestampMs(userDoc?.createdAt) ||
        parseAnalyticsTimestampMs(userDoc?.lastLoginAt) ||
        parseAnalyticsTimestampMs(userDoc?.lastLogin) ||
        Number(userDoc?.sessionUpdatedAt || 0) ||
        0
    );
}

export function computeUsersSummaryMetrics(usersList = [], purchasesByUid = new Map(), nowMs = Date.now()) {
    const startOfToday = new Date(nowMs);
    startOfToday.setHours(0, 0, 0, 0);
    const todayStartMs = startOfToday.getTime();
    const sevenDaysAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;

    let totalUsers = 0;
    let newToday = 0;
    let newIn7Days = 0;
    let activeIn7Days = 0;
    let usersWithPurchases = 0;

    for (const u of usersList) {
        if (isAdminAnalyticsRecord(u)) continue;
        totalUsers += 1;
        const uid = String(u.uid || u.id || "");
        const firstMs = resolveUserFirstLoginMs(u);
        const lastMs = resolveUserLastLoginMs(u);
        if (firstMs >= todayStartMs) newToday += 1;
        if (firstMs >= sevenDaysAgoMs) newIn7Days += 1;
        if (lastMs >= sevenDaysAgoMs) activeIn7Days += 1;
        const userPurchases = purchasesByUid.get(uid) || [];
        if (userPurchases.length > 0) usersWithPurchases += 1;
    }

    return {
        totalUsers,
        newToday,
        newIn7Days,
        activeIn7Days,
        usersWithPurchases
    };
}

export function filterSortPaginateUsers(
    usersList = [],
    purchasesByUid = new Map(),
    { search = "", sort = "lastLogin", filter = "all", cursorIndex = 0, pageSize = USERS_PAGE_SIZE } = {}
) {
    const cleanSearch = String(search || "").trim().toLowerCase();
    const filtered = [];

    for (const u of usersList) {
        if (isAdminAnalyticsRecord(u)) continue;
        const uid = String(u.uid || u.id || "");
        const name = String(u.displayName || u.name || "").toLowerCase();
        const email = String(u.email || "").toLowerCase();
        const userPurchases = purchasesByUid.get(uid) || [];
        const paidCount = userPurchases.length;

        if (filter === "paid" && paidCount === 0) continue;
        if (filter === "free" && paidCount > 0) continue;

        if (cleanSearch) {
            const purchaseMatches = userPurchases.some((p) =>
                String(p?.buyerName || "").toLowerCase().includes(cleanSearch) ||
                String(p?.buyerMobile || "").toLowerCase().includes(cleanSearch) ||
                String(p?.buyerPlace || "").toLowerCase().includes(cleanSearch) ||
                String(p?.buyerDistrict || "").toLowerCase().includes(cleanSearch)
            );
            const matches = name.includes(cleanSearch) || email.includes(cleanSearch) || uid.toLowerCase().includes(cleanSearch) || purchaseMatches;
            if (!matches) continue;
        }
        filtered.push(u);
    }

    filtered.sort((a, b) => {
        if (sort === "newest") {
            return resolveUserFirstLoginMs(b) - resolveUserFirstLoginMs(a);
        }
        if (sort === "mostActive") {
            const countDiff = (Number(b.loginCount || 0) || 1) - (Number(a.loginCount || 0) || 1);
            if (countDiff !== 0) return countDiff;
            return resolveUserLastLoginMs(b) - resolveUserLastLoginMs(a);
        }
        return resolveUserLastLoginMs(b) - resolveUserLastLoginMs(a);
    });

    const start = Math.max(0, Number(cursorIndex) || 0);
    const size = Math.max(1, Number(pageSize) || USERS_PAGE_SIZE);
    const pageItems = filtered.slice(start, start + size);

    return {
        items: pageItems,
        totalMatched: filtered.length,
        hasPrevPage: start > 0,
        hasNextPage: start + size < filtered.length,
        prevCursorIndex: Math.max(0, start - size),
        nextCursorIndex: start + size
    };
}

function escapeCsvCell(val) {
    const str = String(val ?? "");
    if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

export function buildUsersCsv(usersList = [], purchasesByUid = new Map()) {
    const headers = [
        "UID",
        "Name",
        "Email",
        "Provider",
        "First Login",
        "Last Login",
        "Login Count",
        "Paid Books/Chapters",
        "Last Device",
        "Last Viewed Item",
        "Buyer Name",
        "Buyer Mobile",
        "Buyer Place"
    ];
    const rows = [headers.map(escapeCsvCell).join(",")];

    for (const u of usersList) {
        if (isAdminAnalyticsRecord(u)) continue;
        const uid = String(u.uid || u.id || "");
        const firstMs = resolveUserFirstLoginMs(u);
        const lastMs = resolveUserLastLoginMs(u);
        const userPurchases = purchasesByUid.get(uid) || [];
        const paidCount = userPurchases.length;
        const sortedPurchases = [...userPurchases].sort((a, b) =>
            parseAnalyticsTimestampMs(b?.createdAt) - parseAnalyticsTimestampMs(a?.createdAt)
        );
        const latestBuyerPurchase =
            sortedPurchases.find((p) => p?.buyerName || p?.buyerMobile || p?.buyerPlace) ||
            sortedPurchases[0] ||
            {};
        const buyerName = latestBuyerPurchase.buyerName || (paidCount ? (u.displayName || u.name || "") : "");
        const buyerMobile = latestBuyerPurchase.buyerMobile || "";
        const buyerPlace = latestBuyerPurchase.buyerDistrict
            ? `${latestBuyerPurchase.buyerPlace || ""}${latestBuyerPurchase.buyerPlace ? ", " : ""}${latestBuyerPurchase.buyerDistrict}`
            : (latestBuyerPurchase.buyerPlace || "");

        const lastViewed = u.lastViewedItem?.title
            ? `${u.lastViewedItem.title} (${u.lastViewedItem.itemType || "article"})`
            : "";

        rows.push([
            uid,
            u.displayName || u.name || "Reader",
            u.email || "",
            u.provider || u.providerId || "google",
            firstMs ? new Date(firstMs).toISOString() : "",
            lastMs ? new Date(lastMs).toISOString() : "",
            Number(u.loginCount || 1),
            paidCount,
            u.lastDevice || u.sessionDeviceLabel || "",
            lastViewed,
            buyerName,
            buyerMobile,
            buyerPlace
        ].map(escapeCsvCell).join(","));
    }

    return rows.join("\n");
}

export function getDateKeysForWindow(days = 7, nowMs = Date.now()) {
    const keys = [];
    for (let i = days - 1; i >= 0; i -= 1) {
        const d = new Date(nowMs - i * 24 * 60 * 60 * 1000);
        keys.push(d.toISOString().slice(0, 10));
    }
    return keys;
}

export function rankTopStatsItems(
    statsMap = new Map(),
    dailyByStatId = new Map(),
    { itemType = "article", timeframe = "all", limitCount = 10, articlesById = new Map(), nowMs = Date.now() } = {}
) {
    const windowDays = timeframe === "7d" ? 7 : (timeframe === "30d" ? 30 : 0);
    const allowedDateSet = windowDays > 0 ? new Set(getDateKeysForWindow(windowDays, nowMs)) : null;

    const ranked = [];
    for (const stat of statsMap.values()) {
        if (!stat || stat.itemType !== itemType) continue;
        let views = Number(stat.totalViews || 0);
        let unique = Number(stat.uniqueViewers || 0);
        let loggedIn = Number(stat.loggedInViews || 0);
        let paidViews = Number(stat.paidViews || 0);
        let freeViews = Number(stat.freeViews || 0);

        if (allowedDateSet) {
            const dailyDocs = dailyByStatId.get(stat.statId || stat.id) || [];
            views = 0;
            unique = 0;
            loggedIn = 0;
            paidViews = 0;
            freeViews = 0;
            for (const d of dailyDocs) {
                const key = String(d.date || d.id || "");
                if (allowedDateSet.has(key)) {
                    views += Number(d.views || 0);
                    unique += Number(d.uniqueViewers || 0);
                    loggedIn += Number(d.loggedInViews || 0);
                    paidViews += Number(d.paidViews || 0);
                    freeViews += Number(d.freeViews || 0);
                }
            }
        }

        if (views <= 0) continue;
        const itemDoc = articlesById.get(stat.itemId) || null;
        ranked.push({
            statId: stat.statId || stat.id,
            itemType: stat.itemType,
            itemId: stat.itemId,
            bookId: stat.bookId || itemDoc?.bookId || itemDoc?.parentBookId || "",
            title: itemDoc?.title || stat.title || "Untitled",
            slug: itemDoc?.slug || stat.slug || stat.itemId,
            views,
            unique,
            loggedIn,
            paidViews,
            freeViews,
            lastViewedMs: parseAnalyticsTimestampMs(stat.lastViewedAt) || 0
        });
    }

    ranked.sort((a, b) => {
        if (b.views !== a.views) return b.views - a.views;
        return b.unique - a.unique;
    });

    return ranked.slice(0, limitCount);
}

export function computeBookStatsSummary(bookDoc, chapters = [], statsById = new Map()) {
    let totalViews = 0;
    let uniqueViewers = 0;
    let loggedInViews = 0;
    let paidViews = 0;
    let freeViews = 0;
    const chapterStats = [];

    const ordered = Array.isArray(chapters) ? chapters : [];
    for (let i = 0; i < ordered.length; i += 1) {
        const ch = ordered[i];
        if (!ch || !ch.id) continue;
        const stat = statsById.get(`chapter_${ch.id}`) || statsById.get(`article_${ch.id}`) || null;
        const t = Number(stat?.totalViews || 0);
        const u = Number(stat?.uniqueViewers || 0);
        const l = Number(stat?.loggedInViews || 0);
        const p = Number(stat?.paidViews || 0);
        const f = Number(stat?.freeViews || 0);
        totalViews += t;
        uniqueViewers += u;
        loggedInViews += l;
        paidViews += p;
        freeViews += f;
        chapterStats.push({
            order: i + 1,
            chapterId: ch.id,
            title: ch.title || `Chapter ${i + 1}`,
            totalViews: t,
            uniqueViewers: u,
            loggedInViews: l,
            paidViews: p,
            freeViews: f
        });
    }

    return {
        bookId: bookDoc?.id || "",
        totalViews,
        uniqueViewers,
        loggedInViews,
        paidViews,
        freeViews,
        chapters: chapterStats
    };
}

/**
 * Dependency-injected login session recorder for both runtime & Node unit tests.
 */
export function createLoginSessionRecorder({
    db,
    doc,
    getDoc,
    setDoc,
    updateDoc,
    serverTimestamp,
    increment,
    adminEmails = ANALYTICS_ADMIN_EMAILS,
    hasRecordedSession = () => false,
    markRecordedSession = () => {},
    getDeviceLabel = getCoarseDeviceLabel
} = {}) {
    const inFlight = new Map();

    return async function recordSession(user, options = {}) {
        if (!user || !user.uid) return null;
        if (isAdminAnalyticsExcluded(user, adminEmails)) {
            return { skipped: true, reason: "admin_excluded" };
        }

        const uid = String(user.uid).trim();
        if (!uid) return null;

        if (!options.force && hasRecordedSession(uid)) {
            return { skipped: true, reason: "already_recorded_this_session" };
        }

        if (inFlight.has(uid)) {
            return inFlight.get(uid);
        }

        markRecordedSession(uid, true);

        const task = (async () => {
            try {
                const userRef = doc(db, "users", uid);
                let existingDoc = options.existingProfile || null;
                if (!existingDoc) {
                    try {
                        const snap = await getDoc(userRef);
                        existingDoc = snap && snap.exists() ? snap.data() : null;
                    } catch (_) {
                        existingDoc = null;
                    }
                }

                const providerId = String(user.providerId || existingDoc?.providerId || "google.com");
                const provider = normalizeLoginProvider(providerId);
                const displayName = String(
                    user.displayName || user.name || existingDoc?.displayName || existingDoc?.name || "Google User"
                ).trim().slice(0, 150);
                const email = String(user.email || existingDoc?.email || "").trim().slice(0, 200);
                const rawPhoto = typeof user.photoURL === "string"
                    ? user.photoURL
                    : (typeof user.avatar === "string" ? user.avatar : "");
                const lastDevice = getDeviceLabel();

                if (!existingDoc) {
                    const createPayload = {
                        uid,
                        displayName,
                        email,
                        provider,
                        providerId,
                        role: "reader",
                        createdAt: serverTimestamp(),
                        lastLoginAt: serverTimestamp(),
                        lastLogin: serverTimestamp(),
                        lastActive: serverTimestamp(),
                        loginCount: 1,
                        lastDevice
                    };
                    if (rawPhoto && rawPhoto.length <= 200000) {
                        createPayload.photoURL = rawPhoto;
                    }
                    if (typeof user.bio === "string") {
                        createPayload.bio = user.bio;
                    }
                    await setDoc(userRef, createPayload, { merge: true });
                    return { recorded: true, isNewUser: true, uid, payload: createPayload };
                }

                const updatePayload = {
                    uid,
                    displayName,
                    email,
                    provider,
                    providerId,
                    lastLoginAt: serverTimestamp(),
                    lastLogin: serverTimestamp(),
                    lastActive: serverTimestamp(),
                    loginCount: increment(1),
                    lastDevice
                };
                if (rawPhoto && rawPhoto.length <= 200000) {
                    updatePayload.photoURL = rawPhoto;
                }
                if (typeof user.bio === "string") {
                    updatePayload.bio = user.bio;
                }
                if (!existingDoc.createdAt) {
                    updatePayload.createdAt = serverTimestamp();
                }
                if (!existingDoc.role) {
                    updatePayload.role = "reader";
                }

                await updateDoc(userRef, updatePayload);
                return { recorded: true, isNewUser: false, uid, payload: updatePayload };
            } catch (err) {
                markRecordedSession(uid, false);
                throw err;
            } finally {
                inFlight.delete(uid);
            }
        })();

        inFlight.set(uid, task);
        return task;
    };
}
