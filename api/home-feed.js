/**
 * NUQTHA — Lean Public Home Feed Endpoint (/api/home-feed)
 * Serves published articles, books, categories, lightweight authors, and settings/meta in 1 request.
 * Zero base64 image payloads or article bodies are sent to the browser:
 * - HTTPS Storage / remote URLs are preserved directly as thumbUrl/imageUrl.
 * - Legacy base64-only documents are rewritten to edge-cacheable /api/image?col=...&id=...&v=... URLs.
 */

import { resolveFirebaseProjectId } from "../js/firebase-project.js";
import { filterPublicCollections } from "../js/public-status.js";

const FIRESTORE_PROJECT_ID = resolveFirebaseProjectId(process.env.VITE_FIREBASE_PROJECT_ID);
const FIRESTORE_API_KEY = "AIzaSyBTKoMKudzOtgv-BY5jlgs7dNl62S9e3HE";
const REST_BASE = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(FIRESTORE_PROJECT_ID)}/databases/(default)/documents`;
const ALLOWED_HOME_COLLECTIONS = new Set(["articles", "books", "authors", "categories"]);

const HOME_IMAGE_FIELDS = [
    "thumbUrl", "thumbnailUrl", "thumbnail", "thumb",
    "imageUrl", "coverUrl", "coverImage", "cover", "coverPhoto",
    "featuredImage", "image", "photo", "banner", "media", "ogImage"
];

const HOME_SELECT_FIELDS = [
    "title", "author", "authorName", "authorId", "authorPhoto",
    "category", "categoryId", "categorySlug", "status", "type", "isBook", "isChapter",
    "isPremium", "bookType", "price", "priority", "placement", "order", "date",
    "publishDate", "publishedAt", "createdAt", "updatedAt", "slug", "bookSlug", "bookId",
    "parentBookId", "bookName", "bookTitle", "book", "playlistName", "chapterIndex", "volume", "issue",
    "excerpt", "storedExcerpt", "hasCustomExcerpt",
    "visible", "description", "introduction", "intro", "summary", "pages", "color", "tags",
    "chapters", "articleIds", "titleColor", "contentColor",
    "readTime", "accessType", "leadTitle", "featuredTitle", "fontSize",
    ...HOME_IMAGE_FIELDS
];

function decodeValue(value) {
    if (!value || typeof value !== "object") return value;
    if ("nullValue" in value) return null;
    if ("stringValue" in value) return value.stringValue;
    if ("integerValue" in value) return Number(value.integerValue);
    if ("doubleValue" in value) return Number(value.doubleValue);
    if ("booleanValue" in value) return value.booleanValue;
    if ("timestampValue" in value) return value.timestampValue;
    if ("referenceValue" in value) return value.referenceValue;
    if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeValue);
    if ("mapValue" in value) return decodeFields(value.mapValue.fields || {});
    return value;
}

function decodeFields(fields) {
    return Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, decodeValue(value)]));
}

function normalizeImageString(val) {
    if (!val) return "";
    if (typeof val === "string") return val.trim();
    if (typeof val === "object") {
        for (const k of ["url", "src", "href", "imageUrl", "thumbUrl", "thumbnailUrl", "coverUrl", "downloadURL"]) {
            if (typeof val[k] === "string" && val[k].trim()) return val[k].trim();
        }
    }
    return "";
}

function isStaticFallbackUrl(url) {
    return /(?:^|\/)(?:cover|article)-placeholder\.svg(?:[?#].*)?$/i.test(String(url || "").trim());
}

function isRemoteHttpUrl(url) {
    return /^(?:https:\/\/|\/(?!\/))/i.test(url) && !isStaticFallbackUrl(url);
}

function isDataImage(url) {
    const s = String(url || "").trim();
    return /^data:image\//i.test(s) || (s.length > 100 && /^[A-Za-z0-9+/=\r\n]+$/.test(s.slice(0, 100)));
}

function toTimestampMs(val) {
    if (!val) return 0;
    if (typeof val === "number" && Number.isFinite(val)) return val;
    const ms = Date.parse(String(val));
    return Number.isFinite(ms) ? ms : 0;
}

function compactExcerpt(doc) {
    const raw = String(doc.excerpt || doc.storedExcerpt || doc.description || doc.introduction || doc.intro || doc.summary || "")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
        .replace(/:::highlight[\s\S]*?:::/g, " ")
        .replace(/<[^>]*>/g, " ")
        .replace(/[*_`>#]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (!raw) return "";
    return raw.length > 200 ? `${raw.slice(0, 197).trim()}…` : raw;
}

function slimRecordForHome(rawDoc, id, collectionName) {
    let remoteFull = "";
    let remoteThumb = "";
    let hasInlineBase64 = false;

    for (const field of ["thumbUrl", "thumbnailUrl", "thumbnail", "thumb"]) {
        const val = normalizeImageString(rawDoc[field]);
        if (!val || isStaticFallbackUrl(val)) continue;
        if (isRemoteHttpUrl(val)) {
            remoteThumb = val;
            break;
        }
        if (isDataImage(val)) hasInlineBase64 = true;
    }

    for (const field of ["imageUrl", "coverUrl", "coverImage", "cover", "coverPhoto", "featuredImage", "image", "photo", "banner", "media", "ogImage"]) {
        const val = normalizeImageString(rawDoc[field]);
        if (!val || isStaticFallbackUrl(val)) continue;
        if (isRemoteHttpUrl(val)) {
            remoteFull = val;
            break;
        }
        if (isDataImage(val)) hasInlineBase64 = true;
    }

    const versionMs = toTimestampMs(rawDoc.updatedAt || rawDoc.publishedAt || rawDoc.createdAt);
    const vSuffix = versionMs > 0 ? `&v=${versionMs}` : "";
    const proxyEndpointUrl = `/api/image?col=${encodeURIComponent(collectionName)}&id=${encodeURIComponent(id)}${vSuffix}`;

    const finalFull = remoteFull || remoteThumb || (hasInlineBase64 ? proxyEndpointUrl : "");
    const finalThumb = remoteThumb || remoteFull || (hasInlineBase64 ? proxyEndpointUrl : "");
    const resolvedStatus = rawDoc.status
        ? String(rawDoc.status).trim().toLowerCase()
        : (rawDoc.visible === false ? "draft" : "published");

    const out = {
        id,
        status: resolvedStatus,
        _imageCollection: collectionName,
        _imageDocId: id,
        _hasAnyImageField: Boolean(finalFull || finalThumb || hasInlineBase64),
        _hasDeferredImage: false
    };

    const copyKeys = [
        "title", "author", "authorName", "authorId",
        "category", "categoryId", "categorySlug", "type", "isBook", "isChapter",
        "isPremium", "bookType", "price", "priority", "placement", "order", "date",
        "publishDate", "publishedAt", "createdAt", "updatedAt", "slug", "bookSlug", "bookId",
        "parentBookId", "bookName", "bookTitle", "book", "playlistName", "chapterIndex",
        "volume", "issue", "visible", "color", "tags", "chapters", "articleIds",
        "titleColor", "contentColor", "readTime", "accessType", "leadTitle", "featuredTitle", "fontSize"
    ];

    for (const key of copyKeys) {
        const val = rawDoc[key];
        if (val !== undefined && val !== null && val !== "") {
            out[key] = val;
        }
    }

    const authorPhoto = normalizeImageString(rawDoc.authorPhoto);
    if (authorPhoto && isRemoteHttpUrl(authorPhoto)) {
        out.authorPhoto = authorPhoto;
    }

    const shortExcerpt = compactExcerpt(rawDoc);
    if (shortExcerpt) out.excerpt = shortExcerpt;

    if (finalFull) out.imageUrl = finalFull;
    if (finalThumb) {
        out.thumbUrl = finalThumb;
        out.thumbnailUrl = finalThumb;
    }

    return out;
}

async function runHomeCollectionQuery(collectionName, publishedOnly = true) {
    if (!ALLOWED_HOME_COLLECTIONS.has(collectionName) || (collectionName !== "articles" && collectionName !== "books")) {
        throw new Error(`Disallowed collection access: ${collectionName}`);
    }
    const structuredQuery = {
        from: [{ collectionId: collectionName }],
        select: { fields: HOME_SELECT_FIELDS.map(fieldPath => ({ fieldPath })) },
        ...(publishedOnly ? {
            where: {
                fieldFilter: {
                    field: { fieldPath: "status" },
                    op: "IN",
                    value: {
                        arrayValue: {
                            values: [
                                { stringValue: "published" },
                                { stringValue: "approved" }
                            ]
                        }
                    }
                }
            }
        } : {}),
        limit: 1000
    };

    const res = await fetch(`${REST_BASE}:runQuery?key=${encodeURIComponent(FIRESTORE_API_KEY)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ structuredQuery })
    });
    if (!res.ok) {
        throw new Error(`Firestore query failed (${res.status}) for ${collectionName}`);
    }
    const rows = await res.json();
    return (Array.isArray(rows) ? rows : [])
        .map(row => row?.document)
        .filter(Boolean)
        .map(doc => slimRecordForHome(decodeFields(doc.fields || {}), doc.name.split("/").pop(), collectionName))
        .filter(item => (item.status === "published" || item.status === "approved") && item.visible !== false);
}

async function fetchMetaDoc() {
    try {
        const res = await fetch(`${REST_BASE}/settings/meta?key=${encodeURIComponent(FIRESTORE_API_KEY)}`);
        if (res.status === 404) return { articlesVersion: 0, versionTs: 0, metaUpdatedAtMs: 0, exists: false };
        if (!res.ok) return null;
        const json = await res.json();
        const fields = decodeFields(json.fields || {});
        const articlesVersion = Number(fields.articlesVersion) || 0;
        const versionTs = Number(fields.versionTs) || 0;
        const metaUpdatedAtMs = toTimestampMs(fields.updatedAt) || versionTs || 0;
        return { articlesVersion, versionTs, metaUpdatedAtMs, exists: true };
    } catch (_) {
        return null;
    }
}

async function fetchCategoriesList() {
    if (!ALLOWED_HOME_COLLECTIONS.has("categories")) return [];
    try {
        const res = await fetch(`${REST_BASE}/categories?pageSize=200&key=${encodeURIComponent(FIRESTORE_API_KEY)}`);
        if (!res.ok) return [];
        const json = await res.json();
        return (json.documents || []).map(doc => {
            const id = doc.name.split("/").pop();
            const f = decodeFields(doc.fields || {});
            const rawStatus = f.status !== undefined && f.status !== null ? String(f.status).trim().toLowerCase() : "";
            if ((rawStatus && rawStatus !== "published" && rawStatus !== "approved") || f.visible === false) {
                return null;
            }
            return {
                id,
                name: typeof f.name === "string" ? f.name : "",
                slug: typeof f.slug === "string" ? f.slug : id,
                order: Number.isFinite(Number(f.order)) ? Number(f.order) : 0,
                visible: f.visible !== false
            };
        }).filter(Boolean);
    } catch (_) {
        return [];
    }
}

async function fetchAuthorsLean() {
    if (!ALLOWED_HOME_COLLECTIONS.has("authors")) return [];
    try {
        const res = await fetch(`${REST_BASE}/authors?pageSize=100&key=${encodeURIComponent(FIRESTORE_API_KEY)}`);
        if (!res.ok) return [];
        const json = await res.json();
        return (json.documents || []).map(doc => {
            const id = doc.name.split("/").pop();
            const f = decodeFields(doc.fields || {});
            const rawStatus = f.status !== undefined && f.status !== null ? String(f.status).trim().toLowerCase() : "";
            if ((rawStatus && rawStatus !== "published" && rawStatus !== "approved") || f.visible === false) {
                return null;
            }
            const photoUrl = normalizeImageString(f.photoUrl);
            return {
                id,
                name: f.name || id.replace(/-/g, " "),
                role: f.role || "",
                slug: f.slug || id,
                bio: f.bio || "",
                photoUrl: isRemoteHttpUrl(photoUrl) ? photoUrl : ""
            };
        }).filter(Boolean);
    } catch (_) {
        return [];
    }
}

export default async function handler(req, res) {
    try {
        const [articlesRes, booksRes, meta, categories, authors] = await Promise.all([
            runHomeCollectionQuery("articles", true),
            runHomeCollectionQuery("books", true).then(async list => {
                if (list.length >= 3) return list;
                const allBooks = await runHomeCollectionQuery("books", false).catch(() => []);
                const byId = new Map(list.map(b => [b.id, b]));
                allBooks.forEach(b => { if (b?.id && !byId.has(b.id)) byId.set(b.id, b); });
                return Array.from(byId.values());
            }),
            fetchMetaDoc(),
            fetchCategoriesList(),
            fetchAuthorsLean()
        ]);

        const filtered = filterPublicCollections(articlesRes, booksRes);
        const maxUpdatedAtMs = filtered.articles
            .concat(filtered.books)
            .reduce((max, item) => Math.max(max, toTimestampMs(item.updatedAt || item.publishedAt || item.createdAt)), 0);

        const body = {
            articles: filtered.articles,
            books: filtered.books,
            categories,
            authors,
            hasFirestoreContent: filtered.articles.length > 0 || filtered.books.length > 0,
            articlesLive: filtered.articles.length > 0,
            booksLive: filtered.books.length > 0,
            metaVersion: meta?.articlesVersion ?? 0,
            versionTs: meta?.versionTs ?? 0,
            metaUpdatedAtMs: meta?.metaUpdatedAtMs ?? 0,
            maxUpdatedAtMs
        };

        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=15, s-maxage=30, stale-while-revalidate=60");
        return res.status(200).send(JSON.stringify(body));
    } catch (error) {
        console.error("[api/home-feed] Failed to build lean home feed:", error);
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        return res.status(502).send(JSON.stringify({ error: "Failed to load home feed" }));
    }
}
