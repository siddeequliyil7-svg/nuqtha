/**
 * NUQTHA Author Service
 * Handles author profile fetching, Unicode normalization, avatar resolution, and robust caching
 */
import { collection, getDocs } from "../firebase-config.js";
import {
    AUTHORS_CACHE_KEY,
    AUTHORS_CACHE_TTL_MS,
    PRIORITY_BACKGROUND,
    checkIsRateLimited,
    dedupeInFlight,
    enqueueFirestoreTask,
    markFirestoreRateLimited,
    readTtlCache,
    writeTtlCache
} from "./firestore-cache.js";

export const PRIMARY_AUTHORS = [
    {
        name: "സയ്യിദ് സൽമാൻ അദനി കരിപ്പൂർ",
        role: "FOUNDING EDITOR · സ്ഥാപക പത്രാധിപർ",
        slug: "സയ്യിദ്-സൽമാൻ-അദനി-കരിപ്പൂർ",
        bio: "NUQTHA സ്ഥാപക പത്രാധിപർ, ചരിത്ര-സാഹിത്യ ഗവേഷകൻ, എഴുത്തുകാരൻ.",
        photoUrl: "/assets/authors/sayyid-salman-adani.webp"
    },
    {
        name: "സുലൈമാൻ ഫൈസി കിഴിശ്ശേരി",
        role: "CHIEF EDITOR · മുഖ്യ പത്രാധിപർ",
        slug: "സുലൈമാൻ-ഫൈസി-കിഴിശ്ശേരി",
        bio: "ഇസ്ലാമിക ചരിത്ര പണ്ഡിതൻ, പ്രഭാഷകൻ, NUQTHA മുഖ്യ പത്രാധിപർ.",
        photoUrl: "/assets/authors/sulaiman-faizy-kizhisery.jpg"
    }
];

/**
 * Normalizes Malayalam text to canonical Unicode NFC and converts legacy decomposed chillu sequences
 * to atomic chillu characters for consistent string comparisons and slug generation.
 */
export function cleanMalayalamText(str) {
    if (!str) return '';
    return String(str)
        .normalize('NFC')
        .replace(/(?:കേട്ടെഴുത്ത്|തയ്യാറാക്കിയത്|രചന|പത്രാധിപർ|author|scribe)\s*[:\-]?\s*/gi, '')
        .replace(/\u0D23\u0D4D\u200D/g, '\u0D7A') // ൺ
        .replace(/\u0D28\u0D4D\u200D/g, '\u0D7B') // ൻ
        .replace(/\u0D30\u0D4D\u200D/g, '\u0D7C') // ർ
        .replace(/\u0D32\u0D4D\u200D/g, '\u0D7D') // ൽ
        .replace(/\u0D33\u0D4D\u200D/g, '\u0D7E') // ൾ
        .replace(/\u0D15\u0D4D\u200D/g, '\u0D7F') // ൿ
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .trim()
        .toLowerCase();
}

/**
 * Generates clean, URL-safe slugs for Malayalam and English text.
 */
export function slugifyAuthor(text) {
    if (!text) return '';
    return cleanMalayalamText(text)
        .replace(/[^a-z0-9\u0D00-\u0D7F]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

/**
 * Safely decodes URL parameters without throwing URIError.
 */
export function safeDecodeParam(val) {
    if (!val) return '';
    try {
        return decodeURIComponent(val).trim();
    } catch (e) {
        try {
            return unescape(val).trim();
        } catch (e2) {
            return String(val).trim();
        }
    }
}

/**
 * Checks if an article's author matches a target author identifier (name, slug, or ID).
 * Handles partial names, prefix matching, and collaborative author strings (e.g. "author കേട്ടെഴുത്ത്: scribe").
 */
export function isAuthorMatch(artAuthor, targetIdentifier) {
    if (!artAuthor || !targetIdentifier) return false;
    const aClean = cleanMalayalamText(artAuthor);
    const tClean = cleanMalayalamText(targetIdentifier);
    const aSlug = slugifyAuthor(artAuthor);
    const tSlug = slugifyAuthor(targetIdentifier);

    if (aSlug === tSlug) return true;
    if (aClean === tClean) return true;

    // Word array comparison
    const tCleanWords = tClean.replace(/-/g, ' ').split(/\s+/).filter(Boolean);
    const aCleanWords = aClean.replace(/-/g, ' ').split(/\s+/).filter(Boolean);

    // If key distinguishing words match (e.g., "സുലൈമാൻ" and "കിഴിശ്ശേരി")
    if (tCleanWords.length >= 2 && tCleanWords.every(w => aClean.includes(w))) return true;
    if (aCleanWords.length >= 2 && aCleanWords.every(w => tClean.includes(w))) return true;

    if (aSlug.startsWith(tSlug + '-') || tSlug.startsWith(aSlug + '-')) return true;
    if (aClean.includes(tClean) || tClean.includes(aClean)) return true;

    return false;
}

let cachedAuthorsMap = null;
let cachedAuthorsSavedAt = 0;

function readAuthorsFromStorage({ allowExpired = false } = {}) {
    const hit = readTtlCache(AUTHORS_CACHE_KEY, AUTHORS_CACHE_TTL_MS, {
        allowExpired,
        validate: val => val && typeof val === "object" && Object.keys(val).length > 0
    });
    if (hit && hit.data) {
        return { authors: hit.data, savedAt: hit.savedAt, expired: hit.expired };
    }
    return null;
}

/**
 * Fetches all author profiles from Firestore (with memory + sessionStorage + localStorage TTL cache & deduplication).
 * Populates cache and returns a map keyed by slug and normalized name.
 */
export async function getAuthorsMap(db) {
    if (cachedAuthorsMap && Object.keys(cachedAuthorsMap).length > 0 &&
        (Date.now() - cachedAuthorsSavedAt < AUTHORS_CACHE_TTL_MS || checkIsRateLimited({ scope: "background" }))) {
        return cachedAuthorsMap;
    }

    const stored = readAuthorsFromStorage({ allowExpired: true });
    if (stored && stored.authors) {
        cachedAuthorsMap = stored.authors;
        cachedAuthorsSavedAt = stored.savedAt || Date.now();
        if (!stored.expired || checkIsRateLimited({ scope: "background" })) {
            return cachedAuthorsMap;
        }
        // Only refresh in background when TTL actually expired and not rate-limited
        fetchAuthorsNetwork(db).catch(() => {});
        return cachedAuthorsMap;
    }

    return await fetchAuthorsNetwork(db);
}

function buildBaseAuthorsMap() {
    const authors = {};
    PRIMARY_AUTHORS.forEach(p => {
        authors[p.slug] = { ...p };
        authors[cleanMalayalamText(p.name)] = { ...p };
        authors[slugifyAuthor(p.name)] = { ...p };
    });

    const salman = PRIMARY_AUTHORS[0];
    authors["സയ്യിദ് സൽമാൻ"] = salman;
    authors["സയ്യിദ്-സൽമാൻ"] = salman;
    authors["sayyid-salman"] = salman;
    authors["sayyid salman"] = salman;
    authors[cleanMalayalamText("സയ്യിദ് സൽമാൻ")] = salman;

    const sulaaiman = PRIMARY_AUTHORS[1];
    authors["സുലൈമാൻ ഫൈസി"] = sulaaiman;
    authors["സുലൈമാൻ-ഫൈസി"] = sulaaiman;
    authors[cleanMalayalamText("സുലൈമാൻ ഫൈസി")] = sulaaiman;
    return authors;
}

function mergeAuthorDocsIntoMap(authors, docs) {
    if (!Array.isArray(docs)) return authors;
    docs.forEach(d => {
        if (!d || typeof d !== "object") return;
        const docId = String(d.id || d.slug || d.name || "").trim();
        if (!docId && !d.name) return;
        const docName = d.name || docId.replace(/-/g, ' ');
        const slug = slugifyAuthor(d.slug || docId || docName);
        const normName = cleanMalayalamText(docName);

        // Prefer high-speed local asset photo for primary authors and strip oversized inline base64 strings
        let photoUrl = String(d.photoUrl || "").trim();
        if (!photoUrl || /^data:/i.test(photoUrl)) {
            const primaryMatch = PRIMARY_AUTHORS.find(p => isAuthorMatch(docName, p.name) || isAuthorMatch(slug, p.slug));
            if (primaryMatch && primaryMatch.photoUrl) {
                photoUrl = primaryMatch.photoUrl;
            } else if (/^data:/i.test(photoUrl) && photoUrl.length > 2048) {
                photoUrl = "";
            }
        }

        const authorObj = {
            id: docId || slug,
            name: docName,
            role: d.role || "CONTRIBUTOR · എഴുത്തുകാരൻ",
            photoUrl: photoUrl,
            bio: d.bio || "",
            slug: slug
        };
        if (slug) authors[slug] = authorObj;
        if (normName) authors[normName] = authorObj;
        if (d.id) authors[d.id] = authorObj;
    });
    return authors;
}

/**
 * Seeds the in-memory and TTL author caches from already-fetched feed data (e.g. /api/home-feed)
 * so pages do not issue duplicate or unauthenticated client Firestore /documents/authors calls.
 */
export function seedAuthorsMap(authorsList = [], { persist = true } = {}) {
    const base = cachedAuthorsMap && typeof cachedAuthorsMap === "object"
        ? { ...buildBaseAuthorsMap(), ...cachedAuthorsMap }
        : buildBaseAuthorsMap();
    const merged = mergeAuthorDocsIntoMap(base, authorsList);
    cachedAuthorsMap = merged;
    cachedAuthorsSavedAt = Date.now();
    if (persist) {
        writeTtlCache(AUTHORS_CACHE_KEY, merged, { maxBytes: 250 * 1024 });
    }
    return merged;
}

async function fetchAuthorsNetwork(db) {
    return dedupeInFlight("firestore:authorsMap", async () => {
        const authors = buildBaseAuthorsMap();
        const docs = [];
        const isTestRunner = typeof window !== "undefined" && Boolean(window.mocha);
        const isHttpBrowser = typeof window !== "undefined" &&
            typeof location !== "undefined" &&
            /^https?:$/i.test(String(location?.protocol || "")) &&
            !isTestRunner;

        // 1. On live HTTP origins, read edge-cached authors from /api/home-feed to avoid direct /documents/authors 403s
        if (isHttpBrowser) {
            try {
                const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
                const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
                const res = await fetch("/api/home-feed", {
                    headers: { Accept: "application/json" },
                    signal: controller?.signal
                });
                if (timer) clearTimeout(timer);
                if (res && res.ok) {
                    const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
                    if (contentType.includes("application/json")) {
                        const data = await res.json();
                        if (Array.isArray(data?.authors)) {
                            docs.push(...data.authors);
                        }
                    }
                }
            } catch (_) {}
        } else if (db && !checkIsRateLimited({ scope: "background" })) {
            // Non-HTTP / test environments may pass a mock Firestore instance
            try {
                const sdkPromise = enqueueFirestoreTask(
                    () => getDocs(collection(db, "authors")),
                    { priority: PRIORITY_BACKGROUND }
                );
                const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout")), 3500));
                const snap = await Promise.race([sdkPromise, timeoutPromise]);
                snap.forEach(d => {
                    docs.push({ id: d.id, ...d.data() });
                });
            } catch (err) {
                const msg = String(err?.code || err?.message || "").toLowerCase();
                if (msg.includes("429") || msg.includes("resource-exhausted") || msg.includes("quota")) {
                    markFirestoreRateLimited(30000, { scope: "background" });
                }
            }
        }

        mergeAuthorDocsIntoMap(authors, docs);
        cachedAuthorsMap = authors;
        cachedAuthorsSavedAt = Date.now();
        writeTtlCache(AUTHORS_CACHE_KEY, authors, { maxBytes: 250 * 1024 });

        return authors;
    });
}

/**
 * Finds an author profile by author name, slug, or partial match.
 */
export function findAuthorInMap(authorName, authorsMap) {
    if (!authorName) return null;
    const slug = slugifyAuthor(authorName);
    const clean = cleanMalayalamText(authorName);

    if (authorsMap && typeof authorsMap === "object") {
        if (authorsMap[slug]) return authorsMap[slug];
        if (authorsMap[clean]) return authorsMap[clean];

        for (const key of Object.keys(authorsMap)) {
            if (isAuthorMatch(authorName, key)) {
                return authorsMap[key];
            }
        }
    }

    // Direct fallback to PRIMARY_AUTHORS
    for (const p of PRIMARY_AUTHORS) {
        if (isAuthorMatch(authorName, p.name) || isAuthorMatch(authorName, p.slug)) {
            return p;
        }
    }

    return null;
}

/**
 * Retrieves an author's photoUrl if available.
 */
export function getAuthorPhoto(authorName, authorsMap) {
    const profile = findAuthorInMap(authorName, authorsMap);
    if (profile && profile.photoUrl) return profile.photoUrl;
    if (authorName && typeof authorName === "string" && authorName.trim()) {
        return `https://ui-avatars.com/api/?name=${encodeURIComponent(authorName.trim())}&background=923e1b&color=fff&size=128&bold=true`;
    }
    return "";
}
