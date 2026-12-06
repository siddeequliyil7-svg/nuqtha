/**
 * NUQTHA — Server-Side Analytics & Firestore REST Helpers
 * Used exclusively by Vercel serverless functions (/api/track-view.js, /api/admin-analytics.js).
 *
 * Security & Privacy guarantees:
 * - Never logs or stores IP addresses or precise location data.
 * - Rejects bots, crawlers, and prerender/prefetch requests.
 * - Excludes approved admins server-side via verified Firebase ID tokens.
 * - Enforces atomic 30-minute deduplication per (itemId, viewerKey) via Firestore preconditions.
 */

import crypto from "crypto";
import {
    FIRESTORE_PROJECT_ID,
    decodeRestDocument,
    getServerFirebaseApiKey,
    getServiceAccountAccessToken,
    sanitizeServerString
} from "./server-firebase.js";

export const DEDUP_WINDOW_MS = 30 * 60 * 1000; // 30 minutes
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const RATE_LIMIT_MAX_REQUESTS = 40;
const MAX_RATE_LIMIT_BUCKETS = 5000;

const rateLimitBuckets = new Map();

const BOT_UA_PATTERN = /(?:bot|crawler|spider|slurp|mediapartners|adsbot|facebookexternalhit|facebot|whatsapp|telegrambot|twitterbot|linkedinbot|slackbot|discordbot|skypeuripreview|googlebot|bingbot|yandex|baiduspider|duckduckbot|applebot|semrush|ahrefs|mj12bot|dotbot|petalbot|bytespider|gptbot|claudebot|anthropic|oai-searchbot|perplexitybot|lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|headlesschrome|phantomjs|puppeteer|playwright|curl\/|wget\/|python-requests|python-urllib|go-http-client|node-fetch|undici|axios\/|postmanruntime|insomnia)/i;

export function getFirestoreDocsBaseUrl() {
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents`;
}

export function getFirestoreDatabaseDocPrefix() {
    return `projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents`;
}

export function buildFirestoreDocResourceName(docPath) {
    const cleanSegments = String(docPath || "")
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => encodeURIComponent(s));
    return `${getFirestoreDatabaseDocPrefix()}/${cleanSegments.join("/")}`;
}

export function buildFirestoreDocUrl(docPath) {
    const cleanSegments = String(docPath || "")
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => encodeURIComponent(s));
    const apiKey = getServerFirebaseApiKey();
    return `${getFirestoreDocsBaseUrl()}/${cleanSegments.join("/")}?key=${encodeURIComponent(apiKey)}`;
}

export function isValidFirestoreId(id) {
    return typeof id === "string" && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);
}

export function isValidDeviceKey(deviceId) {
    return typeof deviceId === "string" && deviceId.length >= 6 && deviceId.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(deviceId);
}

export function isBotOrPrefetchRequest(req) {
    const headers = req?.headers || {};
    const lowerHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
        lowerHeaders[String(k).toLowerCase()] = typeof v === "string" ? v : String(v || "");
    }

    const ua = (lowerHeaders["user-agent"] || "").trim();
    if (!ua || BOT_UA_PATTERN.test(ua)) {
        return { skip: true, reason: "bot_or_crawler" };
    }

    const purpose = `${lowerHeaders["purpose"] || ""} ${lowerHeaders["x-purpose"] || ""} ${lowerHeaders["sec-purpose"] || ""}`.toLowerCase();
    if (/(?:prefetch|prerender|preview)/.test(purpose)) {
        return { skip: true, reason: "prefetch_or_prerender" };
    }

    if ((lowerHeaders["x-moz"] || "").toLowerCase() === "prefetch") {
        return { skip: true, reason: "prefetch_or_prerender" };
    }

    if (lowerHeaders["x-middleware-prefetch"] === "1" || lowerHeaders["next-router-prefetch"] === "1") {
        return { skip: true, reason: "prefetch_or_prerender" };
    }

    return { skip: false, reason: "" };
}

export function parseCoarseDeviceLabel(userAgent = "") {
    const ua = String(userAgent || "");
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

export function getOpaqueRateLimitKey(req, viewerKey = "") {
    if (viewerKey) {
        return crypto.createHash("sha256").update(`vk:${viewerKey}`).digest("hex").slice(0, 24);
    }
    const ua = String(req?.headers?.["user-agent"] || "unknown");
    const lang = String(req?.headers?.["accept-language"] || "");
    return crypto.createHash("sha256").update(`ua:${ua}|${lang}`).digest("hex").slice(0, 24);
}

export function checkSlidingRateLimit(bucketKey, nowMs = Date.now(), maxRequests = RATE_LIMIT_MAX_REQUESTS, windowMs = RATE_LIMIT_WINDOW_MS) {
    if (!bucketKey) return { allowed: true };

    if (rateLimitBuckets.size > MAX_RATE_LIMIT_BUCKETS) {
        for (const [k, stamps] of rateLimitBuckets.entries()) {
            const recent = stamps.filter((t) => nowMs - t < windowMs);
            if (recent.length === 0) rateLimitBuckets.delete(k);
            else rateLimitBuckets.set(k, recent);
        }
    }

    const existing = rateLimitBuckets.get(bucketKey) || [];
    const active = existing.filter((ts) => nowMs - ts < windowMs);
    if (active.length >= maxRequests) {
        rateLimitBuckets.set(bucketKey, active);
        return { allowed: false, retryAfterSec: Math.ceil(windowMs / 1000) };
    }
    active.push(nowMs);
    rateLimitBuckets.set(bucketKey, active);
    return { allowed: true };
}

export function resetRateLimitBucketsForTest() {
    rateLimitBuckets.clear();
}

export function computeViewerDedupHash(itemType, itemId, viewerKey) {
    return crypto
        .createHash("sha256")
        .update(`${itemType}:${itemId}:${viewerKey}`)
        .digest("hex")
        .slice(0, 40);
}

export function getDailyDateKey(nowMs = Date.now()) {
    return new Date(nowMs).toISOString().slice(0, 10);
}

export function encodeFirestoreValue(value) {
    if (value === null || value === undefined) return { nullValue: null };
    if (typeof value === "boolean") return { booleanValue: value };
    if (typeof value === "number") {
        if (!Number.isFinite(value)) return { nullValue: null };
        if (Number.isInteger(value)) return { integerValue: String(value) };
        return { doubleValue: value };
    }
    if (typeof value === "string") return { stringValue: value };
    if (value instanceof Date) return { timestampValue: value.toISOString() };
    if (Array.isArray(value)) {
        return {
            arrayValue: {
                values: value.map((item) => encodeFirestoreValue(item))
            }
        };
    }
    if (typeof value === "object") {
        if (value.__timestampValue) {
            return { timestampValue: String(value.__timestampValue) };
        }
        return {
            mapValue: {
                fields: encodeFirestoreFields(value)
            }
        };
    }
    return { stringValue: String(value) };
}

export function encodeFirestoreFields(obj = {}) {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
        if (v === undefined) continue;
        out[k] = encodeFirestoreValue(v);
    }
    return out;
}

export async function firestoreGetDocument(docPath, bearerToken = "", fetchImpl = fetch) {
    const url = buildFirestoreDocUrl(docPath);
    const headers = { "Content-Type": "application/json" };
    if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;

    const res = await fetchImpl(url, { method: "GET", headers });
    if (res.status === 404) {
        return { exists: false, id: docPath.split("/").pop() || "", data: null, updateTime: "" };
    }
    if (!res.ok) {
        const text = await res.text().catch(() => "");
        const err = new Error(`Firestore GET ${docPath} failed (${res.status}): ${text.slice(0, 200)}`);
        err.status = res.status;
        throw err;
    }
    const json = await res.json();
    const id = docPath.split("/").pop() || "";
    return {
        exists: true,
        id,
        data: decodeRestDocument(json, id),
        updateTime: json.updateTime || ""
    };
}

export async function firestoreCommitWrites(writes = [], bearerToken = "", fetchImpl = fetch) {
    if (!Array.isArray(writes) || writes.length === 0) return { writeResults: [] };
    if (!bearerToken) {
        const err = new Error("Service account access token required for server Firestore writes.");
        err.status = 500;
        err.code = "SERVICE_ACCOUNT_MISSING";
        throw err;
    }
    const apiKey = getServerFirebaseApiKey();
    const url = `${getFirestoreDocsBaseUrl()}:commit?key=${encodeURIComponent(apiKey)}`;
    const res = await fetchImpl(url, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${bearerToken}`
        },
        body: JSON.stringify({ writes })
    });
    if (!res.ok) {
        const errText = await res.text().catch(() => "");
        const err = new Error(`Firestore commit failed (${res.status}): ${errText.slice(0, 240)}`);
        err.status = res.status;
        err.rawBody = errText;
        if (res.status === 409 || res.status === 412 || /ALREADY_EXISTS|FAILED_PRECONDITION/i.test(errText)) {
            err.isPreconditionFailed = true;
        }
        throw err;
    }
    return res.json();
}

export async function firestoreDeleteDocument(docPath, bearerToken = "", fetchImpl = fetch) {
    if (!bearerToken) {
        const err = new Error("Service account access token required for Firestore deletion.");
        err.status = 500;
        err.code = "SERVICE_ACCOUNT_MISSING";
        throw err;
    }
    const url = buildFirestoreDocUrl(docPath);
    const res = await fetchImpl(url, {
        method: "DELETE",
        headers: {
            Authorization: `Bearer ${bearerToken}`
        }
    });
    if (res.status === 404) return { deleted: false };
    if (!res.ok) {
        const text = await res.text().catch(() => "");
        const err = new Error(`Firestore DELETE ${docPath} failed (${res.status}): ${text.slice(0, 200)}`);
        err.status = res.status;
        throw err;
    }
    return { deleted: true };
}

export async function firestoreListCollection(collectionPath, bearerToken = "", { pageSize = 300, fetchImpl = fetch } = {}) {
    const cleanSegments = String(collectionPath || "")
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => encodeURIComponent(s));
    const apiKey = getServerFirebaseApiKey();
    const headers = { "Content-Type": "application/json" };
    if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;

    const docs = [];
    let pageToken = "";
    do {
        const params = new URLSearchParams({
            key: apiKey,
            pageSize: String(Math.min(300, Math.max(1, pageSize)))
        });
        if (pageToken) params.set("pageToken", pageToken);
        const url = `${getFirestoreDocsBaseUrl()}/${cleanSegments.join("/")}?${params.toString()}`;
        const res = await fetchImpl(url, { method: "GET", headers });
        if (!res.ok) {
            const text = await res.text().catch(() => "");
            const err = new Error(`Firestore list ${collectionPath} failed (${res.status}): ${text.slice(0, 200)}`);
            err.status = res.status;
            throw err;
        }
        const json = await res.json();
        const rows = Array.isArray(json.documents) ? json.documents : [];
        for (const row of rows) {
            const parsed = decodeRestDocument(row);
            if (parsed) docs.push(parsed);
        }
        pageToken = json.nextPageToken || "";
    } while (pageToken && docs.length < 2500);

    return docs;
}

export function mergeRecentViewsList(existingList = [], newEntry, maxItems = 20) {
    const list = Array.isArray(existingList) ? existingList.filter((item) => item && item.itemId) : [];
    const filtered = list.filter(
        (item) => !(String(item.itemId) === String(newEntry.itemId) && String(item.itemType || "article") === String(newEntry.itemType || "article"))
    );
    return [newEntry, ...filtered].slice(0, maxItems);
}

export async function fetchServiceAccessTokenSafe() {
    try {
        return await getServiceAccountAccessToken();
    } catch (err) {
        console.warn("[AnalyticsServer] Unable to obtain service account token:", err?.message || err);
        return null;
    }
}

export function normalizeProviderName(providerId = "") {
    const raw = String(providerId || "").toLowerCase().trim();
    if (!raw) return "google";
    if (raw.includes("google")) return "google";
    if (raw.includes("password") || raw.includes("email")) return "email";
    if (raw.includes("phone")) return "phone";
    return sanitizeServerString(raw.replace(/\.com$/i, ""), 30, "firebase");
}
