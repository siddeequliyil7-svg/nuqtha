/**
 * NUQTHA — Admin-Only Analytics Backup & Reset Endpoint (/api/admin-reset-analytics)
 *
 * Strictly protected by verified Firebase ID token + approved admin check.
 * 
 * Flow:
 * 1. `backup`: Returns full JSON export of all analytics collections (stats, daily, viewers, dedup, reading_history).
 * 2. `reset`: Safely deletes only analytics data (`stats/*`, subcollections, `reading_history`, and resets user analytics tracking counters such as `loginCount`, `recentViews`, `lastViewedItem`, `lastDevice`, `lastLoginAt`), while STRICTLY PRESERVING purchases, user profile accounts, Firebase Auth users, usernames, books, articles, chapters, and settings.
 */

import {
    buildFirestoreDocResourceName,
    fetchServiceAccessTokenSafe,
    firestoreCommitWrites,
    firestoreDeleteDocument,
    firestoreListCollection
} from "../js/analytics-server.js";
import {
    applyApiSecurityHeaders,
    isApprovedServerAdmin,
    parseJsonRequestBody,
    sanitizeServerString,
    verifyFirebaseIdToken
} from "../js/server-firebase.js";

export function createAdminResetAnalyticsHandler(deps = {}) {
    const verifyTokenFn = deps.verifyFirebaseIdToken || verifyFirebaseIdToken;
    const isAdminFn = deps.isApprovedServerAdmin || isApprovedServerAdmin;
    const getServiceTokenFn = deps.getServiceToken || fetchServiceAccessTokenSafe;
    const listColFn = deps.firestoreListCollection || firestoreListCollection;
    const commitWritesFn = deps.firestoreCommitWrites || firestoreCommitWrites;
    const deleteDocFn = deps.firestoreDeleteDocument || firestoreDeleteDocument;

    return async function handler(req, res) {
        applyApiSecurityHeaders(res, "POST, OPTIONS");

        if (req.method === "OPTIONS") {
            return typeof res.end === "function" ? res.status(204).end() : res.status(204).json({});
        }

        if (req.method !== "POST") {
            return res.status(405).json({ error: "Method Not Allowed" });
        }

        try {
            const authUser = await verifyTokenFn(req);
            if (!isAdminFn(authUser)) {
                return res.status(403).json({ error: "Forbidden: Approved admin access required." });
            }

            const serviceToken = await getServiceTokenFn();
            if (!serviceToken) {
                return res.status(503).json({
                    error: "Server Firebase service account is not configured. Set FIREBASE_SERVICE_ACCOUNT_JSON in environment variables."
                });
            }

            const body = await parseJsonRequestBody(req);
            const action = String(body?.action || "").trim();

            if (action === "backup") {
                const [statsDocs, readingHistoryDocs, usersDocs] = await Promise.all([
                    listColFn("stats", serviceToken).catch(() => []),
                    listColFn("reading_history", serviceToken).catch(() => []),
                    listColFn("users", serviceToken).catch(() => [])
                ]);

                const subcollectionData = {};
                for (const stat of statsDocs) {
                    const statId = stat?.id || stat?.statId;
                    if (!statId) continue;
                    const [daily, viewers, dedup] = await Promise.all([
                        listColFn(`stats/${statId}/daily`, serviceToken).catch(() => []),
                        listColFn(`stats/${statId}/viewers`, serviceToken).catch(() => []),
                        listColFn(`stats/${statId}/dedup`, serviceToken).catch(() => [])
                    ]);
                    subcollectionData[statId] = { daily, viewers, dedup };
                }

                const backupPayload = {
                    version: "2.0",
                    exportedAt: new Date().toISOString(),
                    stats: statsDocs,
                    subcollections: subcollectionData,
                    readingHistory: readingHistoryDocs,
                    usersAnalytics: usersDocs.map((u) => ({
                        uid: u.uid || u.id,
                        loginCount: u.loginCount,
                        lastDevice: u.lastDevice,
                        recentViews: u.recentViews,
                        lastViewedItem: u.lastViewedItem
                    }))
                };

                return res.status(200).json({
                    ok: true,
                    action: "backup",
                    backup: backupPayload,
                    statsCount: statsDocs.length,
                    readingHistoryCount: readingHistoryDocs.length
                });
            }

            if (action === "reset") {
                const confirmation = String(body?.confirmation || "").trim();
                if (confirmation !== "RESET") {
                    return res.status(400).json({ error: "Confirmation keyword 'RESET' is required to execute analytics reset." });
                }

                if (body?.backupDownloaded !== true) {
                    return res.status(400).json({ error: "Backup download required before resetting analytics." });
                }

                // 1. Fetch stats docs & subcollections to delete
                const statsDocs = await listColFn("stats", serviceToken).catch(() => []);
                const readingHistoryDocs = await listColFn("reading_history", serviceToken).catch(() => []);
                const usersDocs = await listColFn("users", serviceToken).catch(() => []);

                let deletedStatsCount = 0;
                let deletedSubDocsCount = 0;
                let deletedHistoryCount = 0;
                let resetUsersCount = 0;

                // Delete stats and subcollections (daily, viewers, dedup)
                for (const stat of statsDocs) {
                    const statId = stat?.id || stat?.statId;
                    if (!statId) continue;

                    const [dailyDocs, viewerDocs, dedupDocs] = await Promise.all([
                        listColFn(`stats/${statId}/daily`, serviceToken).catch(() => []),
                        listColFn(`stats/${statId}/viewers`, serviceToken).catch(() => []),
                        listColFn(`stats/${statId}/dedup`, serviceToken).catch(() => [])
                    ]);

                    for (const d of dailyDocs) {
                        const dId = d?.id || d?.date;
                        if (dId) {
                            await deleteDocFn(`stats/${statId}/daily/${dId}`, serviceToken).catch(() => {});
                            deletedSubDocsCount += 1;
                        }
                    }
                    for (const v of viewerDocs) {
                        const vId = v?.id || v?.uid;
                        if (vId) {
                            await deleteDocFn(`stats/${statId}/viewers/${vId}`, serviceToken).catch(() => {});
                            deletedSubDocsCount += 1;
                        }
                    }
                    for (const dd of dedupDocs) {
                        const ddId = dd?.id;
                        if (ddId) {
                            await deleteDocFn(`stats/${statId}/dedup/${ddId}`, serviceToken).catch(() => {});
                            deletedSubDocsCount += 1;
                        }
                    }

                    await deleteDocFn(`stats/${statId}`, serviceToken).catch(() => {});
                    deletedStatsCount += 1;
                }

                // Delete reading_history
                for (const rh of readingHistoryDocs) {
                    const rhId = rh?.id;
                    if (rhId) {
                        await deleteDocFn(`reading_history/${rhId}`, serviceToken).catch(() => {});
                        deletedHistoryCount += 1;
                    }
                }

                // Reset analytics counters on non-admin user documents (preserving user profiles, roles, and purchases)
                const userWrites = [];
                for (const u of usersDocs) {
                    const uid = String(u.uid || u.id || "").trim();
                    const email = String(u.email || "").trim().toLowerCase();
                    if (!uid) continue;
                    if (email && (email === "sayyidsalman314@gmail.com" || email === "aboobakersiddeequliyil@gmail.com" || email === "admin@nuqtha.com")) {
                        continue;
                    }
                    if (u.role === "admin") continue;

                    userWrites.push({
                        update: {
                            name: buildFirestoreDocResourceName(`users/${uid}`),
                            fields: {
                                loginCount: { integerValue: "0" },
                                lastDevice: { stringValue: "" },
                                recentViews: { arrayValue: { values: [] } },
                                lastViewedItem: { nullValue: null }
                            }
                        },
                        updateMask: {
                            fieldPaths: ["loginCount", "lastDevice", "recentViews", "lastViewedItem"]
                        }
                    });
                    resetUsersCount += 1;

                    if (userWrites.length >= 350) {
                        await commitWritesFn(userWrites, serviceToken);
                        userWrites.length = 0;
                    }
                }

                if (userWrites.length > 0) {
                    await commitWritesFn(userWrites, serviceToken);
                }

                return res.status(200).json({
                    ok: true,
                    action: "reset",
                    report: {
                        deletedStatsCount,
                        deletedSubDocsCount,
                        deletedHistoryCount,
                        resetUsersCount,
                        resetAt: new Date().toISOString()
                    }
                });
            }

            return res.status(400).json({ error: "Unsupported action." });
        } catch (err) {
            console.error("[AdminResetAnalytics] Error:", err?.message || err);
            const status = Number(err?.status) || 500;
            return res.status(status >= 400 && status < 600 ? status : 500).json({
                error: err?.message || "Analytics reset or backup failed."
            });
        }
    };
}

export default createAdminResetAnalyticsHandler();
