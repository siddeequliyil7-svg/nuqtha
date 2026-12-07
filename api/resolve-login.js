/**
 * NUQTHA — Server-Side Username Auth & Password Reset Endpoint (/api/resolve-login)
 *
 * Security invariants:
 * - Resolves username -> UID -> Firebase Auth email strictly server-side; NEVER exposes emails to the browser.
 * - Verifies password server-side via Firebase Identity Toolkit and returns a signed Custom Token.
 * - Returns ONE generic credential error ("ഉപയോക്തൃനാമമോ പാസ്‌വേഡോ തെറ്റാണ്") for any failure.
 * - Rate-limits BOTH per IP and per normalized username/identifier (10 attempts / 15 min).
 * - Never logs passwords or private secrets.
 */

import crypto from "crypto";
import {
    applyApiSecurityHeaders,
    createFirebaseCustomToken,
    FIRESTORE_PROJECT_ID,
    getServerFirebaseApiKeyCandidates,
    getServiceAccountAccessToken,
    parseJsonRequestBody,
    sanitizeServerString
} from "../js/server-firebase.js";

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 10;
const USERNAME_REGEX = /^[a-z0-9_.]{3,20}$/;

export const GENERIC_LOGIN_ERROR = "ഉപയോക്തൃനാമമോ പാസ്‌വേഡോ തെറ്റാണ്";
export const RATE_LIMIT_ERROR = "നിരവധി തവണ തെറ്റായ ശ്രമങ്ങൾ നടന്നു. 15 മിനിറ്റിന് ശേഷം വീണ്ടും ശ്രമിക്കുക.";
export const RESET_GENERIC_MESSAGE = "അക്കൗണ്ട് നിലവിലുണ്ടെങ്കിൽ, പാസ്‌വേഡ് റീസെറ്റ് ചെയ്യാനുള്ള ലിങ്ക് ഇമെയിലിലേക്ക് അയച്ചിട്ടുണ്ട്.";

// In-memory rate-limit buckets keyed by "ip:<hash>" and "id:<hash>"
const rateLimitBuckets = new Map();

export function __resetResolveLoginRateLimits() {
    rateLimitBuckets.clear();
}

function hashKey(prefix, raw) {
    const digest = crypto.createHash("sha256").update(String(raw || "")).digest("hex").slice(0, 32);
    return `${prefix}_${digest}`;
}

function extractClientIp(req) {
    const xff = req?.headers?.["x-forwarded-for"] || req?.headers?.["X-Forwarded-For"];
    if (typeof xff === "string" && xff.trim()) {
        return xff.split(",")[0].trim();
    }
    const realIp = req?.headers?.["x-real-ip"] || req?.headers?.["X-Real-IP"];
    if (typeof realIp === "string" && realIp.trim()) {
        return realIp.trim();
    }
    return String(req?.socket?.remoteAddress || req?.ip || "unknown").trim() || "unknown";
}

function checkMemoryRateLimit(key, now = Date.now()) {
    const entry = rateLimitBuckets.get(key);
    if (!entry || now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
        return { limited: false, count: 0, windowStart: now, retryAfterSeconds: 0 };
    }
    const limited = entry.count >= RATE_LIMIT_MAX_ATTEMPTS;
    const retryAfterSeconds = limited
        ? Math.max(1, Math.ceil((entry.windowStart + RATE_LIMIT_WINDOW_MS - now) / 1000))
        : 0;
    return { limited, count: entry.count, windowStart: entry.windowStart, retryAfterSeconds };
}

function recordMemoryAttempt(key, now = Date.now()) {
    const existing = rateLimitBuckets.get(key);
    if (!existing || now - existing.windowStart >= RATE_LIMIT_WINDOW_MS) {
        rateLimitBuckets.set(key, { count: 1, windowStart: now });
        return 1;
    }
    existing.count += 1;
    rateLimitBuckets.set(key, existing);
    return existing.count;
}

async function readPersistentBucket(bucketKey, serviceToken) {
    if (!serviceToken) return null;
    try {
        const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents/login_rate_limits/${encodeURIComponent(bucketKey)}`;
        const res = await fetch(url, {
            method: "GET",
            headers: { Authorization: `Bearer ${serviceToken}` }
        });
        if (!res.ok) return null;
        const json = await res.json();
        const fields = json?.fields || {};
        const count = Number(fields.count?.integerValue || fields.count?.doubleValue || 0);
        const windowStart = Number(fields.windowStart?.integerValue || fields.windowStart?.doubleValue || 0);
        if (!Number.isFinite(windowStart) || windowStart <= 0) return null;
        return { count, windowStart };
    } catch (_) {
        return null;
    }
}

async function writePersistentBucket(bucketKey, count, windowStart, serviceToken) {
    if (!serviceToken) return;
    try {
        const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents/login_rate_limits/${encodeURIComponent(bucketKey)}`;
        await fetch(url, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${serviceToken}`
            },
            body: JSON.stringify({
                fields: {
                    count: { integerValue: String(count) },
                    windowStart: { integerValue: String(windowStart) },
                    updatedAtMs: { integerValue: String(Date.now()) }
                }
            })
        });
    } catch (_) {}
}

async function enforceRateLimits(keys, serviceToken, now = Date.now()) {
    let worstRetry = 0;
    let isLimited = false;

    for (const key of keys) {
        let state = checkMemoryRateLimit(key, now);
        if (!state.limited && serviceToken) {
            const remote = await readPersistentBucket(key, serviceToken);
            if (remote && now - remote.windowStart < RATE_LIMIT_WINDOW_MS) {
                const mergedCount = Math.max(state.count, remote.count);
                rateLimitBuckets.set(key, { count: mergedCount, windowStart: remote.windowStart });
                state = checkMemoryRateLimit(key, now);
            }
        }
        if (state.limited) {
            isLimited = true;
            if (state.retryAfterSeconds > worstRetry) worstRetry = state.retryAfterSeconds;
        }
    }

    return { limited: isLimited, retryAfterSeconds: worstRetry || 900 };
}

async function recordRateLimitHit(keys, serviceToken, now = Date.now()) {
    for (const key of keys) {
        const nextCount = recordMemoryAttempt(key, now);
        const entry = rateLimitBuckets.get(key);
        if (serviceToken && entry) {
            await writePersistentBucket(key, nextCount, entry.windowStart, serviceToken);
        }
    }
}

async function lookupUsernameUidAndEmail(cleanUsername, serviceToken) {
    const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents`;
    const authHeaders = {
        "Content-Type": "application/json",
        ...(serviceToken ? { Authorization: `Bearer ${serviceToken}` } : {})
    };

    const userDocUrl = `${base}/usernames/${encodeURIComponent(cleanUsername)}`;
    const usernameRes = await fetch(userDocUrl, { method: "GET", headers: authHeaders });
    if (!usernameRes.ok) {
        return { uid: "", email: "" };
    }

    const usernameJson = await usernameRes.json().catch(() => null);
    const uFields = usernameJson?.fields || {};
    const uid = String(uFields.uid?.stringValue || "").trim();
    let email = String(uFields.email?.stringValue || "").trim().toLowerCase();

    // Preferred path: resolve email directly from Firebase Auth via Service Account lookup by uid
    if (uid && !email && serviceToken) {
        try {
            const lookupRes = await fetch(
                `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/accounts:lookup`,
                {
                    method: "POST",
                    headers: authHeaders,
                    body: JSON.stringify({ localId: [uid] })
                }
            );
            if (lookupRes.ok) {
                const lookupJson = await lookupRes.json().catch(() => null);
                const authUser = Array.isArray(lookupJson?.users) ? lookupJson.users[0] : null;
                if (authUser?.email) {
                    email = String(authUser.email).trim().toLowerCase();
                }
            }
        } catch (_) {}
    }

    // Secondary fallback: read users/{uid}.email using Service Account token
    if (uid && !email && serviceToken) {
        try {
            const profileRes = await fetch(`${base}/users/${encodeURIComponent(uid)}`, {
                method: "GET",
                headers: authHeaders
            });
            if (profileRes.ok) {
                const pJson = await profileRes.json().catch(() => null);
                email = String(pJson?.fields?.email?.stringValue || "").trim().toLowerCase();
            }
        } catch (_) {}
    }

    return { uid, email };
}

async function verifyPasswordWithFirebase(email, password) {
    const candidates = getServerFirebaseApiKeyCandidates();
    for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i];
        const res = await fetch(
            `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(candidate.key)}`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    email,
                    password,
                    returnSecureToken: false
                })
            }
        );

        const raw = await res.text().catch(() => "");
        let parsed = null;
        try {
            parsed = raw ? JSON.parse(raw) : null;
        } catch (_) {
            parsed = null;
        }

        if (res.ok && parsed?.localId) {
            return { ok: true, uid: String(parsed.localId) };
        }

        const errMessage = String(parsed?.error?.message || "");
        const isApiKeyErr = /API_KEY_INVALID|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_SERVICE_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED/i.test(errMessage);
        if (isApiKeyErr && i < candidates.length - 1) {
            continue;
        }

        if (errMessage.includes("TOO_MANY_ATTEMPTS_TRY_LATER")) {
            return { ok: false, rateLimited: true };
        }

        return { ok: false, invalid: true };
    }

    return { ok: false, invalid: true };
}

async function dispatchPasswordResetEmail(email) {
    const candidates = getServerFirebaseApiKeyCandidates();
    for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i];
        const res = await fetch(
            `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(candidate.key)}`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Firebase-Locale": "ml"
                },
                body: JSON.stringify({
                    requestType: "PASSWORD_RESET",
                    email
                })
            }
        );

        const raw = await res.text().catch(() => "");
        let parsed = null;
        try {
            parsed = raw ? JSON.parse(raw) : null;
        } catch (_) {
            parsed = null;
        }

        if (res.ok) return { ok: true };

        const errMessage = String(parsed?.error?.message || "");
        const isApiKeyErr = /API_KEY_INVALID|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_SERVICE_BLOCKED/i.test(errMessage);
        if (isApiKeyErr && i < candidates.length - 1) {
            continue;
        }
        return { ok: false };
    }
    return { ok: false };
}

export default async function handler(req, res) {
    applyApiSecurityHeaders(res, "POST, OPTIONS");

    if (req.method === "OPTIONS") {
        if (typeof res.end === "function" && typeof res.status === "function") {
            return res.status(204).end();
        }
        return res.status(204).json({});
    }

    if (req.method !== "POST") {
        return res.status(405).json({ error: "Method Not Allowed" });
    }

    try {
        const body = await parseJsonRequestBody(req);
        const action = sanitizeServerString(body?.action || "login", 20).toLowerCase();
        const rawIdentifier = sanitizeServerString(body?.identifier || body?.username || "", 120).trim().toLowerCase();
        const password = typeof body?.password === "string" ? body.password : "";

        const clientIp = extractClientIp(req);
        const normalizedKeyId = rawIdentifier || "empty";
        const rateKeys = [
            hashKey("ip", clientIp),
            hashKey("id", normalizedKeyId)
        ];

        const serviceToken = await getServiceAccountAccessToken().catch(() => null);

        // Enforce rate limit per IP AND per username/identifier
        const rateState = await enforceRateLimits(rateKeys, serviceToken);
        if (rateState.limited) {
            if (typeof res.setHeader === "function") {
                res.setHeader("Retry-After", String(rateState.retryAfterSeconds));
            }
            return res.status(429).json({
                error: RATE_LIMIT_ERROR,
                code: "RATE_LIMITED",
                retryAfterSeconds: rateState.retryAfterSeconds
            });
        }

        // Username availability check (no PII leaked)
        if (action === "check") {
            if (!USERNAME_REGEX.test(rawIdentifier)) {
                return res.status(400).json({ available: false, error: "INVALID_USERNAME_FORMAT" });
            }
            const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents`;
            const checkRes = await fetch(`${base}/usernames/${encodeURIComponent(rawIdentifier)}`, {
                method: "GET",
                headers: {
                    "Content-Type": "application/json",
                    ...(serviceToken ? { Authorization: `Bearer ${serviceToken}` } : {})
                }
            });
            return res.status(200).json({ available: checkRes.status === 404 });
        }

        // Password Reset (never exposes whether username or email exists)
        if (action === "reset") {
            await recordRateLimitHit(rateKeys, serviceToken);
            if (!rawIdentifier) {
                return res.status(400).json({ error: "ദയവായി ഉപയോക്തൃനാമം അല്ലെങ്കിൽ ഇമെയിൽ നൽകുക." });
            }

            let targetEmail = "";
            if (rawIdentifier.includes("@")) {
                if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawIdentifier)) {
                    targetEmail = rawIdentifier;
                }
            } else if (USERNAME_REGEX.test(rawIdentifier) && serviceToken) {
                const found = await lookupUsernameUidAndEmail(rawIdentifier, serviceToken);
                targetEmail = found.email || "";
            }

            if (targetEmail) {
                await dispatchPasswordResetEmail(targetEmail).catch(() => {});
            }

            return res.status(200).json({
                ok: true,
                message: RESET_GENERIC_MESSAGE
            });
        }

        // Default Action: Server-Side Username Login -> Custom Token
        if (!rawIdentifier || !password) {
            await recordRateLimitHit(rateKeys, serviceToken);
            return res.status(401).json({
                error: GENERIC_LOGIN_ERROR,
                code: "INVALID_CREDENTIALS"
            });
        }

        let targetEmail = "";
        let targetUid = "";

        if (rawIdentifier.includes("@")) {
            targetEmail = rawIdentifier;
        } else {
            if (!USERNAME_REGEX.test(rawIdentifier)) {
                await recordRateLimitHit(rateKeys, serviceToken);
                return res.status(401).json({
                    error: GENERIC_LOGIN_ERROR,
                    code: "INVALID_CREDENTIALS"
                });
            }
            if (!serviceToken) {
                console.error("[ResolveLogin] Server Firebase service account is required for username login.");
                return res.status(503).json({
                    error: "ലോഗിൻ സേവനം താൽക്കാലികമായി ലഭ്യമല്ല. ദയവായി ഇമെയിൽ ഉപയോഗിച്ച് ശ്രമിക്കുക.",
                    code: "SERVICE_ACCOUNT_UNCONFIGURED"
                });
            }
            const resolved = await lookupUsernameUidAndEmail(rawIdentifier, serviceToken);
            targetUid = resolved.uid;
            targetEmail = resolved.email;
        }

        if (!targetEmail) {
            await recordRateLimitHit(rateKeys, serviceToken);
            return res.status(401).json({
                error: GENERIC_LOGIN_ERROR,
                code: "INVALID_CREDENTIALS"
            });
        }

        const authCheck = await verifyPasswordWithFirebase(targetEmail, password);
        if (!authCheck.ok) {
            await recordRateLimitHit(rateKeys, serviceToken);
            if (authCheck.rateLimited) {
                return res.status(429).json({
                    error: RATE_LIMIT_ERROR,
                    code: "RATE_LIMITED"
                });
            }
            return res.status(401).json({
                error: GENERIC_LOGIN_ERROR,
                code: "INVALID_CREDENTIALS"
            });
        }

        const resolvedUid = authCheck.uid || targetUid;
        const customToken = createFirebaseCustomToken(resolvedUid);
        return res.status(200).json({
            ok: true,
            mode: "customToken",
            customToken
        });
    } catch (err) {
        const status = Number(err?.status) || 500;
        if (status >= 500) {
            console.error("[ResolveLogin] Server error:", err?.message || err);
            return res.status(status).json({
                error: status === 503 ? err.message : "ലോഗിൻ പരിശോധിക്കാൻ സാധിച്ചില്ല. ദയവായി വീണ്ടും ശ്രമിക്കുക.",
                code: err?.code || "RESOLVE_LOGIN_ERROR"
            });
        }
        return res.status(401).json({
            error: GENERIC_LOGIN_ERROR,
            code: "INVALID_CREDENTIALS"
        });
    }
}
