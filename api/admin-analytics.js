/**
 * NUQTHA — Admin-Only Analytics Actions Endpoint (/api/admin-analytics)
 *
 * Strictly protected by verified Firebase ID token + approved admin check.
 * Supports:
 * 1. `backfill_users`: Imports real existing users from Firebase Auth, `purchases`, and
 *    `reading_history` into `users/{uid}` (skipping approved admins; never inventing data).
 * 2. `delete_user_analytics`: Removes analytics fields (`lastViewedItem`, `recentViews`,
 *    `loginCount`, `lastDevice`, `createdAt`, `lastLoginAt`, etc.) and `stats/.../viewers/{uid}`
 *    entries for a user upon privacy request, while preserving `purchases/{uid}__*` access!
 */

import {
    buildFirestoreDocResourceName,
    encodeFirestoreFields,
    fetchServiceAccessTokenSafe,
    firestoreCommitWrites,
    firestoreDeleteDocument,
    firestoreGetDocument,
    firestoreListCollection,
    isValidFirestoreId,
    normalizeProviderName
} from "../js/analytics-server.js";
import {
    FIRESTORE_PROJECT_ID,
    applyApiSecurityHeaders,
    isApprovedServerAdmin,
    parseJsonRequestBody,
    sanitizeServerString,
    verifyFirebaseIdToken
} from "../js/server-firebase.js";

async function listFirebaseAuthUsers(serviceToken, maxUsers = 1000, fetchImpl = fetch) {
    if (!serviceToken) return [];
    const results = [];
    let nextPageToken = "";
    do {
        const params = new URLSearchParams({ maxResults: "500" });
        if (nextPageToken) params.set("nextPageToken", nextPageToken);
        const url = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/accounts:batchGet?${params.toString()}`;
        const res = await fetchImpl(url, {
            method: "GET",
            headers: {
                Authorization: `Bearer ${serviceToken}`
            }
        });
        if (!res.ok) {
            const errText = await res.text().catch(() => "");
            console.warn(`[AdminAnalytics] Auth accounts:batchGet returned ${res.status}: ${errText.slice(0, 160)}`);
            break;
        }
        const json = await res.json();
        const users = Array.isArray(json.users) ? json.users : [];
        results.push(...users);
        nextPageToken = json.nextPageToken || "";
    } while (nextPageToken && results.length < maxUsers);
    return results;
}

function toIsoFromAuthMillis(raw) {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return "";
    return new Date(num).toISOString();
}

export function createAdminAnalyticsHandler(deps = {}) {
    const verifyTokenFn = deps.verifyFirebaseIdToken || verifyFirebaseIdToken;
    const isAdminFn = deps.isApprovedServerAdmin || isApprovedServerAdmin;
    const getServiceTokenFn = deps.getServiceToken || fetchServiceAccessTokenSafe;
    const getDocFn = deps.firestoreGetDocument || firestoreGetDocument;
    const listColFn = deps.firestoreListCollection || firestoreListCollection;
    const commitWritesFn = deps.firestoreCommitWrites || firestoreCommitWrites;
    const deleteDocFn = deps.firestoreDeleteDocument || firestoreDeleteDocument;
    const listAuthUsersFn = deps.listFirebaseAuthUsers || listFirebaseAuthUsers;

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
                    error: "Server Firebase service account is not configured. Set FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY) in Vercel Environment Variables."
                });
            }

            const body = await parseJsonRequestBody(req);
            const action = String(body?.action || "").trim();

            if (action === "backfill_users") {
                const [authUsers, existingUsers, purchases, readingHistory] = await Promise.all([
                    listAuthUsersFn(serviceToken).catch(() => []),
                    listColFn("users", serviceToken).catch(() => []),
                    listColFn("purchases", serviceToken).catch(() => []),
                    listColFn("reading_history", serviceToken).catch(() => [])
                ]);

                const existingByUid = new Map(existingUsers.map((u) => [String(u.uid || u.id), u]));
                const candidates = new Map();

                const upsertCandidate = (uid, patch) => {
                    if (!isValidFirestoreId(uid)) return;
                    const email = String(patch.email || "").trim().toLowerCase();
                    if (email && isAdminFn({ email, emailVerified: true })) return;

                    const prev = candidates.get(uid) || { uid };
                    candidates.set(uid, {
                        ...prev,
                        ...Object.fromEntries(
                            Object.entries(patch).filter(([, v]) => v !== undefined && v !== null && v !== "")
                        )
                    });
                };

                // 1. Firebase Auth users
                for (const au of authUsers) {
                    const uid = String(au.localId || "").trim();
                    const email = String(au.email || "").trim().toLowerCase();
                    if (email && isAdminFn({ email, emailVerified: Boolean(au.emailVerified) })) continue;
                    const primaryProvider = Array.isArray(au.providerUserInfo) && au.providerUserInfo[0]
                        ? au.providerUserInfo[0].providerId
                        : (email ? "google.com" : (au.phoneNumber ? "phone" : "firebase"));
                    upsertCandidate(uid, {
                        displayName: sanitizeServerString(au.displayName || (email ? email.split("@")[0] : "") || "Reader", 150),
                        email,
                        photoURL: sanitizeServerString(au.photoUrl || "", 2000),
                        provider: normalizeProviderName(primaryProvider),
                        createdAtIso: toIsoFromAuthMillis(au.createdAt),
                        lastLoginIso: toIsoFromAuthMillis(au.lastLoginAt)
                    });
                }

                // 2. Purchases records
                for (const p of purchases) {
                    const uid = String(p.userId || p.uid || "").trim();
                    const email = String(p.userEmail || "").trim().toLowerCase();
                    if (email && isAdminFn({ email, emailVerified: true })) continue;
                    upsertCandidate(uid, {
                        displayName: sanitizeServerString(p.userName || (email ? email.split("@")[0] : ""), 150),
                        email,
                        createdAtIso: typeof p.createdAt === "string" ? p.createdAt : "",
                        lastLoginIso: typeof p.updatedAt === "string" ? p.updatedAt : (typeof p.createdAt === "string" ? p.createdAt : "")
                    });
                }

                // 3. Legacy reading_history logged-in entries
                for (const h of readingHistory) {
                    if (h.isGuest || !h.uid) continue;
                    const uid = String(h.uid || "").trim();
                    const email = String(h.email || "").trim().toLowerCase();
                    if (email && isAdminFn({ email, emailVerified: true })) continue;
                    upsertCandidate(uid, {
                        displayName: sanitizeServerString(h.displayName || "", 150),
                        email,
                        photoURL: sanitizeServerString(h.photoURL || "", 2000),
                        provider: normalizeProviderName(h.userType || "google"),
                        createdAtIso: typeof h.createdAt === "string" ? h.createdAt : "",
                        lastLoginIso: typeof h.updatedAt === "string" ? h.updatedAt : (typeof h.createdAt === "string" ? h.createdAt : "")
                    });
                }

                // 4. Also enrich existing users missing createdAt / provider / loginCount / role
                for (const eu of existingUsers) {
                    const uid = String(eu.uid || eu.id || "").trim();
                    const email = String(eu.email || "").trim().toLowerCase();
                    if (email && isAdminFn({ email, emailVerified: true })) continue;
                    upsertCandidate(uid, {
                        displayName: sanitizeServerString(eu.displayName || eu.name || "", 150),
                        email,
                        photoURL: sanitizeServerString(eu.photoURL || eu.avatar || "", 2000),
                        provider: normalizeProviderName(eu.provider || eu.providerId || "google")
                    });
                }

                const writes = [];
                let created = 0;
                let updated = 0;

                for (const [uid, info] of candidates.entries()) {
                    const existing = existingByUid.get(uid);
                    if (existing?.email && isAdminFn({ email: existing.email, emailVerified: true })) continue;
                    if (existing?.role === "admin") continue;

                    const fields = {};
                    const mask = [];

                    if (!existing) {
                        if (!info.email && !info.displayName) continue;
                        fields.uid = uid;
                        fields.displayName = info.displayName || "Reader";
                        fields.email = info.email || "";
                        if (info.photoURL) fields.photoURL = info.photoURL;
                        fields.provider = info.provider || "google";
                        fields.role = "reader";
                        fields.loginCount = 1;
                        if (info.createdAtIso) fields.createdAt = { __timestampValue: info.createdAtIso };
                        if (info.lastLoginIso) fields.lastLoginAt = { __timestampValue: info.lastLoginIso };
                        fields.backfilledAt = { __timestampValue: new Date().toISOString() };
                        mask.push(...Object.keys(fields));
                        created += 1;
                    } else {
                        if (!existing.createdAt && (info.createdAtIso || existing.lastLogin || existing.sessionUpdatedAt)) {
                            const fallbackIso = info.createdAtIso ||
                                (typeof existing.lastLogin === "string" ? existing.lastLogin : "") ||
                                (Number(existing.sessionUpdatedAt) ? new Date(Number(existing.sessionUpdatedAt)).toISOString() : "");
                            if (fallbackIso) {
                                fields.createdAt = { __timestampValue: fallbackIso };
                                mask.push("createdAt");
                            }
                        }
                        if (!existing.lastLoginAt && (info.lastLoginIso || existing.lastLogin || existing.lastActive)) {
                            const lastIso = info.lastLoginIso ||
                                (typeof existing.lastLogin === "string" ? existing.lastLogin : "") ||
                                (typeof existing.lastActive === "string" ? existing.lastActive : "");
                            if (lastIso) {
                                fields.lastLoginAt = { __timestampValue: lastIso };
                                mask.push("lastLoginAt");
                            }
                        }
                        if (!existing.provider && (info.provider || existing.providerId)) {
                            fields.provider = info.provider || normalizeProviderName(existing.providerId);
                            mask.push("provider");
                        }
                        if (!existing.role) {
                            fields.role = "reader";
                            mask.push("role");
                        }
                        if (!Number.isFinite(Number(existing.loginCount)) || Number(existing.loginCount) < 1) {
                            fields.loginCount = 1;
                            mask.push("loginCount");
                        }
                        if (!existing.email && info.email) {
                            fields.email = info.email;
                            mask.push("email");
                        }
                        if (!existing.displayName && info.displayName) {
                            fields.displayName = info.displayName;
                            mask.push("displayName");
                        }
                        if (!existing.photoURL && info.photoURL) {
                            fields.photoURL = info.photoURL;
                            mask.push("photoURL");
                        }
                        if (mask.length === 0) continue;
                        updated += 1;
                    }

                    writes.push({
                        update: {
                            name: buildFirestoreDocResourceName(`users/${uid}`),
                            fields: encodeFirestoreFields(fields)
                        },
                        updateMask: { fieldPaths: mask }
                    });
                }

                // Commit in batches of 400 writes (Firestore commit limit is 500)
                for (let i = 0; i < writes.length; i += 400) {
                    await commitWritesFn(writes.slice(i, i + 400), serviceToken);
                }

                return res.status(200).json({
                    ok: true,
                    action: "backfill_users",
                    scannedAuth: authUsers.length,
                    scannedPurchases: purchases.length,
                    scannedHistory: readingHistory.length,
                    created,
                    updated
                });
            }

            if (action === "delete_user_analytics") {
                const targetUid = sanitizeServerString(body?.targetUid || body?.uid, 128);
                if (!isValidFirestoreId(targetUid)) {
                    return res.status(400).json({ error: "Invalid targetUid." });
                }

                const existingUser = await getDocFn(`users/${targetUid}`, serviceToken);
                if (existingUser.exists && existingUser.data?.email && isAdminFn({ email: existingUser.data.email, emailVerified: true })) {
                    return res.status(400).json({ error: "Cannot delete analytics for an approved admin account." });
                }

                // 1. Delete viewer entries from all stats/*/viewers/{targetUid}
                const statsDocs = await listColFn("stats", serviceToken).catch(() => []);
                let deletedViewers = 0;
                for (const stat of statsDocs) {
                    const statId = stat?.id || stat?.statId;
                    if (!statId) continue;
                    const resDel = await deleteDocFn(`stats/${statId}/viewers/${targetUid}`, serviceToken).catch(() => ({ deleted: false }));
                    if (resDel?.deleted) deletedViewers += 1;
                }

                // 2. Delete or strip analytics fields on users/{targetUid} while preserving purchases/{uid}__*
                let deletedUserDoc = false;
                if (existingUser.exists) {
                    if (body?.deleteUserProfileDoc === true) {
                        await deleteDocFn(`users/${targetUid}`, serviceToken);
                        deletedUserDoc = true;
                    } else {
                        // Clear analytics-specific tracking fields via updateMask with empty values omitted
                        await commitWritesFn([
                            {
                                update: {
                                    name: buildFirestoreDocResourceName(`users/${targetUid}`),
                                    fields: encodeFirestoreFields({
                                        analyticsDeletedAt: { __timestampValue: new Date().toISOString() },
                                        recentViews: [],
                                        lastViewedItem: null,
                                        lastDevice: "",
                                        loginCount: 0
                                    })
                                },
                                updateMask: {
                                    fieldPaths: [
                                        "analyticsDeletedAt",
                                        "recentViews",
                                        "lastViewedItem",
                                        "lastDevice",
                                        "loginCount"
                                    ]
                                }
                            }
                        ], serviceToken);
                    }
                }

                return res.status(200).json({
                    ok: true,
                    action: "delete_user_analytics",
                    targetUid,
                    deletedViewerEntries: deletedViewers,
                    deletedUserDoc
                });
            }

            return res.status(400).json({ error: "Unsupported admin analytics action." });
        } catch (err) {
            console.error("[AdminAnalytics] Request failed:", err?.message || err);
            const status = Number(err?.status) || 500;
            return res.status(status >= 400 && status < 600 ? status : 500).json({
                error: err?.message || "Admin analytics action failed."
            });
        }
    };
}

export default createAdminAnalyticsHandler();
