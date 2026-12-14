/**
 * NUQTHA — Server-Side Firebase Auth & Firestore REST Helpers
 * Used exclusively by Vercel serverless API routes (/api/*).
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { resolveFirebaseProjectId } from "./firebase-project.js";
import { FALLBACK_BOOKS } from "../fallback-data.js";

const ENV_PLACEHOLDER_PATTERNS = [
    /^my_razorpay_/i,
    /^my_gemini_/i,
    /^my_vercel_blob_/i,
    /^my_app_url$/i,
    /^your_/i,
    /^replace_/i,
    /^<[^>]+>$/,
    /^(null|undefined|changeme)$/i
];

const APPROVED_ADMIN_EMAILS = new Set([
    "sayyidsalman314@gmail.com",
    "aboobakersiddeequliyil@gmail.com",
    "admin@nuqtha.com",
    "nuqtha.editor@gmail.com"
]);

const RAZORPAY_KEY_ID_CANDIDATES = [
    "RAZORPAY_KEY_ID",
    "NEXT_PUBLIC_RAZORPAY_KEY_ID",
    "VITE_RAZORPAY_KEY_ID",
    "RAZORPAY_KEY",
    "NEXT_PUBLIC_RAZORPAY_KEY",
    "VITE_RAZORPAY_KEY",
    "RAZORPAY_ID",
    "NEXT_PUBLIC_RAZORPAY_ID",
    "VITE_RAZORPAY_ID",
    "RAZORPAY_API_KEY",
    "RAZORPAY_API_KEY_ID",
    "RAZORPAY_PUBLIC_KEY",
    "NEXT_PUBLIC_RAZORPAY_PUBLIC_KEY",
    "VITE_RAZORPAY_PUBLIC_KEY",
    "RAZORPAY_LIVE_KEY_ID",
    "RAZORPAY_TEST_KEY_ID",
    "RZP_KEY_ID",
    "RZP_KEY"
];

const RAZORPAY_KEY_SECRET_CANDIDATES = [
    "RAZORPAY_KEY_SECRET",
    "RAZORPAY_SECRET_KEY",
    "RAZORPAY_SECRET",
    "RAZORPAY_API_SECRET",
    "RAZORPAY_API_KEY_SECRET",
    "RAZORPAY_PRIVATE_KEY",
    "RAZORPAY_CLIENT_SECRET",
    "RAZORPAY_LIVE_KEY_SECRET",
    "RAZORPAY_LIVE_SECRET",
    "RAZORPAY_TEST_KEY_SECRET",
    "RAZORPAY_TEST_SECRET",
    "RZP_KEY_SECRET",
    "RZP_SECRET_KEY",
    "RZP_SECRET",
    "NEXT_PUBLIC_RAZORPAY_KEY_SECRET",
    "NEXT_PUBLIC_RAZORPAY_SECRET",
    "VITE_RAZORPAY_KEY_SECRET",
    "VITE_RAZORPAY_SECRET"
];

const RAZORPAY_WEBHOOK_SECRET_CANDIDATES = [
    "RAZORPAY_WEBHOOK_SECRET",
    "RAZORPAY_WEBHOOK_KEY_SECRET",
    "RAZORPAY_WEBHOOK",
    "RZP_WEBHOOK_SECRET",
    "RAZORPAY_WH_SECRET"
];

let envFilesBootstrapped = false;

function bootstrapServerEnvFilesOnce() {
    if (envFilesBootstrapped) return;
    envFilesBootstrapped = true;

    try {
        const moduleDir = path.dirname(fileURLToPath(import.meta.url));
        const repoRoot = path.resolve(moduleDir, "..");
        const searchDirs = Array.from(new Set([process.cwd(), repoRoot].filter(Boolean)));
        const filenames = [".env.local", ".env.production.local", ".env.production", ".env"];

        for (const dir of searchDirs) {
            for (const filename of filenames) {
                const fullPath = path.join(dir, filename);
                if (fs.existsSync(fullPath)) {
                    dotenv.config({ path: fullPath, override: false, quiet: true });
                }
            }
        }
    } catch (_) {
        // Ignore .env load failures in read-only or edge serverless runtimes
    }
}

bootstrapServerEnvFilesOnce();

function stripMatchingQuotes(value) {
    let current = String(value || "").trim();
    if (
        (current.startsWith('\\"') && current.endsWith('\\"') && current.length >= 4) ||
        (current.startsWith("\\'") && current.endsWith("\\'") && current.length >= 4)
    ) {
        current = current.slice(2, -2).trim();
    }
    if (
        current.length >= 2 &&
        ((current.startsWith('"') && current.endsWith('"')) ||
            (current.startsWith("'") && current.endsWith("'")))
    ) {
        current = current.slice(1, -1).trim();
    }
    return current;
}

function normalizeEnvValue(rawValue) {
    if (typeof rawValue !== "string") return { value: "", isPlaceholder: false };
    let cleaned = stripMatchingQuotes(rawValue).replace(/[\r\n]+/g, "").trim();
    const kvPasteMatch = cleaned.match(/^(?:export\s+)?(?:NEXT_PUBLIC_|VITE_)?(?:RAZORPAY|RZP)[A-Z0-9_]*\s*=\s*(.+)$/i);
    if (kvPasteMatch) {
        cleaned = stripMatchingQuotes(kvPasteMatch[1]).replace(/[\r\n]+/g, "").trim();
    }
    if (!cleaned) return { value: "", isPlaceholder: false };
    if (ENV_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(cleaned))) {
        return { value: "", isPlaceholder: true };
    }
    return { value: cleaned, isPlaceholder: false };
}

function buildNormalizedEnvMap() {
    const map = new Map();
    const env = process.env || {};
    for (const [rawKey, rawVal] of Object.entries(env)) {
        const normalizedKey = String(rawKey || "").trim().toUpperCase();
        if (normalizedKey && !map.has(normalizedKey)) {
            map.set(normalizedKey, rawVal);
        }
    }
    return map;
}

export function readCleanEnvDetailed(names = []) {
    const candidates = Array.isArray(names) ? names : [names];
    const env = process.env || {};
    let normalizedMap = null;
    const placeholderVars = [];

    for (const rawName of candidates) {
        const key = String(rawName || "").trim();
        if (!key) continue;

        let rawValue = env[key];
        let matchedName = key;
        if (typeof rawValue !== "string") {
            normalizedMap = normalizedMap || buildNormalizedEnvMap();
            const upperKey = key.toUpperCase();
            if (normalizedMap.has(upperKey)) {
                rawValue = normalizedMap.get(upperKey);
                matchedName = upperKey;
            }
        }
        if (typeof rawValue !== "string") continue;

        const { value, isPlaceholder } = normalizeEnvValue(rawValue);
        if (isPlaceholder) {
            placeholderVars.push(matchedName);
            continue;
        }
        if (value) {
            return { value, matchedName, placeholderVars };
        }
    }
    return { value: "", matchedName: "", placeholderVars };
}

export function readCleanEnv(names = []) {
    return readCleanEnvDetailed(names).value;
}

export function getRazorpayServerConfig() {
    const keyIdInfo = readCleanEnvDetailed(RAZORPAY_KEY_ID_CANDIDATES);
    const keyId = String(keyIdInfo.value || "").trim();
    const isTestKeyId = /^rzp_test_/i.test(keyId);
    const orderedSecretCandidates = isTestKeyId
        ? [
            "RAZORPAY_KEY_SECRET",
            "RAZORPAY_TEST_KEY_SECRET",
            "RAZORPAY_TEST_SECRET",
            ...RAZORPAY_KEY_SECRET_CANDIDATES.filter(
                (name) => name !== "RAZORPAY_KEY_SECRET" && name !== "RAZORPAY_TEST_KEY_SECRET" && name !== "RAZORPAY_TEST_SECRET"
            )
        ]
        : RAZORPAY_KEY_SECRET_CANDIDATES;

    const keySecretInfo = readCleanEnvDetailed(orderedSecretCandidates);
    const webhookInfo = readCleanEnvDetailed(RAZORPAY_WEBHOOK_SECRET_CANDIDATES);

    const keySecret = String(keySecretInfo.value || "").trim();
    const webhookSecret = String(webhookInfo.value || keySecret || "").trim();

    const missingCheckoutVars = [];
    if (!keyId) missingCheckoutVars.push("RAZORPAY_KEY_ID");
    if (!keySecret) missingCheckoutVars.push("RAZORPAY_KEY_SECRET");

    const presentRazorpayEnvNames = Object.keys(process.env || {})
        .filter((k) => /RAZORPAY|^RZP_/i.test(String(k || "").trim()))
        .sort();
    const placeholderVars = Array.from(
        new Set([
            ...keyIdInfo.placeholderVars,
            ...keySecretInfo.placeholderVars,
            ...webhookInfo.placeholderVars
        ])
    );

    const secretMatchesKeyId = Boolean(keyId && keySecret && keyId === keySecret);
    const secretLooksLikeKeyId = Boolean(keySecret && /^rzp_(live|test)_/i.test(keySecret));
    const keyIdMode = /^rzp_live_/i.test(keyId)
        ? "live"
        : (isTestKeyId ? "test" : "unknown");

    return {
        keyId,
        keySecret,
        webhookSecret,
        missingCheckoutVars,
        hasCheckoutConfig: Boolean(keyId && keySecret),
        hasVerifyConfig: Boolean(keySecret),
        hasWebhookConfig: Boolean(webhookSecret),
        diagnostics: {
            hasKeyId: Boolean(keyId),
            hasKeySecret: Boolean(keySecret),
            hasWebhookSecret: Boolean(webhookSecret),
            matchedKeyIdVar: keyIdInfo.matchedName || "",
            matchedKeySecretVar: keySecretInfo.matchedName || "",
            matchedWebhookVar: webhookInfo.matchedName || (keySecret ? keySecretInfo.matchedName : ""),
            keyIdPrefix: keyId ? keyId.slice(0, 12) : "",
            keyIdLength: keyId.length,
            keySecretLength: keySecret.length,
            keyIdMode,
            secretMatchesKeyId,
            secretLooksLikeKeyId,
            hasValidCredentialPair: Boolean(keyId && keySecret && !secretMatchesKeyId && !secretLooksLikeKeyId),
            presentRazorpayEnvNames,
            placeholderVars,
            vercelEnv: String(process.env?.VERCEL_ENV || process.env?.NODE_ENV || "")
        }
    };
}

export function applyApiSecurityHeaders(res, allowMethods = "POST, OPTIONS") {
    if (!res || typeof res.setHeader !== "function") return;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", allowMethods);
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Cache-Control", "no-store, max-age=0");
}

export async function parseJsonRequestBody(req) {
    if (req?.body !== undefined && req?.body !== null) {
        if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
            return req.body;
        }
        const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : String(req.body);
        const trimmed = raw.trim();
        if (!trimmed) return {};
        try {
            return JSON.parse(trimmed);
        } catch (_) {
            const err = new Error("Invalid JSON request body.");
            err.status = 400;
            throw err;
        }
    }

    if (req && typeof req[Symbol.asyncIterator] === "function") {
        const chunks = [];
        for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) return {};
        try {
            return JSON.parse(raw);
        } catch (_) {
            const err = new Error("Invalid JSON request body.");
            err.status = 400;
            throw err;
        }
    }

    return {};
}

export function isApprovedServerAdmin(authUser) {
    if (!authUser || authUser.emailVerified !== true) return false;
    const email = String(authUser.email || "").trim().toLowerCase();
    if (!email) return false;
    if (APPROVED_ADMIN_EMAILS.has(email)) return true;

    const extraAdminList = readCleanEnv(["ADMIN_EMAILS", "NUQTHA_ADMIN_EMAILS"]);
    if (extraAdminList) {
        const extraSet = new Set(
            extraAdminList
                .split(",")
                .map((item) => item.trim().toLowerCase())
                .filter(Boolean)
        );
        if (extraSet.has(email)) return true;
    }
    return false;
}

export async function tryGetAuthenticatedAdmin(req) {
    const token = extractBearerToken(req);
    if (!token) {
        return { user: null, isAdmin: false };
    }
    try {
        const user = await verifyFirebaseIdToken(req);
        return {
            user,
            isAdmin: isApprovedServerAdmin(user)
        };
    } catch (_) {
        return { user: null, isAdmin: false };
    }
}

export const FIRESTORE_PROJECT_ID = resolveFirebaseProjectId(
    readCleanEnv(["FIREBASE_PROJECT_ID"]),
    readCleanEnv(["VITE_FIREBASE_PROJECT_ID"])
);

export const DEFAULT_FIREBASE_WEB_API_KEY = "AIzaSyBTKoMKudzOtgv-BY5jlgs7dNl62S9e3HE";

export function getServerFirebaseApiKeyCandidates() {
    const candidates = [];
    const seen = new Set();
    for (const envName of ["FIREBASE_API_KEY", "VITE_FIREBASE_API_KEY", "NEXT_PUBLIC_FIREBASE_API_KEY"]) {
        const info = readCleanEnvDetailed([envName]);
        if (info.value && !seen.has(info.value)) {
            seen.add(info.value);
            candidates.push({ key: info.value, source: info.matchedName || envName });
        }
    }
    if (!seen.has(DEFAULT_FIREBASE_WEB_API_KEY)) {
        seen.add(DEFAULT_FIREBASE_WEB_API_KEY);
        candidates.push({ key: DEFAULT_FIREBASE_WEB_API_KEY, source: "DEFAULT_FIREBASE_WEB_API_KEY" });
    }
    return candidates;
}

export function getServerFirebaseApiKey() {
    return (
        readCleanEnv(["FIREBASE_API_KEY", "VITE_FIREBASE_API_KEY", "NEXT_PUBLIC_FIREBASE_API_KEY"]) ||
        DEFAULT_FIREBASE_WEB_API_KEY
    );
}

export function sanitizeServerString(val, maxLen = 200, fallback = "") {
    if (!val || typeof val !== "string") return fallback;
    return val.trim().slice(0, maxLen);
}

export function sanitizeBuyerText(val, maxLen = 80, fallback = "") {
    if (typeof val !== "string") return fallback;
    const stripped = val
        .replace(/<[^>]*>/g, " ")
        .replace(/[<>]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    return stripped ? stripped.slice(0, maxLen) : fallback;
}

export function normalizeIndianMobile(raw) {
    let digits = String(raw || "").replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91")) {
        digits = digits.slice(2);
    } else if (digits.length === 11 && digits.startsWith("0")) {
        digits = digits.slice(1);
    }
    const valid = /^[6-9]\d{9}$/.test(digits);
    return { valid, mobile: digits.slice(0, 15) };
}

export function validateBuyerDetails(rawBuyer = {}) {
    const src = rawBuyer && typeof rawBuyer === "object" ? rawBuyer : {};
    const name = sanitizeBuyerText(src.name || src.buyerName || "", 60);
    const mobileRes = normalizeIndianMobile(src.mobile || src.buyerMobile || "");
    const place = sanitizeBuyerText(src.place || src.buyerPlace || "", 80);
    const district = sanitizeBuyerText(src.district || src.buyerDistrict || "", 50);

    if (!name || name.length < 2) {
        return {
            valid: false,
            code: "INVALID_BUYER_NAME",
            error: "ദയവായി നിങ്ങളുടെ പേര് നൽകുക (2-60 അക്ഷരങ്ങൾ).",
            details: { name, mobile: mobileRes.mobile, place, district }
        };
    }
    if (!mobileRes.valid) {
        return {
            valid: false,
            code: "INVALID_BUYER_MOBILE",
            error: "ദയവായി ശരിയായ 10 അക്ക ഇന്ത്യൻ മൊബൈൽ നമ്പർ നൽകുക (6-9 ൽ തുടങ്ങണം).",
            details: { name, mobile: mobileRes.mobile, place, district }
        };
    }
    if (!place || place.length < 2) {
        return {
            valid: false,
            code: "INVALID_BUYER_PLACE",
            error: "ദയവായി നിങ്ങളുടെ സ്ഥലം നൽകുക (2-80 അക്ഷരങ്ങൾ).",
            details: { name, mobile: mobileRes.mobile, place, district }
        };
    }

    return {
        valid: true,
        code: "",
        error: "",
        details: {
            name,
            mobile: mobileRes.mobile,
            place,
            district
        }
    };
}

export function buildPurchaseDocId(uid, bookId) {
    const cleanUid = String(uid || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanBookId = String(bookId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    return `${cleanUid}__${cleanBookId}`;
}

export function timingSafeHexEquals(expectedHex, providedHex) {
    const left = String(expectedHex || "").trim().toLowerCase();
    const right = String(providedHex || "").trim().toLowerCase();
    if (!left || !right || left.length !== right.length) return false;
    if (!/^[0-9a-f]+$/.test(left) || !/^[0-9a-f]+$/.test(right)) return false;
    return crypto.timingSafeEqual(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function decodeRestValue(value) {
    if (!value || typeof value !== "object") return value ?? null;
    if ("nullValue" in value) return null;
    if ("stringValue" in value) return value.stringValue;
    if ("integerValue" in value) return Number(value.integerValue);
    if ("doubleValue" in value) return Number(value.doubleValue);
    if ("booleanValue" in value) return value.booleanValue;
    if ("timestampValue" in value) return value.timestampValue;
    if ("referenceValue" in value) return value.referenceValue;
    if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeRestValue);
    if ("mapValue" in value) {
        return Object.fromEntries(
            Object.entries(value.mapValue.fields || {}).map(([k, v]) => [k, decodeRestValue(v)])
        );
    }
    return null;
}

export function decodeRestDocument(docJson, fallbackId = "") {
    if (!docJson || typeof docJson !== "object") return null;
    const parts = typeof docJson.name === "string" ? docJson.name.split("/") : [];
    const id = parts.length ? parts[parts.length - 1] : fallbackId;
    const result = { id };
    if (docJson.fields) {
        for (const [key, val] of Object.entries(docJson.fields)) {
            result[key] = decodeRestValue(val);
        }
    }
    return result;
}

let cachedServiceAccountToken = null;
let cachedServiceAccountExpiryMs = 0;

export function getServiceAccountConfig() {
    const jsonRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if (jsonRaw) {
        try {
            const parsed = JSON.parse(jsonRaw);
            if (parsed.client_email && parsed.private_key) {
                return {
                    clientEmail: String(parsed.client_email).trim(),
                    privateKey: String(parsed.private_key).replace(/\\n/g, "\n")
                };
            }
        } catch (err) {
            console.warn("[ServerFirebase] Invalid FIREBASE_SERVICE_ACCOUNT_JSON:", err.message);
        }
    }
    const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || "").trim();
    const privateKeyRaw = process.env.FIREBASE_PRIVATE_KEY || "";
    if (clientEmail && privateKeyRaw) {
        return {
            clientEmail,
            privateKey: privateKeyRaw.replace(/\\n/g, "\n")
        };
    }
    return null;
}

export function createFirebaseCustomToken(uid, claims = null) {
    const cleanUid = String(uid || "").trim();
    if (!cleanUid || cleanUid.length > 128) {
        throw new Error("Invalid uid for Firebase custom token.");
    }
    const creds = getServiceAccountConfig();
    if (!creds) {
        const err = new Error("Firebase service account credentials are not configured on the server.");
        err.status = 503;
        err.code = "SERVICE_ACCOUNT_UNCONFIGURED";
        throw err;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    const payloadObj = {
        iss: creds.clientEmail,
        sub: creds.clientEmail,
        aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
        iat: nowSec,
        exp: nowSec + 3600,
        uid: cleanUid
    };
    if (claims && typeof claims === "object" && Object.keys(claims).length > 0) {
        payloadObj.claims = claims;
    }
    const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
    const unsigned = `${header}.${payload}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(unsigned);
    signer.end();
    const signature = signer.sign(creds.privateKey, "base64url");
    return `${unsigned}.${signature}`;
}

export async function getServiceAccountAccessToken() {
    const now = Date.now();
    if (cachedServiceAccountToken && now < cachedServiceAccountExpiryMs - 60_000) {
        return cachedServiceAccountToken;
    }
    const creds = getServiceAccountConfig();
    if (!creds) return null;

    const iat = Math.floor(now / 1000);
    const exp = iat + 3600;
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    const claimSet = Buffer.from(
        JSON.stringify({
            iss: creds.clientEmail,
            scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase https://www.googleapis.com/auth/identitytoolkit",
            aud: "https://oauth2.googleapis.com/token",
            iat,
            exp
        })
    ).toString("base64url");
    const unsigned = `${header}.${claimSet}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(unsigned);
    signer.end();
    const signature = signer.sign(creds.privateKey, "base64url");
    const assertion = `${unsigned}.${signature}`;

    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion
        }).toString()
    });
    if (!tokenRes.ok) {
        const errBody = await tokenRes.text().catch(() => "");
        throw new Error(`Service account OAuth failed (${tokenRes.status}): ${errBody}`);
    }
    const tokenJson = await tokenRes.json();
    cachedServiceAccountToken = tokenJson.access_token;
    cachedServiceAccountExpiryMs = now + (Number(tokenJson.expires_in) || 3600) * 1000;
    return cachedServiceAccountToken;
}

export function extractBearerToken(req) {
    const authHeader = req?.headers?.authorization || req?.headers?.Authorization || "";
    if (typeof authHeader !== "string") return "";
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : "";
}

function maskApiKeyHint(key) {
    const clean = String(key || "").trim();
    if (!clean) return "(empty)";
    if (clean.length <= 14) return `${clean.slice(0, 4)}...(len=${clean.length})`;
    return `${clean.slice(0, 10)}...${clean.slice(-4)}(len=${clean.length})`;
}

function inspectJwtClaimsForDiagnostics(idToken) {
    const token = String(idToken || "").trim();
    const parts = token ? token.split(".") : [];
    const info = {
        segments: parts.length,
        tokenLength: token.length,
        alg: "",
        aud: "",
        issProject: "",
        isExpired: null
    };
    if (parts.length !== 3) return info;

    try {
        const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
        if (header && typeof header.alg === "string") {
            info.alg = header.alg;
        }
    } catch (_) {}

    try {
        const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        if (payload && typeof payload === "object") {
            if (typeof payload.aud === "string") info.aud = payload.aud;
            if (typeof payload.iss === "string") info.issProject = payload.iss.split("/").pop() || "";
            if (Number.isFinite(Number(payload.exp))) {
                info.isExpired = Number(payload.exp) * 1000 < Date.now();
            }
        }
    } catch (_) {}

    return info;
}

function parseIdentityToolkitError(httpStatus, rawText = "") {
    let parsed = null;
    try {
        parsed = rawText ? JSON.parse(rawText) : null;
    } catch (_) {
        parsed = null;
    }
    const errObj = parsed?.error && typeof parsed.error === "object" ? parsed.error : {};
    const details = Array.isArray(errObj.details) ? errObj.details : [];
    const errorsList = Array.isArray(errObj.errors) ? errObj.errors : [];
    const googleReason = String(
        details.find((d) => d?.reason)?.reason ||
        errorsList.find((e) => e?.reason)?.reason ||
        ""
    ).trim();
    const googleMessage = String(errObj.message || "").trim();
    const googleStatus = String(errObj.status || "").trim();

    const isApiKeyError = Boolean(
        /^API_KEY_/i.test(googleReason) ||
        /API_KEY_INVALID|API key not valid|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_SERVICE_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|Requests from referer .* are blocked/i.test(googleMessage)
    );

    return {
        httpStatus,
        googleCode: Number(errObj.code) || httpStatus,
        googleStatus,
        googleReason,
        googleMessage: googleMessage || String(rawText || "").slice(0, 160),
        isApiKeyError
    };
}

function resolveRequestFirebaseIdToken(req) {
    const bearer = extractBearerToken(req);
    if (bearer && bearer !== "undefined" && bearer !== "null") {
        return { idToken: bearer, tokenSource: "authorization_header" };
    }
    const altHeader = req?.headers?.["x-firebase-id-token"];
    if (typeof altHeader === "string") {
        const cleanAlt = altHeader.trim();
        if (cleanAlt && cleanAlt !== "undefined" && cleanAlt !== "null") {
            return { idToken: cleanAlt, tokenSource: "x-firebase-id-token" };
        }
    }
    if (req?.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
        const bodyToken = typeof req.body.idToken === "string" ? req.body.idToken.trim() : "";
        if (bodyToken && bodyToken !== "undefined" && bodyToken !== "null") {
            return { idToken: bodyToken, tokenSource: "body.idToken" };
        }
    }
    return { idToken: "", tokenSource: "none" };
}

export async function verifyFirebaseIdToken(req) {
    const { idToken, tokenSource } = resolveRequestFirebaseIdToken(req);
    if (!idToken) {
        const hasAuthHeader = Boolean(req?.headers?.authorization || req?.headers?.Authorization);
        console.error("[AuthVerify] Missing Firebase ID token in request.", {
            hasAuthHeader,
            tokenSource,
            expectedProjectId: FIRESTORE_PROJECT_ID
        });
        const err = new Error("Authentication required. Please sign in and retry.");
        err.status = 401;
        throw err;
    }

    const candidates = getServerFirebaseApiKeyCandidates();
    const tokenMeta = inspectJwtClaimsForDiagnostics(idToken);
    let lastApiKeyFailure = null;

    for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i];
        const hasNextCandidate = i < candidates.length - 1;

        const lookupRes = await fetch(
            `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(candidate.key)}`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ idToken })
            }
        );

        const rawText = await lookupRes.text().catch(() => "");

        if (!lookupRes.ok) {
            const diag = parseIdentityToolkitError(lookupRes.status, rawText);
            const logPayload = {
                httpStatus: diag.httpStatus,
                googleCode: diag.googleCode,
                googleStatus: diag.googleStatus,
                googleReason: diag.googleReason,
                googleMessage: diag.googleMessage,
                isApiKeyError: diag.isApiKeyError,
                keySource: candidate.source,
                keyHint: maskApiKeyHint(candidate.key),
                expectedProjectId: FIRESTORE_PROJECT_ID,
                tokenSource,
                tokenSegments: tokenMeta.segments,
                tokenLength: tokenMeta.tokenLength,
                tokenAud: tokenMeta.aud,
                tokenIssProject: tokenMeta.issProject,
                tokenExpired: tokenMeta.isExpired,
                projectIdMismatch: Boolean(tokenMeta.aud && tokenMeta.aud !== FIRESTORE_PROJECT_ID)
            };

            if (diag.isApiKeyError && hasNextCandidate) {
                lastApiKeyFailure = diag;
                console.warn("[AuthVerify] Server Firebase API key rejected; retrying with fallback key.", logPayload);
                continue;
            }

            console.error("[AuthVerify] Firebase ID token verification failed:", logPayload);

            if (diag.isApiKeyError) {
                const err = new Error("Server Firebase authentication configuration error. Please contact support.");
                err.status = 500;
                err.code = "FIREBASE_API_KEY_INVALID";
                throw err;
            }

            if (lookupRes.status >= 500) {
                const err = new Error("Authentication service is temporarily unavailable. Please retry.");
                err.status = 503;
                err.code = "FIREBASE_AUTH_UPSTREAM_ERROR";
                throw err;
            }

            const err = new Error("Invalid or expired Firebase session. Please sign in again.");
            err.status = 401;
            throw err;
        }

        if (lastApiKeyFailure) {
            console.info("[AuthVerify] Fallback Firebase API key verified user session cleanly.", {
                fallbackKeySource: candidate.source,
                fallbackKeyHint: maskApiKeyHint(candidate.key),
                expectedProjectId: FIRESTORE_PROJECT_ID
            });
        }

        let data = {};
        try {
            data = rawText ? JSON.parse(rawText) : {};
        } catch (_) {
            data = {};
        }
        const user = Array.isArray(data?.users) ? data.users[0] : null;
        if (!user || !user.localId) {
            console.error("[AuthVerify] Identity Toolkit response missing user.localId.", {
                keySource: candidate.source,
                expectedProjectId: FIRESTORE_PROJECT_ID,
                tokenSource,
                tokenSegments: tokenMeta.segments
            });
            const err = new Error("Unable to verify user identity.");
            err.status = 401;
            throw err;
        }
        return {
            uid: String(user.localId),
            email: String(user.email || "").toLowerCase(),
            emailVerified: Boolean(user.emailVerified),
            email_verified: Boolean(user.emailVerified),
            name: String(user.displayName || ""),
            phoneNumber: String(user.phoneNumber || ""),
            idToken
        };
    }

    const err = new Error("Server Firebase authentication configuration error. Please contact support.");
    err.status = 500;
    err.code = "FIREBASE_API_KEY_INVALID";
    throw err;
}

export async function resolveBookForCheckout(bookId, authToken = "", options = {}) {
    const cleanBookId = sanitizeServerString(bookId, 120);
    const cleanBookSlug = sanitizeServerString(options?.bookSlug, 150);
    const alternateIds = Array.isArray(options?.alternateBookIds)
        ? options.alternateBookIds.map((v) => sanitizeServerString(v, 120)).filter(Boolean)
        : [];
    const lookupIds = Array.from(new Set([cleanBookId, ...alternateIds].filter(Boolean)));
    if (!lookupIds.length && !cleanBookSlug) return null;

    const apiKey = getServerFirebaseApiKey();
    const headers = { "Content-Type": "application/json" };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;

    const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents`;
    let docData = null;

    for (const candidateId of lookupIds) {
        for (const col of ["books", "articles"]) {
            try {
                const url = `${base}/${col}/${encodeURIComponent(candidateId)}?key=${encodeURIComponent(apiKey)}`;
                const res = await fetch(url, { method: "GET", headers });
                if (res.ok) {
                    const json = await res.json();
                    const parsed = decodeRestDocument(json, candidateId);
                    if (parsed) {
                        docData = { ...(docData || {}), ...parsed };
                        if (Number(parsed.price) > 0) break;
                    }
                }
            } catch (_) {}
        }
        if (Number(docData?.price) > 0) break;
    }

    const slugCandidates = Array.from(new Set([cleanBookSlug, cleanBookId].filter(Boolean)));
    if ((!docData || !(Number(docData.price) > 0)) && slugCandidates.length) {
        for (const slugCandidate of slugCandidates) {
            for (const col of ["books", "articles"]) {
                try {
                    const qRes = await fetch(`${base}:runQuery?key=${encodeURIComponent(apiKey)}`, {
                        method: "POST",
                        headers,
                        body: JSON.stringify({
                            structuredQuery: {
                                from: [{ collectionId: col }],
                                where: {
                                    compositeFilter: {
                                        op: "OR",
                                        filters: [
                                            { fieldFilter: { field: { fieldPath: "slug" }, op: "EQUAL", value: { stringValue: slugCandidate } } },
                                            { fieldFilter: { field: { fieldPath: "bookSlug" }, op: "EQUAL", value: { stringValue: slugCandidate } } }
                                        ]
                                    }
                                },
                                limit: 1
                            }
                        })
                    });
                    if (qRes.ok) {
                        const rows = await qRes.json();
                        const hit = Array.isArray(rows) ? rows.find(r => r && r.document)?.document : null;
                        if (hit) {
                            const parsed = decodeRestDocument(hit, cleanBookId || slugCandidate);
                            if (parsed) {
                                docData = { ...(docData || {}), ...parsed };
                                if (Number(parsed.price) > 0) break;
                            }
                        }
                    }
                } catch (_) {}
            }
            if (Number(docData?.price) > 0) break;
        }
    }

    const fallbackBook = Array.isArray(FALLBACK_BOOKS)
        ? FALLBACK_BOOKS.find(
            b => b && (
                lookupIds.includes(b.id) ||
                slugCandidates.includes(b.slug) ||
                slugCandidates.includes(b.bookSlug)
            )
        )
        : null;

    const merged = docData || fallbackBook ? { ...(fallbackBook || {}), ...(docData || {}) } : null;
    if (!merged) return null;

    const livePrice = Number(docData?.price);
    const fbPrice = Number(fallbackBook?.price);
    const explicitPaidMeta = Boolean(
        merged.isPremium === true ||
        /premium|paid/i.test(String(merged.category || "")) ||
        /^(PAID|PREMIUM)$/i.test(String(merged.type || merged.bookType || merged.accessType || ""))
    );
    const resolvedPrice =
        Number.isFinite(livePrice) && livePrice > 0
            ? livePrice
            : (Number.isFinite(fbPrice) && fbPrice > 0 ? fbPrice : (explicitPaidMeta ? 49 : 0));

    return {
        id: merged.id || cleanBookId,
        title: sanitizeServerString(merged.title || merged.bookName || "Premium Book", 150, "Premium Book"),
        price: resolvedPrice,
        isPremium: Boolean(merged.isPremium || explicitPaidMeta || resolvedPrice > 0)
    };
}

export async function upsertPurchaseRecord({
    uid,
    bookId,
    bookTitle,
    userEmail,
    userName,
    amount,
    currency = "INR",
    paymentId,
    orderId = "",
    source = "client_verified",
    verified = true,
    event = "",
    userIdToken = "",
    buyerName = "",
    buyerMobile = "",
    buyerPlace = "",
    buyerDistrict = ""
}) {
    const cleanUid = sanitizeServerString(uid, 150);
    const cleanBookId = sanitizeServerString(bookId, 120);
    const cleanPaymentId = sanitizeServerString(paymentId, 120);
    if (!cleanUid || !cleanBookId || !cleanPaymentId) {
        throw new Error("Missing uid, bookId, or paymentId for purchase persistence.");
    }

    const apiKey = getServerFirebaseApiKey();
    const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents`;
    const serviceToken = await getServiceAccountAccessToken().catch(() => null);
    const bearerToken = serviceToken || userIdToken;
    if (!bearerToken) {
        const err = new Error("Server authentication missing for Firestore purchase persistence.");
        err.status = 500;
        throw err;
    }

    const purchaseDocId = buildPurchaseDocId(cleanUid, cleanBookId);
    const docUrl = `${base}/purchases/${encodeURIComponent(purchaseDocId)}?key=${encodeURIComponent(apiKey)}`;
    const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bearerToken}`
    };

    // Idempotency check when reading with elevated service account credentials
    if (serviceToken) {
        try {
            const existingDocRes = await fetch(docUrl, { method: "GET", headers: authHeaders });
            if (existingDocRes.ok) {
                const existingDoc = await existingDocRes.json();
                const parsed = decodeRestDocument(existingDoc, purchaseDocId);
                if (parsed && parsed.status === "completed") {
                    return { alreadyExists: true, purchaseId: purchaseDocId };
                }
            }
        } catch (_) {}
    }

    const cleanBuyerName = sanitizeBuyerText(buyerName, 60);
    const normalizedMobile = normalizeIndianMobile(buyerMobile);
    const cleanBuyerMobile = normalizedMobile.valid ? normalizedMobile.mobile : "";
    const cleanBuyerPlace = sanitizeBuyerText(buyerPlace, 80);
    const cleanBuyerDistrict = sanitizeBuyerText(buyerDistrict, 50);

    const nowIso = new Date().toISOString();
    const fields = {
        bookId: { stringValue: cleanBookId },
        bookTitle: { stringValue: sanitizeServerString(bookTitle, 150, "Premium Book") },
        userId: { stringValue: cleanUid },
        userEmail: { stringValue: sanitizeServerString(userEmail, 150).toLowerCase() },
        userName: { stringValue: sanitizeServerString(userName, 100, "വായനക്കാരൻ") },
        buyerName: { stringValue: cleanBuyerName },
        buyerMobile: { stringValue: cleanBuyerMobile },
        buyerPlace: { stringValue: cleanBuyerPlace },
        buyerDistrict: { stringValue: cleanBuyerDistrict },
        amount: { doubleValue: Number(amount) || 0 },
        currency: { stringValue: sanitizeServerString(currency, 10, "INR").toUpperCase() },
        paymentId: { stringValue: cleanPaymentId },
        orderId: { stringValue: sanitizeServerString(orderId, 120) },
        status: { stringValue: "completed" },
        verified: { booleanValue: Boolean(verified) },
        source: { stringValue: sanitizeServerString(source, 40, "client_verified") },
        ...(event ? { event: { stringValue: sanitizeServerString(event, 60) } } : {}),
        createdAt: { timestampValue: nowIso },
        updatedAt: { timestampValue: nowIso }
    };

    // If writing using user's Firebase ID token, Firestore rule allows create (not update)
    const writeUrl = serviceToken ? docUrl : `${docUrl}&currentDocument.exists=false`;
    const writeRes = await fetch(writeUrl, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ fields })
    });

    if (!writeRes.ok) {
        const errBody = await writeRes.text().catch(() => "");
        if (writeRes.status === 409 || writeRes.status === 412) {
            return { alreadyExists: true, purchaseId: purchaseDocId };
        }
        const err = new Error(`Firestore purchase write failed (${writeRes.status}): ${errBody}`);
        err.status = 502;
        throw err;
    }

    return { alreadyExists: false, purchaseId: purchaseDocId };
}

export async function persistOrderRecord({
    orderId,
    bookId,
    bookTitle,
    uid,
    userEmail = "",
    userName = "",
    buyerName = "",
    buyerMobile = "",
    buyerPlace = "",
    buyerDistrict = "",
    amount = 0,
    amountPaise = 0,
    currency = "INR",
    status = "created",
    serviceToken = ""
}) {
    const cleanOrderId = sanitizeServerString(orderId, 120);
    const cleanUid = sanitizeServerString(uid, 150);
    const cleanBookId = sanitizeServerString(bookId, 120);
    if (!cleanOrderId || !cleanUid || !cleanBookId || !serviceToken) {
        return { stored: false };
    }

    const apiKey = getServerFirebaseApiKey();
    const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents`;
    const docUrl = `${base}/orders/${encodeURIComponent(cleanOrderId)}?key=${encodeURIComponent(apiKey)}`;
    const normalizedMobile = normalizeIndianMobile(buyerMobile);
    const nowIso = new Date().toISOString();

    const fields = {
        orderId: { stringValue: cleanOrderId },
        bookId: { stringValue: cleanBookId },
        bookTitle: { stringValue: sanitizeBuyerText(bookTitle, 150, "Premium Book") },
        userId: { stringValue: cleanUid },
        userEmail: { stringValue: sanitizeServerString(userEmail, 150).toLowerCase() },
        userName: { stringValue: sanitizeBuyerText(userName, 100, "Reader") },
        buyerName: { stringValue: sanitizeBuyerText(buyerName, 60) },
        buyerMobile: { stringValue: normalizedMobile.valid ? normalizedMobile.mobile : "" },
        buyerPlace: { stringValue: sanitizeBuyerText(buyerPlace, 80) },
        buyerDistrict: { stringValue: sanitizeBuyerText(buyerDistrict, 50) },
        amount: { doubleValue: Number(amount) || 0 },
        amountPaise: { integerValue: String(Math.round(Number(amountPaise) || 0)) },
        currency: { stringValue: sanitizeServerString(currency, 10, "INR").toUpperCase() },
        status: { stringValue: sanitizeServerString(status, 30, "created") },
        createdAt: { timestampValue: nowIso },
        updatedAt: { timestampValue: nowIso }
    };

    const res = await fetch(docUrl, {
        method: "PATCH",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${serviceToken}`
        },
        body: JSON.stringify({ fields })
    });

    return { stored: res.ok, orderId: cleanOrderId };
}
