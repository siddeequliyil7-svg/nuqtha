/**
 * NUQTHA — Social Image Serving Endpoint
 * Redirects remote HTTPS thumbnail URLs and uses a neutral fallback for inline or invalid images.
 * Supports document IDs, slugs, and parent book image inheritance across articles & books collections.
 */

import { resolveFirebaseProjectId } from "../js/firebase-project.js";
import { isExcludedPublicRecord } from "../js/public-status.js";

const FIRESTORE_PROJECT_ID = resolveFirebaseProjectId(process.env.VITE_FIREBASE_PROJECT_ID);
const FIRESTORE_API_KEY = "AIzaSyBTKoMKudzOtgv-BY5jlgs7dNl62S9e3HE";
const DEFAULT_BANNER = "https://nuqtha.vercel.app/og-cover.svg";
const DOMAIN = "https://nuqtha.vercel.app";
const ALLOWED_COLLECTIONS = new Set(["articles", "books", "authors", "categories"]);
const IMAGE_COLLECTIONS = new Set(["articles", "books"]);
const ALLOWED_REDIRECT_HOSTS = new Set([
    "firebasestorage.googleapis.com",
    "nuqtha.vercel.app",
    "nuqtha-c0900.firebasestorage.app",
    "storage.googleapis.com",
    "nuqtha-official.vercel.app"
]);
const ALLOWED_INLINE_MIMES = new Set([
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/avif"
]);

function isAllowedImageRedirectHost(hostname = "") {
    const lower = String(hostname || "").trim().toLowerCase();
    return ALLOWED_REDIRECT_HOSTS.has(lower) ||
        lower.endsWith(".public.blob.vercel-storage.com") ||
        lower.endsWith(".blob.vercel-storage.com");
}

function validateRedirectUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed) return "";
    try {
        const parsed = trimmed.startsWith("/") && !trimmed.startsWith("//")
            ? new URL(trimmed, DOMAIN)
            : new URL(trimmed);
        if (parsed.protocol !== "https:") return "";
        if (parsed.username || parsed.password) return "";
        if (!isAllowedImageRedirectHost(parsed.hostname)) return "";
        return parsed.href;
    } catch (_) {
        return "";
    }
}

function redirectSafely(res, candidateUrl = DEFAULT_BANNER) {
    const safeTarget = validateRedirectUrl(candidateUrl) || validateRedirectUrl(DEFAULT_BANNER);
    if (!safeTarget) {
        return res.status(404).send("Not found");
    }
    return res.redirect(302, safeTarget);
}

function isDocPublished(fields = {}, docId = "") {
    if (!fields || typeof fields !== "object") return false;
    if (fields.visible?.booleanValue === false) return false;
    const rawStatus = fields.status?.stringValue;
    if (typeof rawStatus !== "string") return false;
    const status = rawStatus.trim().toLowerCase();
    if (status !== "published" && status !== "approved") return false;
    const record = {
        id: docId,
        slug: fields.slug?.stringValue || "",
        bookSlug: fields.bookSlug?.stringValue || "",
        title: fields.title?.stringValue || "",
        bookTitle: fields.bookTitle?.stringValue || "",
        bookName: fields.bookName?.stringValue || "",
        type: fields.type?.stringValue || "",
        category: fields.category?.stringValue || "",
        isBook: fields.isBook?.booleanValue === true
    };
    return !isExcludedPublicRecord(record);
}

function getRemoteImage(fields) {
    for (const name of ["thumbnailUrl", "ogImage", "imageUrl", "coverImage", "coverUrl", "thumbnail", "thumbUrl", "image", "cover"]) {
        const value = fields?.[name]?.stringValue?.trim();
        const validated = validateRedirectUrl(value);
        if (validated) return validated;
    }
    return "";
}

function getInlineBase64Image(fields) {
    if (!fields) return null;
    const candidateNames = ["imageUrl", "ogImage", "thumbnailUrl", "thumbUrl", "imageBase64", "coverBase64", "coverImage", "thumbnail", "image", "cover"];
    for (const name of candidateNames) {
        const value = fields[name]?.stringValue?.trim();
        if (!value) continue;
        if (value.startsWith("data:image/")) {
            const match = value.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/s);
            if (match) {
                const mime = match[1].toLowerCase();
                if (!ALLOWED_INLINE_MIMES.has(mime)) continue;
                return {
                    mime,
                    buffer: Buffer.from(match[2].trim(), "base64")
                };
            }
        }
        if (value.length > 100 && /^[A-Za-z0-9+/=\r\n]+$/.test(value.slice(0, 100))) {
            const buf = Buffer.from(value.trim(), "base64");
            if (buf.length > 4) {
                let mime = "image/jpeg";
                if (buf[0] === 0xFF && buf[1] === 0xD8) mime = "image/jpeg";
                else if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) mime = "image/png";
                else if (buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP") mime = "image/webp";
                return { mime, buffer: buf };
            }
        }
    }
    return null;
}

function slugifyText(str = "") {
    if (!str) return "";
    return String(str)
        .normalize("NFC")
        .replace(/\u0D23\u0D4D\u200D/g, "\u0D7A")
        .replace(/\u0D28\u0D4D\u200D/g, "\u0D7B")
        .replace(/\u0D30\u0D4D\u200D/g, "\u0D7C")
        .replace(/\u0D32\u0D4D\u200D/g, "\u0D7D")
        .replace(/\u0D33\u0D4D\u200D/g, "\u0D7E")
        .replace(/\u0D15\u0D4D\u200D/g, "\u0D7F")
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\u0D00-\u0D7F]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

async function fetchArticleDoc(identifier, preferredCollection = "") {
    if (!identifier) return null;
    const cleanId = decodeURIComponent(identifier).trim();
    const cleanNoPrefix = cleanId.replace(/^(?:story|book|article)[\/\\]+/gi, "").replace(/^\/+|\/+$/g, "");

    const candidateSlugs = Array.from(new Set([
        cleanId,
        cleanNoPrefix,
        `story/${cleanNoPrefix}`,
        `book/${cleanNoPrefix}`,
        slugifyText(cleanNoPrefix),
        slugifyText(cleanId)
    ])).filter(Boolean);

    const normalizedPref = ALLOWED_COLLECTIONS.has(preferredCollection) && IMAGE_COLLECTIONS.has(preferredCollection)
        ? preferredCollection
        : "";
    const collections = normalizedPref
        ? [normalizedPref, normalizedPref === "articles" ? "books" : "articles"]
        : ["articles", "books"];

    // 1. Direct fetch by ID across articles and books (strictly published documents only)
    const isSafeDocId = Boolean(cleanId) && cleanId.length <= 200 && !cleanId.includes("/") && !cleanId.includes("..");
    if (isSafeDocId) {
        for (const col of collections) {
            if (!ALLOWED_COLLECTIONS.has(col) || !IMAGE_COLLECTIONS.has(col)) continue;
            try {
                const firestoreUrl = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/${col}/${encodeURIComponent(cleanId)}?key=${FIRESTORE_API_KEY}`;
                const response = await fetch(firestoreUrl);
                if (response.ok) {
                    const data = await response.json();
                    if (data && data.fields) {
                        return isDocPublished(data.fields, cleanId) ? data.fields : null;
                    }
                }
            } catch (_) {}
        }
    }

    // 2. Structured query with IN filter for candidate slugs across articles and books
    for (const col of collections) {
        try {
            const queryUrl = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents:runQuery?key=${FIRESTORE_API_KEY}`;
            const queryBody = {
                structuredQuery: {
                    from: [{ collectionId: col }],
                    where: {
                        compositeFilter: {
                            op: "AND",
                            filters: [
                                {
                                    fieldFilter: {
                                        field: { fieldPath: "slug" },
                                        op: "IN",
                                        value: {
                                            arrayValue: {
                                                values: candidateSlugs.map(s => ({ stringValue: s }))
                                            }
                                        }
                                    }
                                },
                                {
                                    fieldFilter: {
                                        field: { fieldPath: "status" },
                                        op: "EQUAL",
                                        value: { stringValue: "published" }
                                    }
                                }
                            ]
                        }
                    },
                    limit: 1
                }
            };
            const res = await fetch(queryUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(queryBody)
            });
            if (res.ok) {
                const results = await res.json();
                const matched = Array.isArray(results) ? results.find(r => r && r.document)?.document : null;
                const matchedId = matched?.name ? matched.name.split("/").pop() : "";
                if (matched && matched.fields && isDocPublished(matched.fields, matchedId)) return matched.fields;
            }
        } catch (_) {}
    }

    // 3. Scan recent documents across articles and books
    for (const col of collections) {
        if (!ALLOWED_COLLECTIONS.has(col) || !IMAGE_COLLECTIONS.has(col)) continue;
        try {
            const listUrl = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents:runQuery?key=${FIRESTORE_API_KEY}`;
            const res = await fetch(listUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    structuredQuery: {
                        from: [{ collectionId: col }],
                        where: {
                            fieldFilter: {
                                field: { fieldPath: "status" },
                                op: "EQUAL",
                                value: { stringValue: "published" }
                            }
                        },
                        limit: 100
                    }
                })
            });
            if (res.ok) {
                const results = await res.json();
                const documents = (results || []).map(result => result.document).filter(Boolean);
                if (documents.length) {
                    const targetSlug = slugifyText(cleanNoPrefix);
                    for (const doc of documents) {
                        const fields = doc.fields || {};
                        const titleSlug = slugifyText(fields.title?.stringValue || "");
                        const docId = doc.name ? doc.name.split("/").pop() : "";
                        if (!isDocPublished(fields, docId)) continue;
                        const itemSlug = fields.slug?.stringValue || "";
                        const itemNoPrefix = itemSlug.split("/").pop();

                        if (
                            candidateSlugs.includes(itemSlug) ||
                            itemNoPrefix === cleanNoPrefix ||
                            itemNoPrefix === targetSlug ||
                            itemSlug.endsWith(`/${cleanNoPrefix}`) ||
                            itemSlug.endsWith(`/${targetSlug}`) ||
                            titleSlug === targetSlug ||
                            docId === cleanId ||
                            docId === cleanNoPrefix
                        ) {
                            return fields;
                        }
                    }
                }
            }
        } catch (_) {}
    }

    return null;
}

export default async function handler(req, res) {
    let rawId = (req.query?.id || req.query?.slug || req.query?.articleId || "").trim();
    let preferredCol = (req.query?.col || "").trim();

    // Fallback URL query parsing if req.query is incomplete
    if ((!rawId || !preferredCol) && req.url) {
        try {
            const u = new URL(req.url, DOMAIN);
            if (!rawId) {
                rawId = (u.searchParams.get("id") || u.searchParams.get("slug") || u.searchParams.get("articleId") || "").trim();
            }
            if (!preferredCol) {
                preferredCol = (u.searchParams.get("col") || "").trim();
            }
        } catch (_) {}
    }

    if (!rawId) {
        return redirectSafely(res, DEFAULT_BANNER);
    }

    try {
        const fields = await fetchArticleDoc(rawId, preferredCol);
        if (!fields) {
            return redirectSafely(res, DEFAULT_BANNER);
        }

        let rawImage = getRemoteImage(fields);
        let inlineImage = getInlineBase64Image(fields);

        // If chapter has no own image, fallback to parent book (published parent books only)
        if (!rawImage && !inlineImage && (fields.bookId?.stringValue || fields.bookName?.stringValue || fields.parentBookId?.stringValue)) {
            const parentKey = fields.parentBookId?.stringValue || fields.bookId?.stringValue || fields.bookName?.stringValue;
            const bookFields = await fetchArticleDoc(parentKey);
            if (bookFields) {
                rawImage = getRemoteImage(bookFields);
                if (!rawImage) {
                    inlineImage = getInlineBase64Image(bookFields);
                }
            }
        }

        // If it's a validated HTTPS URL on an allowlisted host, redirect directly
        if (rawImage) {
            const validTarget = validateRedirectUrl(rawImage);
            if (validTarget) {
                return redirectSafely(res, validTarget);
            }
        }

        if (inlineImage) {
            res.setHeader("Content-Type", inlineImage.mime);
            res.setHeader("Content-Length", inlineImage.buffer.length);
            res.setHeader("X-Content-Type-Options", "nosniff");
            res.setHeader("Cache-Control", "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400");
            return res.status(200).send(inlineImage.buffer);
        }

        return redirectSafely(res, DEFAULT_BANNER);
    } catch (err) {
        console.error("[api/image] Error serving image:", err);
        return redirectSafely(res, DEFAULT_BANNER);
    }
}
