/**
 * NUQTHA — Privacy-Safe Server-Side View Counter Endpoint (/api/track-view)
 *
 * Counts views for published articles and unlocked book chapters:
 * - Verifies logged-in users server-side via Firebase ID token and EXCLUDES approved admins.
 * - Rejects bots, crawlers, and prerender/prefetch requests.
 * - Rejects draft/unpublished or missing items (checked server-side in Firestore).
 * - Deduplicates to at most 1 counted view per (itemId, viewerKey) per 30 minutes atomically.
 * - Rate-limits bursts without persisting IP addresses or precise locations.
 * - Writes `stats/{itemType}_{itemId}`, `stats/.../daily/{YYYY-MM-DD}`,
 *   and for logged-in non-admin readers: `stats/.../viewers/{uid}` + `users/{uid}` recentViews (max 20).
 */

import {
    DEDUP_WINDOW_MS,
    buildFirestoreDocResourceName,
    checkSlidingRateLimit,
    computeViewerDedupHash,
    encodeFirestoreFields,
    fetchServiceAccessTokenSafe,
    firestoreCommitWrites,
    firestoreGetDocument,
    getDailyDateKey,
    getOpaqueRateLimitKey,
    isBotOrPrefetchRequest,
    isValidDeviceKey,
    isValidFirestoreId,
    mergeRecentViewsList
} from "../js/analytics-server.js";
import { isPubliclyPublished } from "../js/public-status.js";
import {
    applyApiSecurityHeaders,
    buildPurchaseDocId,
    isApprovedServerAdmin,
    parseJsonRequestBody,
    sanitizeServerString,
    verifyFirebaseIdToken
} from "../js/server-firebase.js";

function extractIncomingToken(req, body) {
    const authHeader = req?.headers?.authorization || req?.headers?.Authorization || "";
    if (typeof authHeader === "string" && /^Bearer\s+(.+)$/i.test(authHeader)) {
        const tok = authHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || "";
        if (tok && tok !== "undefined" && tok !== "null") return tok;
    }
    const bodyToken = typeof body?.idToken === "string" ? body.idToken.trim() : "";
    if (bodyToken && bodyToken !== "undefined" && bodyToken !== "null") return bodyToken;
    return "";
}

export function createTrackViewHandler(deps = {}) {
    const verifyTokenFn = deps.verifyFirebaseIdToken || verifyFirebaseIdToken;
    const isAdminFn = deps.isApprovedServerAdmin || isApprovedServerAdmin;
    const getServiceTokenFn = deps.getServiceToken || fetchServiceAccessTokenSafe;
    const getDocFn = deps.firestoreGetDocument || firestoreGetDocument;
    const commitWritesFn = deps.firestoreCommitWrites || firestoreCommitWrites;
    const rateLimitFn = deps.checkRateLimit || checkSlidingRateLimit;
    const nowFn = deps.now || (() => Date.now());

    return async function handler(req, res) {
        applyApiSecurityHeaders(res, "POST, OPTIONS");

        if (req.method === "OPTIONS") {
            return typeof res.end === "function" ? res.status(204).end() : res.status(204).json({});
        }

        if (req.method !== "POST") {
            return res.status(405).json({ error: "Method Not Allowed" });
        }

        try {
            const botCheck = isBotOrPrefetchRequest(req);
            if (botCheck.skip) {
                return res.status(202).json({ counted: false, reason: botCheck.reason });
            }

            const body = await parseJsonRequestBody(req);
            const itemType = String(body?.itemType || "").trim().toLowerCase();
            if (itemType !== "article" && itemType !== "chapter") {
                return res.status(400).json({ error: "Invalid itemType. Expected 'article' or 'chapter'." });
            }

            const itemId = sanitizeServerString(body?.itemId, 128);
            if (!isValidFirestoreId(itemId)) {
                return res.status(400).json({ error: "Invalid itemId." });
            }

            const requestedBookId = sanitizeServerString(body?.bookId, 128);
            const deviceId = sanitizeServerString(body?.deviceId, 128);
            const incomingToken = extractIncomingToken(req, body);

            let verifiedUser = null;
            if (incomingToken) {
                try {
                    const fakeReq = {
                        ...req,
                        headers: {
                            ...(req.headers || {}),
                            authorization: `Bearer ${incomingToken}`
                        },
                        body
                    };
                    verifiedUser = await verifyTokenFn(fakeReq);
                } catch (authErr) {
                    const status = Number(authErr?.status) || 401;
                    return res.status(status).json({
                        counted: false,
                        reason: "invalid_token",
                        error: authErr?.message || "Invalid auth token."
                    });
                }

                // Never count approved admins
                if (isAdminFn(verifiedUser)) {
                    return res.status(200).json({ counted: false, reason: "admin_excluded" });
                }
            }

            const viewerKey = verifiedUser?.uid
                ? `u_${verifiedUser.uid}`
                : (isValidDeviceKey(deviceId) ? `d_${deviceId}` : "");

            if (!viewerKey) {
                return res.status(400).json({ error: "Missing verified user token or valid deviceId." });
            }

            const nowMs = Number(nowFn()) || Date.now();
            const rateBucketKey = getOpaqueRateLimitKey(req, viewerKey);
            const rateCheck = rateLimitFn(rateBucketKey, nowMs);
            if (!rateCheck.allowed) {
                return res.status(429).json({
                    counted: false,
                    reason: "rate_limited",
                    error: "Too many requests."
                });
            }

            const serviceToken = await getServiceTokenFn();
            if (!serviceToken) {
                return res.status(202).json({
                    counted: false,
                    reason: "service_account_not_configured"
                });
            }

            // Read target article/chapter document server-side to verify published status
            let itemSnap = await getDocFn(`articles/${itemId}`, serviceToken);
            if (!itemSnap.exists) {
                return res.status(404).json({ counted: false, reason: "not_found" });
            }

            const itemData = itemSnap.data || {};
            if (!isPubliclyPublished(itemData)) {
                return res.status(200).json({ counted: false, reason: "unpublished" });
            }

            const resolvedBookId = itemType === "chapter"
                ? sanitizeServerString(requestedBookId || itemData.bookId || itemData.parentBookId || "", 128)
                : "";

            // Resolve whether logged-in viewer had paid for chapter's book
            let viewerPaid = false;
            if (itemType === "chapter" && verifiedUser?.uid && resolvedBookId) {
                try {
                    const purchaseDocId = buildPurchaseDocId(verifiedUser.uid, resolvedBookId);
                    const purchaseSnap = await getDocFn(`purchases/${purchaseDocId}`, serviceToken);
                    if (
                        purchaseSnap.exists &&
                        (purchaseSnap.data?.status === "completed" || purchaseSnap.data?.verified === true)
                    ) {
                        viewerPaid = true;
                    }
                } catch (_) {
                    viewerPaid = false;
                }
            }

            const statId = `${itemType}_${itemId}`;
            const dedupHash = computeViewerDedupHash(itemType, itemId, viewerKey);
            const dedupPath = `stats/${statId}/dedup/${dedupHash}`;

            const dedupSnap = await getDocFn(dedupPath, serviceToken);
            if (dedupSnap.exists) {
                const lastMs = Number(dedupSnap.data?.lastCountedAtMs || 0);
                if (lastMs > 0 && nowMs - lastMs < DEDUP_WINDOW_MS) {
                    return res.status(200).json({
                        counted: false,
                        reason: "deduplicated",
                        statId
                    });
                }
            }

            const isNewUniqueViewer = !dedupSnap.exists;
            const isLoggedIn = Boolean(verifiedUser?.uid);
            const dayKey = getDailyDateKey(nowMs);
            const nowIso = new Date(nowMs).toISOString();
            const itemTitle = sanitizeServerString(itemData.title || itemData.bookName || "Untitled", 180, "Untitled");
            const itemSlug = sanitizeServerString(itemData.slug || itemId, 160, itemId);

            const writes = [];

            // 1. Atomic dedup lock write with optimistic concurrency precondition
            writes.push({
                update: {
                    name: buildFirestoreDocResourceName(dedupPath),
                    fields: encodeFirestoreFields({
                        itemId,
                        itemType,
                        lastCountedAtMs: nowMs,
                        updatedAt: { __timestampValue: nowIso }
                    })
                },
                currentDocument: dedupSnap.exists && dedupSnap.updateTime
                    ? { updateTime: dedupSnap.updateTime }
                    : { exists: false }
            });

            // 2. Parent stats/{statId} aggregate counters
            const statTransforms = [
                { fieldPath: "totalViews", increment: { integerValue: "1" } },
                { fieldPath: "lastViewedAt", setToServerValue: "REQUEST_TIME" }
            ];
            if (isNewUniqueViewer) {
                statTransforms.push({ fieldPath: "uniqueViewers", increment: { integerValue: "1" } });
            }
            if (isLoggedIn) {
                statTransforms.push({ fieldPath: "loggedInViews", increment: { integerValue: "1" } });
            }
            if (itemType === "chapter") {
                if (viewerPaid) {
                    statTransforms.push({ fieldPath: "paidViews", increment: { integerValue: "1" } });
                } else {
                    statTransforms.push({ fieldPath: "freeViews", increment: { integerValue: "1" } });
                }
            }

            writes.push({
                update: {
                    name: buildFirestoreDocResourceName(`stats/${statId}`),
                    fields: encodeFirestoreFields({
                        statId,
                        itemType,
                        itemId,
                        bookId: resolvedBookId,
                        title: itemTitle,
                        slug: itemSlug
                    })
                },
                updateMask: {
                    fieldPaths: ["statId", "itemType", "itemId", "bookId", "title", "slug"]
                },
                updateTransforms: statTransforms
            });

            // 3. Daily time-series counter stats/{statId}/daily/{YYYY-MM-DD}
            const dailyTransforms = [
                { fieldPath: "views", increment: { integerValue: "1" } },
                { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }
            ];
            if (isNewUniqueViewer) {
                dailyTransforms.push({ fieldPath: "uniqueViewers", increment: { integerValue: "1" } });
            }
            if (isLoggedIn) {
                dailyTransforms.push({ fieldPath: "loggedInViews", increment: { integerValue: "1" } });
            }
            if (itemType === "chapter") {
                dailyTransforms.push({
                    fieldPath: viewerPaid ? "paidViews" : "freeViews",
                    increment: { integerValue: "1" }
                });
            }

            writes.push({
                update: {
                    name: buildFirestoreDocResourceName(`stats/${statId}/daily/${dayKey}`),
                    fields: encodeFirestoreFields({
                        date: dayKey,
                        statId,
                        itemType,
                        itemId,
                        bookId: resolvedBookId
                    })
                },
                updateMask: {
                    fieldPaths: ["date", "statId", "itemType", "itemId", "bookId"]
                },
                updateTransforms: dailyTransforms
            });

            // 4. Logged-in viewer log + user's recentViews (last 20) — NEVER stored for anonymous visitors
            if (isLoggedIn && isValidFirestoreId(verifiedUser.uid)) {
                const viewerDocPath = `stats/${statId}/viewers/${verifiedUser.uid}`;
                const existingViewerSnap = await getDocFn(viewerDocPath, serviceToken).catch(() => ({ exists: false }));
                const existingUserSnap = await getDocFn(`users/${verifiedUser.uid}`, serviceToken).catch(() => ({ exists: false, data: null }));

                const viewerFields = {
                    uid: verifiedUser.uid,
                    displayName: sanitizeServerString(
                        existingUserSnap?.data?.displayName || verifiedUser.name || verifiedUser.email?.split("@")[0] || "Reader",
                        150,
                        "Reader"
                    ),
                    photoURL: sanitizeServerString(existingUserSnap?.data?.photoURL || "", 2000),
                    paid: viewerPaid
                };
                const viewerMask = ["uid", "displayName", "photoURL", "paid"];
                if (!existingViewerSnap.exists) {
                    viewerFields.firstViewedAt = { __timestampValue: nowIso };
                    viewerMask.push("firstViewedAt");
                }

                writes.push({
                    update: {
                        name: buildFirestoreDocResourceName(viewerDocPath),
                        fields: encodeFirestoreFields(viewerFields)
                    },
                    updateMask: { fieldPaths: viewerMask },
                    updateTransforms: [
                        { fieldPath: "count", increment: { integerValue: "1" } },
                        { fieldPath: "lastViewedAt", setToServerValue: "REQUEST_TIME" }
                    ]
                });

                const recentEntry = {
                    itemType,
                    itemId,
                    bookId: resolvedBookId,
                    title: itemTitle,
                    slug: itemSlug,
                    paid: viewerPaid,
                    viewedAtMs: nowMs
                };
                const nextRecentViews = mergeRecentViewsList(existingUserSnap?.data?.recentViews, recentEntry, 20);
                const userAnalyticsFields = {
                    lastViewedItem: recentEntry,
                    recentViews: nextRecentViews
                };
                const userAnalyticsMask = ["lastViewedItem", "recentViews"];

                // If user profile doc somehow didn't exist yet, also set minimal non-admin user metadata safely
                if (!existingUserSnap.exists) {
                    userAnalyticsFields.uid = verifiedUser.uid;
                    userAnalyticsFields.displayName = viewerFields.displayName;
                    userAnalyticsFields.email = sanitizeServerString(verifiedUser.email || "", 200).toLowerCase();
                    userAnalyticsFields.role = "reader";
                    userAnalyticsFields.createdAt = { __timestampValue: nowIso };
                    userAnalyticsFields.lastLoginAt = { __timestampValue: nowIso };
                    userAnalyticsFields.loginCount = 1;
                    userAnalyticsMask.push("uid", "displayName", "email", "role", "createdAt", "lastLoginAt", "loginCount");
                }

                writes.push({
                    update: {
                        name: buildFirestoreDocResourceName(`users/${verifiedUser.uid}`),
                        fields: encodeFirestoreFields(userAnalyticsFields)
                    },
                    updateMask: { fieldPaths: userAnalyticsMask }
                });
            }

            try {
                await commitWritesFn(writes, serviceToken);
            } catch (commitErr) {
                if (commitErr?.isPreconditionFailed) {
                    return res.status(200).json({
                        counted: false,
                        reason: "deduplicated",
                        statId
                    });
                }
                throw commitErr;
            }

            return res.status(200).json({
                counted: true,
                statId,
                itemType,
                itemId,
                bookId: resolvedBookId,
                unique: isNewUniqueViewer,
                loggedIn: isLoggedIn,
                paid: viewerPaid
            });
        } catch (err) {
            console.error("[TrackView] Error processing view:", err?.message || err);
            const status = Number(err?.status) || 500;
            return res.status(status >= 400 && status < 600 ? status : 500).json({
                counted: false,
                error: err?.message || "Failed to record view."
            });
        }
    };
}

export default createTrackViewHandler();
