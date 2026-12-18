/**
 * NUQTHA — Comprehensive Tests for Admin Users & View Analytics (feat/admin-analytics)
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

import { createTrackViewHandler } from "../api/track-view.js";
import { createAdminAnalyticsHandler } from "../api/admin-analytics.js";
import { isBotOrPrefetchRequest, parseCoarseDeviceLabel, mergeRecentViewsList } from "../js/analytics-server.js";
import {
    isAdminAnalyticsExcluded,
    getCoarseDeviceLabel,
    normalizeLoginProvider,
    isAdminAnalyticsRecord,
    computeUsersSummaryMetrics,
    filterSortPaginateUsers,
    buildUsersCsv,
    rankTopStatsItems,
    computeBookStatsSummary,
    createLoginSessionRecorder
} from "../js/analytics-core.js";

function createMockRes() {
    return {
        statusCode: 200,
        headers: {},
        body: null,
        ended: false,
        setHeader(name, value) {
            this.headers[String(name).toLowerCase()] = value;
            return this;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
        end(payload) {
            this.ended = true;
            if (payload !== undefined) this.body = payload;
            return this;
        }
    };
}

function decodeDocFromWrites(store, writes) {
    for (const w of writes) {
        if (w.delete) {
            const p = w.delete.split("/documents/")[1];
            store.delete(p);
            continue;
        }
        if (w.update?.name) {
            const p = w.update.name.split("/documents/")[1];
            const prev = store.get(p) || { data: {}, updateTime: new Date().toISOString() };
            const nextData = { ...prev.data };
            const fields = w.update.fields || {};
            for (const [k, fv] of Object.entries(fields)) {
                if ("stringValue" in fv) nextData[k] = fv.stringValue;
                else if ("integerValue" in fv) nextData[k] = Number(fv.integerValue);
                else if ("doubleValue" in fv) nextData[k] = Number(fv.doubleValue);
                else if ("booleanValue" in fv) nextData[k] = Boolean(fv.booleanValue);
                else if ("timestampValue" in fv) nextData[k] = fv.timestampValue;
                else if ("nullValue" in fv) nextData[k] = null;
                else if ("arrayValue" in fv) {
                    nextData[k] = (fv.arrayValue.values || []).map((v) => {
                        if (v.mapValue?.fields) {
                            const m = {};
                            for (const [mk, mv] of Object.entries(v.mapValue.fields)) {
                                if ("stringValue" in mv) m[mk] = mv.stringValue;
                                else if ("integerValue" in mv) m[mk] = Number(mv.integerValue);
                                else if ("booleanValue" in mv) m[mk] = Boolean(mv.booleanValue);
                            }
                            return m;
                        }
                        return v.stringValue ?? null;
                    });
                } else if ("mapValue" in fv) {
                    const m = {};
                    for (const [mk, mv] of Object.entries(fv.mapValue.fields || {})) {
                        if ("stringValue" in mv) m[mk] = mv.stringValue;
                        else if ("integerValue" in mv) m[mk] = Number(mv.integerValue);
                        else if ("booleanValue" in mv) m[mk] = Boolean(mv.booleanValue);
                    }
                    nextData[k] = m;
                }
            }
            for (const tf of w.updateTransforms || []) {
                if (tf.increment) {
                    const inc = Number(tf.increment.integerValue || 0);
                    nextData[tf.fieldPath] = Number(nextData[tf.fieldPath] || 0) + inc;
                } else if (tf.setToServerValue === "REQUEST_TIME") {
                    nextData[tf.fieldPath] = new Date().toISOString();
                }
            }
            store.set(p, { exists: true, data: nextData, updateTime: new Date().toISOString() });
        }
    }
}

async function runTests() {
    console.log("==================================================");
    console.log("RUNNING ADMIN USERS & VIEW ANALYTICS TESTS");
    console.log("==================================================");

    // 1. Login recording: normal login creates & updates users/{uid}; approved admin skipped completely
    {
        assert.equal(isAdminAnalyticsExcluded({ email: "sayyidsalman314@gmail.com", emailVerified: true }), true);
        assert.equal(isAdminAnalyticsExcluded({ email: "aboobakersiddeequliyil@gmail.com", emailVerified: true }), true);
        assert.equal(isAdminAnalyticsExcluded({ email: "reader@example.com", emailVerified: true }), false);

        const userStore = new Map();
        const sessionMarkers = new Set();
        const recorder = createLoginSessionRecorder({
            db: {},
            doc: (_db, col, id) => `${col}/${id}`,
            getDoc: async (ref) => ({
                exists: () => userStore.has(ref),
                data: () => userStore.get(ref)
            }),
            setDoc: async (ref, payload) => {
                userStore.set(ref, { ...payload, createdAt: "SERVER_TIME", lastLoginAt: "SERVER_TIME" });
            },
            updateDoc: async (ref, payload) => {
                const prev = userStore.get(ref) || {};
                const nextCount = payload.loginCount?.__inc ? Number(prev.loginCount || 0) + payload.loginCount.__inc : prev.loginCount;
                userStore.set(ref, { ...prev, ...payload, loginCount: nextCount, lastLoginAt: "SERVER_TIME" });
            },
            serverTimestamp: () => "SERVER_TIME",
            increment: (n) => ({ __inc: n }),
            hasRecordedSession: (uid) => sessionMarkers.has(uid),
            markRecordedSession: (uid, active) => (active ? sessionMarkers.add(uid) : sessionMarkers.delete(uid)),
            getDeviceLabel: () => getCoarseDeviceLabel("Mozilla/5.0 (Linux; Android 14) Chrome/126.0.0.0 Mobile Safari/537.36")
        });

        // 1a. Admin login skipped with 0 writes
        const adminRes = await recorder({
            uid: "admin_uid_1",
            email: "sayyidsalman314@gmail.com",
            emailVerified: true,
            providerId: "password"
        });
        assert.deepEqual(adminRes, { skipped: true, reason: "admin_excluded" });
        assert.equal(userStore.has("users/admin_uid_1"), false);

        // 1b. Normal reader first login creates doc with createdAt, loginCount: 1, role: reader, coarse device
        const firstRes = await recorder({
            uid: "reader_uid_1",
            displayName: "Fathima",
            email: "fathima@example.com",
            providerId: "google.com"
        });
        assert.equal(firstRes.recorded, true);
        assert.equal(firstRes.isNewUser, true);
        assert.equal(userStore.get("users/reader_uid_1").loginCount, 1);
        assert.equal(userStore.get("users/reader_uid_1").role, "reader");
        assert.equal(userStore.get("users/reader_uid_1").lastDevice, "Chrome • Android");

        // 1c. Same session does not double-increment
        const dupRes = await recorder({ uid: "reader_uid_1", email: "fathima@example.com" });
        assert.deepEqual(dupRes, { skipped: true, reason: "already_recorded_this_session" });
        assert.equal(userStore.get("users/reader_uid_1").loginCount, 1);

        // 1d. New session increments loginCount by +1 cleanly
        sessionMarkers.clear();
        const secondRes = await recorder({ uid: "reader_uid_1", email: "fathima@example.com", providerId: "google.com" });
        assert.equal(secondRes.recorded, true);
        assert.equal(secondRes.isNewUser, false);
        assert.equal(userStore.get("users/reader_uid_1").loginCount, 2);

        const uaLabel = getCoarseDeviceLabel("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36");
        assert.equal(uaLabel, "Chrome • Android");
        assert.equal(parseCoarseDeviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1"), "Safari • iOS");
        assert.equal(normalizeLoginProvider("google.com"), "google");
        assert.equal(normalizeLoginProvider("password"), "email");
        console.log("  [OK] Normal login creates/increments users/{uid}, admin login excluded, and coarse browser+OS device formatting verified.");
    }

    // 2. /api/track-view: 30-min deduplication, admin exclusion, bot/prefetch rejection, draft rejection, paid chapter attribution
    {
        const docs = new Map([
            ["articles/art_pub", { exists: true, data: { id: "art_pub", title: "Published Story", slug: "published-story", status: "published" }, updateTime: "2026-01-01T00:00:00.000Z" }],
            ["articles/art_draft", { exists: true, data: { id: "art_draft", title: "Draft Story", status: "draft" }, updateTime: "2026-01-01T00:00:00.000Z" }],
            ["articles/ch_1", { exists: true, data: { id: "ch_1", title: "Chapter One", bookId: "book_paid_1", type: "chapter", status: "published" }, updateTime: "2026-01-01T00:00:00.000Z" }],
            ["purchases/uid_reader_1__book_paid_1", { exists: true, data: { userId: "uid_reader_1", bookId: "book_paid_1", status: "completed", verified: true } }]
        ]);

        let currentNowMs = Date.UTC(2026, 5, 10, 10, 0, 0);
        const committedBatches = [];

        const handler = createTrackViewHandler({
            now: () => currentNowMs,
            getServiceToken: async () => "mock_svc_token",
            verifyFirebaseIdToken: async (req) => {
                const auth = req.headers.authorization || "";
                if (auth.includes("ADMIN_TOKEN")) {
                    return { uid: "uid_admin", email: "sayyidsalman314@gmail.com", emailVerified: true, name: "Salman" };
                }
                if (auth.includes("READER_TOKEN")) {
                    return { uid: "uid_reader_1", email: "reader1@example.com", emailVerified: true, name: "Amina" };
                }
                throw Object.assign(new Error("Invalid token"), { status: 401 });
            },
            firestoreGetDocument: async (docPath) => docs.get(docPath) || { exists: false, data: null },
            firestoreCommitWrites: async (writes) => {
                committedBatches.push(writes);
                decodeDocFromWrites(docs, writes);
                return { writeResults: [] };
            },
            checkRateLimit: () => ({ allowed: true, remaining: 100 })
        });

        // 2a. Anonymous visitor opens published article -> counts (1)
        const r1 = createMockRes();
        await handler({
            method: "POST",
            headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36" },
            body: { itemType: "article", itemId: "art_pub", deviceId: "dev_abc123456" }
        }, r1);
        assert.equal(r1.statusCode, 200);
        assert.equal(r1.body.counted, true);
        assert.equal(r1.body.unique, true);
        assert.equal(r1.body.loggedIn, false);
        assert.equal(docs.get("stats/article_art_pub").data.totalViews, 1);
        assert.equal(docs.get("stats/article_art_pub").data.uniqueViewers, 1);
        assert.equal(docs.get("stats/article_art_pub/daily/2026-06-10").data.views, 1);

        // 2b. Same anonymous visitor opens again 10 mins later -> deduplicated!
        currentNowMs += 10 * 60 * 1000;
        const r2 = createMockRes();
        await handler({
            method: "POST",
            headers: { "user-agent": "Mozilla/5.0 Chrome/126.0.0.0" },
            body: { itemType: "article", itemId: "art_pub", deviceId: "dev_abc123456" }
        }, r2);
        assert.equal(r2.statusCode, 200);
        assert.equal(r2.body.counted, false);
        assert.equal(r2.body.reason, "deduplicated");
        assert.equal(docs.get("stats/article_art_pub").data.totalViews, 1);

        // 2c. Same visitor opens again after 31 mins -> counts as repeat view (total=2, unique stays 1)
        currentNowMs += 21 * 60 * 1000;
        const r3 = createMockRes();
        await handler({
            method: "POST",
            headers: { "user-agent": "Mozilla/5.0 Chrome/126.0.0.0" },
            body: { itemType: "article", itemId: "art_pub", deviceId: "dev_abc123456" }
        }, r3);
        assert.equal(r3.statusCode, 200);
        assert.equal(r3.body.counted, true);
        assert.equal(r3.body.unique, false);
        assert.equal(docs.get("stats/article_art_pub").data.totalViews, 2);
        assert.equal(docs.get("stats/article_art_pub").data.uniqueViewers, 1);

        // 2d. Approved admin view -> never counted!
        const rAdmin = createMockRes();
        await handler({
            method: "POST",
            headers: {
                authorization: "Bearer ADMIN_TOKEN",
                "user-agent": "Mozilla/5.0 Chrome/126.0.0.0"
            },
            body: { itemType: "article", itemId: "art_pub", deviceId: "dev_admin999" }
        }, rAdmin);
        assert.equal(rAdmin.statusCode, 200);
        assert.equal(rAdmin.body.counted, false);
        assert.equal(rAdmin.body.reason, "admin_excluded");
        assert.equal(docs.get("stats/article_art_pub").data.totalViews, 2);

        // 2e. Bot & Prefetch requests -> rejected without writes
        const botReq1 = { method: "POST", headers: { "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" }, body: { itemType: "article", itemId: "art_pub", deviceId: "dev_bot_1" } };
        assert.equal(isBotOrPrefetchRequest(botReq1).skip, true);
        const rBot = createMockRes();
        await handler(botReq1, rBot);
        assert.equal(rBot.statusCode, 202);
        assert.equal(rBot.body.counted, false);
        assert.equal(rBot.body.reason, "bot_or_crawler");

        const prefetchReq = { method: "POST", headers: { "user-agent": "Mozilla/5.0 Chrome/126.0", "sec-purpose": "prefetch" }, body: { itemType: "article", itemId: "art_pub", deviceId: "dev_pref_1" } };
        const rPrefetch = createMockRes();
        await handler(prefetchReq, rPrefetch);
        assert.equal(rPrefetch.statusCode, 202);
        assert.equal(rPrefetch.body.reason, "prefetch_or_prerender");

        // 2f. Draft / unpublished item -> not counted
        const rDraft = createMockRes();
        await handler({
            method: "POST",
            headers: { "user-agent": "Mozilla/5.0 Chrome/126.0" },
            body: { itemType: "article", itemId: "art_draft", deviceId: "dev_user_x" }
        }, rDraft);
        assert.equal(rDraft.statusCode, 200);
        assert.equal(rDraft.body.counted, false);
        assert.equal(rDraft.body.reason, "unpublished");
        assert.equal(docs.has("stats/article_art_draft"), false);

        // 2g. Signed-in reader opens paid chapter -> increments paidViews, writes viewer log & users/{uid}.recentViews
        const rChapter = createMockRes();
        await handler({
            method: "POST",
            headers: {
                authorization: "Bearer READER_TOKEN",
                "user-agent": "Mozilla/5.0 Chrome/126.0"
            },
            body: { itemType: "chapter", itemId: "ch_1", bookId: "book_paid_1", deviceId: "dev_reader_1" }
        }, rChapter);
        assert.equal(rChapter.statusCode, 200);
        assert.equal(rChapter.body.counted, true);
        assert.equal(rChapter.body.paid, true);
        assert.equal(rChapter.body.loggedIn, true);
        assert.equal(docs.get("stats/chapter_ch_1").data.totalViews, 1);
        assert.equal(docs.get("stats/chapter_ch_1").data.paidViews, 1);
        assert.equal(docs.get("stats/chapter_ch_1").data.loggedInViews, 1);
        assert.equal(docs.get("stats/chapter_ch_1/viewers/uid_reader_1").data.paid, true);
        assert.equal(docs.get("users/uid_reader_1").data.lastViewedItem.itemId, "ch_1");
        assert.equal(docs.get("users/uid_reader_1").data.recentViews.length, 1);

        // Verify recentViews caps cleanly at 20
        let list = [];
        for (let i = 1; i <= 25; i++) {
            list = mergeRecentViewsList(list, { itemId: `ch_${i}`, itemType: "chapter", title: `Ch ${i}`, viewedAtMs: 1000 + i }, 20);
        }
        assert.equal(list.length, 20);
        assert.equal(list[0].itemId, "ch_25");

        // Ensure no committed write payload ever stores an ip address field
        const serializedAllWrites = JSON.stringify(committedBatches);
        assert.ok(!serializedAllWrites.includes("ipAddress") && !serializedAllWrites.includes("clientIp"), "Must never store IP addresses");

        console.log("  [OK] /api/track-view passed dedup, admin exclusion, bot/prefetch skip, draft skip, paid chapter & viewer log tests.");
    }

    // 3. /api/admin-analytics: auth barrier, backfill_users (admin-excluded), delete_user_analytics (preserves purchases)
    {
        const docs = new Map([
            ["stats/article_art_pub", { exists: true, id: "article_art_pub", data: { statId: "article_art_pub" } }],
            ["stats/article_art_pub/viewers/u_legacy_1", { exists: true, data: { uid: "u_legacy_1", count: 3 } }],
            ["users/u_legacy_1", { exists: true, id: "u_legacy_1", data: { uid: "u_legacy_1", email: "legacy@example.com", loginCount: 4, lastDevice: "Chrome • Windows", recentViews: [{ itemId: "art_pub" }] } }],
            ["purchases/u_legacy_1__book_paid_1", { exists: true, id: "u_legacy_1__book_paid_1", data: { userId: "u_legacy_1", bookId: "book_paid_1", status: "completed", verified: true } }]
        ]);

        const adminHandler = createAdminAnalyticsHandler({
            getServiceToken: async () => "mock_svc_token",
            verifyFirebaseIdToken: async (req) => {
                if ((req.headers.authorization || "").includes("ADMIN")) {
                    return { uid: "admin1", email: "aboobakersiddeequliyil@gmail.com", emailVerified: true };
                }
                return { uid: "u_reader", email: "normal@example.com", emailVerified: true };
            },
            listFirebaseAuthUsers: async () => [
                { localId: "u_auth_new", email: "newauth@example.com", emailVerified: true, displayName: "New Auth Reader", createdAt: "1770000000000", lastLoginAt: "1775000000000", providerUserInfo: [{ providerId: "google.com" }] },
                { localId: "u_admin_auth", email: "sayyidsalman314@gmail.com", emailVerified: true, displayName: "Admin Salman" }
            ],
            firestoreListCollection: async (colPath) => {
                if (colPath === "users") return [{ id: "u_legacy_1", ...docs.get("users/u_legacy_1").data }];
                if (colPath === "purchases") return [{ id: "u_legacy_1__book_paid_1", ...docs.get("purchases/u_legacy_1__book_paid_1").data }];
                if (colPath === "reading_history") return [];
                if (colPath === "stats") return [{ id: "article_art_pub", statId: "article_art_pub" }];
                return [];
            },
            firestoreGetDocument: async (p) => docs.get(p) || { exists: false, data: null },
            firestoreCommitWrites: async (writes) => decodeDocFromWrites(docs, writes),
            firestoreDeleteDocument: async (p) => {
                const existed = docs.has(p);
                docs.delete(p);
                return { deleted: existed };
            }
        });

        // Non-admin rejected with 403
        const r403 = createMockRes();
        await adminHandler({ method: "POST", headers: { authorization: "Bearer READER" }, body: { action: "backfill_users" } }, r403);
        assert.equal(r403.statusCode, 403);

        // Admin backfill_users imports real non-admin Auth user & skips admin
        const rBackfill = createMockRes();
        await adminHandler({ method: "POST", headers: { authorization: "Bearer ADMIN" }, body: { action: "backfill_users" } }, rBackfill);
        assert.equal(rBackfill.statusCode, 200);
        assert.equal(rBackfill.body.ok, true);
        assert.equal(rBackfill.body.created, 1);
        assert.equal(docs.has("users/u_auth_new"), true);
        assert.equal(docs.get("users/u_auth_new").data.role, "reader");
        assert.equal(docs.has("users/u_admin_auth"), false, "Admin must never be backfilled into users collection");

        // Admin delete_user_analytics removes viewer log & analytics fields while preserving purchase unlock
        const rDelete = createMockRes();
        await adminHandler({ method: "POST", headers: { authorization: "Bearer ADMIN" }, body: { action: "delete_user_analytics", targetUid: "u_legacy_1" } }, rDelete);
        assert.equal(rDelete.statusCode, 200);
        assert.equal(rDelete.body.deletedViewerEntries, 1);
        assert.equal(docs.has("stats/article_art_pub/viewers/u_legacy_1"), false);
        assert.equal(docs.get("users/u_legacy_1").data.loginCount, 0);
        assert.equal(docs.get("users/u_legacy_1").data.recentViews.length, 0);
        assert.equal(docs.get("purchases/u_legacy_1__book_paid_1").data.status, "completed", "Paid purchases must remain untouched on analytics deletion");

        console.log("  [OK] /api/admin-analytics enforces admin auth, backfills without admins, and deletes analytics preserving purchases.");
    }

    // 4. js/analytics-core.js pure aggregation, pagination, CSV, Top 10 & Book summary
    {
        const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);
        const users = [
            { uid: "u1", displayName: "Amina", email: "amina@example.com", provider: "google", role: "reader", createdAt: new Date(nowMs - 1000 * 60 * 30).toISOString(), lastLoginAt: new Date(nowMs - 1000 * 60 * 5).toISOString(), loginCount: 5 },
            { uid: "u2", displayName: "Zaid", email: "zaid@example.com", provider: "email", role: "reader", createdAt: new Date(nowMs - 3 * 86400000).toISOString(), lastLoginAt: new Date(nowMs - 2 * 86400000).toISOString(), loginCount: 12 },
            { uid: "u3", displayName: "Salma", email: "salma@example.com", provider: "google", role: "reader", createdAt: new Date(nowMs - 15 * 86400000).toISOString(), lastLoginAt: new Date(nowMs - 14 * 86400000).toISOString(), loginCount: 1 },
            { uid: "admin1", displayName: "Salman", email: "sayyidsalman314@gmail.com", role: "admin", createdAt: new Date(nowMs).toISOString(), lastLoginAt: new Date(nowMs).toISOString(), loginCount: 99 }
        ];
        const purchasesByUid = new Map([["u2", [{ bookId: "bk1", amount: 200 }]]]);

        assert.equal(isAdminAnalyticsRecord(users[3]), true);
        assert.equal(isAdminAnalyticsRecord(users[0]), false);

        const summary = computeUsersSummaryMetrics(users, purchasesByUid, nowMs);
        assert.equal(summary.totalUsers, 3);
        assert.equal(summary.newToday, 1);
        assert.equal(summary.newIn7Days, 2);
        assert.equal(summary.activeIn7Days, 2);
        assert.equal(summary.usersWithPurchases, 1);

        const paidOnly = filterSortPaginateUsers(users, purchasesByUid, { filter: "paid", pageSize: 25 });
        assert.equal(paidOnly.totalMatched, 1);
        assert.equal(paidOnly.items[0].uid, "u2");

        const searchAmina = filterSortPaginateUsers(users, purchasesByUid, { search: "amina", sort: "mostActive" });
        assert.equal(searchAmina.items.length, 1);
        assert.equal(searchAmina.items[0].uid, "u1");

        const csv = buildUsersCsv(users, purchasesByUid);
        assert.ok(csv.includes("amina@example.com"));
        assert.ok(!csv.includes("sayyidsalman314@gmail.com"), "CSV export must exclude admins");

        const statsMap = new Map([
            ["article_a1", { statId: "article_a1", itemType: "article", itemId: "a1", title: "Art 1", totalViews: 50, uniqueViewers: 30, loggedInViews: 10 }],
            ["article_a2", { statId: "article_a2", itemType: "article", itemId: "a2", title: "Art 2", totalViews: 80, uniqueViewers: 40, loggedInViews: 20 }],
            ["chapter_c1", { statId: "chapter_c1", itemType: "chapter", itemId: "c1", bookId: "bk1", title: "Ch 1", totalViews: 42, uniqueViewers: 25, loggedInViews: 15, paidViews: 30, freeViews: 12 }],
            ["chapter_c2", { statId: "chapter_c2", itemType: "chapter", itemId: "c2", bookId: "bk1", title: "Ch 2", totalViews: 18, uniqueViewers: 10, loggedInViews: 5, paidViews: 10, freeViews: 8 }]
        ]);
        const dailyMap = new Map([
            ["article_a1", [{ date: "2026-06-09", views: 45, uniqueViewers: 25, loggedInViews: 9 }]],
            ["article_a2", [{ date: "2026-05-01", views: 80, uniqueViewers: 40, loggedInViews: 20 }]]
        ]);
        const topAll = rankTopStatsItems(statsMap, dailyMap, { itemType: "article", timeframe: "all", nowMs });
        assert.equal(topAll[0].itemId, "a2");
        const top7d = rankTopStatsItems(statsMap, dailyMap, { itemType: "article", timeframe: "7d", nowMs });
        assert.equal(top7d.length, 1);
        assert.equal(top7d[0].itemId, "a1");

        const bookSum = computeBookStatsSummary({ id: "bk1" }, [{ id: "c1", title: "Ch 1" }, { id: "c2", title: "Ch 2" }], statsMap);
        assert.equal(bookSum.totalViews, 60);
        assert.equal(bookSum.paidViews, 40);
        assert.equal(bookSum.freeViews, 20);
        console.log("  [OK] Admin analytics summaries, CSV export, Top 10 timeframe ranking, and Book/Chapter rollups verified.");
    }

    // 5. Security Rules & Reader / Home / Privacy Integration Invariants
    {
        const rules = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
        assert.match(rules, /match \/{document=\*\*}\s*\{\s*allow read, write: if false;/);
        assert.match(rules, /match \/users\/\{userId\}[\s\S]*allow list:\s*if isApprovedAdmin\(\);/);
        assert.match(rules, /incoming\(\)\.role == 'reader'/);
        assert.match(rules, /incoming\(\)\.loginCount == existing\(\)\.get\('loginCount', 0\) \+ 1/);
        assert.match(rules, /incoming\(\)\.lastLoginAt == request\.time/);
        assert.match(rules, /match \/stats\/\{statId\}[\s\S]*allow read:\s*if isApprovedAdmin\(\);[\s\S]*allow write:\s*if false;/);

        // Verify Home page untouched (no analytics imports or tracking requests on index.html or app.js)
        const appJs = fs.readFileSync(path.resolve("app.js"), "utf8");
        const indexHtml = fs.readFileSync(path.resolve("index.html"), "utf8");
        assert.ok(!appJs.includes("trackContentView") && !appJs.includes("/api/track-view"), "Home app.js must remain untouched");
        assert.ok(!indexHtml.includes("/api/track-view"), "Home index.html must remain untouched");

        // Verify article.html tracks chapter ONLY after renderArticle lock check (NOT inside renderBookIndex)
        const articleHtml = fs.readFileSync(path.resolve("article.html"), "utf8");
        const bookIdxStart = articleHtml.indexOf("function renderBookIndex(");
        const renderArtStart = articleHtml.indexOf("function renderArticle(");
        assert.ok(bookIdxStart > 0 && renderArtStart > bookIdxStart);
        const bookIndexSegment = articleHtml.slice(bookIdxStart, renderArtStart);
        assert.ok(!bookIndexSegment.includes("trackContentView") && !bookIndexSegment.includes("trackReadingActivity"), "Book chapter list overview must NOT trigger chapter/article view counts");
        const renderArtSegment = articleHtml.slice(renderArtStart);
        assert.ok(renderArtSegment.includes("trackContentView("), "renderArticle must call trackContentView for published articles/unlocked chapters");

        // Verify admin.html + admin.js + contact.html wiring
        const adminHtml = fs.readFileSync(path.resolve("admin.html"), "utf8");
        const adminJs = fs.readFileSync(path.resolve("admin.js"), "utf8");
        const contactHtml = fs.readFileSync(path.resolve("contact.html"), "utf8");
        assert.ok(adminHtml.includes('data-tab="users"') && adminHtml.includes('id="top-articles-list"') && adminHtml.includes('id="top-chapters-list"'));
        assert.ok(adminJs.includes("initAdminUsersAndViewAnalytics") && adminJs.includes("getBookTotalViewsSummary"));
        assert.ok(!contactHtml.includes("Live Sync Test") && contactHtml.includes("Anonymous Reading Statistics"));

        // Verify session lock & payment endpoints untouched
        const authJs = fs.readFileSync(path.resolve("js/auth-system.js"), "utf8");
        assert.ok(authJs.includes("recordUserLoginSession") && authJs.includes("evaluateDeviceSessionMatch") && authJs.includes("validateDeviceSession"));

        console.log("  [OK] Firestore rules, Home isolation, chapter-only tracking guard, contact privacy notice, and session-lock preservation verified.");
    }

    console.log("==================================================");
    console.log("PASS: ALL ADMIN USERS & VIEW ANALYTICS TESTS PASSED!");
    console.log("==================================================");
}

runTests().catch((err) => {
    console.error("TEST FAILED:", err);
    process.exit(1);
});
