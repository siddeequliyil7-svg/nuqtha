import { safeInit } from "./js/ui-safe.js";
import { getBookChapters, filterAndSortChapters, isArticleInBook, countBookChapters, isSyntheticFallbackStubChapterId } from "./js/book-data.js";
import { getArticleCategoryId, getCategories, isValidCategoryId, mergeCategoryOptions, slugifyCategory } from "./js/category-store.js";
import { mergeBookRecords } from "./book-data.js";
import { initLibraryAdmin } from "./admin-library.js";
import { initCategoryAdmin } from "./admin-categories.js";
import { initReadingBgAdmin } from "./admin-reading-bg.js";
import {
    APPROVED_ADMIN_EMAILS,
    loadFirebaseAuth,
    mapFirebaseUser,
    safeSaveAuthUser,
    signInWithEmailPassword,
    signOutUser
} from "./js/auth-system.js";
import { runAction } from "./js/admin-actions.js";
import { addDoc, setDoc, updateDoc, deleteDoc, uploadImageDataUrl, uploadFile, getAdminWriteErrorMessage } from "./js/admin-write-guard.js";
import {
    getAdminImageFields,
    resolveAdminImageFallback,
    isPlaceholderImageUrl,
    estimateFirestoreDocumentBytes,
    MAX_SAFE_FIRESTORE_DOCUMENT_BYTES
} from "./js/admin-image-fallback.js";
import {
    FULL_IMAGE_MAX_DIM,
    FULL_IMAGE_QUALITY,
    THUMB_IMAGE_MAX_DIM,
    THUMB_IMAGE_QUALITY,
    AUTHOR_IMAGE_MAX_DIM,
    AUTHOR_IMAGE_QUALITY,
    STORAGE_CACHE_CONTROL,
    dataUrlToBlob,
    resizeImageToJpegBlob,
    prepareFullAndThumbJpegBlobs,
    buildStorageImageFields,
    uploadCoverAndThumbToStorage,
    uploadInlineContentImagesToStorage,
    inspectDocumentMigrationNeeds,
    isRemoteHttpsImageUrl,
    isInlineDataImageUrl
} from "./js/admin-storage-images.js";
import { FALLBACK_ARTICLES } from "./fallback-data.js";
import { invalidatePublicContentCaches, readArticlesListCache, writeArticlesListCache } from "./js/firestore-cache.js";
import {
    initAdminUsersAndViewAnalytics,
    refreshAdminAnalyticsData,
    setAnalyticsArticlesIndex,
    getItemViewStats,
    getBookTotalViewsSummary
} from "./js/admin-analytics.js";

const ADMIN_IMAGE_UPLOAD_TIMEOUT_MS = 22000;

function purgePublicCaches() {
    invalidatePublicContentCaches();
    try {
        const staticKeys = [
            "nuqtha_cached_articles_v16",
            "nuqtha_cached_articles_v15",
            "nuqtha_cached_articles_v12",
            "nuqtha_cached_articles",
            "nuqtha_public_collections_v1",
            "nuqtha_slug_id_map_v1",
            "nuqtha:categories:v1",
            "nuqtha:library:v5",
            "nuqtha:library:v1",
            "nuqtha_more_menu",
            "nuqtha_cached_authors",
            "nuqtha_content_meta_v1"
        ];
        staticKeys.forEach(key => {
            sessionStorage.removeItem(key);
            localStorage.removeItem(key);
        });
        [sessionStorage, localStorage].forEach(storage => {
            for (let i = storage.length - 1; i >= 0; i--) {
                const key = storage.key(i);
                if (
                    key &&
                    (key.startsWith("nuqtha_cache_book_") ||
                        key.startsWith("nuqtha_cached_articles_") ||
                        key.startsWith("nuqtha_article_doc_") ||
                        key.startsWith("nuqtha_resolved_img_"))
                ) {
                    storage.removeItem(key);
                }
            }
        });
    } catch (_) {}
}

async function uploadOptionalAdminImage(imageData, path, fallbackUrl, label, failures, fallbackDocument, fallbackImageFields = []) {
    const cleanInput = sanitizeImageUrl(imageData);
    if (cleanInput && !/^data:/i.test(cleanInput) && !/^blob:/i.test(cleanInput)) {
        return cleanInput;
    }
    if (cleanInput && /^data:image\//i.test(cleanInput) && fallbackDocument) {
        return resolveAdminImageFallback(cleanInput, fallbackUrl, fallbackDocument, fallbackImageFields);
    }
    try {
        return await uploadImageDataUrl(imageData, path, { timeoutMs: ADMIN_IMAGE_UPLOAD_TIMEOUT_MS });
    } catch (error) {
        console.warn(`[NUQTHA ADMIN] ${label} upload skipped; using compact Firestore image.`, error);
        return resolveAdminImageFallback(imageData, fallbackUrl, fallbackDocument, fallbackImageFields);
    }
}

function showOptionalImageUploadWarning(failures, recordLabel) {
    if (!failures.length) return;
    const networkFailure = failures.some(({ error }) => {
        const detail = `${error?.code || ""} ${error?.message || error}`;
        return error?.name === "TypeError" ||
            /cors|network|offline|failed to fetch|load failed|timeout|retry-limit-exceeded|network-request-failed|storage\/unknown|blob\//i.test(detail);
    });
    const labels = failures.map(({ label }) => label).join(", ");
    const reason = networkFailure
        ? " An image upload network or server configuration error may have caused this."
        : "";
    showGlobalStatus(
        `${recordLabel} metadata was saved, but the ${labels} upload failed.${reason} A safe selected image or existing image URL was kept where available.`,
        "info"
    );
}

const ADMIN_INLINE_IMAGE_FIELDS = [
    "imageUrl", "coverImage", "coverUrl", "cover", "image",
    "thumbnailUrl", "thumbnail", "thumbUrl", "thumb", "ogImage",
    "imageBase64", "coverBase64", "base64", "coverPhoto", "featuredImage"
];

function isAdminPublishedStatus(status) {
    const normalized = String(status || "").trim().toLowerCase();
    return normalized === "published" || normalized === "approved";
}

function stripInlineImageAliasData(docObj) {
    const clone = { ...(docObj || {}) };
    ADMIN_INLINE_IMAGE_FIELDS.forEach(field => {
        if (typeof clone[field] === "string" && /^data:/i.test(clone[field])) {
            clone[field] = "";
        }
    });
    return clone;
}

function buildPreservedOrStorageImageFields(fullUrl, thumbUrl = fullUrl) {
    const rawFull = sanitizeImageUrl(fullUrl);
    const cleanFull = isPlaceholderImageUrl(rawFull) ? "" : rawFull;
    const rawThumb = sanitizeImageUrl(thumbUrl);
    const cleanThumb = (isPlaceholderImageUrl(rawThumb) ? "" : rawThumb) || cleanFull;
    if (isInlineDataImageUrl(cleanFull) || isInlineDataImageUrl(cleanThumb)) {
        return {
            ...buildStorageImageFields("", ""),
            ...getAdminImageFields(cleanFull, cleanThumb)
        };
    }
    return buildStorageImageFields(cleanFull, cleanThumb);
}

function fitInlineImageDataUrl(dataUrl, maxChars = 140 * 1024) {
    if (typeof dataUrl !== "string" || !/^data:image\//i.test(dataUrl) || dataUrl.length <= maxChars) {
        return Promise.resolve(dataUrl);
    }
    if (typeof Image === "undefined" || typeof document === "undefined") {
        return Promise.resolve(dataUrl);
    }
    return new Promise(resolve => {
        const img = new Image();
        img.onerror = () => resolve(dataUrl);
        img.onload = () => {
            try {
                const canvas = document.createElement("canvas");
                const context = canvas.getContext("2d");
                if (!context) {
                    resolve(dataUrl);
                    return;
                }
                const dimensionSteps = [1200, 900, 680, 480, 360, 280];
                const qualitySteps = [0.78, 0.65, 0.52, 0.40, 0.30];
                let bestResult = dataUrl;
                for (const dim of dimensionSteps) {
                    const maxSide = Math.max(img.naturalWidth || 1, img.naturalHeight || 1);
                    const scale = Math.min(1, dim / maxSide);
                    canvas.width = Math.max(1, Math.round((img.naturalWidth || dim) * scale));
                    canvas.height = Math.max(1, Math.round((img.naturalHeight || dim) * scale));
                    context.clearRect(0, 0, canvas.width, canvas.height);
                    context.drawImage(img, 0, 0, canvas.width, canvas.height);
                    for (const quality of qualitySteps) {
                        let candidate = canvas.toDataURL("image/webp", quality);
                        const jpegCandidate = canvas.toDataURL("image/jpeg", quality);
                        if (!candidate.startsWith("data:image/webp") || jpegCandidate.length < candidate.length) {
                            candidate = jpegCandidate;
                        }
                        if (candidate.length < bestResult.length) {
                            bestResult = candidate;
                        }
                        if (candidate.length <= maxChars) {
                            resolve(candidate);
                            return;
                        }
                    }
                }
                resolve(bestResult);
            } catch (_) {
                resolve(dataUrl);
            }
        };
        img.src = dataUrl;
    });
}

function isExplicitChapterRecord(art) {
    if (!art) return false;
    return art.isChapter === true ||
        String(art.type || "").trim().toUpperCase() === "CHAPTER" ||
        String(art.category || "").trim().toLowerCase() === "chapter" ||
        (art.chapterIndex !== undefined && art.chapterIndex !== null);
}

function escapeAdminHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

function requireAdminField(input, label, minLength = 1) {
    if (String(input?.value || "").trim().length >= minLength) return;
    const error = new Error(`${label} is required${minLength > 1 ? ` (at least ${minLength} characters)` : ""}.`);
    error.field = input || undefined;
    throw error;
}

if (typeof window !== "undefined") window.scanCoverImageUrls = async function() {
    const coverFields = ["imageUrl", "coverUrl", "coverImage", "image", "thumbnailUrl", "thumbnail", "ogImage"];
    const [articleSnapshot, bookSnapshot] = await Promise.all([
        getDocs(collection(db, "articles")),
        getDocs(collection(db, "books"))
    ]);
    const documents = [
        ...articleSnapshot.docs.map(snapshot => ({ collection: "articles", id: snapshot.id, data: snapshot.data() || {} })),
        ...bookSnapshot.docs.map(snapshot => ({ collection: "books", id: snapshot.id, data: snapshot.data() || {} }))
    ];

    const loadImage = src => new Promise(resolve => {
        const image = new Image();
        const timeout = setTimeout(() => {
            image.onload = null;
            image.onerror = null;
            resolve("timeout");
        }, 12000);
        image.onload = () => {
            clearTimeout(timeout);
            resolve(image.naturalWidth > 0 ? "" : "invalid image response");
        };
        image.onerror = () => {
            clearTimeout(timeout);
            resolve("URL returned an image error");
        };
        image.src = src;
    });

    const inspectDocument = async document => {
        const documentBytes = new Blob([JSON.stringify(document.data)]).size;
        const fields = coverFields.filter(name =>
            typeof document.data[name] === "string" && document.data[name].trim()
        );
        if (!fields.length) {
            return [{
                collection: document.collection,
                id: document.id,
                title: document.data.title || document.data.bookTitle || document.data.name || "",
                field: "(none)",
                url: "",
                imageBytes: null,
                documentBytes,
                issue: "empty cover"
            }];
        }

        const results = [];
        for (const field of fields) {
            const rawUrl = document.data[field].trim();
            let reason = "";
            let imageBytes = null;
            if (/^(blob:|file:|data:)/i.test(rawUrl)) {
                if (/^data:/i.test(rawUrl)) {
                    const base64 = rawUrl.slice(rawUrl.indexOf(",") + 1);
                    const approximateBytes = Math.max(0, Math.floor(base64.length * 3 / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0));
                    imageBytes = approximateBytes;
                    reason = approximateBytes > 100 * 1024
                        ? "oversized inline data URL"
                        : "inline data URL (not a permanent Storage URL)";
                } else {
                    reason = "temporary blob or local file URL";
                }
            } else if (/^[a-z]:\\/i.test(rawUrl) || /localhost/i.test(rawUrl)) {
                reason = "local filesystem or localhost URL";
            } else if (/\/(cover-placeholder|og-cover)\.svg(?:$|[?#])/i.test(rawUrl)) {
                reason = "placeholder cover";
            } else {
                try {
                    const resolvedUrl = new URL(rawUrl, window.location.origin);
                    if (!["http:", "https:"].includes(resolvedUrl.protocol)) {
                        reason = "unsupported URL scheme";
                    } else {
                        reason = await loadImage(resolvedUrl.href);
                    }
                } catch {
                    reason = "malformed image URL";
                }
            }
            if (reason) {
                results.push({
                    collection: document.collection,
                    id: document.id,
                    title: document.data.title || document.data.bookTitle || document.data.name || "",
                    field,
                    url: rawUrl.slice(0, 180),
                    imageBytes,
                    documentBytes,
                    issue: reason
                });
            }
        }
        return results;
    };

    const findings = [];
    for (let index = 0; index < documents.length; index += 8) {
        const batch = documents.slice(index, index + 8);
        findings.push(...(await Promise.all(batch.map(inspectDocument))).flat());
    }

    console.table(findings);
    console.info(`[Cover scan] ${findings.length} cover fields need review across ${documents.length} documents.`);
    return findings;
};

function getValidBookTitle(art) {
    for (const value of [art?.title, art?.bookTitle, art?.bookName, art?.name]) {
        const title = String(value || "").normalize("NFC").trim();
        const normalizedTitle = normalizeStringClean(title);
        if (normalizedTitle && !/^(?:untitled(?: book)?|തലക്കെട്ടില്ല(?: \(untitled\))?)$/i.test(normalizedTitle)) {
            return title;
        }
    }
    return "";
}

export function isMainBook(art) {
    if (!art || !getValidBookTitle(art)) return false;
    if (isExplicitChapterRecord(art)) return false;

    const artType = (art.type || "").toString().toLowerCase().trim();
    const category = (art.category || "").toString().toLowerCase().trim();
    if (
        artType === "book" ||
        artType === "free" ||
        artType === "premium" ||
        art.isBook === true ||
        category === "book" ||
        category === "books" ||
        category === "premium book"
    ) {
        return true;
    }

    const parentBookId = String(art.parentBookId || art.bookId || "").trim();
    if (parentBookId && parentBookId !== String(art.id || "").trim()) return false;
    if (Array.isArray(art.chapters) && art.chapters.length > 0) return true;

    const title = normalizeStringClean(art.title || art.bookTitle || art.name || "");
    const bookName = normalizeStringClean(art.bookName || "");
    if (bookName && title && bookName === title) return true;
    const slug = normalizeStringClean(art.slug || "");
    const bookSlug = normalizeStringClean(art.bookSlug || "");
    return Boolean(
        (bookSlug && slug && bookSlug === slug && !art.order) ||
        ((art.volume || art.issue) && !art.order)
    );
}
window.isMainBook = isMainBook;

function isBookCatalogRecord(art) {
    if (!art || isExplicitChapterRecord(art)) return false;
    const type = String(art.type || "").trim().toUpperCase();
    const category = String(art.category || "").trim().toLowerCase();
    return ["BOOK", "FREE", "PREMIUM"].includes(type) ||
        art.isBook === true ||
        ["book", "books", "premium book"].includes(category);
}

export function isBookOrChapter(art) {
    if (!art) return false;
    if (isExplicitChapterRecord(art)) return true;
    return isMainBook(art);
}
window.isBookOrChapter = isBookOrChapter;

export function isPublishedArticle(art) {
    if (!art) return false;
    return !isExplicitChapterRecord(art) && !isMainBook(art);
}

function isExcludedAdminRecord(record) {
    if (!record || typeof record !== "object") return false;
    const id = String(record.id || "").trim();
    const slug = normalizeStringClean(record.slug || record.bookSlug || "");
    const title = normalizeStringClean(record.title || record.bookTitle || record.bookName || record.name || "");
    if ([
        "B82Bw3OHhsMnWmEB8nPV",
        "CT1yvXEEJIKiCFtpP5zW",
        "DQz4xGe5evx4dAzPT0pu",
        "dm6KW74DBcSQn3uf467X",
        "iMcQW3dyL1Es8LIL6CGg",
        "QLO71LUik9O7DTkQ7v3p",
        "imamumaarude-jeevitham",
        "badr-charitham"
    ].includes(id)) return true;
    if ([
        "columbus-history",
        "yathra",
        "srishtaavinte-drishtaantangalil-ninnu",
        "umarinte-thyaaga-jeevithavum-upadeshtaakkalum",
        "imamumaarude-jeevitham",
        "badr-charitham"
    ].includes(slug)) return true;
    if ([
        "ഇമാമുമാരുടെ ജീവിതം",
        "ഇമാമുമാരുടെ ചരിത്രം",
        "ബദ്ർ ചരിത്രം",
        "കൊളംബസ്",
        "യാത്ര"
    ].includes(title)) return true;
    const rawAuthor = normalizeStringClean(record.author || record.authorName || "").toLowerCase();
    const isBlankOrPlaceholder = !title || /^(?:untitled(?:\s+book)?|no title|തലക്കെട്ടില്ല(?:\s*\(untitled\))?)$/i.test(title);
    const hasChapters = (Array.isArray(record.chapters) && record.chapters.length > 0) ||
        (Array.isArray(record.contents) && record.contents.length > 0) ||
        (Array.isArray(record.articleIds) && record.articleIds.length > 0);
    if (rawAuthor === "nuqtha press" && isBlankOrPlaceholder && !slug && !hasChapters) return true;
    return false;
}

function scoreAdminBookRecord(record) {
    if (!record || typeof record !== "object") return 0;
    let score = 0;
    if (record._isFallback !== true) score += 25;
    const cover = getArticleImageUrl(record, "");
    if (cover) score += 40;
    if (Array.isArray(record.chapters) && record.chapters.length > 0) score += 10;
    else if (Array.isArray(record.articleIds) && record.articleIds.length > 0) score += 8;
    const summaryText = String(record.introduction || record.intro || record.excerpt || record.content || "").trim();
    if (summaryText.length > 20) score += 15;
    if (record.__adminCollection === "books") score += 10;
    if (String(record.id || "").trim() === "CCReELqC4iHBquoiwEPf") score -= 100;
    return score;
}

function mergeAdminBookPair(first, second) {
    if (!first) return second;
    if (!second) return first;
    const firstMs = parseTimestampMillis(first.updatedAt || first.publishedAt || first.createdAt);
    const secondMs = parseTimestampMillis(second.updatedAt || second.publishedAt || second.createdAt);
    const secondWins = secondMs !== firstMs
        ? secondMs > firstMs
        : scoreAdminBookRecord(second) >= scoreAdminBookRecord(first);
    const primary = secondWins ? second : first;
    const secondary = secondWins ? first : second;
    const pickText = (...vals) => {
        for (const v of vals) {
            if (typeof v === "string" && v.trim() && !/^(?:untitled|തലക്കെട്ടില്ല)/i.test(v.trim())) return v;
        }
        return "";
    };
    const coverUrl = getArticleImageUrl(primary, "") || getArticleImageUrl(secondary, "");
    const thumbnailUrl = getArticleImageUrl({
        imageUrl: primary.thumbnailUrl, coverUrl: primary.thumbnail, thumbUrl: primary.thumbUrl, thumb: primary.thumb, coverImage: primary.ogImage
    }, "") || getArticleImageUrl({
        imageUrl: secondary.thumbnailUrl, coverUrl: secondary.thumbnail, thumbUrl: secondary.thumbUrl, thumb: secondary.thumb, coverImage: secondary.ogImage
    }, "") || coverUrl;
    const imageFields = coverUrl ? getAdminImageFields(coverUrl, thumbnailUrl) : {};
    const primaryHasExplicitChapters = primary._hasExplicitChaptersField === true || Object.prototype.hasOwnProperty.call(primary, "chapters");
    const chapters = primary._isFallback !== true && primaryHasExplicitChapters
        ? (Array.isArray(primary.chapters) ? primary.chapters : [])
        : (Array.isArray(primary.chapters) && primary.chapters.length > 0
            ? primary.chapters
            : (Array.isArray(secondary.chapters) ? secondary.chapters : []));
    const mergedIds = Array.from(new Set([
        primary.id,
        secondary.id,
        ...(Array.isArray(primary._mergedBookIds) ? primary._mergedBookIds : []),
        ...(Array.isArray(secondary._mergedBookIds) ? secondary._mergedBookIds : [])
    ].filter(Boolean)));
    return {
        ...secondary,
        ...primary,
        ...imageFields,
        ...(mergedIds.length > 1 ? { _mergedBookIds: mergedIds } : {}),
        title: pickText(primary.title, primary.bookTitle, primary.bookName, secondary.title, secondary.bookTitle, secondary.bookName) || primary.title,
        bookName: pickText(primary.bookName, primary.title, secondary.bookName, secondary.title) || primary.bookName,
        author: pickText(primary.author, secondary.author) || primary.author,
        excerpt: pickText(primary.excerpt, primary.introduction, secondary.excerpt, secondary.introduction),
        introduction: pickText(primary.introduction, primary.intro, secondary.introduction, secondary.intro),
        chapters,
        type: isExplicitChapterRecord(primary) ? primary.type : (primary.type || "BOOK"),
        isBook: isExplicitChapterRecord(primary) ? primary.isBook === true : true
    };
}

function dedupeAdminRecords(records) {
    const filtered = (Array.isArray(records) ? records : []).filter(rec => rec && !isExcludedAdminRecord(rec));
    const deduped = [];
    const indexById = new Map();
    const indexBySlug = new Map();
    filtered.forEach(record => {
        const id = String(record?.id || "").trim();
        const slug = normalizeStringClean(record?.slug || record?.bookSlug || "");
        const existingIdx = (id && indexById.has(id))
            ? indexById.get(id)
            : (slug && indexBySlug.has(slug) ? indexBySlug.get(slug) : -1);
        if (existingIdx === -1) {
            const idx = deduped.length;
            deduped.push(record);
            if (id) indexById.set(id, idx);
            if (slug) indexBySlug.set(slug, idx);
        } else if (isBookCatalogRecord(record) || isBookCatalogRecord(deduped[existingIdx])) {
            deduped[existingIdx] = mergeAdminBookPair(deduped[existingIdx], record);
            if (id) indexById.set(id, existingIdx);
            if (slug) indexBySlug.set(slug, existingIdx);
        }
    });
    return deduped;
}

function getBookDocumentCollection(book) {
    return book?.__adminCollection === "books" ? "books" : "articles";
}

function getBookDocumentRef(book) {
    if (!book?.id) throw new Error("Cannot update a book without its Firestore document ID.");
    return doc(db, getBookDocumentCollection(book), String(book.id));
}

function isFirestoreNotFoundError(error) {
    if (!error) return false;
    const code = String(error.code || "").trim().toLowerCase();
    const message = String(error.message || error || "").toLowerCase();
    return code === "not-found" ||
        code === "firestore/not-found" ||
        message.includes("not-found") ||
        message.includes("no document to update");
}

function extractChapterRefId(ch) {
    if (typeof ch === "string" || typeof ch === "number") {
        const text = String(ch).trim();
        return text ? text.split("/").pop().trim() : "";
    }
    if (!ch || typeof ch !== "object") return "";
    return extractChapterRefId(
        ch.id || ch.articleId || ch.chapterId || ch.docId ||
        ch.documentId || ch.reference || ch.ref || ch.path || ""
    );
}

async function safeUpdateArticleDocIfExists(articleId, payload) {
    const cleanId = extractChapterRefId(articleId);
    if (!cleanId) return { id: "", updated: false, notFound: true };
    try {
        await updateDoc(doc(db, "articles", cleanId), payload);
        return { id: cleanId, updated: true, notFound: false };
    } catch (error) {
        if (isFirestoreNotFoundError(error)) {
            return { id: cleanId, updated: false, notFound: true };
        }
        throw error;
    }
}

async function updateExistingBookCopies(book, fields) {
    if (!book?.id) throw new Error("Cannot update a book without its Firestore document ID.");

    // The admin may edit the articles copy, while the public reader prefers books.
    const targetIds = Array.from(new Set([
        String(book.id).trim(),
        ...(Array.isArray(book._mergedBookIds) ? book._mergedBookIds.map(id => String(id || "").trim()) : [])
    ].filter(Boolean)));
    const payload = {
        ...fields,
        updatedAt: serverTimestamp()
    };
    const writePromises = [];
    for (const targetId of targetIds) {
        for (const collectionName of ["articles", "books"]) {
            writePromises.push((async () => {
                try {
                    await updateDoc(doc(db, collectionName, targetId), payload);
                    return true;
                } catch (error) {
                    if (isFirestoreNotFoundError(error)) return false;
                    throw error;
                }
            })());
        }
    }
    const results = await Promise.all(writePromises);

    if (!results.some(Boolean)) {
        throw new Error(`Book document '${book.id}' was not found in either collection.`);
    }
}

async function syncBookChapterReferences(book, chapterEntries) {
    const cleanEntries = [];
    const seenIds = new Set();
    for (const ch of (Array.isArray(chapterEntries) ? chapterEntries : [])) {
        const cleanId = extractChapterRefId(ch);
        if (!cleanId || seenIds.has(cleanId)) continue;
        seenIds.add(cleanId);
        if (ch && typeof ch === "object" && (String(ch.title || "").trim() || String(ch.content || "").trim())) {
            cleanEntries.push({ ...ch, id: cleanId });
        } else {
            cleanEntries.push(cleanId);
        }
    }
    const fields = { chapters: cleanEntries };
    if (Array.isArray(book?.articleIds)) {
        fields.articleIds = Array.from(seenIds);
    }
    return updateExistingBookCopies(book, fields);
}

"use strict";
/**
 * NUQTHA — Admin Dashboard Logic (admin.js)
 * 4-Folder Tab Architecture, Special Playlist Series Curation & Firestore Realtime Sync
 * With Strict Data Validation & Schema Sanitization
 */
import { db, firebaseConfig, collection, getDocs, getDoc, setDoc as firestoreSetDoc, doc, serverTimestamp, increment, query, orderBy, onSnapshot } from "./firebase-config.js";
import {
    validateAndSanitizeArticleForSave,
    normalizeArticleDoc,
    extractArticleContent,
    sanitizePlacement,
    sanitizePriority,
    sanitizeCategory,
    sanitizeString,
    sanitizeImageUrl,
    sanitizeUrl,
    parseTimestampMillis,
    slugifyText,
    transliterateMalayalam,
    getStoryUrl,
    getArticleImageUrl
} from "./schema-validator.js";
import {
    buildArticleUpdatePayload,
    buildUpdatedArticleLocalRecord,
    fetchFullArticleForEdit,
    hydrateArticleContentTextarea,
    resolveEditableArticleRecord
} from "./js/admin-article-editor.js";

// Helper function to sanitize slug for SEO URLs
export function generateSlug(text) {
    if (!text) return "";
    const cleanText = typeof transliterateMalayalam === "function" ? transliterateMalayalam(text) : text;
    return cleanText
        .toLowerCase()
        .trim()
        .replace(/[^\w\s-]/g, "") // Remove special characters
        .replace(/[\s_-]+/g, "-")  // Spaces & underscores to hyphens
        .replace(/^-+|-+$/g, "");  // Trim start/end hyphens
}

// Clean manually editable custom path / slug (preserves slashes for custom prefixes)
export function cleanCustomPath(text, fallbackTitle = "") {
    let clean = (text || "").trim();
    if (!clean && fallbackTitle) {
        clean = "story/" + generateSlug(fallbackTitle);
    }
    // Remove leading and trailing slashes
    clean = clean.replace(/^\/+|\/+$/g, "");
    return clean
        .toLowerCase()
        .replace(/[^\w\s\/-]/g, "") // Allow letters, numbers, hyphens, and slashes
        .replace(/[\s_]+/g, "-")    // Spaces to hyphens
        .replace(/\/{2,}/g, "/");   // Collapse multiple slashes
}
if (typeof window !== "undefined") {
    window.generateSlug = generateSlug;
    window.cleanCustomPath = cleanCustomPath;
}

// Title dynamic auto-slug generator
export function setupSlugGenerators() {
    // 1. Article Form (art-title <-> customSlug)
    const titleInput = document.getElementById("art-title");
    const slugInput = document.getElementById("customSlug");
    if (titleInput && slugInput && !slugInput.dataset.slugBound) {
        slugInput.dataset.slugBound = "true";
        titleInput.addEventListener("input", () => {
            if (!slugInput.dataset.touched) {
                slugInput.value = "story/" + generateSlug(titleInput.value);
            }
        });

        slugInput.addEventListener("input", () => {
            if (slugInput.value.trim() === "") {
                delete slugInput.dataset.touched;
            } else {
                slugInput.dataset.touched = "true";
                // 100% manually editable: allow typing any prefix/path with slashes preserved
                const raw = slugInput.value;
                slugInput.value = raw
                    .toLowerCase()
                    .replace(/[^\w\s\/-]/g, "")
                    .replace(/[\s_]+/g, "-");
            }
        });
    }

    // 2. Book Step 1 Form (book-meta-name <-> book-meta-slug)
    const bookTitleInput = document.getElementById("book-meta-name");
    const bookSlugInput = document.getElementById("book-meta-slug");
    if (bookTitleInput && bookSlugInput && !bookSlugInput.dataset.slugBound) {
        bookSlugInput.dataset.slugBound = "true";
        bookTitleInput.addEventListener("input", () => {
            if (!bookSlugInput.dataset.touched) {
                bookSlugInput.value = generateSlug(bookTitleInput.value);
            }
        });

        bookSlugInput.addEventListener("input", () => {
            if (bookSlugInput.value.trim() === "") {
                delete bookSlugInput.dataset.touched;
            } else {
                bookSlugInput.dataset.touched = "true";
                const raw = bookSlugInput.value;
                bookSlugInput.value = raw
                    .toLowerCase()
                    .replace(/[^\w\s\/-]/g, "")
                    .replace(/[\s_]+/g, "-");
            }
        });
    }

    // 3. Chapter Writer Form (bm-art-title <-> bm-customSlug)
    const chapterTitleInput = document.getElementById("bm-art-title");
    const chapterSlugInput = document.getElementById("bm-customSlug");
    if (chapterTitleInput && chapterSlugInput && !chapterSlugInput.dataset.slugBound) {
        chapterSlugInput.dataset.slugBound = "true";
        chapterTitleInput.addEventListener("input", () => {
            if (!chapterSlugInput.dataset.touched) {
                const bookSlug = (activeBookCoverDoc?.slug || generateSlug(activeBookName) || "book").replace(/^(?:book|story)\//gi, "");
                chapterSlugInput.value = `story/${bookSlug}/${generateSlug(chapterTitleInput.value)}`;
            }
        });

        chapterSlugInput.addEventListener("input", () => {
            if (chapterSlugInput.value.trim() === "") {
                delete chapterSlugInput.dataset.touched;
            } else {
                chapterSlugInput.dataset.touched = "true";
                const raw = chapterSlugInput.value;
                chapterSlugInput.value = raw
                    .toLowerCase()
                    .replace(/[^\w\s\/-]/g, "")
                    .replace(/[\s_]+/g, "-");
            }
        });
    }
}
if (typeof window !== "undefined") {
    window.setupSlugGenerators = setupSlugGenerators;
}

let editingArticleId = null; // null = create mode, string = edit mode
let activeEditingArticleRecord = null;
let activeEditingContentDraft = "";
let editArticleLoadToken = 0;
let currentArticlesList = [];
let articleStatusFilter = "published";
let bookStatusFilter = "published";
let adminArticlesUnsubscribe = null;
let adminBooksUnsubscribe = null;
let adminListenerGeneration = 0;
let adminCategoryNames = new Map();
let categoryControlsRequest = 0;
const adminCategoryOverrides = new Map();
const DEFAULT_ADMIN_CATEGORIES = [
    { slug: "history", name: "History", order: 10 },
    { slug: "study", name: "Study", order: 20 },
    { slug: "story", name: "Stories", order: 30 }
];
let submitButtonFeedbackTimer = 0;
export let safeArticles = [];
if (typeof window !== "undefined") {
    window.safeArticles = safeArticles;
}
let activeTab = "create";
let selectedBase64Image = "";
let selectedBase64Thumbnail = "";
let selectedCoverFile = null;
let selectedThumbFile = null;
let selectedAudioFile = null;
let existingArticleAudioUrl = "";
let articleAudioChanged = false;
let selectedBookCoverBase64 = "";
let selectedBookCoverFile = null;
let bookCoverChanged = false;
let bmSelectedArticleImage = "";
let bmSelectedChapterFile = null;
let bmChapterImageChanged = false;
let bmPresentationFile = null;
let bmPresentationFileName = "";
let activeBookName = "";
let activeBookAuthor = "";
let activeBookCoverDoc = null;
let activeBookChapters = [];
let originalArticleImages = { imageUrl: "", thumbnailUrl: "", ogImage: "" };
let articleImageChanged = false;
let articleThumbnailChanged = false;
let dragSrcChapterIndex = null;
let pendingInlineBase64 = "";
let compactArticlesDisplayLimit = 20;

function getAdminContentStatus(record) {
    const status = String(record?.status || "").trim().toLowerCase();
    return status || "published";
}

function syncContentStatusFilters(selector, dataAttribute, activeStatus) {
    document.querySelectorAll(selector).forEach(button => {
        const isActive = button.dataset[dataAttribute] === activeStatus;
        button.classList.toggle("active", isActive);
        button.setAttribute("aria-pressed", String(isActive));
    });
}

function invalidateAdminArticleCache() {
    purgePublicCaches();
}

async function bumpContentMetaVersion({ docId = "", action = "update" } = {}) {
    try {
        await firestoreSetDoc(doc(db, "settings", "meta"), {
            articlesVersion: increment(1),
            versionTs: Date.now(),
            updatedAt: serverTimestamp(),
            lastArticleId: String(docId || ""),
            lastAction: String(action || "update")
        }, { merge: true });
    } catch (error) {
        console.warn("[NUQTHA ADMIN] Could not bump settings/meta version counter:", error?.code || "", error?.message || error);
    }
}

let isDashboardInitialized = false;

function initAdminDashboard() {
    if (isDashboardInitialized) return;
    isDashboardInitialized = true;

    // safeInit imported from ./js/ui-safe.js

    safeInit("initTabNavigation", initTabNavigation);
    safeInit("initArticleForm", initArticleForm);
    safeInit("initFormattingToolbar", initFormattingToolbar);
    safeInit("initColorCustomizer", initColorCustomizer);
    safeInit("initImageUpload", initImageUpload);
    safeInit("initAudioUpload", initAudioUpload);
    safeInit("initPlaylistPresets", initPlaylistPresets);
    safeInit("initLayoutManagerControls", initLayoutManagerControls);
    safeInit("initPublishedSearchFilter", initPublishedSearchFilter);
    safeInit("initBookManagerSuite", initBookManagerSuite);
    safeInit("setupSlugGenerators", setupSlugGenerators);
    safeInit("listenToFirestoreArticles", listenToFirestoreArticles);
    safeInit("initAuthorManager", initAuthorManager);
    safeInit("initMoreMenuManager", initMoreMenuManager);
    safeInit("initUserAnalyticsDashboard", initUserAnalyticsDashboard);
    safeInit("initAdminUsersAndViewAnalytics", initAdminUsersAndViewAnalytics);
    window.refreshAdminViewBadges = () => {
        try {
            if (Array.isArray(currentArticlesList) && currentArticlesList.length > 0) {
                renderAdminPublishedList(currentArticlesList);
                renderAdminBooksTab(currentArticlesList);
                if (Array.isArray(activeBookChapters) && activeBookChapters.length > 0) {
                    renderBookChaptersReorderList(activeBookChapters);
                }
            }
        } catch (err) {
            console.warn("[AdminAnalytics] Failed refreshing view badges:", err);
        }
    };
    safeInit("initLibraryAdminPanel", () => {
        const root = document.getElementById("library-admin");
        if (root) initLibraryAdmin(root);
    });
    safeInit("initReadingBgAdminPanel", () => {
        const root = document.getElementById("reading-bg-admin");
        if (root) initReadingBgAdmin(root);
    });
    safeInit("initCategoryAdminPanel", () => {
        const root = document.getElementById("category-admin");
        if (root) initCategoryAdmin(root);
    });
    safeInit("initAdminCustomCategoryControls", initAdminCustomCategoryControls);
    window.addEventListener("nuqtha:categories-updated", () => void populateCategoryControls());
    void populateCategoryControls();
}

async function getAdminCategoryOptions() {
    let firestoreCategories = [];
    try {
        firestoreCategories = await getCategories();
    } catch (error) {
        console.warn("[Admin Categories] Firestore categories unavailable; using categories found in content.", error);
    }
    return mergeCategoryOptions(
        [...firestoreCategories, ...adminCategoryOverrides.values()],
        currentArticlesList,
        DEFAULT_ADMIN_CATEGORIES
    );
}

function setCategorySelectOptions(select, categories, selectedValue, preservedLabel, fallbackValue) {
    if (!select) return;
    const options = [...categories];
    let selected = String(selectedValue || select.value || "").trim();
    if (selected && !options.some(category => category.slug === selected)) {
        options.push({
            slug: selected,
            name: preservedLabel || selected,
            visible: true,
            order: Number.MAX_SAFE_INTEGER
        });
    }
    if (!selected || !options.some(category => category.slug === selected)) selected = fallbackValue || "";
    select.innerHTML = `<option value="">Select a category</option>${options.map(category =>
        `<option value="${escapeAdminHtml(category.slug)}">${escapeAdminHtml(category.name)}${category.visible === false ? " (hidden)" : ""}</option>`
    ).join("")}`;
    select.value = selected;
}

async function populateCategoryControls(
    selectedCategoryId = "",
    preservedCategoryLabel = "",
    selectedBookCategoryId = "",
    preservedBookCategoryLabel = ""
) {
    const requestId = ++categoryControlsRequest;
    const activeEditCategory = editingArticleId
        ? getStoredArticleCategory(activeEditingArticleRecord)
        : { id: "", label: "" };
    const effectiveSelectedCategoryId = selectedCategoryId ||
        (editingArticleId ? (document.getElementById("art-category")?.value || activeEditCategory.id || "") : "");
    const effectivePreservedLabel = preservedCategoryLabel ||
        (editingArticleId ? activeEditCategory.label : "");
    try {
        const categories = await getAdminCategoryOptions();
        if (requestId !== categoryControlsRequest) return;
        adminCategoryNames = new Map(categories.map(category => [category.slug, category.name]));
        const articleSelect = document.getElementById("art-category");
        const bookSelect = document.getElementById("book-meta-tag");
        const filterSelect = document.getElementById("filter-published-category");
        setCategorySelectOptions(
            articleSelect,
            categories,
            effectiveSelectedCategoryId,
            effectivePreservedLabel,
            categories[0]?.slug
        );
        const bookCategories = [...categories];
        if (!bookCategories.some(category => category.slug === "premium-book")) {
            bookCategories.push({ slug: "premium-book", name: "Premium Book", order: Number.MAX_SAFE_INTEGER, visible: true });
        }
        adminCategoryNames.set("premium-book", "Premium Book");
        setCategorySelectOptions(
            bookSelect,
            bookCategories,
            selectedBookCategoryId,
            preservedBookCategoryLabel,
            bookCategories.some(category => category.slug === "premium-book") ? "premium-book" : bookCategories[0]?.slug
        );
        if (filterSelect) {
            const selected = filterSelect.value || "ALL";
            filterSelect.innerHTML = `<option value="ALL">All categories</option>${categories.map(category => `<option value="${escapeAdminHtml(category.slug)}">${escapeAdminHtml(category.name)}</option>`).join("")}`;
            filterSelect.value = categories.some(category => category.slug === selected) ? selected : "ALL";
        }
    } catch (error) {
        console.error("[Admin Categories] Could not populate category controls.", error);
        if (requestId !== categoryControlsRequest) return;
        setCategorySelectOptions(
            document.getElementById("art-category"),
            DEFAULT_ADMIN_CATEGORIES,
            effectiveSelectedCategoryId,
            effectivePreservedLabel,
            "history"
        );
        setCategorySelectOptions(
            document.getElementById("book-meta-tag"),
            [...DEFAULT_ADMIN_CATEGORIES, { slug: "premium-book", name: "Premium Book", visible: true }],
            selectedBookCategoryId,
            preservedBookCategoryLabel,
            "premium-book"
        );
    }
}

function initAdminCustomCategoryControls() {
    [
        {
            inputId: "art-custom-category",
            selectId: "art-category",
            buttonId: "art-add-category",
            statusId: "art-category-status"
        },
        {
            inputId: "book-custom-category",
            selectId: "book-meta-tag",
            buttonId: "book-add-category",
            statusId: "book-category-status"
        }
    ].forEach(({ inputId, selectId, buttonId, statusId }) => {
        const input = document.getElementById(inputId);
        const select = document.getElementById(selectId);
        const button = document.getElementById(buttonId);
        const status = document.getElementById(statusId);
        if (!input || !select || !button || button.dataset.categoryBound === "true") return;
        button.dataset.categoryBound = "true";

        const addOrUse = async () => {
            const name = input.value.trim().replace(/\s+/g, " ");
            if (!name) {
                if (status) {
                    status.textContent = "Enter a category name first.";
                    status.classList.add("text-rose-600");
                }
                input.focus();
                return;
            }
            const slug = getCustomCategorySlug(name);
            if (!isValidCategoryId(slug)) {
                if (status) {
                    status.textContent = "This name could not be formatted as a category.";
                    status.classList.add("text-rose-600");
                }
                input.focus();
                return;
            }
            status?.classList.remove("text-rose-600");
            if (status) status.textContent = "Saving category...";

            const result = await runAction(button, async () => {
                let storedCategories = [];
                try {
                    storedCategories = await getCategories({ forceRefresh: true });
                } catch (error) {
                    console.warn("[Admin Categories] Could not check for an existing category; creating it directly.", error);
                }
                if (!storedCategories.some(category => category.slug === slug)) {
                    const order = storedCategories.reduce((max, category) => Math.max(max, category.order || 0), 0) + 10;
                    await setDoc(doc(db, "categories", slug), {
                        name,
                        slug,
                        order,
                        updatedAt: new Date().toISOString()
                    }, { merge: true });
                }
                adminCategoryOverrides.set(slug, { slug, name, visible: true });

                const articleSelect = document.getElementById("art-category");
                const bookSelect = document.getElementById("book-meta-tag");
                const articleValue = select === articleSelect ? slug : articleSelect?.value || "";
                const bookValue = select === bookSelect ? slug : bookSelect?.value || "";
                const articleLabel = select === articleSelect ? name : adminCategoryNames.get(articleValue) || articleValue;
                const bookLabel = select === bookSelect ? name : adminCategoryNames.get(bookValue) || bookValue;
                await populateCategoryControls(articleValue, articleLabel, bookValue, bookLabel);
                select.value = slug;
                input.value = "";
                if (status) {
                    status.textContent = `${name} is ready to use.`;
                    status.classList.remove("text-rose-600");
                }
                window.dispatchEvent(new CustomEvent("nuqtha:categories-updated"));
                return true;
            }, {
                loadingText: "Saving category...",
                successMsg: "Category ready to use.",
                successButtonText: "Added",
                onTimeout() {
                    if (status) {
                        status.textContent = "Category save is taking longer than usual and may still complete. Check before retrying.";
                        status.classList.remove("text-rose-600");
                    }
                }
            });
            if (!result.ok && result.error && status) {
                status.textContent = `Could not save category: ${result.error.message}`;
                status.classList.add("text-rose-600");
            }
        };

        button.addEventListener("click", addOrUse);
        input.addEventListener("input", () => {
            if (!status) return;
            status.textContent = "";
            status.classList.remove("text-rose-600");
        });
        input.addEventListener("keydown", event => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void addOrUse();
        });
    });
}

function getStoredArticleCategory(article) {
    const label = String(article?.category || article?.categorySlug || article?.categoryId || "").trim();
    return {
        id: label ? getArticleCategoryId(article) : "",
        label
    };
}

function getCustomCategorySlug(name) {
    const slug = slugifyCategory(name);
    if (isValidCategoryId(slug)) return slug;
    let hash = 2166136261;
    for (const character of name.normalize("NFC").toLowerCase()) {
        hash ^= character.codePointAt(0);
        hash = Math.imul(hash, 16777619);
    }
    return `custom-category-${(hash >>> 0).toString(36)}`;
}

function getAdminArticleCategoryName(article) {
    const categoryId = getArticleCategoryId(article);
    return adminCategoryNames.get(categoryId) || String(article?.category || categoryId || "HISTORY").trim();
}

function initPlaylistPresets() {
    const playlistInput = document.getElementById("art-playlist-name");
    document.querySelectorAll(".playlist-preset-chip").forEach(chip => {
        if (!chip) return;
        chip.addEventListener("click", () => {
            const seriesName = chip.dataset.name || chip.textContent.replace("+", "").trim();
            if (playlistInput) {
                playlistInput.value = seriesName;
                playlistInput.focus();
            }
        });
    });
}

function initAdminSecurity() {
    const authBarrier = document.getElementById("admin-auth-barrier");
    const mainWrapper = document.getElementById("admin-main-wrapper");
    const errorBox = document.getElementById("admin-login-error");
    const loginForm = document.getElementById("admin-login-form");
    const emailInput = document.getElementById("admin-login-email");
    const passwordInput = document.getElementById("admin-login-password");
    const loginButton = document.getElementById("admin-email-signin-btn");
    const logoutBtn = document.getElementById("admin-logout-btn");
    const signedInEmail = document.getElementById("admin-signed-in-email");
    const unauthorizedNotice = document.getElementById("admin-unauthorized-notice");
    const unauthorizedMsg = document.getElementById("admin-unauthorized-msg");
    const switchBtn = document.getElementById("admin-switch-btn");

    function clearDashboardSession() {
        try {
            sessionStorage.removeItem("nuqtha_admin_authenticated");
            sessionStorage.removeItem("nuqtha_admin_auth");
        } catch (error) {
            console.warn("[Admin Auth] Could not clear a stale dashboard session.", error?.name || "StorageError");
        }
    }

    function isApprovedFirebaseAdmin(user) {
        const email = String(user?.email || "").trim().toLowerCase();
        return Boolean(user?.emailVerified && APPROVED_ADMIN_EMAILS.some(approved =>
            String(approved).trim().toLowerCase() === email
        ));
    }

    function getLoginErrorMessage(error) {
        if (["auth/invalid-credential", "auth/invalid-login-credentials", "auth/user-not-found", "auth/wrong-password"].includes(error?.code)) {
            return "The email or password is incorrect.";
        }
        if (error?.code === "auth/operation-not-allowed") {
            return "Email/password sign-in is disabled. Enable the Email/Password provider in Firebase Console under Authentication > Sign-in method.";
        }
        if (error?.code === "auth/too-many-requests") {
            return "Too many sign-in attempts. Wait a few minutes and try again.";
        }
        const message = String(error?.message || error || "Unknown error.");
        return `Sign-in failed${error?.code ? ` (${error.code})` : ""}: ${message}`;
    }

    function unlock() {
        if (authBarrier) authBarrier.classList.add("hidden");
        if (mainWrapper) mainWrapper.classList.remove("hidden");
        initAdminDashboard();
    }

    function lock(unauthorizedUser = null) {
        clearDashboardSession();
        window.currentUser = unauthorizedUser || null;
        if (signedInEmail) signedInEmail.textContent = unauthorizedUser?.email || "";
        if (authBarrier) authBarrier.classList.remove("hidden");
        if (mainWrapper) mainWrapper.classList.add("hidden");

        if (unauthorizedUser) {
            if (unauthorizedNotice) unauthorizedNotice.classList.remove("hidden");
            if (unauthorizedMsg) {
                const email = String(unauthorizedUser.email || "").trim().toLowerCase();
                const isApprovedEmail = APPROVED_ADMIN_EMAILS.some(approved =>
                    String(approved).trim().toLowerCase() === email
                );
                const reason = isApprovedEmail && !unauthorizedUser.emailVerified
                    ? "This account's email is not verified. Verify it and sign in again."
                    : "This account is not an approved admin. Use an approved, verified Firebase email/password account.";
                unauthorizedMsg.textContent = `The signed-in account (${unauthorizedUser.email || unauthorizedUser.phoneNumber || unauthorizedUser.name}) cannot access admin: ${reason}`;
            }
        } else {
            if (unauthorizedNotice) unauthorizedNotice.classList.add("hidden");
        }
    }

    if (switchBtn) {
        switchBtn.addEventListener("click", () => {
            if (unauthorizedNotice) unauthorizedNotice.classList.add("hidden");
            emailInput?.focus();
        });
    }

    clearDashboardSession();
    lock();

    loadFirebaseAuth().then(({ auth, onAuthStateChanged }) => {
        onAuthStateChanged(auth, firebaseUser => {
            if (!firebaseUser) {
                lock();
                return;
            }

            const profile = mapFirebaseUser(firebaseUser);
            safeSaveAuthUser(profile);
            window.currentUser = profile;
            if (signedInEmail) signedInEmail.textContent = profile.email || "";
            if (isApprovedFirebaseAdmin(firebaseUser)) unlock();
            else lock(profile);
        });
    }).catch(error => {
        console.error("[Admin Auth] Firebase authentication could not initialize:", error);
        if (errorBox) {
            errorBox.textContent = getLoginErrorMessage(error);
            errorBox.classList.remove("hidden");
        }
    });

    if (loginForm) {
        loginForm.addEventListener("submit", async event => {
            event.preventDefault();
            if (loginButton) {
                loginButton.disabled = true;
                loginButton.classList.add("opacity-60");
                if (!loginButton.dataset.defaultText) loginButton.dataset.defaultText = loginButton.textContent.trim();
                loginButton.textContent = "Signing in...";
            }
            try {
                if (errorBox) errorBox.classList.add("hidden");
                const profile = await signInWithEmailPassword(emailInput?.value || "", passwordInput?.value || "");
                window.currentUser = profile;
                safeSaveAuthUser(profile);
                if (!isApprovedFirebaseAdmin(profile)) {
                    lock(profile);
                    return;
                }
                if (signedInEmail) signedInEmail.textContent = profile.email || "";
                if (unauthorizedNotice) unauthorizedNotice.classList.add("hidden");
                unlock();
            } catch (error) {
                console.error("[Admin Auth] Email/password sign-in failed:", error);
                if (errorBox) {
                    errorBox.textContent = getLoginErrorMessage(error);
                    errorBox.classList.remove("hidden");
                }
            } finally {
                if (loginButton) {
                    loginButton.disabled = false;
                    loginButton.classList.remove("opacity-60");
                    loginButton.textContent = loginButton.dataset.defaultText || "Sign in";
                }
            }
        });
    }

    if (logoutBtn) {
        logoutBtn.addEventListener("click", async () => {
            clearDashboardSession();
            await signOutUser();
            window.location.reload();
        });
    }
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
        initAdminSecurity();
    });
} else {
    initAdminSecurity();
}

/* ═══════════════════════════════════════════════════════════
   1. 4-FOLDER TAB NAVIGATION LOGIC
   ═══════════════════════════════════════════════════════════ */
function initTabNavigation() {
    const tabButtons = document.querySelectorAll(".admin-tab-btn");

    tabButtons.forEach(btn => {
        btn.addEventListener("click", () => {
            const tabName = btn.dataset.tab;
            if (tabName) {
                switchAdminTab(tabName);
            }
        });
    });

    // Handle jump buttons between tabs (e.g. Next / Back buttons)
    document.querySelectorAll("[data-switch-tab]").forEach(btn => {
        btn.addEventListener("click", (e) => {
            e.preventDefault();
            const targetTab = btn.dataset.switchTab;
            if (targetTab) {
                switchAdminTab(targetTab);
            }
        });
    });

    // Check URL hash on load (e.g. #tab=published, #tab=layout, #tab=book)
    const hash = window.location.hash.replace("#tab=", "").trim();
    if (["create", "book", "layout", "published", "authors", "menu", "analytics", "users", "library", "reading-bg", "categories"].includes(hash)) {
        try {
            switchAdminTab(hash);
        } catch (err) {
            console.warn("[AdminTab] Deferred initial tab switch:", err);
        }
    }
}

export function switchAdminTab(tabName) {
    activeTab = tabName;

    // Update tab buttons
    document.querySelectorAll(".admin-tab-btn").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.tab === tabName);
    });

    // Update tab panes
    document.querySelectorAll(".admin-tab-pane").forEach(pane => {
        pane.classList.toggle("active", pane.dataset.pane === tabName);
    });

    // Update window hash without scrolling
    history.replaceState(null, null, `#tab=${tabName}`);

    // Preserve and re-sync article editor state when returning to Create/Edit tab
    if (tabName === "create" && editingArticleId) {
        const contentInput = document.getElementById("art-content");
        if (contentInput && !String(contentInput.value || "").trim() && activeEditingContentDraft) {
            hydrateArticleContentTextarea(contentInput, activeEditingContentDraft, {
                editingId: editingArticleId,
                activeEditingId: editingArticleId
            });
        }
        const editNoticeBanner = document.getElementById("edit-notice-banner");
        if (editNoticeBanner) editNoticeBanner.classList.remove("hidden");
    }

    // If switching to analytics tab, refresh rendering
    if (tabName === "analytics") {
        if (typeof renderReadingActivityTable === "function") renderReadingActivityTable();
        if (typeof renderRegisteredUsersTable === "function") renderRegisteredUsersTable();
    }

    if (tabName === "users" || tabName === "analytics") {
        initAdminUsersAndViewAnalytics();
    }

    // If switching to book tab, refresh the active book overview and all articles
    if (tabName === "book") {
        initBookManagerSuite();
        updateActiveBookOverview(currentArticlesList);
        renderBookManagerCompactArticles(currentArticlesList, activeBookName);
    }

    // If switching to layout tab, refresh layout manager cards
    if (tabName === "authors") {
        renderAdminAuthorsTab();
    }

    if (tabName === "layout") {
        renderLayoutManagerList(currentArticlesList);
    }

    if (tabName === "menu") {
        if (typeof renderAdminMenuListGlobal === "function") {
            renderAdminMenuListGlobal();
        }
    }

    if (tabName === "library") {
        const root = document.getElementById("library-admin");
        if (root && !root.dataset.loaded) {
            root.dataset.loaded = "true";
            initLibraryAdmin(root);
        }
    }

    if (tabName === "categories") {
        const root = document.getElementById("category-admin");
        if (root && !root.dataset.categoriesInitialized) initCategoryAdmin(root);
    }
}

// Expose switchAdminTab globally
window.switchAdminTab = switchAdminTab;

/* ═══════════════════════════════════════════════════════════
   2. CORE ARTICLE FORM & FIRESTORE SAVE / UPDATE
   ═══════════════════════════════════════════════════════════ */
function initArticleForm() {
    const form = document.getElementById("add-article-form");
    const cancelEditBtn = document.getElementById("cancel-edit-btn");
    const editNoticeBanner = document.getElementById("edit-notice-banner");

    if (cancelEditBtn) {
        cancelEditBtn.addEventListener("click", () => {
            exitEditMode();
        });
    }

    if (form) {
        form.addEventListener("submit", e => {
            const contentStatus = e.submitter?.value === "draft" ? "draft" : "published";
            runAction(e.submitter, () => handleFormSubmit(e), {
                event: e,
                form,
                loadingText: "Saving...",
                successMsg: editingArticleId
                    ? (contentStatus === "draft" ? "Article changes saved as draft." : "Article updated successfully.")
                    : (contentStatus === "draft" ? "Article saved as draft." : "Article published successfully."),
                onTimeout() {
                    setSubmitButtonsLoading(false);
                    showGlobalStatus("Article save is taking longer than usual and may still complete. Check before retrying.", "info");
                },
                validate() {
                    requireAdminField(document.getElementById("art-title"), "Title", 2);
                    if (contentStatus === "published") {
                        if (!editingArticleId) requireAdminField(document.getElementById("art-category"), "Category");
                        requireAdminField(document.getElementById("art-author"), "Author");
                        requireAdminField(document.getElementById("art-content"), "Content", 5);
                    }
                }
            });
        });
    }

    const artContentInput = document.getElementById("art-content");
    if (artContentInput && artContentInput.dataset.draftSyncBound !== "true") {
        artContentInput.dataset.draftSyncBound = "true";
        artContentInput.addEventListener("input", () => {
            if (editingArticleId) {
                activeEditingContentDraft = artContentInput.value;
            }
        });
    }

    initAdminExcerptControls();
}

function initAdminExcerptControls() {
    const excerptInput = document.getElementById("art-excerpt");
    if (!excerptInput) return;

    excerptInput.addEventListener("input", () => {
        updateAdminExcerptUI();
    });

    // Initial pass
    updateAdminExcerptUI();
}

export function updateAdminExcerptUI() {
    const excerptInput = document.getElementById("art-excerpt");
    const countEl = document.getElementById("art-excerpt-char-count");
    const previewContainer = document.getElementById("art-excerpt-preview-container");
    const previewText = document.getElementById("art-excerpt-preview-text");
    if (!excerptInput) return;

    // Auto-grow with min-height 140px and vertical resize
    excerptInput.style.height = "auto";
    const newHeight = Math.max(140, excerptInput.scrollHeight);
    excerptInput.style.height = `${newHeight}px`;

    const val = excerptInput.value || "";
    if (countEl) {
        countEl.textContent = `${val.length} characters`;
    }

    const trimmed = val.trim();
    const hasMeaningful = trimmed.replace(/[\s\p{P}\p{S}]/gu, '').length > 0;
    if (previewContainer && previewText) {
        if (hasMeaningful) {
            previewText.textContent = trimmed;
            previewContainer.classList.remove("hidden");
        } else {
            previewText.textContent = "";
            previewContainer.classList.add("hidden");
        }
    }
}

if (typeof window !== "undefined") {
    window.updateAdminExcerptUI = updateAdminExcerptUI;
}

async function handleFormSubmit(event) {
    const contentStatus = event?.submitter?.value === "draft" ? "draft" : "published";
    const imageUploadFailures = [];
    setSubmitButtonsLoading(true);

    try {
        // Collect raw form fields
        const rawTitle = document.getElementById("art-title")?.value || "";
        const listArticle = editingArticleId
            ? currentArticlesList.find(article => article.id === editingArticleId)
            : null;
        const existingArticle = editingArticleId
            ? resolveEditableArticleRecord(listArticle, activeEditingArticleRecord, editingArticleId)
            : null;
        const existingCategory = getStoredArticleCategory(existingArticle);
        const rawCategoryId = document.getElementById("art-category")?.value || (editingArticleId ? existingCategory.id : "");
        const categories = await getAdminCategoryOptions();
        const selectedCategory = categories.find(category => category.slug === rawCategoryId);
        const canKeepExistingCategory = Boolean(editingArticleId && existingCategory.id);
        if (!selectedCategory && contentStatus === "published" && !canKeepExistingCategory) {
            const error = new Error("Select an existing category before publishing.");
            error.field = document.getElementById("art-category");
            throw error;
        }
        const categoryValue = selectedCategory?.slug ||
            (editingArticleId ? existingCategory.label || existingCategory.id : rawCategoryId) ||
            "HISTORY";
        const categoryIdValue = selectedCategory?.slug ||
            (editingArticleId
                ? existingArticle?.categoryId || existingArticle?.categorySlug || existingCategory.id
                : rawCategoryId);
        const rawAuthor = document.getElementById("art-author")?.value || "";
        const authorId = window.currentUser?.uid || localStorage.getItem("nuqtha_admin_uid") || "admin";
        const rawTranscription = document.getElementById("art-transcription")?.value || "";
        const rawExcerpt = document.getElementById("art-excerpt")?.value || "";
        const typedExcerpt = rawExcerpt.trim();
        const rawContent = document.getElementById("art-content")?.value || "";
        const rawTitleColor = document.getElementById("art-title-color")?.value || "#1e1b18";
        const rawContentColor = document.getElementById("art-content-color")?.value || "#2b2118";
        const rawFontSize = document.querySelector('input[name="art-font-size"]:checked')?.value || "medium";

        const rawPlacement = document.getElementById("art-placement")?.value || "AUTO";
        const rawPriority = document.getElementById("art-priority")?.value;
        const rawBookName = document.getElementById("art-playlist-name")?.value || "";
        const isBookCover = document.getElementById("art-is-book")?.checked || false;

        const cleanExistingArticleCover = isPlaceholderImageUrl(originalArticleImages.imageUrl) ? "" : originalArticleImages.imageUrl;
        const cleanExistingArticleThumb = isPlaceholderImageUrl(originalArticleImages.thumbnailUrl) ? "" : originalArticleImages.thumbnailUrl;
        const cleanExistingArticleOg = isPlaceholderImageUrl(originalArticleImages.ogImage) ? "" : originalArticleImages.ogImage;
        const cleanSelectedArticleCover = isPlaceholderImageUrl(selectedBase64Image) ? "" : selectedBase64Image;
        const cleanSelectedArticleThumb = isPlaceholderImageUrl(selectedBase64Thumbnail) ? "" : selectedBase64Thumbnail;

        const effectiveCover = articleImageChanged
            ? cleanSelectedArticleCover
            : (editingArticleId ? cleanExistingArticleCover : cleanSelectedArticleCover);
        const effectiveThumb = articleThumbnailChanged
            ? cleanSelectedArticleThumb
            : (editingArticleId
                ? cleanExistingArticleThumb
                : (cleanSelectedArticleThumb || cleanSelectedArticleCover));
        const effectiveOgImage = articleThumbnailChanged
            ? cleanSelectedArticleThumb
            : (editingArticleId
                ? cleanExistingArticleOg
                : (cleanSelectedArticleThumb || cleanSelectedArticleCover));
        const customSlugEl = document.getElementById("customSlug");
        const customSlugVal = customSlugEl ? customSlugEl.value.trim() : "";
        const articleSlug = cleanCustomPath(customSlugVal, rawTitle);

        // Resolve bookId and bookSlug if an article belongs to a book
        let resolvedBookId = "";
        let resolvedBookSlug = "";
        if (rawBookName && Array.isArray(currentArticlesList)) {
            const cleanTarget = rawBookName.trim().toLowerCase();
            const matchedBook = currentArticlesList.find(a => 
                (a.type === "BOOK" || (a.category && (a.category.toLowerCase() === "premium book" || a.category.toLowerCase() === "book"))) &&
                (
                    (a.bookName && a.bookName.trim().toLowerCase() === cleanTarget) ||
                    (a.title && a.title.trim().toLowerCase() === cleanTarget)
                )
            );
            if (matchedBook) {
                resolvedBookId = matchedBook.id || "";
                resolvedBookSlug = matchedBook.slug || slugifyText(matchedBook.bookName || matchedBook.title);
            }
        }
        if (!resolvedBookSlug && rawBookName) {
            resolvedBookSlug = slugifyText(rawBookName);
        }
        if (!String(rawTitle || "").trim() || String(rawTitle || "").trim().length < 2) {
            throw new Error("ലേഖനത്തിന് സാധുവായ തലക്കെട്ട് (Title) നിർബന്ധമാണ് (കുറഞ്ഞത് 2 അക്ഷരങ്ങൾ).");
        }
        if (contentStatus !== "draft" && (!rawContent || String(rawContent).trim().length < 5)) {
            throw new Error("ലേഖനത്തിന്റെ ഉള്ളടക്കം (Content) നിർബന്ധമാണ്.");
        }

        const targetArticleId = editingArticleId || doc(collection(db, "articles")).id;
        const inlineUploadResult = await uploadInlineContentImagesToStorage({
            content: rawContent,
            folderPrefix: `articles/${targetArticleId}`,
            uploadFileFn: uploadFile,
            timeoutMs: ADMIN_IMAGE_UPLOAD_TIMEOUT_MS
        });
        const uploadedContent = inlineUploadResult.content;

        const nextCoverInput = articleImageChanged
            ? (selectedCoverFile || cleanSelectedArticleCover || "")
            : (editingArticleId ? cleanExistingArticleCover : (selectedCoverFile || cleanSelectedArticleCover || ""));
        const existingDistinctThumb = (cleanExistingArticleThumb && cleanExistingArticleThumb !== cleanExistingArticleCover)
            ? cleanExistingArticleThumb
            : "";
        const nextThumbInput = articleThumbnailChanged
            ? (selectedThumbFile || cleanSelectedArticleThumb || "")
            : (editingArticleId
                ? (articleImageChanged && !nextCoverInput ? existingDistinctThumb : cleanExistingArticleThumb)
                : (selectedThumbFile || cleanSelectedArticleThumb || ""));
        const inlineFallbackCover = (!articleImageChanged && !cleanExistingArticleCover && !nextThumbInput)
            ? (inlineUploadResult.firstImageUrl || "")
            : "";
        const resolvedCoverInput = nextCoverInput || (articleThumbnailChanged && !articleImageChanged ? nextThumbInput : "") || inlineFallbackCover;
        const resolvedThumbInput = nextThumbInput || resolvedCoverInput;

        const needsCoverUpload = Boolean(
            (resolvedCoverInput instanceof Blob || isInlineDataImageUrl(resolvedCoverInput)) &&
            (articleImageChanged || articleThumbnailChanged || !editingArticleId)
        );
        const needsThumbUpload = Boolean(
            (resolvedThumbInput instanceof Blob || isInlineDataImageUrl(resolvedThumbInput)) &&
            (articleThumbnailChanged || articleImageChanged || !editingArticleId)
        );

        let imageFields = {};
        if (needsCoverUpload || needsThumbUpload) {
            const { fullUrl, thumbUrl } = await uploadCoverAndThumbToStorage({
                folderPrefix: `articles/${targetArticleId}`,
                coverSource: resolvedCoverInput,
                thumbSource: resolvedThumbInput,
                existingFullUrl: articleImageChanged ? "" : cleanExistingArticleCover,
                existingThumbUrl: articleThumbnailChanged
                    ? ""
                    : (articleImageChanged && !nextCoverInput ? existingDistinctThumb : cleanExistingArticleThumb),
                uploadFileFn: uploadFile,
                timeoutMs: ADMIN_IMAGE_UPLOAD_TIMEOUT_MS
            });
            imageFields = buildStorageImageFields(fullUrl, thumbUrl);
        } else {
            imageFields = buildPreservedOrStorageImageFields(resolvedCoverInput, resolvedThumbInput);
        }

        let resolvedAudioUrl = articleAudioChanged
            ? ""
            : (editingArticleId
                ? (existingArticleAudioUrl || sanitizeUrl(existingArticle?.audioUrl || existingArticle?.audio || "", ""))
                : "");
        if (selectedAudioFile) {
            const audioContentType = resolveAudioContentType(selectedAudioFile);
            resolvedAudioUrl = await uploadFile(selectedAudioFile, `articles/${targetArticleId}/audio`, {
                contentType: audioContentType,
                maxBytes: 25 * 1024 * 1024,
                timeoutMs: 90000,
                onProgress(progress) {
                    const statusEl = document.getElementById("art-audio-status");
                    if (statusEl && Number.isFinite(progress?.percent)) {
                        statusEl.textContent = `Uploading audio (${Math.round(progress.percent)}%)...`;
                    }
                }
            });
        }

        // STRICT SCHEMA VALIDATION & SANITIZATION
        const sanitized = validateAndSanitizeArticleForSave({
            title: rawTitle,
            slug: articleSlug,
            category: categoryValue,
            categoryId: categoryIdValue || "",
            author: rawAuthor,
            authorId,
            transcription: rawTranscription,
            imageUrl: imageFields.imageUrl || effectiveCover,
            thumbUrl: imageFields.thumbUrl || imageFields.thumbnailUrl || effectiveThumb,
            thumbnailUrl: imageFields.thumbnailUrl || effectiveThumb,
            ogImage: imageFields.ogImage || effectiveOgImage,
            excerpt: rawExcerpt,
            content: uploadedContent,
            titleColor: rawTitleColor,
            contentColor: rawContentColor,
            fontSize: rawFontSize,
            placement: rawPlacement,
            priority: rawPriority,
            bookName: rawBookName,
            bookId: resolvedBookId,
            parentBookId: resolvedBookId,
            bookSlug: resolvedBookSlug,
            tags: existingArticle?.tags || [],
            chapters: editingArticleId ? existingArticle?.chapters : [],
            volume: editingArticleId ? (existingArticle?.volume || "") : "",
            issue: editingArticleId ? (existingArticle?.issue || "") : "",
            leadTitle: editingArticleId ? (existingArticle?.leadTitle || "") : "",
            featuredTitle: editingArticleId ? (existingArticle?.featuredTitle || "") : "",
            isPremium: editingArticleId ? Boolean(existingArticle?.isPremium) : false,
            price: editingArticleId && Number.isFinite(Number(existingArticle?.price)) ? Number(existingArticle.price) : 0,
            apkUrl: editingArticleId ? (existingArticle?.apkUrl || "") : "",
            type: isBookCover ? "BOOK" : "ARTICLE",
            status: contentStatus,
            audioUrl: resolvedAudioUrl,
            date: editingArticleId && existingArticle?.date
                ? existingArticle.date
                : new Date().toLocaleDateString("en-GB")
        }, { imageWillBeUploaded: articleImageChanged || !editingArticleId });
        Object.assign(sanitized, imageFields);

        if (editingArticleId) {
            // UPDATE EXISTING ARTICLE IN FIRESTORE (preserves createdAt, counters, audioUrl, content)
            const articleRef = doc(db, "articles", editingArticleId);
            const updatePayload = buildArticleUpdatePayload({
                sanitized,
                existingArticle,
                existingRawDoc: activeEditingArticleRecord,
                typedExcerpt,
                selectedCategory,
                existingCategory,
                imageFields,
                contentStatus,
                serverTimestampVal: serverTimestamp()
            });

            await updateDoc(articleRef, updatePayload);
            const savedThumbPreview = imageFields.thumbnailUrl || imageFields.thumbUrl || imageFields.imageUrl || "";
            originalArticleImages = {
                imageUrl: imageFields.imageUrl || "",
                thumbnailUrl: savedThumbPreview,
                ogImage: imageFields.ogImage || savedThumbPreview
            };
            selectedCoverFile = null;
            selectedThumbFile = null;
            selectedBase64Image = "";
            selectedBase64Thumbnail = "";
            articleImageChanged = false;
            articleThumbnailChanged = false;
            const artFileInput = document.getElementById("art-file-input");
            const artThumbInput = document.getElementById("art-thumb-input");
            const artPreview = document.getElementById("image-preview");
            const artThumbPreview = document.getElementById("thumb-preview");
            if (artFileInput) artFileInput.value = "";
            if (artThumbInput) artThumbInput.value = "";
            if (artPreview && imageFields.imageUrl) artPreview.src = imageFields.imageUrl;
            if (artThumbPreview && savedThumbPreview) artThumbPreview.src = savedThumbPreview;
            existingArticleAudioUrl = sanitized.audioUrl || "";
            selectedAudioFile = null;
            articleAudioChanged = false;
            activeEditingContentDraft = updatePayload.content || uploadedContent || "";
            const artAudioInput = document.getElementById("art-audio-input");
            if (artAudioInput) artAudioInput.value = "";
            syncAdminAudioPreviewUI({ url: existingArticleAudioUrl });

            const localIndex = currentArticlesList.findIndex(article => article.id === editingArticleId);
            const previousRecord = localIndex === -1 ? { id: editingArticleId, __adminCollection: "articles" } : currentArticlesList[localIndex];
            const updatedRecord = buildUpdatedArticleLocalRecord({
                previousRecord,
                existingRawDoc: activeEditingArticleRecord,
                updatePayload,
                editingArticleId
            });
            activeEditingArticleRecord = updatedRecord;
            if (localIndex === -1) currentArticlesList.unshift(updatedRecord);
            else currentArticlesList[localIndex] = updatedRecord;
            articleStatusFilter = contentStatus;
            syncContentStatusFilters("[data-article-status-filter]", "articleStatusFilter", articleStatusFilter);
            invalidateAdminArticleCache();
            await bumpContentMetaVersion({
                docId: editingArticleId,
                action: contentStatus === "draft" ? "draft" : "update"
            });
            showGlobalStatus(contentStatus === "draft"
                ? "ലേഖനത്തിലെ മാറ്റങ്ങൾ ഡ്രാഫ്റ്റായി സേവ് ചെയ്തു."
                : "ലേഖനം വിജയകരമായി പ്രസിദ്ധീകരിച്ചു! ✨", "success");
            const editTitleDisplay = document.getElementById("edit-title-display");
            if (editTitleDisplay) editTitleDisplay.textContent = sanitized.title;
            setSubmitButtonFeedback(event?.submitter, contentStatus === "draft" ? "Saved" : "Updated");
        } else {
            // CREATE NEW ARTICLE IN FIRESTORE
            const createPayload = {
                ...sanitized,
                category: sanitized.categoryId,
                hasCustomExcerpt: Boolean(typedExcerpt),
                storedExcerpt: typedExcerpt,
                excerpt: typedExcerpt,
                publishedAt: contentStatus === "published" ? serverTimestamp() : null,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            };
            await setDoc(doc(db, "articles", targetArticleId), createPayload);

            const createdRecord = normalizeArticleDoc({
                ...createPayload,
                id: targetArticleId,
                createdAt: new Date(),
                updatedAt: new Date()
            }, targetArticleId);
            createdRecord.__adminCollection = "articles";
            const localIndex = currentArticlesList.findIndex(article => article.id === targetArticleId);
            if (localIndex === -1) currentArticlesList.unshift(createdRecord);
            else currentArticlesList[localIndex] = createdRecord;
            invalidateAdminArticleCache();
            await bumpContentMetaVersion({
                docId: targetArticleId,
                action: contentStatus === "draft" ? "draft" : "create"
            });

            showGlobalStatus(contentStatus === "draft"
                ? "ലേഖനം ഡ്രാഫ്റ്റായി സേവ് ചെയ്തു."
                : "ലേഖനം വിജയകരമായി പ്രസിദ്ധീകരിച്ചു! (Live on NUQTHA) 🎉", "success");
            resetFormFields();
            setSubmitButtonFeedback(event?.submitter, contentStatus === "draft" ? "Saved" : "Published");
            articleStatusFilter = contentStatus;
            syncContentStatusFilters("[data-article-status-filter]", "articleStatusFilter", articleStatusFilter);
            switchAdminTab("published");
        }
        showOptionalImageUploadWarning(imageUploadFailures, "Article");
    } catch (err) {
        console.error("[NUQTHA ADMIN] Save failed:", err?.code || "", err?.message || err);
        showGlobalStatus(getAdminWriteErrorMessage(err, "Article save"), "error");
        throw err;
    } finally {
        setSubmitButtonsLoading(false);
    }
}

function setSubmitButtonsLoading(isLoading) {
    if (isLoading) clearSubmitButtonFeedback();
    document.querySelectorAll(".submit-article-btn").forEach(btn => {
        btn.disabled = isLoading;
        if (isLoading) {
            btn.innerHTML = `<span class="inline-block animate-spin mr-1">⏳</span> <span>പ്രോസസ്സ് ചെയ്യുന്നു...</span>`;
        } else if (btn.dataset.saveFeedback) {
            btn.textContent = btn.dataset.saveFeedback;
            btn.style.backgroundColor = "#059669";
            btn.style.borderColor = "#047857";
            btn.style.color = "#ffffff";
        } else {
            btn.style.removeProperty("background-color");
            btn.style.removeProperty("border-color");
            btn.style.removeProperty("color");
            const isEdit = Boolean(editingArticleId);
            const isDraft = btn.value === "draft";
            if (isDraft) {
                btn.innerHTML = "Save as Draft";
            } else {
                btn.innerHTML = isEdit
                    ? `<span>Save & Publish Changes</span><svg class="w-4 h-4 ml-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"></path></svg>`
                    : `<span>Publish to Firestore</span><svg class="w-4 h-4 ml-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14 5l7 7m0 0l-7 7m7-7H3"></path></svg>`;
            }
        }
    });
}

function clearSubmitButtonFeedback() {
    window.clearTimeout(submitButtonFeedbackTimer);
    submitButtonFeedbackTimer = 0;
    document.querySelectorAll(".submit-article-btn").forEach(button => {
        delete button.dataset.saveFeedback;
        button.style.removeProperty("background-color");
        button.style.removeProperty("border-color");
        button.style.removeProperty("color");
    });
}

function setSubmitButtonFeedback(button, message) {
    if (!(button instanceof HTMLElement)) return;
    clearSubmitButtonFeedback();
    button.dataset.saveFeedback = message;
    button.style.backgroundColor = "#059669";
    button.style.borderColor = "#047857";
    button.style.color = "#ffffff";
    submitButtonFeedbackTimer = window.setTimeout(() => {
        delete button.dataset.saveFeedback;
        button.style.removeProperty("background-color");
        button.style.removeProperty("border-color");
        button.style.removeProperty("color");
        setSubmitButtonsLoading(false);
    }, 3000);
}

function resetFormFields() {
    const form = document.getElementById("add-article-form");
    if (form) form.reset();
    const categorySelect = document.getElementById("art-category");
    if (categorySelect) categorySelect.value = "history";
    const customCategoryInput = document.getElementById("art-custom-category");
    if (customCategoryInput) customCategoryInput.value = "";
    const categoryStatus = document.getElementById("art-category-status");
    if (categoryStatus) {
        categoryStatus.textContent = "";
        categoryStatus.classList.remove("text-rose-600");
    }

    // Reset Image
    selectedCoverFile = null;
    selectedThumbFile = null;
    selectedBase64Image = "";
    selectedBase64Thumbnail = "";
    originalArticleImages = { imageUrl: "", thumbnailUrl: "", ogImage: "" };
    articleImageChanged = false;
    articleThumbnailChanged = false;
    const fileInput = document.getElementById("art-file-input");
    const preview = document.getElementById("image-preview");
    const previewContainer = document.getElementById("image-preview-container");
    const placeholder = document.getElementById("upload-placeholder");
    if (fileInput) fileInput.value = "";
    if (preview) preview.src = "";
    if (previewContainer) previewContainer.classList.add("hidden");
    if (placeholder) placeholder.classList.remove("hidden");

    // Reset Thumbnail / OG Image
    const thumbInput = document.getElementById("art-thumb-input");
    const thumbPreview = document.getElementById("thumb-preview");
    const thumbPreviewContainer = document.getElementById("thumb-preview-container");
    const thumbPlaceholder = document.getElementById("thumb-placeholder");
    if (thumbInput) thumbInput.value = "";
    if (thumbPreview) thumbPreview.src = "";
    if (thumbPreviewContainer) thumbPreviewContainer.classList.add("hidden");
    if (thumbPlaceholder) thumbPlaceholder.classList.remove("hidden");

    // Reset Audio
    selectedAudioFile = null;
    existingArticleAudioUrl = "";
    articleAudioChanged = false;
    const artAudioInput = document.getElementById("art-audio-input");
    if (artAudioInput) artAudioInput.value = "";
    syncAdminAudioPreviewUI({ url: "" });

    // Reset Colors & Font Size
    const resetColorsBtn = document.getElementById("reset-colors-btn");
    if (resetColorsBtn) resetColorsBtn.click();
    const defaultFSRadio = document.querySelector('input[name="art-font-size"][value="medium"]');
    if (defaultFSRadio) defaultFSRadio.checked = true;
    const fSizeLabel = document.getElementById("font-size-label");
    if (fSizeLabel) fSizeLabel.textContent = "Medium (Standard)";

    // Reset Tab 2 fields
    const placementEl = document.getElementById("art-placement");
    const priorityEl = document.getElementById("art-priority");
    const playlistEl = document.getElementById("art-playlist-name");
    const isBookEl = document.getElementById("art-is-book");
    if (placementEl) placementEl.value = "AUTO";
    if (priorityEl) priorityEl.value = "10";
    if (playlistEl) playlistEl.value = "";
    if (isBookEl) isBookEl.checked = false;

    // Reset Excerpt UI
    const excerptInput = document.getElementById("art-excerpt");
    if (excerptInput) {
        excerptInput.value = "";
        excerptInput.style.height = "140px";
    }
    if (typeof updateAdminExcerptUI === "function") {
        updateAdminExcerptUI();
    }

    // Reset Custom Slug
    const slugInput = document.getElementById("customSlug");
    if (slugInput) {
        slugInput.value = "";
        delete slugInput.dataset.touched;
    }
}

function exitEditMode() {
    editingArticleId = null;
    activeEditingArticleRecord = null;
    activeEditingContentDraft = "";
    editArticleLoadToken += 1;
    clearSubmitButtonFeedback();
    resetFormFields();

    const formHeading = document.getElementById("form-heading");
    const formSubheading = document.getElementById("form-subheading");
    const editNoticeBanner = document.getElementById("edit-notice-banner");

    if (formHeading) formHeading.textContent = "പുതിയ ലേഖനം ചേർക്കുക (New Article)";
    if (formSubheading) formSubheading.textContent = "ലേഖനത്തിന്റെ വിവരങ്ങൾ നൽകി Publish ചെയ്യുക";
    if (editNoticeBanner) editNoticeBanner.classList.add("hidden");

    setSubmitButtonsLoading(false);
}

// Global startEditArticle called from Tab 3 or anywhere
window.startEditArticle = async function (id) {
    const loadToken = ++editArticleLoadToken;
    const listRecord = currentArticlesList.find(a => a.id === id) ||
        (Array.isArray(FALLBACK_ARTICLES) ? FALLBACK_ARTICLES.find(a => a.id === id) : null) ||
        null;

    // Inspect the full Firestore document so cached/lightweight records or body aliases
    // (`body`, `articleContent`, `text`, `html`) always hydrate the editor body cleanly.
    const art = await fetchFullArticleForEdit({
        id,
        fallbackRecord: listRecord,
        db,
        docFn: doc,
        getDocFn: getDoc
    });

    if (loadToken !== editArticleLoadToken) return;

    if (!art) {
        showGlobalStatus("ലേഖനം കണ്ടെത്താനായില്ല!", "error");
        return;
    }

    editingArticleId = id;
    activeEditingArticleRecord = art;
    const existingListIndex = currentArticlesList.findIndex(a => a.id === id);
    if (existingListIndex >= 0) {
        currentArticlesList[existingListIndex] = {
            ...currentArticlesList[existingListIndex],
            ...art
        };
    }

    clearSubmitButtonFeedback();
    const savedCoverUrl = getArticleImageUrl(art, "");
    const savedThumbnailUrl = getArticleImageUrl({
        imageUrl: art.thumbnailUrl,
        coverUrl: art.thumbnail,
        thumbUrl: art.thumbUrl,
        thumb: art.thumb,
        coverImage: art.ogImage
    }, "") || savedCoverUrl;
    originalArticleImages = {
        imageUrl: savedCoverUrl,
        thumbnailUrl: savedThumbnailUrl,
        ogImage: savedThumbnailUrl
    };
    selectedCoverFile = null;
    selectedThumbFile = null;
    selectedAudioFile = null;
    existingArticleAudioUrl = sanitizeUrl(art.audioUrl || art.audio || "", "");
    articleAudioChanged = false;
    selectedBase64Image = "";
    selectedBase64Thumbnail = "";
    articleImageChanged = false;
    articleThumbnailChanged = false;
    const artFileInput = document.getElementById("art-file-input");
    const artThumbInput = document.getElementById("art-thumb-input");
    const artAudioInput = document.getElementById("art-audio-input");
    if (artFileInput) artFileInput.value = "";
    if (artThumbInput) artThumbInput.value = "";
    if (artAudioInput) artAudioInput.value = "";

    // Populate Tab 1: Editor Form
    const titleInput = document.getElementById("art-title");
    const catInput = document.getElementById("art-category");
    const authorInput = document.getElementById("art-author");
    const transcriptionInput = document.getElementById("art-transcription");
    const excerptInput = document.getElementById("art-excerpt");
    const contentInput = document.getElementById("art-content");

    if (titleInput) titleInput.value = art.title || "";
    const slugInput = document.getElementById("customSlug");
    if (slugInput) {
        slugInput.value = art.slug || (art.title ? cleanCustomPath("", art.title) : "");
        if (art.slug) slugInput.dataset.touched = "true";
        else delete slugInput.dataset.touched;
    }
    const storedCategory = getStoredArticleCategory(art);
    if (catInput) void populateCategoryControls(storedCategory.id, storedCategory.label);
    if (authorInput) authorInput.value = art.author || "";
    if (transcriptionInput) transcriptionInput.value = art.transcription || "";
    if (excerptInput) {
        excerptInput.value = art.storedExcerpt || (art.hasCustomExcerpt ? art.excerpt : "") || art.excerpt || "";
        if (typeof updateAdminExcerptUI === "function") {
            updateAdminExcerptUI();
        }
    }
    const resolvedBody = extractArticleContent(art);
    activeEditingContentDraft = resolvedBody;
    if (contentInput) {
        hydrateArticleContentTextarea(contentInput, resolvedBody, {
            editingId: id,
            activeEditingId: editingArticleId,
            force: true
        });
    }

    // Tab 2: Layout & Playlist
    const placementInput = document.getElementById("art-placement");
    const priorityInput = document.getElementById("art-priority");
    const playlistInput = document.getElementById("art-playlist-name");

    if (placementInput) placementInput.value = art.placement || "AUTO";
    if (priorityInput) priorityInput.value = (art.priority !== undefined && art.priority !== null) ? art.priority : 10;
    if (playlistInput) playlistInput.value = art.bookName || "";
    const isBookToggle = document.getElementById("art-is-book");
    if (isBookToggle) isBookToggle.checked = (art.type === "BOOK");

    // Colors
    const titleColorInput = document.getElementById("art-title-color");
    const contentColorInput = document.getElementById("art-content-color");
    const titleColorHex = document.getElementById("title-color-hex");
    const contentColorHex = document.getElementById("content-color-hex");
    const previewTitle = document.getElementById("preview-title");
    const previewBody = document.getElementById("preview-body");

    const tColor = art.titleColor || "#1e1b18";
    const cColor = art.contentColor || "#2b2118";

    if (titleColorInput) titleColorInput.value = tColor;
    if (titleColorHex) titleColorHex.textContent = tColor;
    if (previewTitle) previewTitle.style.color = tColor;

    if (contentColorInput) contentColorInput.value = cColor;
    if (contentColorHex) contentColorHex.textContent = cColor;
    if (previewBody) previewBody.style.color = cColor;

    // Font Size radio
    const fSize = art.fontSize || "medium";
    const fontSizeRadio = document.querySelector(`input[name="art-font-size"][value="${fSize}"]`);
    if (fontSizeRadio) fontSizeRadio.checked = true;
    const fSizeLabel = document.getElementById("font-size-label");
    if (fSizeLabel) {
        const labels = { small: "Small (ചെറുത്)", medium: "Medium (സാധാരണ)", large: "Large (വലുത്)", xlarge: "Extra Large (കൂടുതൽ)" };
        fSizeLabel.textContent = labels[fSize] || fSize;
    }

    // Cover Image preview
    const preview = document.getElementById("image-preview");
    const previewContainer = document.getElementById("image-preview-container");
    const placeholder = document.getElementById("upload-placeholder");

    if (originalArticleImages.imageUrl) {
        if (preview) preview.src = originalArticleImages.imageUrl;
        if (previewContainer) previewContainer.classList.remove("hidden");
        if (placeholder) placeholder.classList.add("hidden");
    } else {
        if (preview) preview.src = "";
        if (previewContainer) previewContainer.classList.add("hidden");
        if (placeholder) placeholder.classList.remove("hidden");
    }

    // Thumbnail / OG Image preview
    const thumbPreview = document.getElementById("thumb-preview");
    const thumbPreviewContainer = document.getElementById("thumb-preview-container");
    const thumbPlaceholder = document.getElementById("thumb-placeholder");
    const existingThumb = originalArticleImages.thumbnailUrl;

    if (existingThumb) {
        if (thumbPreview) thumbPreview.src = existingThumb;
        if (thumbPreviewContainer) thumbPreviewContainer.classList.remove("hidden");
        if (thumbPlaceholder) thumbPlaceholder.classList.add("hidden");
    } else {
        if (thumbPreview) thumbPreview.src = "";
        if (thumbPreviewContainer) thumbPreviewContainer.classList.add("hidden");
        if (thumbPlaceholder) thumbPlaceholder.classList.remove("hidden");
    }

    syncAdminAudioPreviewUI({ url: existingArticleAudioUrl });

    // UI Notice
    const formHeading = document.getElementById("form-heading");
    const formSubheading = document.getElementById("form-subheading");
    const editNoticeBanner = document.getElementById("edit-notice-banner");
    const editTitleDisplay = document.getElementById("edit-title-display");

    if (formHeading) formHeading.textContent = "ലേഖനം എഡിറ്റ് ചെയ്യുക (Edit Article)";
    if (formSubheading) formSubheading.textContent = "മാറ്റങ്ങൾ വരുത്തിയ ശേഷം 'Save & Update' ക്ലിക്ക് ചെയ്യുക";
    if (editNoticeBanner) editNoticeBanner.classList.remove("hidden");
    if (editTitleDisplay) editTitleDisplay.textContent = art.title || "Untitled";

    setSubmitButtonsLoading(false);

    // Switch to Tab 1 & scroll into view smoothly
    switchAdminTab("create");
    window.scrollTo({ top: 120, behavior: "smooth" });
};

// Global deleteArticle
window.deleteArticle = async function (id) {
    if (!confirm("ഈ ലേഖനം സ്ഥിരമായി നീക്കം ചെയ്യണമോ? (Are you sure you want to permanently delete this article?)")) {
        return;
    }

    try {
        await deleteDoc(doc(db, "articles", id));
        const cleanDeletedId = extractChapterRefId(id);
        const filterRefs = list => (Array.isArray(list) ? list : []).filter(ch => extractChapterRefId(ch) !== cleanDeletedId);
        const booksWithRef = currentArticlesList.filter(bookDoc => {
            if (!bookDoc || !bookDoc.id || bookDoc.id === cleanDeletedId) return false;
            const hasInChapters = Array.isArray(bookDoc.chapters) && bookDoc.chapters.some(ch => extractChapterRefId(ch) === cleanDeletedId);
            const hasInArticleIds = Array.isArray(bookDoc.articleIds) && bookDoc.articleIds.some(ch => extractChapterRefId(ch) === cleanDeletedId);
            return hasInChapters || hasInArticleIds;
        });
        if (booksWithRef.length > 0) {
            await Promise.all(booksWithRef.map(bookDoc => {
                const updatedChapters = filterRefs(bookDoc.chapters);
                bookDoc.chapters = updatedChapters;
                if (Array.isArray(bookDoc.articleIds)) {
                    bookDoc.articleIds = filterRefs(bookDoc.articleIds);
                }
                return syncBookChapterReferences(bookDoc, updatedChapters);
            }));
        }
        currentArticlesList = currentArticlesList.filter(article => article.id !== id);
        activeBookChapters = (activeBookChapters || []).filter(ch => extractChapterRefId(ch?.id) !== cleanDeletedId);
        safeArticles = currentArticlesList.filter(isPublishedArticle);
        invalidateAdminArticleCache();
        await bumpContentMetaVersion({ docId: id, action: "delete" });
        updateArticleCounters(safeArticles.length);
        updateBooksCounter(dedupeAdminRecords(currentArticlesList.filter(isBookCatalogRecord)).length);
        renderAdminPublishedList(safeArticles);
        renderAdminBooksTab(currentArticlesList);
        updateActiveBookOverview(currentArticlesList);
        renderBookChaptersReorderList(activeBookChapters);
        renderBookManagerCompactArticles(currentArticlesList, activeBookName);
        showGlobalStatus("ലേഖനം വിജയകരമായി Firestore-ൽ നിന്ന് നീക്കം ചെയ്തു!", "success");
        if (editingArticleId === id) {
            exitEditMode();
        }
    } catch (e) {
        console.error("Firestore delete error:", e?.code || "", e?.message || e);
        showGlobalStatus(getAdminWriteErrorMessage(e, "Article deletion"), "error");
    }
};

/* ═══════════════════════════════════════════════════════════
   3. RICH FORMATTING TOOLBAR & MARKER HIGHLIGHT
   ═══════════════════════════════════════════════════════════ */
function bindRichTextEditorToolbar({
    contentTextarea,
    toolBoldBtn,
    toolHighlightBtn,
    toolRemoveHighlightBtn,
    toolHighlightCardBtn,
    toolH2Btn,
    toolH3Btn,
    toolInlineImgBtn,
    inlineImgFileInput,
    imgOptionsModal,
    cancelImgModalBtn,
    confirmInsertImgBtn,
    imgModalCaption,
    sizeRadioName
}) {
    if (!contentTextarea) return;

    let pendingLocalBase64 = "";

    function wrapSelectedText(prefix, suffix, defaultPlaceholder = "ഇവിടെ ടെക്സ്റ്റ് നൽകുക") {
        const start = contentTextarea.selectionStart;
        const end = contentTextarea.selectionEnd;
        const text = contentTextarea.value;
        const selected = text.substring(start, end) || defaultPlaceholder;
        const replacement = prefix + selected + suffix;
        contentTextarea.value = text.substring(0, start) + replacement + text.substring(end);
        contentTextarea.dispatchEvent(new Event("input", { bubbles: true }));
        contentTextarea.focus();
        contentTextarea.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
    }

    if (toolBoldBtn) toolBoldBtn.addEventListener("click", () => wrapSelectedText("**", "**"));
    if (toolH2Btn) toolH2Btn.addEventListener("click", () => wrapSelectedText("\n\n## ", "\n\n", "പ്രധാന ഉപതലക്കെട്ട് (H2)"));
    if (toolH3Btn) toolH3Btn.addEventListener("click", () => wrapSelectedText("\n\n### ", "\n\n", "ഉപതലക്കെട്ട് (H3)"));
    if (toolHighlightCardBtn) {
        toolHighlightCardBtn.addEventListener("click", () => {
            wrapSelectedText("\n\n:::highlight\n", "\n:::\n\n", "പ്രത്യേകം ശ്രദ്ധിക്കേണ്ട പ്രധാന വരികൾ അല്ലെങ്കിൽ ഉദ്ധരണി ഇവിടെ നൽകുക.");
        });
    }

    // Toggle or Apply Yellow Marker Highlight (==വാക്ക്==)
    if (toolHighlightBtn) {
        toolHighlightBtn.addEventListener("click", () => {
            const start = contentTextarea.selectionStart;
            const end = contentTextarea.selectionEnd;
            const text = contentTextarea.value;
            const selected = text.substring(start, end);

            if (selected) {
                if (selected.startsWith("==") && selected.endsWith("==") && selected.length >= 4) {
                    const unwrapped = selected.substring(2, selected.length - 2);
                    contentTextarea.value = text.substring(0, start) + unwrapped + text.substring(end);
                    contentTextarea.dispatchEvent(new Event("input", { bubbles: true }));
                    contentTextarea.focus();
                    contentTextarea.setSelectionRange(start, start + unwrapped.length);
                    return;
                }
                const before2 = text.substring(Math.max(0, start - 2), start);
                const after2 = text.substring(end, end + 2);
                if (before2 === "==" && after2 === "==") {
                    contentTextarea.value = text.substring(0, start - 2) + selected + text.substring(end + 2);
                    contentTextarea.dispatchEvent(new Event("input", { bubbles: true }));
                    contentTextarea.focus();
                    contentTextarea.setSelectionRange(start - 2, start - 2 + selected.length);
                    return;
                }
                wrapSelectedText("==", "==");
            } else {
                wrapSelectedText("==", "==", "ഹൈലൈറ്റ് വാക്ക്");
            }
        });
    }

    // Quick Remove Highlights
    if (toolRemoveHighlightBtn) {
        toolRemoveHighlightBtn.addEventListener("click", () => {
            const start = contentTextarea.selectionStart;
            const end = contentTextarea.selectionEnd;
            const text = contentTextarea.value;

            if (start !== end) {
                const selected = text.substring(start, end);
                const stripped = selected.replace(/==/g, "");
                contentTextarea.value = text.substring(0, start) + stripped + text.substring(end);
                contentTextarea.dispatchEvent(new Event("input", { bubbles: true }));
                contentTextarea.focus();
                contentTextarea.setSelectionRange(start, start + stripped.length);
            } else {
                if (text.includes("==")) {
                    if (confirm("ലേഖനത്തിലെ എല്ലാ ഹൈലൈറ്റുകളും (==) നീക്കം ചെയ്യണമോ?")) {
                        contentTextarea.value = text.replace(/==/g, "");
                        contentTextarea.dispatchEvent(new Event("input", { bubbles: true }));
                        contentTextarea.focus();
                    }
                } else {
                    showGlobalStatus("മാറ്റാൻ ഹൈലൈറ്റുകളൊന്നും കണ്ടെത്തിയില്ല.", "error");
                }
            }
        });
    }

    // Inline Image Upload & Layout Selection Modal
    if (toolInlineImgBtn && inlineImgFileInput) {
        toolInlineImgBtn.addEventListener("click", () => inlineImgFileInput.click());

        inlineImgFileInput.addEventListener("change", (e) => {
            const file = e.target.files[0];
            if (!file) return;

            if (!file.type.startsWith("image/")) {
                showGlobalStatus("ദയവായി ഒരു സാധുവായ ചിത്രം (JPG, PNG, WebP) തിരഞ്ഞെടുക്കുക.", "error");
                inlineImgFileInput.value = "";
                return;
            }
            if (file.size > 12 * 1024 * 1024) {
                showGlobalStatus("ചിത്രത്തിന്റെ വലിപ്പം 12MB-യിൽ കുറവായിരിക്കണം.", "error");
                inlineImgFileInput.value = "";
                return;
            }

            const reader = new FileReader();
            reader.onerror = function() {
                showGlobalStatus("ചിത്രം വായിക്കാൻ കഴിഞ്ഞില്ല. വീണ്ടും ശ്രമിക്കുക.", "error");
            };
            reader.onload = function (event) {
                const img = new Image();
                img.onerror = function() {
                    showGlobalStatus("ചിത്രം ലോഡ് ചെയ്യാൻ കഴിഞ്ഞില്ല.", "error");
                };
                img.onload = function () {
                    const canvas = document.createElement("canvas");
                    const maxDim = 900;
                    let width = img.width;
                    let height = img.height;

                    if (width > height && width > maxDim) {
                        height = Math.round((height * maxDim) / width);
                        width = maxDim;
                    } else if (height > maxDim) {
                        width = Math.round((width * maxDim) / height);
                        height = maxDim;
                    }
                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext("2d");
                    ctx.drawImage(img, 0, 0, width, height);

                    pendingLocalBase64 = canvas.toDataURL("image/jpeg", 0.78);
                    if (imgModalCaption) imgModalCaption.value = "";
                    if (imgOptionsModal) {
                        imgOptionsModal.classList.remove("hidden");
                        imgOptionsModal.scrollIntoView({ behavior: "smooth", block: "nearest" });
                    }
                    inlineImgFileInput.value = "";
                };
                img.src = event.target.result;
            };
            reader.readAsDataURL(file);
        });
    }

    if (cancelImgModalBtn && imgOptionsModal) {
        cancelImgModalBtn.addEventListener("click", () => {
            pendingLocalBase64 = "";
            imgOptionsModal.classList.add("hidden");
        });
    }

    if (confirmInsertImgBtn && imgOptionsModal) {
        confirmInsertImgBtn.addEventListener("click", () => {
            if (!pendingLocalBase64) return;
            const selectedSizeEl = document.querySelector(`input[name="${sizeRadioName}"]:checked`);
            const size = selectedSizeEl ? selectedSizeEl.value : "medium";
            const caption = imgModalCaption ? (imgModalCaption.value.trim() || "ചിത്രം") : "ചിത്രം";

            const insertTag = `\n\n![${caption}|${size}](${pendingLocalBase64})\n\n`;

            const start = contentTextarea.selectionStart;
            const text = contentTextarea.value;
            contentTextarea.value = text.substring(0, start) + insertTag + text.substring(start);
            contentTextarea.dispatchEvent(new Event("input", { bubbles: true }));

            pendingLocalBase64 = "";
            imgOptionsModal.classList.add("hidden");
            contentTextarea.focus();
        });
    }
}

function initFormattingToolbar() {
    // 1. Article Editor Toolbar
    bindRichTextEditorToolbar({
        contentTextarea: document.getElementById("art-content"),
        toolBoldBtn: document.getElementById("tool-bold-btn"),
        toolHighlightBtn: document.getElementById("tool-highlight-btn"),
        toolRemoveHighlightBtn: document.getElementById("tool-remove-highlight-btn"),
        toolHighlightCardBtn: document.getElementById("tool-highlight-card-btn"),
        toolH2Btn: document.getElementById("tool-h2-btn"),
        toolH3Btn: document.getElementById("tool-h3-btn"),
        toolInlineImgBtn: document.getElementById("tool-inline-img-btn"),
        inlineImgFileInput: document.getElementById("inline-img-file-input"),
        imgOptionsModal: document.getElementById("img-options-modal"),
        cancelImgModalBtn: document.getElementById("cancel-img-modal-btn"),
        confirmInsertImgBtn: document.getElementById("confirm-insert-img-btn"),
        imgModalCaption: document.getElementById("img-modal-caption"),
        sizeRadioName: "img-size-option"
    });

    // 2. Book Chapter Editor Toolbar
    bindRichTextEditorToolbar({
        contentTextarea: document.getElementById("bm-art-content"),
        toolBoldBtn: document.getElementById("bm-tool-bold-btn"),
        toolHighlightBtn: document.getElementById("bm-tool-highlight-btn"),
        toolRemoveHighlightBtn: document.getElementById("bm-tool-remove-highlight-btn"),
        toolHighlightCardBtn: document.getElementById("bm-tool-highlight-card-btn"),
        toolH2Btn: document.getElementById("bm-tool-h2-btn"),
        toolH3Btn: document.getElementById("bm-tool-h3-btn"),
        toolInlineImgBtn: document.getElementById("bm-tool-inline-img-btn"),
        inlineImgFileInput: document.getElementById("bm-inline-img-file-input"),
        imgOptionsModal: document.getElementById("bm-img-options-modal"),
        cancelImgModalBtn: document.getElementById("bm-cancel-img-modal-btn"),
        confirmInsertImgBtn: document.getElementById("bm-confirm-insert-img-btn"),
        imgModalCaption: document.getElementById("bm-img-modal-caption"),
        sizeRadioName: "bm-img-size-option"
    });
}

/* ═══════════════════════════════════════════════════════════
   4. COLOR CUSTOMIZER LOGIC
   ═══════════════════════════════════════════════════════════ */
function initColorCustomizer() {
    const titleColorInput = document.getElementById("art-title-color");
    const contentColorInput = document.getElementById("art-content-color");
    const titleColorHex = document.getElementById("title-color-hex");
    const contentColorHex = document.getElementById("content-color-hex");
    const previewTitle = document.getElementById("preview-title");
    const previewBody = document.getElementById("preview-body");
    const resetColorsBtn = document.getElementById("reset-colors-btn");

    if (titleColorInput && titleColorHex && previewTitle) {
        titleColorInput.addEventListener("input", (e) => {
            const val = e.target.value;
            titleColorHex.textContent = val;
            previewTitle.style.color = val;
        });
    }

    if (contentColorInput && contentColorHex && previewBody) {
        contentColorInput.addEventListener("input", (e) => {
            const val = e.target.value;
            contentColorHex.textContent = val;
            previewBody.style.color = val;
        });
    }

    if (resetColorsBtn) {
        resetColorsBtn.addEventListener("click", () => {
            if (titleColorInput) titleColorInput.value = "#1e1b18";
            if (titleColorHex) titleColorHex.textContent = "#1e1b18";
            if (previewTitle) previewTitle.style.color = "#1e1b18";

            if (contentColorInput) contentColorInput.value = "#2b2118";
            if (contentColorHex) contentColorHex.textContent = "#2b2118";
            if (previewBody) previewBody.style.color = "#2b2118";
        });
    }

    // Font size selector change listener & live preview
    const fontSizeRadios = document.querySelectorAll('input[name="art-font-size"]');
    const fontSizeLabel = document.getElementById("font-size-label");
    const previewContent = document.getElementById("preview-body");

    fontSizeRadios.forEach(radio => {
        if (!radio) return;
        radio.addEventListener("change", (e) => {
            const val = e.target.value;
            const labels = {
                small: "Small (ചെറുത് - 14px)",
                medium: "Medium (സാധാരണ - 16px)",
                large: "Large (വലുത് - 18px)",
                xlarge: "Extra Large (കൂടുതൽ - 21px)"
            };
            if (fontSizeLabel) fontSizeLabel.textContent = labels[val] || val;
            if (previewContent) {
                const sizes = { small: "14px", medium: "16px", large: "18px", xlarge: "21px" };
                previewContent.style.fontSize = sizes[val] || "16px";
            }
        });
    });

    // Chapter Color Customizer
    const bmTitleColorInput = document.getElementById("bm-art-title-color");
    const bmContentColorInput = document.getElementById("bm-art-content-color");
    const bmTitleColorHex = document.getElementById("bm-title-color-hex");
    const bmContentColorHex = document.getElementById("bm-content-color-hex");
    const bmResetColorsBtn = document.getElementById("bm-reset-colors-btn");
    const bmFontSizeRadios = document.querySelectorAll('input[name="bm-art-font-size"]');
    const bmFontSizeLabel = document.getElementById("bm-font-size-label");

    if (bmTitleColorInput) {
        bmTitleColorInput.addEventListener("input", (e) => {
            const val = e.target.value;
            if (bmTitleColorHex) bmTitleColorHex.textContent = val;
        });
    }
    if (bmContentColorInput) {
        bmContentColorInput.addEventListener("input", (e) => {
            const val = e.target.value;
            if (bmContentColorHex) bmContentColorHex.textContent = val;
        });
    }
    if (bmResetColorsBtn) {
        bmResetColorsBtn.addEventListener("click", () => {
            if (bmTitleColorInput) bmTitleColorInput.value = "#1e1b18";
            if (bmTitleColorHex) bmTitleColorHex.textContent = "#1e1b18";
            if (bmContentColorInput) bmContentColorInput.value = "#2b2118";
            if (bmContentColorHex) bmContentColorHex.textContent = "#2b2118";
            const defaultBmFSRadio = document.querySelector('input[name="bm-art-font-size"][value="medium"]');
            if (defaultBmFSRadio) defaultBmFSRadio.checked = true;
            if (bmFontSizeLabel) bmFontSizeLabel.textContent = "Medium (Standard)";
        });
    }
    if (bmFontSizeRadios) {
        bmFontSizeRadios.forEach(radio => {
            radio.addEventListener("change", (e) => {
                const val = e.target.value;
                const labels = {
                    small: "Small (ചെറുത് - 15px)",
                    medium: "Medium (സാധാരണ - 18px)",
                    large: "Large (വലുത് - 21px)",
                    xlarge: "Extra Large (കൂടുതൽ - 24px)"
                };
                if (bmFontSizeLabel) bmFontSizeLabel.textContent = labels[val] || val;
            });
        });
    }
}

/* ═══════════════════════════════════════════════════════════
   5. COVER IMAGE UPLOAD & COMPRESSION
   ═══════════════════════════════════════════════════════════ */
function compressAdminImage(file, maxDimension = 1200, maxTargetChars = 140 * 1024) {
    return new Promise((resolve, reject) => {
        const objectUrl = URL.createObjectURL(file);
        const img = new Image();
        const releaseUrl = () => URL.revokeObjectURL(objectUrl);
        img.onerror = () => {
            releaseUrl();
            reject(new Error("The selected image could not be decoded."));
        };
        img.onload = () => {
            try {
                const canvas = document.createElement("canvas");
                const context = canvas.getContext("2d");
                if (!context) throw new Error("Image compression is unavailable in this browser.");
                const dimensionSteps = [maxDimension, Math.min(maxDimension, 900), 680, 480, 360]
                    .filter((dim, idx, arr) => dim > 0 && arr.indexOf(dim) === idx);
                const qualitySteps = [0.82, 0.72, 0.62, 0.50, 0.38];
                let bestResult = "";
                for (const dim of dimensionSteps) {
                    const scale = Math.min(1, dim / Math.max(img.naturalWidth, img.naturalHeight));
                    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
                    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
                    context.clearRect(0, 0, canvas.width, canvas.height);
                    context.drawImage(img, 0, 0, canvas.width, canvas.height);
                    for (const quality of qualitySteps) {
                        let candidate = canvas.toDataURL("image/webp", quality);
                        if (!candidate.startsWith("data:image/webp")) {
                            candidate = canvas.toDataURL("image/jpeg", quality);
                        } else {
                            const jpegCandidate = canvas.toDataURL("image/jpeg", quality);
                            if (jpegCandidate.length < candidate.length) {
                                candidate = jpegCandidate;
                            }
                        }
                        if (!bestResult || candidate.length < bestResult.length) {
                            bestResult = candidate;
                        }
                        if (candidate.length <= maxTargetChars) {
                            releaseUrl();
                            resolve(candidate);
                            return;
                        }
                    }
                }
                releaseUrl();
                resolve(bestResult);
            } catch (error) {
                releaseUrl();
                reject(error);
            }
        };
        img.src = objectUrl;
    });
}

function initImageUpload() {
    const fileInput = document.getElementById("art-file-input");
    const uploadPlaceholder = document.getElementById("upload-placeholder");
    const imagePreviewContainer = document.getElementById("image-preview-container");
    const imagePreview = document.getElementById("image-preview");
    const removeImgBtn = document.getElementById("remove-img-btn");

    if (!fileInput) return;

    let coverCompressionToken = 0;
    let thumbCompressionToken = 0;

    fileInput.addEventListener("change", (e) => {
        const file = e.target.files[0];
        if (!file) return;

        // Strict file validation
        if (!file.type.startsWith("image/")) {
            showGlobalStatus("ദയവായി ഒരു സാധുവായ ഇമേജ് ഫയൽ (JPG, PNG, WebP) തിരഞ്ഞെടുക്കുക.", "error");
            fileInput.value = "";
            return;
        }
        if (file.size > 12 * 1024 * 1024) {
            showGlobalStatus("ചിത്രത്തിന്റെ വലിപ്പം 12MB-യിൽ കുറവായിരിക്കണം.", "error");
            fileInput.value = "";
            return;
        }

        const token = ++coverCompressionToken;
        selectedCoverFile = file;
        articleImageChanged = true;
        try {
            const previewUrl = URL.createObjectURL(file);
            if (imagePreview) imagePreview.src = previewUrl;
            if (uploadPlaceholder) uploadPlaceholder.classList.add("hidden");
            if (imagePreviewContainer) imagePreviewContainer.classList.remove("hidden");
        } catch (_) {}

        compressAdminImage(file).then(compressed => {
            if (token !== coverCompressionToken) return;
            selectedBase64Image = compressed;
            if (imagePreview && !imagePreview.src.startsWith("blob:")) imagePreview.src = selectedBase64Image;
        }).catch(error => {
            console.error("[Admin] Cover image compression failed:", error);
        });
    });

    if (removeImgBtn) {
        removeImgBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            coverCompressionToken += 1;
            selectedCoverFile = null;
            selectedBase64Image = "";
            articleImageChanged = true;
            fileInput.value = "";
            if (imagePreview) imagePreview.src = "";
            if (imagePreviewContainer) imagePreviewContainer.classList.add("hidden");
            if (uploadPlaceholder) uploadPlaceholder.classList.remove("hidden");
        });
    }

    // Thumbnail / Social Sharing Image (og:image) Upload
    const thumbInput = document.getElementById("art-thumb-input");
    const thumbPlaceholder = document.getElementById("thumb-placeholder");
    const thumbPreviewContainer = document.getElementById("thumb-preview-container");
    const thumbPreview = document.getElementById("thumb-preview");
    const removeThumbBtn = document.getElementById("remove-thumb-btn");

    if (thumbInput) {
        thumbInput.addEventListener("change", (e) => {
            const file = e.target.files[0];
            if (!file) return;

            if (!file.type.startsWith("image/")) {
                showGlobalStatus("ദയവായി ഒരു സാധുവായ ഇമേജ് ഫയൽ (JPG, PNG, WebP) തിരഞ്ഞെടുക്കുക.", "error");
                thumbInput.value = "";
                return;
            }
            if (file.size > 12 * 1024 * 1024) {
                showGlobalStatus("ചിത്രത്തിന്റെ വലിപ്പം 12MB-യിൽ കുറവായിരിക്കണം.", "error");
                thumbInput.value = "";
                return;
            }

            const token = ++thumbCompressionToken;
            selectedThumbFile = file;
            articleThumbnailChanged = true;
            try {
                const previewUrl = URL.createObjectURL(file);
                if (thumbPreview) thumbPreview.src = previewUrl;
                if (thumbPlaceholder) thumbPlaceholder.classList.add("hidden");
                if (thumbPreviewContainer) thumbPreviewContainer.classList.remove("hidden");
            } catch (_) {}

            compressAdminImage(file, 800).then(compressed => {
                if (token !== thumbCompressionToken) return;
                selectedBase64Thumbnail = compressed;
                if (thumbPreview && !thumbPreview.src.startsWith("blob:")) thumbPreview.src = selectedBase64Thumbnail;
            }).catch(error => {
                console.error("[Admin] Thumbnail image compression failed:", error);
            });
        });
    }

    if (removeThumbBtn) {
        removeThumbBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            thumbCompressionToken += 1;
            selectedThumbFile = null;
            selectedBase64Thumbnail = "";
            articleThumbnailChanged = true;
            if (thumbInput) thumbInput.value = "";
            if (thumbPreview) thumbPreview.src = "";
            if (thumbPreviewContainer) thumbPreviewContainer.classList.add("hidden");
            if (thumbPlaceholder) thumbPlaceholder.classList.remove("hidden");
        });
    }
}

function resolveAudioContentType(file) {
    const rawType = String(file?.type || "").trim().toLowerCase();
    if (rawType.startsWith("audio/")) return rawType;
    const name = String(file?.name || "").toLowerCase();
    if (name.endsWith(".mp3")) return "audio/mpeg";
    if (name.endsWith(".wav")) return "audio/wav";
    if (name.endsWith(".m4a")) return "audio/mp4";
    if (name.endsWith(".aac")) return "audio/aac";
    if (name.endsWith(".ogg")) return "audio/ogg";
    if (name.endsWith(".webm")) return "audio/webm";
    return "audio/mpeg";
}

function syncAdminAudioPreviewUI({ url = "", fileName = "" } = {}) {
    const audioPreview = document.getElementById("art-audio-preview");
    const statusEl = document.getElementById("art-audio-status");
    const removeBtn = document.getElementById("remove-art-audio-btn");
    const cleanUrl = String(url || "").trim();

    if (cleanUrl) {
        if (audioPreview) {
            audioPreview.src = cleanUrl;
            audioPreview.classList.remove("hidden");
        }
        if (removeBtn) removeBtn.classList.remove("hidden");
        if (statusEl) statusEl.textContent = fileName || "Audio attached";
    } else {
        if (audioPreview) {
            audioPreview.pause();
            audioPreview.removeAttribute("src");
            audioPreview.load();
            audioPreview.classList.add("hidden");
        }
        if (removeBtn) removeBtn.classList.add("hidden");
        if (statusEl) statusEl.textContent = "No audio uploaded";
    }
}

function initAudioUpload() {
    const audioInput = document.getElementById("art-audio-input");
    const removeAudioBtn = document.getElementById("remove-art-audio-btn");
    if (!audioInput) return;

    audioInput.addEventListener("change", (e) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const isAudioType = String(file.type || "").toLowerCase().startsWith("audio/");
        const hasAudioExt = /\.(mp3|wav|m4a|aac|ogg|webm)$/i.test(file.name || "");
        if (!isAudioType && !hasAudioExt) {
            showGlobalStatus("ദയവായി ഒരു സാധുവായ ഓഡിയോ ഫയൽ (MP3, WAV, M4A, AAC, OGG) തിരഞ്ഞെടുക്കുക.", "error");
            audioInput.value = "";
            return;
        }
        if (file.size > 25 * 1024 * 1024) {
            showGlobalStatus("ഓഡിയോ ഫയലിന്റെ വലിപ്പം 25MB-ൽ കുറവായിരിക്കണം.", "error");
            audioInput.value = "";
            return;
        }

        selectedAudioFile = file;
        articleAudioChanged = true;
        try {
            const previewUrl = URL.createObjectURL(file);
            const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
            syncAdminAudioPreviewUI({ url: previewUrl, fileName: `${file.name} (${sizeMb} MB)` });
        } catch (_) {
            syncAdminAudioPreviewUI({ url: "", fileName: "" });
        }
    });

    if (removeAudioBtn) {
        removeAudioBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            selectedAudioFile = null;
            existingArticleAudioUrl = "";
            articleAudioChanged = true;
            audioInput.value = "";
            syncAdminAudioPreviewUI({ url: "" });
        });
    }
}

/* ═══════════════════════════════════════════════════════════
   6B. SINGLE-AUTHOR BOOK MANAGER SUITE (STEP-BY-STEP WORKFLOW & REORDERING)
   ═══════════════════════════════════════════════════════════ */

function normalizeStringClean(s) {
    return (s || "")
        .toString()
        .normalize('NFC')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
}

function matchesBookExact(art, bName, bTitle, bId) {
    if (!art) return false;
    if (bId && art.id === bId) return false;
    if (art.type === "BOOK") return false;

    const artBook = normalizeStringClean(art.bookName || art.playlistName);
    const artBookId = (art.bookId || "").trim();

    if (bId && artBookId && bId === artBookId) return true;
    if (bName && artBook && bName === artBook) return true;
    if (bTitle && artBook && bTitle === artBook) return true;
    if (bName && artBook && bName.length >= 3 && (artBook.includes(bName) || bName.includes(artBook))) return true;
    if (bTitle && artBook && bTitle.length >= 3 && (artBook.includes(bTitle) || bTitle.includes(artBook))) return true;

    return false;
}

let isBookManagerSuiteInitialized = false;

function initBookManagerSuite() {
    if (isBookManagerSuiteInitialized) return;
    isBookManagerSuiteInitialized = true;
    initBookCoverUploader();
    initBookSwitcherAndStep1();
    initChapterWriter();
    initChapterReordering();
    initBookAttachExistingArticles();
    initBookPresentationUpload();
}

/* ═══════════ 1. BOOK COVER UPLOADER (STEP 1) ═══════════ */
function initBookCoverUploader() {
    const fileInput = document.getElementById("book-cover-input") || document.querySelector('input[name="book-cover-input"]');
    const placeholder = document.getElementById("book-upload-placeholder");
    const previewContainer = document.getElementById("book-image-preview-container");
    const previewImg = document.getElementById("book-image-preview");
    const removeBtn = document.getElementById("remove-book-img-btn");
    const dropzone = document.getElementById("book-cover-dropzone");

    function showCoverError(msg) {
        const errEl = document.getElementById("book-cover-error");
        if (errEl) {
            errEl.textContent = msg;
            errEl.classList.remove("hidden");
        }
    }

    function clearCoverError() {
        const errEl = document.getElementById("book-cover-error");
        if (errEl) {
            errEl.textContent = "";
            errEl.classList.add("hidden");
        }
    }

    function handleCoverFile(file) {
        clearCoverError();
        if (!file) return;

        if (!file.type || !file.type.startsWith("image/")) {
            showCoverError("ദയവായി ഒരു സാധുവായ ഇമേജ് ഫയൽ (JPG, PNG, WebP) തിരഞ്ഞെടുക്കുക.");
            showGlobalStatus("ദയവായി ഒരു സാധുവായ ഇമേജ് ഫയൽ (JPG, PNG, WebP) തിരഞ്ഞെടുക്കുക.", "error");
            if (fileInput) fileInput.value = "";
            return;
        }
        if (file.size > 12 * 1024 * 1024) {
            showCoverError("ചിത്രത്തിന്റെ വലിപ്പം 12MB-യിൽ കുറവായിരിക്കണം.");
            showGlobalStatus("ചിത്രത്തിന്റെ വലിപ്പം 12MB-യിൽ കുറവായിരിക്കണം.", "error");
            if (fileInput) fileInput.value = "";
            return;
        }

        selectedBookCoverFile = file;
        bookCoverChanged = true;
        try {
            const previewUrl = URL.createObjectURL(file);
            if (previewImg) previewImg.src = previewUrl;
            if (placeholder) placeholder.classList.add("hidden");
            if (previewContainer) previewContainer.classList.remove("hidden");
        } catch (_) {}

        compressAdminImage(file).then(compressed => {
            if (!bookCoverChanged || selectedBookCoverFile !== file) return;
            selectedBookCoverBase64 = compressed;
            if (previewImg && !previewImg.src.startsWith("blob:")) previewImg.src = compressed;
            clearCoverError();
        }).catch(error => {
            if (!bookCoverChanged || selectedBookCoverFile !== file) return;
            console.error("[Admin] Book cover compression failed:", error);
            showCoverError("ചിത്രം തയ്യാറാക്കുന്നതിൽ തടസ്സം നേരിട്ടു.");
        });
    }

    window.handleCoverFileSelected = handleCoverFile;

    if (fileInput) {
        fileInput.addEventListener("change", (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) handleCoverFile(file);
        });
    }

    if (dropzone) {
        ["dragenter", "dragover"].forEach(evt => {
            dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.classList.add("border-blue-600", "bg-blue-100/60");
            });
        });
        ["dragleave", "drop"].forEach(evt => {
            dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.classList.remove("border-blue-600", "bg-blue-100/60");
            });
        });
        dropzone.addEventListener("drop", (e) => {
            e.preventDefault();
            e.stopPropagation();
            dropzone.classList.remove("border-blue-600", "bg-blue-100/60");
            const dt = e.dataTransfer;
            const file = dt && dt.files && dt.files[0];
            if (file) handleCoverFile(file);
        });
    }

    function handleRemoveBookCover(e) {
        if (e) e.stopPropagation();
        selectedBookCoverFile = null;
        selectedBookCoverBase64 = "";
        bookCoverChanged = true;
        if (fileInput) fileInput.value = "";
        if (previewImg) previewImg.src = "";
        if (previewContainer) previewContainer.classList.add("hidden");
        if (placeholder) placeholder.classList.remove("hidden");
        clearCoverError();
    }

    window.handleRemoveBookCover = handleRemoveBookCover;
    if (removeBtn) {
        removeBtn.addEventListener("click", handleRemoveBookCover);
    }
}

window.toggleBookPremiumFields = function(checked) {
    const extraEl = document.getElementById("book-premium-extra-fields");
    if (extraEl) {
        if (checked) {
            extraEl.classList.remove("hidden");
        } else {
            extraEl.classList.add("hidden");
        }
    }
};

function restoreBookMetadataButtons() {
    document.querySelectorAll("#publish-book-cover-btn, #save-book-draft-btn").forEach(button => {
        button.disabled = false;
        if (button.dataset.defaultHtml) button.innerHTML = button.dataset.defaultHtml;
    });
}

async function resolveBookCoverImageFieldsForSave({
    savedDocId,
    bookCoverChanged,
    bookCoverSource,
    selectedBookCoverBase64 = "",
    existingCoverImage = "",
    baseBookDocument = {},
    imageUploadFailures = [],
    uploadCoverFn = uploadCoverAndThumbToStorage,
    uploadFileFn = uploadFile,
    compressImageFn = compressAdminImage,
    fitInlineImageFn = fitInlineImageDataUrl,
    resolveFallbackFn = resolveAdminImageFallback,
    timeoutMs = ADMIN_IMAGE_UPLOAD_TIMEOUT_MS
} = {}) {
    if (bookCoverChanged && bookCoverSource) {
        try {
            const { fullUrl, thumbUrl } = await uploadCoverFn({
                folderPrefix: `books/${savedDocId}`,
                coverSource: bookCoverSource,
                thumbSource: bookCoverSource,
                existingFullUrl: existingCoverImage,
                existingThumbUrl: existingCoverImage,
                uploadFileFn: (blob, storagePath, uploadOpts = {}) =>
                    uploadFileFn(blob, storagePath, { ...uploadOpts, showErrorToast: false }),
                timeoutMs
            });
            return buildStorageImageFields(fullUrl, thumbUrl);
        } catch (uploadError) {
            console.warn("[NUQTHA ADMIN] Book cover upload failed:", {
                code: uploadError?.code || "",
                status: uploadError?.status ?? uploadError?.status_ ?? null,
                serverResponse: uploadError?.serverResponse ?? uploadError?.customData?.serverResponse ?? null,
                message: uploadError?.message || String(uploadError || "")
            });
            throw uploadError;
        }
    }

    if (bookCoverChanged && !selectedBookCoverBase64 && !bookCoverSource) {
        return buildStorageImageFields("", "");
    }

    const safeExistingBookCover = existingCoverImage || selectedBookCoverBase64 || "";
    return buildPreservedOrStorageImageFields(safeExistingBookCover, safeExistingBookCover);
}

/* ═══════════ 2. BOOK SWITCHER & STEP 1 SAVING ═══════════ */
async function handleSaveBookStep1(e) {
    if (e && e.preventDefault) e.preventDefault();
    const clickedTarget = e?.target instanceof Element ? e.target : e?.currentTarget;
    const clickedButton = clickedTarget instanceof Element
        ? clickedTarget.closest("button")
        : null;
    const contentStatus = (clickedButton || clickedTarget)?.dataset?.status === "draft" ? "draft" : "published";

    // Clear previous inline errors
    const titleErrEl = document.getElementById("book-title-error");
    const coverErrEl = document.getElementById("book-cover-error");
    const introErrEl = document.getElementById("book-intro-error");
    if (titleErrEl) { titleErrEl.textContent = ""; titleErrEl.classList.add("hidden"); }
    if (coverErrEl) { coverErrEl.textContent = ""; coverErrEl.classList.add("hidden"); }
    if (introErrEl) { introErrEl.textContent = ""; introErrEl.classList.add("hidden"); }

    const nameInput = document.getElementById("book-meta-name") || document.querySelector('[name="book-meta-name"]') || document.querySelector('[data-book-title-input]');
    const name = (nameInput?.value || "").trim();

    const authorInput = document.getElementById("book-meta-author");
    const author = (authorInput?.value || "").trim() || "Single Author";

    const tagInput = document.getElementById("book-meta-tag") || document.querySelector('[name="book-meta-tag"]');
    const tagId = String(tagInput?.value || "").trim();
    const tag = adminCategoryNames.get(tagId) || tagId || "Premium Book";

    const dateVal = document.getElementById("book-meta-date")?.value.trim() || new Date().toLocaleDateString("en-GB", { day: 'numeric', month: 'short', year: 'numeric' });

    const introInput = document.getElementById("book-meta-intro") || document.getElementById("book-meta-desc");
    const intro = (introInput?.value || "").trim();

    let hasError = false;
    if (!name) {
        if (titleErrEl) {
            titleErrEl.textContent = "ദയവായി പുസ്തകത്തിന്റെ പേര് (Book Title) നൽകുക.";
            titleErrEl.classList.remove("hidden");
        }
        nameInput?.classList.add("border-rose-500", "focus:border-rose-600");
        nameInput?.focus();
        hasError = true;
    } else {
        nameInput?.classList.remove("border-rose-500", "focus:border-rose-600");
    }

    if (!intro && contentStatus === "published") {
        if (introErrEl) {
            introErrEl.textContent = "ദയവായി പുസ്തകത്തിന്റെ ആമുഖം (Book Introduction) നൽകുക.";
            introErrEl.classList.remove("hidden");
        }
        introInput?.classList.add("border-rose-500", "focus:border-rose-600");
        if (!hasError) introInput?.focus();
        hasError = true;
    } else {
        introInput?.classList.remove("border-rose-500", "focus:border-rose-600");
    }

    if (hasError) {
        const validationError = new Error(!name ? "Book title is required." : "Book introduction is required.");
        validationError.field = !name ? nameInput : introInput;
        throw validationError;
    }

    // Check if existing in Firestore (prioritize currently active book if editing)
    const existing = (activeBookCoverDoc && activeBookCoverDoc.id)
        ? (currentArticlesList.find(a => a.id === activeBookCoverDoc.id) || activeBookCoverDoc)
        : currentArticlesList.find(a => (a.type === "BOOK" || isMainBook(a)) && (
            normalizeStringClean(a.bookName) === normalizeStringClean(name) ||
            normalizeStringClean(a.title) === normalizeStringClean(name)
        ));

    const rawExistingCoverImage = getArticleImageUrl(existing, "");
    const existingCoverImage = isPlaceholderImageUrl(rawExistingCoverImage) ? "" : rawExistingCoverImage;
    const rawSelectedBookCover = sanitizeImageUrl(selectedBookCoverBase64);
    const cleanSelectedBookCover = isPlaceholderImageUrl(rawSelectedBookCover) ? "" : rawSelectedBookCover;
    let coverImage = bookCoverChanged
        ? cleanSelectedBookCover
        : (existingCoverImage || cleanSelectedBookCover);
    const imageUploadFailures = [];

    const saveButtons = [
        document.getElementById("publish-book-cover-btn"),
        document.getElementById("save-book-draft-btn")
    ].filter(Boolean);
    saveButtons.forEach(button => {
        if (!button.dataset.defaultHtml) button.dataset.defaultHtml = button.innerHTML;
        button.disabled = true;
        button.innerHTML = `<span class="inline-block animate-spin mr-2">⏳</span><span>സേവ് ചെയ്യുന്നു...</span>`;
    });

    try {
        const customBookSlugEl = document.getElementById("book-meta-slug");
        const customBookSlugVal = customBookSlugEl ? customBookSlugEl.value.trim() : "";
        let bookSlug = cleanCustomPath(customBookSlugVal, name);
        bookSlug = bookSlug.replace(/^(?:book|story|article)\/+/gi, "").trim() || slugifyText(name);

        const bookTypeSelect = document.getElementById("bookTypeInput");
        const isPremiumToggle = document.getElementById("book-meta-premium-toggle");
        const bookTypeValue = (bookTypeSelect ? bookTypeSelect.value : (isPremiumToggle && isPremiumToggle.checked ? "premium" : "free")).toLowerCase();
        const isPremium = bookTypeValue === "premium" || (isPremiumToggle ? isPremiumToggle.checked : false);
        const priceVal = parseFloat(document.getElementById("book-meta-price")?.value) || 0;
        const apkUrlVal = (document.getElementById("book-meta-apk-url")?.value || "").trim();
        const orderRaw = (document.getElementById("book-meta-order")?.value || "").trim();
        const parsedOrder = orderRaw !== "" && Number.isFinite(Number(orderRaw)) ? Math.max(1, Math.round(Number(orderRaw))) : null;
        const resolvedOrder = parsedOrder !== null
            ? parsedOrder
            : (Number.isFinite(Number(existing?.order)) && existing?.order !== null && existing?.order !== ""
                ? Number(existing.order)
                : (Number.isFinite(Number(existing?.priority)) && existing?.priority !== null && existing?.priority !== ""
                    ? Number(existing.priority)
                    : 1));
        const targetBookId = existing?.id || doc(collection(db, "articles")).id;
        const baseBookDocument = stripInlineImageAliasData({
            ...(existing || {}),
            title: name,
            bookName: name,
            author,
            category: tag,
            categoryId: tagId,
            categorySlug: tagId,
            slug: bookSlug,
            bookSlug,
            introduction: intro,
            description: intro,
            excerpt: intro,
            content: intro,
            type: bookTypeValue,
            bookType: bookTypeValue,
            accessType: bookTypeValue,
            isBook: true,
            isChapter: false,
            isPremium,
            price: isPremium ? (priceVal || 49) : 0,
            apkUrl: apkUrlVal,
            placement: "AUTO",
            priority: resolvedOrder,
            order: resolvedOrder,
            date: dateVal,
            visible: existing?.visible !== false,
            status: contentStatus
        });
        const savedDocId = existing ? existing.id : targetBookId;
        const bookCoverSource = selectedBookCoverFile || (bookCoverChanged ? cleanSelectedBookCover : "") || "";
        const bookImageFields = await resolveBookCoverImageFieldsForSave({
            savedDocId,
            bookCoverChanged,
            bookCoverSource,
            selectedBookCoverBase64: cleanSelectedBookCover,
            existingCoverImage,
            baseBookDocument,
            imageUploadFailures
        });

        const payload = {
            title: name,
            bookName: name,
            author: author,
            category: tag,
            categoryId: tagId,
            categorySlug: tagId,
            slug: bookSlug,
            bookSlug: bookSlug,
            ...bookImageFields,
            introduction: intro,
            excerpt: intro,
            content: intro,
            type: bookTypeValue, // 'free' or 'premium' (Section 2)
            bookType: bookTypeValue,
            accessType: bookTypeValue,
            isBook: true,
            isChapter: false,
            isPremium: isPremium,
            price: isPremium ? (priceVal || 49) : 0,
            apkUrl: apkUrlVal,
            placement: "AUTO",
            priority: resolvedOrder,
            order: resolvedOrder,
            date: dateVal,
            status: contentStatus,
            publishedAt: contentStatus === "published" ? serverTimestamp() : null,
            updatedAt: serverTimestamp()
        };

        const articleWritePromise = existing
            ? (getBookDocumentCollection(existing) === "articles"
                ? updateDoc(doc(db, "articles", savedDocId), payload)
                : updateDoc(doc(db, "articles", savedDocId), payload).catch(err => {
                    if (err?.code === "not-found") return null;
                    throw err;
                }))
            : setDoc(doc(db, "articles", targetBookId), {
                ...payload,
                createdAt: serverTimestamp()
            });

        const sanitizedExistingChapters = Array.isArray(existing?.chapters)
            ? existing.chapters.filter(ref => {
                const refId = extractChapterRefId(ref);
                if (!refId || !isSyntheticFallbackStubChapterId(refId)) return true;
                return Boolean(ref && typeof ref === "object" && String(ref.content || ref.body || "").trim());
            })
            : null;
        if (Array.isArray(sanitizedExistingChapters)) {
            payload.chapters = sanitizedExistingChapters;
        }

        const booksCollectionWritePromise = setDoc(doc(db, "books", savedDocId), {
            title: name,
            bookName: name,
            author: author,
            category: tag,
            categoryId: tagId,
            categorySlug: tagId,
            slug: bookSlug,
            bookSlug,
            type: bookTypeValue,
            bookType: bookTypeValue,
            accessType: bookTypeValue,
            isBook: true,
            isChapter: false,
            isPremium: isPremium,
            price: isPremium ? (priceVal || 49) : 0,
            order: resolvedOrder,
            priority: resolvedOrder,
            description: intro,
            introduction: intro,
            excerpt: intro,
            ...bookImageFields,
            date: dateVal,
            visible: existing?.visible !== false,
            status: contentStatus,
            publishedAt: contentStatus === "published" ? serverTimestamp() : null,
            ...(Array.isArray(sanitizedExistingChapters) ? { chapters: sanitizedExistingChapters } : {}),
            updatedAt: serverTimestamp(),
        }, { merge: true });

        const extraMergedIds = Array.isArray(existing?._mergedBookIds)
            ? existing._mergedBookIds.map(id => String(id || "").trim()).filter(id => id && id !== savedDocId)
            : [];
        const extraMergedWrites = extraMergedIds.flatMap(extraId =>
            ["articles", "books"].map(colName =>
                updateDoc(doc(db, colName, extraId), payload).catch(err => {
                    if (isFirestoreNotFoundError(err)) return null;
                    throw err;
                })
            )
        );

        await Promise.all([articleWritePromise, booksCollectionWritePromise, ...extraMergedWrites]);
        bookCoverChanged = false;
        selectedBookCoverFile = null;
        selectedBookCoverBase64 = bookImageFields.imageUrl || "";
        const bookCoverInput = document.getElementById("book-cover-input");
        if (bookCoverInput) bookCoverInput.value = "";
        const bookPreviewImg = document.getElementById("book-image-preview");
        if (bookPreviewImg && bookImageFields.imageUrl) bookPreviewImg.src = bookImageFields.imageUrl;
        invalidateAdminArticleCache();
        await bumpContentMetaVersion({ docId: savedDocId, action: existing ? "update-book" : "create-book" });

        if (existing) {
            Object.assign(existing, payload, { updatedAt: new Date() });
            activeBookCoverDoc = existing;
            showGlobalStatus(contentStatus === "draft"
                ? `📚 '${name}' ഡ്രാഫ്റ്റായി സേവ് ചെയ്തു.`
                : `✨ പുസ്തകം '${name}' വിജയകരമായി പ്രസിദ്ധീകരിച്ചു!`, "success");
        } else {
            const newBookEntry = { id: savedDocId, __adminCollection: "articles", ...payload, updatedAt: new Date() };
            currentArticlesList.unshift(newBookEntry);
            activeBookCoverDoc = newBookEntry;
            showGlobalStatus(contentStatus === "draft"
                ? `📚 പുതിയ പുസ്തകം '${name}' ഡ്രാഫ്റ്റായി സേവ് ചെയ്തു.`
                : `📚 പുതിയ പുസ്തകം '${name}' വിജയകരമായി പ്രസിദ്ധീകരിച്ചു!`, "success");
        }

        if (existing) {
            const existingIndex = currentArticlesList.findIndex(article => article.id === savedDocId);
            if (existingIndex === -1) {
                currentArticlesList.unshift({
                    ...existing,
                    id: savedDocId,
                    __adminCollection: getBookDocumentCollection(existing),
                    updatedAt: new Date()
                });
            }
        }

        // Update author & name on active book session
        activeBookName = name;
        activeBookAuthor = author;

        const allBooks = dedupeAdminRecords(currentArticlesList.filter(isBookCatalogRecord));
        bookStatusFilter = contentStatus;
        syncContentStatusFilters("[data-book-status-filter]", "bookStatusFilter", bookStatusFilter);
        updateBooksCounter(allBooks.length);
        updateActiveBookOverview(currentArticlesList);
        renderAdminBooksTab(currentArticlesList);
        renderAdminPublishedList(currentArticlesList);
        selectActiveBook(name, savedDocId);

        // Instantly reveal and scroll smoothly to Step 2
        const step2Wrapper = document.getElementById("bm-step2-3-wrapper");
        if (step2Wrapper) {
            step2Wrapper.classList.remove("hidden");
            setTimeout(() => {
                step2Wrapper.scrollIntoView({ behavior: "smooth", block: "start" });
            }, 80);
        }
        showOptionalImageUploadWarning(imageUploadFailures, "Book");

    } catch (err) {
        console.error("Save book error:", err?.code || "", err?.message || err);
        showGlobalStatus(getAdminWriteErrorMessage(err, "Book save"), "error");
        throw err;
    } finally {
        saveButtons.forEach(button => {
            button.disabled = false;
            button.innerHTML = button.dataset.defaultHtml || button.innerHTML;
        });
    }
}

window.handleSaveBookStep1 = handleSaveBookStep1;

function initBookSwitcherAndStep1() {
    const activeSelect = document.getElementById("bm-active-book-select");
    const newBookBtn = document.getElementById("bm-new-book-btn");
    const publishBtn = document.getElementById("publish-book-cover-btn");
    const saveDraftBtn = document.getElementById("save-book-draft-btn");

    document.querySelectorAll("[data-book-status-filter]").forEach(button => {
        button.addEventListener("click", () => {
            bookStatusFilter = button.dataset.bookStatusFilter || "published";
            syncContentStatusFilters("[data-book-status-filter]", "bookStatusFilter", bookStatusFilter);
            renderAdminBooksTab(currentArticlesList);
        });
    });

    if (activeSelect) {
        activeSelect.addEventListener("change", () => {
            const val = activeSelect.value.trim();
            const selectedBook = currentArticlesList.find(book => book.id === val && isMainBook(book));
            selectActiveBook(selectedBook ? getValidBookTitle(selectedBook) : val, selectedBook?.id || "");
        });
    }

    if (newBookBtn) {
        newBookBtn.addEventListener("click", () => {
            resetBookManagerForm();
            showGlobalStatus("✨ പുതിയ പുസ്തകം തയ്യാറാക്കുക: വിവരങ്ങൾ നൽകി സേവ് ചെയ്യുക.", "info");
        });
    }

    // Attach real-time input listener to clear error border/message on typing
    const nameInputEl = document.getElementById("book-meta-name") || document.querySelector('[name="book-meta-name"]') || document.querySelector('[data-book-title-input]');
    if (nameInputEl) {
        nameInputEl.addEventListener("input", () => {
            const titleErrEl = document.getElementById("book-title-error");
            if (titleErrEl) {
                titleErrEl.textContent = "";
                titleErrEl.classList.add("hidden");
            }
            nameInputEl.classList.remove("border-rose-500", "focus:border-rose-600");
        });
    }

    const introInputEl = document.getElementById("book-meta-intro") || document.getElementById("book-meta-desc");
    if (introInputEl) {
        introInputEl.addEventListener("input", () => {
            const introErrEl = document.getElementById("book-intro-error");
            if (introErrEl) {
                introErrEl.textContent = "";
                introErrEl.classList.add("hidden");
            }
            introInputEl.classList.remove("border-rose-500", "focus:border-rose-600");
        });
    }

    // Sync Book Access Type select (#bookTypeInput) with Premium Toggle
    const bookTypeInput = document.getElementById("bookTypeInput");
    const isPremiumToggle = document.getElementById("book-meta-premium-toggle");
    if (bookTypeInput) {
        bookTypeInput.addEventListener("change", (e) => {
            const isPrem = e.target.value === "premium";
            if (isPremiumToggle) {
                isPremiumToggle.checked = isPrem;
                if (window.toggleBookPremiumFields) window.toggleBookPremiumFields(isPrem);
            }
        });
    }
    if (isPremiumToggle) {
        isPremiumToggle.addEventListener("change", (e) => {
            if (bookTypeInput) {
                bookTypeInput.value = e.target.checked ? "premium" : "free";
            }
        });
    }

    if (publishBtn) {
        publishBtn.addEventListener("click", event => runAction(publishBtn, () => handleSaveBookStep1(event), {
            event,
            loadingText: "Saving...",
            successMsg: "Book published successfully.",
            successButtonText: "Published",
            onTimeout() {
                restoreBookMetadataButtons();
                showGlobalStatus("Book save is taking longer than usual and may still complete. Check before retrying.", "info");
            },
            validate() {
                requireAdminField(document.getElementById("book-meta-name"), "Book title");
                requireAdminField(document.getElementById("book-meta-tag"), "Book category");
                requireAdminField(document.getElementById("book-meta-intro"), "Introduction");
            }
        }));
    }
    if (saveDraftBtn) {
        saveDraftBtn.addEventListener("click", event => runAction(saveDraftBtn, () => handleSaveBookStep1(event), {
            event,
            loadingText: "Saving...",
            successMsg: "Book saved as draft.",
            successButtonText: "Saved",
            onTimeout() {
                restoreBookMetadataButtons();
                showGlobalStatus("Book save is taking longer than usual and may still complete. Check before retrying.", "info");
            },
            validate() {
                requireAdminField(document.getElementById("book-meta-name"), "Book title");
                requireAdminField(document.getElementById("book-meta-tag"), "Book category");
            }
        }));
    }
}

// ========================================================
// SECTION 2: ADMIN.JS - Save New Book with Type to Firebase
// ========================================================
export async function addNewBook(database = db) {
  const titleEl = document.getElementById('bookTitle') || document.getElementById('book-meta-name');
  const authorEl = document.getElementById('bookAuthor') || document.getElementById('book-meta-author');
  const typeEl = document.getElementById('bookTypeInput');
  const typeVal = typeEl ? typeEl.value : 'free';

  const bookData = {
    title: (titleEl?.value || "").trim(),
    author: (authorEl?.value || "").trim() || "Nuqtha Press",
    type: typeVal, // 'free' allengil 'premium'
    accessType: typeVal,
    isPremium: typeVal === "premium",
    isBook: true,
    status: "published",
    publishedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };

  if (!bookData.title) {
    showGlobalStatus("ദയവായി പുസ്തകത്തിന്റെ പേര് നൽകുക.", "error");
    titleEl?.focus();
    return;
  }

  const docRef = await addDoc(collection(database, "books"), bookData);
  purgePublicCaches();
  showGlobalStatus("Book added successfully!", "success");
  return docRef;
}
window.addNewBook = addNewBook;

function resetBookManagerForm() {
    activeBookName = "";
    activeBookAuthor = "";
    activeBookCoverDoc = null;
    activeBookChapters = [];
    selectedBookCoverBase64 = "";
    bookCoverChanged = false;

    const titleErrEl = document.getElementById("book-title-error");
    const coverErrEl = document.getElementById("book-cover-error");
    const introErrEl = document.getElementById("book-intro-error");
    if (titleErrEl) { titleErrEl.textContent = ""; titleErrEl.classList.add("hidden"); }
    if (coverErrEl) { coverErrEl.textContent = ""; coverErrEl.classList.add("hidden"); }
    if (introErrEl) { introErrEl.textContent = ""; introErrEl.classList.add("hidden"); }

    const activeSelect = document.getElementById("bm-active-book-select");
    if (activeSelect) activeSelect.value = "";

    const nameInput = document.getElementById("book-meta-name");
    nameInput?.classList.remove("border-rose-500", "focus:border-rose-600");
    const authorInput = document.getElementById("book-meta-author");
    const tagInput = document.getElementById("book-meta-tag");
    const introInput = document.getElementById("book-meta-intro") || document.getElementById("book-meta-desc");
    introInput?.classList.remove("border-rose-500", "focus:border-rose-600");
    const dateInput = document.getElementById("book-meta-date");
    const removeBtn = document.getElementById("remove-book-img-btn");

    if (nameInput) nameInput.value = "";
    if (authorInput) authorInput.value = "";
    if (tagInput) tagInput.value = "premium-book";
    const categoryInput = document.getElementById("book-custom-category");
    if (categoryInput) categoryInput.value = "";
    const categoryStatus = document.getElementById("book-category-status");
    if (categoryStatus) {
        categoryStatus.textContent = "";
        categoryStatus.classList.remove("text-rose-600");
    }
    void populateCategoryControls("", "", "premium-book", "Premium Book");
    if (introInput) introInput.value = "";
    if (dateInput) dateInput.value = "";
    const bookTypeInput = document.getElementById("bookTypeInput");
    if (bookTypeInput) bookTypeInput.value = "free";
    const isPremiumToggle = document.getElementById("book-meta-premium-toggle");
    if (isPremiumToggle) isPremiumToggle.checked = false;
    if (window.toggleBookPremiumFields) window.toggleBookPremiumFields(false);
    const priceInput = document.getElementById("book-meta-price");
    if (priceInput) priceInput.value = "";
    const orderInput = document.getElementById("book-meta-order");
    if (orderInput) orderInput.value = "";
    const apkUrlInput = document.getElementById("book-meta-apk-url");
    if (apkUrlInput) apkUrlInput.value = "";
    const bookSlugInput = document.getElementById("book-meta-slug");
    if (bookSlugInput) {
        bookSlugInput.value = "";
        delete bookSlugInput.dataset.touched;
    }
    if (removeBtn) removeBtn.click();
    selectedBookCoverFile = null;
    selectedBookCoverBase64 = "";
    bookCoverChanged = false;

    const publishBtn = document.getElementById("publish-book-cover-btn");
    if (publishBtn) {
        publishBtn.innerHTML = `<span>സേവ് ചെയ്ത് അധ്യായങ്ങൾ ചേർക്കലിലേക്ക് കടക്കുക (Save & Continue to Step 2)</span><svg class="w-4 h-4 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M14 5l7 7m0 0l-7 7m7-7H3"></path></svg>`;
        publishBtn.dataset.defaultHtml = publishBtn.innerHTML;
    }

    const wrapper = document.getElementById("bm-step2-3-wrapper");
    if (wrapper) wrapper.classList.add("hidden");

    nameInput?.focus();
    renderAdminBooksTab(currentArticlesList);
}

function selectActiveBook(bookName, bookId = "") {
    const wrapper = document.getElementById("bm-step2-3-wrapper");
    if (!bookName) {
        if (wrapper) wrapper.classList.add("hidden");
        activeBookName = "";
        activeBookAuthor = "";
        activeBookCoverDoc = null;
        activeBookChapters = [];
        return;
    }

    const cleanTarget = normalizeStringClean(bookName);
    const bookCover = (bookId
        ? currentArticlesList.find(a => a.id === bookId && isMainBook(a))
        : currentArticlesList.find(a => a.id === bookName && isMainBook(a)) ||
          currentArticlesList.find(a => (a.type === "BOOK" || isMainBook(a)) && (
        normalizeStringClean(a.bookName) === cleanTarget ||
        normalizeStringClean(a.title) === cleanTarget
    )));

    activeBookName = bookCover ? (bookCover.bookName || bookCover.title) : bookName;
    activeBookAuthor = bookCover ? (bookCover.author || bookCover.authorName || "") : "";
    activeBookCoverDoc = bookCover || null;

    // Populate Step 1 fields
    const nameInput = document.getElementById("book-meta-name");
    const authorInput = document.getElementById("book-meta-author");
    const tagInput = document.getElementById("book-meta-tag");
    const introInput = document.getElementById("book-meta-intro") || document.getElementById("book-meta-desc");
    const dateInput = document.getElementById("book-meta-date");
    const previewImg = document.getElementById("book-image-preview");
    const previewContainer = document.getElementById("book-image-preview-container");
    const placeholder = document.getElementById("book-upload-placeholder");

    if (nameInput) nameInput.value = activeBookName;
    const bookSlugInput = document.getElementById("book-meta-slug");
    if (bookSlugInput) {
        const cleanSlug = String(bookCover?.slug || (activeBookName ? cleanCustomPath("", activeBookName) : "")).replace(/^(?:book|story)\//gi, "");
        bookSlugInput.value = cleanSlug;
        if (cleanSlug) bookSlugInput.dataset.touched = "true";
        else delete bookSlugInput.dataset.touched;
    }
    if (authorInput) authorInput.value = activeBookAuthor;
    const bookCategoryId = bookCover ? getArticleCategoryId(bookCover) : "premium-book";
    const bookCategoryName = bookCover
        ? adminCategoryNames.get(bookCategoryId) || bookCover.category || bookCategoryId
        : "Premium Book";
    if (tagInput) tagInput.value = bookCategoryId;
    void populateCategoryControls("", "", bookCategoryId, bookCategoryName);
    if (introInput) introInput.value = bookCover?.introduction || bookCover?.excerpt || bookCover?.content || "";
    if (dateInput) dateInput.value = bookCover?.date || "";

    const isPrem = Boolean(bookCover?.isPremium === true || bookCover?.type === "premium" || bookCover?.bookType === "premium" || (typeof bookCover?.category === "string" && bookCover.category.toLowerCase().includes("premium")));
    const bookTypeInput = document.getElementById("bookTypeInput");
    if (bookTypeInput) bookTypeInput.value = isPrem ? "premium" : "free";
    const isPremiumToggle = document.getElementById("book-meta-premium-toggle");
    if (isPremiumToggle) isPremiumToggle.checked = isPrem;
    if (window.toggleBookPremiumFields) window.toggleBookPremiumFields(isPrem);
    const priceInput = document.getElementById("book-meta-price");
    if (priceInput) priceInput.value = (bookCover?.price !== undefined && bookCover.price !== null) ? bookCover.price : "";
    const orderInput = document.getElementById("book-meta-order");
    if (orderInput) {
        const orderVal = bookCover?.order ?? bookCover?.priority;
        orderInput.value = (orderVal !== undefined && orderVal !== null && orderVal !== "") ? String(orderVal) : "";
    }
    const apkUrlInput = document.getElementById("book-meta-apk-url");
    if (apkUrlInput) apkUrlInput.value = bookCover?.apkUrl || "";

    const rawActiveCoverUrl = bookCover ? getArticleImageUrl(bookCover, "") : "";
    const activeCoverUrl = isPlaceholderImageUrl(rawActiveCoverUrl) ? "" : rawActiveCoverUrl;
    selectedBookCoverFile = null;
    bookCoverChanged = false;
    const bookCoverInput = document.getElementById("book-cover-input");
    if (bookCoverInput) bookCoverInput.value = "";
    if (previewImg && previewContainer && placeholder) {
        if (activeCoverUrl) {
            previewImg.src = activeCoverUrl;
            previewContainer.classList.remove("hidden");
            placeholder.classList.add("hidden");
            selectedBookCoverBase64 = activeCoverUrl;
        } else {
            previewImg.removeAttribute("src");
            previewContainer.classList.add("hidden");
            placeholder.classList.remove("hidden");
            selectedBookCoverBase64 = "";
        }
    }

    // Update Step 1 button to clarify editing active book
    const publishBtn = document.getElementById("publish-book-cover-btn");
    if (publishBtn) {
        publishBtn.innerHTML = `<span>💾 '${activeBookName}' വിവരങ്ങൾ അപ്‌ഡേറ്റ് ചെയ്യുക (Update Book Details)</span><svg class="w-4 h-4 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"></path></svg>`;
        publishBtn.dataset.defaultHtml = publishBtn.innerHTML;
    }

    // Activate Step 2 & 3
    if (wrapper) wrapper.classList.remove("hidden");

    const titleBadge = document.getElementById("bm-active-book-title-badge");
    const authorBadge = document.getElementById("bm-active-book-author-badge");
    if (titleBadge) titleBadge.textContent = activeBookName;
    if (authorBadge) authorBadge.textContent = activeBookAuthor || "Single Author";

    // Synchronize select dropdown
    const activeSelect = document.getElementById("bm-active-book-select");
    if (activeSelect && activeSelect.value !== bookCover?.id) {
        activeSelect.value = bookCover?.id || "";
    }

    // Filter chapters for this book
    loadAndRenderBookChapters();
    renderBookManagerCompactArticles(currentArticlesList, activeBookName);
    renderAdminBooksTab(currentArticlesList);
}

async function loadAndRenderBookChapters() {
    if (!activeBookName && !activeBookCoverDoc) {
        activeBookChapters = [];
        renderBookChaptersReorderList([]);
        return;
    }

    const latestBookInPool = activeBookCoverDoc?.id
        ? currentArticlesList.find(a => a.id === activeBookCoverDoc.id && isMainBook(a))
        : null;
    if (latestBookInPool) {
        activeBookCoverDoc = latestBookInPool;
    }

    const bookTarget = activeBookCoverDoc || {
        id: activeBookCoverDoc?.id || "",
        title: activeBookName,
        bookName: activeBookName
    };

    activeBookChapters = filterAndSortChapters(bookTarget, currentArticlesList, { includeDrafts: true });

    // If not found in current local list or 0 chapters, fetch asynchronously from Firestore (without fallback stubs)
    if (activeBookChapters.length === 0 && (bookTarget.id || activeBookName)) {
        try {
            const listEl = document.getElementById("book-chapters-reorder-list");
            if (listEl) {
                listEl.innerHTML = '<p class="text-xs text-center py-6 text-indigo-600 animate-pulse font-bold">അധ്യായങ്ങൾ ലോഡ് ചെയ്യുന്നു...</p>';
            }
            const targetId = bookTarget.id || (currentArticlesList.find(a =>
                a.type === "BOOK" && (normalizeStringClean(a.bookName) === normalizeStringClean(activeBookName) || normalizeStringClean(a.title) === normalizeStringClean(activeBookName))
            )?.id) || activeBookName;

            const fetched = await getBookChapters(targetId, {
                articlesPool: currentArticlesList,
                timeoutMs: 6000,
                includeDrafts: true,
                includeFallback: false
            });
            const chaptersArr = Array.isArray(fetched) ? fetched : (fetched?.chapters || []);
            if (chaptersArr && chaptersArr.length > 0) {
                activeBookChapters = chaptersArr;
            }
        } catch (fErr) {
            console.warn("[Admin] Live chapters fetch fallback:", fErr);
        }
    }

    renderBookChaptersReorderList(activeBookChapters);
}

/* ═══════════ 3. STEP 2: CHAPTER WRITER (SINGLE AUTHOR - NO AUTHOR INPUT) ═══════════ */
function initChapterWriter() {
    const fileInput = document.getElementById("bm-art-image-input");
    const placeholder = document.getElementById("bm-art-image-placeholder");
    const previewContainer = document.getElementById("bm-art-image-preview-container");
    const previewImg = document.getElementById("bm-art-image-preview");
    const removeBtn = document.getElementById("bm-remove-art-img-btn");
    const publishBtn = document.getElementById("bm-publish-article-btn");
    const dropzone = document.getElementById("bm-art-image-dropzone") || (fileInput ? fileInput.parentElement : null);

    function clearChapterImagePreviewUI() {
        bmSelectedArticleImage = "";
        bmSelectedChapterFile = null;
        if (fileInput) fileInput.value = "";
        if (previewImg) previewImg.src = "";
        if (previewContainer) previewContainer.classList.add("hidden");
        if (placeholder) placeholder.classList.remove("hidden");
    }

    if (fileInput) {
        function handleChapterImg(file) {
            if (!file || !file.type || !file.type.startsWith("image/")) {
                showGlobalStatus("ദയവായി ഒരു സാധുവായ ചിത്രം തിരഞ്ഞെടുക്കുക.", "error");
                if (fileInput) fileInput.value = "";
                return;
            }
            if (file.size > 12 * 1024 * 1024) {
                showGlobalStatus("ചിത്രത്തിന്റെ വലിപ്പം 12MB-യിൽ കുറവായിരിക്കണം.", "error");
                if (fileInput) fileInput.value = "";
                return;
            }

            bmSelectedChapterFile = file;
            bmChapterImageChanged = true;
            try {
                const previewUrl = URL.createObjectURL(file);
                if (previewImg) previewImg.src = previewUrl;
                if (placeholder) placeholder.classList.add("hidden");
                if (previewContainer) previewContainer.classList.remove("hidden");
            } catch (_) {}

            compressAdminImage(file).then(compressed => {
                bmSelectedArticleImage = compressed;
                if (previewImg && !previewImg.src.startsWith("blob:")) previewImg.src = bmSelectedArticleImage;
                if (placeholder) placeholder.classList.add("hidden");
                if (previewContainer) previewContainer.classList.remove("hidden");
            }).catch(error => {
                console.error("[Admin] Chapter cover compression failed:", error);
                showGlobalStatus("അധ്യായത്തിന്റെ ചിത്രം തയ്യാറാക്കാൻ കഴിഞ്ഞില്ല.", "error");
            });
        }

        fileInput.addEventListener("change", (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) handleChapterImg(file);
        });

        if (dropzone) {
            dropzone.addEventListener("click", (e) => {
                if (e.target !== fileInput && !e.target.closest("#bm-remove-art-img-btn")) {
                    fileInput.click();
                }
            });
            ["dragenter", "dragover"].forEach(evt => {
                dropzone.addEventListener(evt, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dropzone.classList.add("border-emerald-600", "bg-emerald-100/40");
                });
            });
            ["dragleave", "drop"].forEach(evt => {
                dropzone.addEventListener(evt, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dropzone.classList.remove("border-emerald-600", "bg-emerald-100/40");
                });
            });
            dropzone.addEventListener("drop", (e) => {
                const dt = e.dataTransfer;
                const file = dt && dt.files && dt.files[0];
                if (file) handleChapterImg(file);
            });
        }
    }

    if (removeBtn) {
        removeBtn.addEventListener("click", (e) => {
            if (e) e.stopPropagation();
            bmChapterImageChanged = true;
            clearChapterImagePreviewUI();
        });
    }

    let isSavingChapter = false;
    let editingChapterId = null;
    const getChapterSubmitButtonHtml = () => editingChapterId
        ? '<span>അധ്യായം അപ്‌ഡേറ്റ് ചെയ്യുക (Update Chapter)</span><svg class="w-4 h-4 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"></path></svg>'
        : '<span>ഈ അധ്യായം പുസ്തകത്തിലേക്ക് ചേർക്കുക (Add Chapter to Book)</span><svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 4v16m8-8H4"></path></svg>';
    const restoreChapterSubmitButton = () => {
        if (!publishBtn) return;
        publishBtn.disabled = false;
        publishBtn.innerHTML = getChapterSubmitButtonHtml();
        publishBtn.dataset.defaultHtml = publishBtn.innerHTML;
    };

    function showChapterInlineMsg(text, type = "error") {
        const msgEl = document.getElementById("bm-chapter-msg");
        if (!msgEl) return;
        msgEl.textContent = text;
        msgEl.classList.remove("hidden");
        if (type === "error") {
            msgEl.className = "p-3 rounded-xl text-xs font-bold text-center mb-3 bg-rose-50 text-rose-700 border border-rose-200 block";
        } else {
            msgEl.className = "p-3 rounded-xl text-xs font-bold text-center mb-3 bg-emerald-50 text-emerald-800 border border-emerald-200 block";
        }
    }

    function clearChapterInlineMsg() {
        const msgEl = document.getElementById("bm-chapter-msg");
        if (msgEl) {
            msgEl.textContent = "";
            msgEl.className = "hidden p-3 rounded-xl text-xs font-bold text-center mb-3";
        }
    }

    function resetChapterEditMode() {
        editingChapterId = null;
        bmChapterImageChanged = false;
        clearChapterImagePreviewUI();
        const cancelBtn = document.getElementById("bm-cancel-edit-chapter-btn");
        const publishBtn = document.getElementById("bm-publish-article-btn");
        if (cancelBtn) cancelBtn.classList.add("hidden");
        if (publishBtn) {
            publishBtn.innerHTML = '<span>ഈ അധ്യായം പുസ്തകത്തിലേക്ക് ചേർക്കുക (Add Chapter to Book)</span><svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 4v16m8-8H4"></path></svg>';
            publishBtn.dataset.defaultHtml = publishBtn.innerHTML;
        }
        const excerptInput = document.getElementById("bm-art-excerpt");
        if (excerptInput) excerptInput.value = "";
        const resetColorsBtn = document.getElementById("bm-reset-colors-btn");
        if (resetColorsBtn) resetColorsBtn.click();
        const chapterSlugInput = document.getElementById("bm-customSlug");
        if (chapterSlugInput) {
            chapterSlugInput.value = "";
            delete chapterSlugInput.dataset.touched;
        }
    }

    async function startEditChapter(id) {
        const localArt = (activeBookChapters && activeBookChapters.find(c => c.id === id)) ||
                    (currentArticlesList && currentArticlesList.find(a => a.id === id));
        const art = await fetchFullArticleForEdit({
            id,
            fallbackRecord: localArt,
            db,
            docFn: doc,
            getDocFn: getDoc
        });
        if (!art) {
            showChapterInlineMsg("അധ്യായം കണ്ടെത്താനായില്ല.", "error");
            return;
        }
        editingChapterId = id;

        const titleInput = document.getElementById("bm-art-title");
        const contentInput = document.getElementById("bm-art-content");
        const transcriptionInput = document.getElementById("bm-art-transcription");
        const excerptInput = document.getElementById("bm-art-excerpt");
        const previewImg = document.getElementById("bm-art-image-preview");
        const previewContainer = document.getElementById("bm-art-image-preview-container");
        const placeholder = document.getElementById("bm-art-image-placeholder");
        const cancelBtn = document.getElementById("bm-cancel-edit-chapter-btn");
        const publishBtn = document.getElementById("bm-publish-article-btn");

        if (titleInput) titleInput.value = art.title || "";
        const chapterSlugInput = document.getElementById("bm-customSlug");
        if (chapterSlugInput) {
            chapterSlugInput.value = art.slug || (art.title ? cleanCustomPath("", art.title) : "");
            if (art.slug) chapterSlugInput.dataset.touched = "true";
            else delete chapterSlugInput.dataset.touched;
        }
        if (contentInput) contentInput.value = extractArticleContent(art);
        if (transcriptionInput) transcriptionInput.value = art.transcription || "";
        if (excerptInput) excerptInput.value = art.storedExcerpt || (art.hasCustomExcerpt ? art.excerpt : "") || art.excerpt || "";

        // Populate chapter colors & font size
        const titleColorInput = document.getElementById("bm-art-title-color");
        const contentColorInput = document.getElementById("bm-art-content-color");
        const titleColorHex = document.getElementById("bm-title-color-hex");
        const contentColorHex = document.getElementById("bm-content-color-hex");
        const tColor = art.titleColor || "#1e1b18";
        const cColor = art.contentColor || "#2b2118";
        if (titleColorInput) titleColorInput.value = tColor;
        if (titleColorHex) titleColorHex.textContent = tColor;
        if (contentColorInput) contentColorInput.value = cColor;
        if (contentColorHex) contentColorHex.textContent = cColor;

        const fSize = art.fontSize || "medium";
        const fSizeRadio = document.querySelector(`input[name="bm-art-font-size"][value="${fSize}"]`);
        if (fSizeRadio) fSizeRadio.checked = true;
        const fSizeLabel = document.getElementById("bm-font-size-label");
        if (fSizeLabel) {
            const labels = { small: "Small (ചെറുത്)", medium: "Medium (സാധാരണ)", large: "Large (വലുത്)", xlarge: "Extra Large (കൂടുതൽ)" };
            fSizeLabel.textContent = labels[fSize] || fSize;
        }

        bmSelectedChapterFile = null;
        bmChapterImageChanged = false;
        if (fileInput) fileInput.value = "";
        const rawChapterImage = getArticleImageUrl(art, "");
        const chapterImage = isPlaceholderImageUrl(rawChapterImage) ? "" : rawChapterImage;
        if (chapterImage && previewImg && previewContainer && placeholder) {
            previewImg.src = chapterImage;
            previewContainer.classList.remove("hidden");
            placeholder.classList.add("hidden");
            bmSelectedArticleImage = chapterImage;
        } else if (previewContainer && placeholder) {
            if (previewImg) previewImg.src = "";
            previewContainer.classList.add("hidden");
            placeholder.classList.remove("hidden");
            bmSelectedArticleImage = "";
        }

        if (cancelBtn) cancelBtn.classList.remove("hidden");
        if (publishBtn) {
            publishBtn.innerHTML = '<span>അധ്യായം അപ്‌ഡേറ്റ് ചെയ്യുക (Update Chapter)</span><svg class="w-4 h-4 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"></path></svg>';
            publishBtn.dataset.defaultHtml = publishBtn.innerHTML;
        }

        showChapterInlineMsg(`✏️ അധ്യായം '${art.title || ''}' എഡിറ്റ് മോഡിലാണ്. മാറ്റങ്ങൾ വരുത്തിയ ശേഷം 'Update Chapter' അമർത്തുക.`, "info");

        const step2El = document.getElementById("bm-step2-wrapper") || document.getElementById("bm-art-title");
        if (step2El) {
            step2El.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        if (titleInput) {
            setTimeout(() => titleInput.focus(), 200);
        }
    }
    window.startEditChapter = startEditChapter;

    async function handleAddChapterToBook(e) {
        if (e && typeof e.preventDefault === "function") e.preventDefault();
        if (isSavingChapter) {
            console.log("[ChapterWriter] Already processing save, skipping duplicate trigger");
            return;
        }

        clearChapterInlineMsg();

        // 1. Strict Step 1 requirement: Must have active bookId
        let targetBookDoc = activeBookCoverDoc;
        if (!targetBookDoc || !targetBookDoc.id) {
            const rawTargetName = (activeBookName || document.getElementById("bm-active-book-select")?.value || document.getElementById("book-meta-name")?.value || "").trim();
            if (rawTargetName && Array.isArray(currentArticlesList)) {
                const cleanTarget = normalizeStringClean(rawTargetName);
                targetBookDoc = currentArticlesList.find(a => (a.type === "BOOK" || isMainBook(a)) && (
                    normalizeStringClean(a.bookName) === cleanTarget ||
                    normalizeStringClean(a.title) === cleanTarget
                )) || null;
                if (targetBookDoc) {
                    activeBookCoverDoc = targetBookDoc;
                    activeBookName = targetBookDoc.bookName || targetBookDoc.title;
                    activeBookAuthor = targetBookDoc.author || activeBookAuthor;
                }
            }
        }

        const activeBookId = targetBookDoc?.id || "";
        if (!activeBookId) {
            throw new Error("Save the book details before adding a chapter.");
        }

        // 2. Read inputs with .trim()
        const titleInput = document.getElementById("bm-art-title");
        const contentInput = document.getElementById("bm-art-content");
        const transcriptionInput = document.getElementById("bm-art-transcription");
        const excerptInput = document.getElementById("bm-art-excerpt");

        const title = (titleInput?.value || "").trim();
        const content = (contentInput?.value || "").trim();
        const transcription = (transcriptionInput?.value || "").trim();
        const excerpt = (excerptInput?.value || "").trim();
        const selectedImage = (bmSelectedArticleImage || "").trim();
        const titleColor = document.getElementById("bm-art-title-color")?.value || "#1e1b18";
        const contentColor = document.getElementById("bm-art-content-color")?.value || "#2b2118";
        const fontSize = document.querySelector('input[name="bm-art-font-size"]:checked')?.value || "medium";

        // Validate title
        if (!title || title.length < 2) {
            showChapterInlineMsg("ദയവായി അധ്യായത്തിന്റെ തലക്കെട്ട് (Chapter Title) നൽകുക (കുറഞ്ഞത് 2 അക്ഷരങ്ങൾ).", "error");
            console.error("[ChapterWriter] Chapter title validation failed: empty or too short");
            if (titleInput) {
                titleInput.focus();
                titleInput.classList.add("border-rose-500", "ring-2", "ring-rose-200");
                titleInput.scrollIntoView({ behavior: "smooth", block: "center" });
            }
            return false;
        }

        // Validate content
        if (!content || content.length < 5) {
            showChapterInlineMsg("ദയവായി അധ്യായത്തിന്റെ പൂർണ്ണ ഉള്ളടക്കം (Chapter Content) നൽകുക (കുറഞ്ഞത് 5 അക്ഷരങ്ങൾ).", "error");
            console.error("[ChapterWriter] Chapter content validation failed: empty or too short");
            if (contentInput) {
                contentInput.focus();
                contentInput.classList.add("border-rose-500", "ring-2", "ring-rose-200");
                contentInput.scrollIntoView({ behavior: "smooth", block: "center" });
            }
            return false;
        }

        // 3. Disable button while saving
        isSavingChapter = true;
        const wasEditingChapter = Boolean(editingChapterId);
        const chapterImageUploadFailures = [];
        const btn = document.getElementById("bm-publish-article-btn");
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<span class="inline-flex items-center gap-2 font-bold"><svg class="animate-spin w-4 h-4 text-white" fill="none" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path></svg> <span>സേവ് ചെയ്യുന്നു...</span></span>';
        }

        try {
            const chapterId = editingChapterId || doc(collection(db, "articles")).id;
            const chapterInlineUpload = await uploadInlineContentImagesToStorage({
                content,
                folderPrefix: `articles/${chapterId}`,
                uploadFileFn: uploadFile,
                timeoutMs: ADMIN_IMAGE_UPLOAD_TIMEOUT_MS
            });
            const uploadedChapterContent = chapterInlineUpload.content;
            const chapter = editingChapterId
                ? (currentArticlesList.find(article => article.id === editingChapterId) || {})
                : {};
            const rawChapterFallback = editingChapterId
                ? getArticleImageUrl(chapter, "")
                : getArticleImageUrl(targetBookDoc, "");
            const chapterImageFallback = isPlaceholderImageUrl(rawChapterFallback) ? "" : rawChapterFallback;
            const cleanSelectedChapterImage = isPlaceholderImageUrl(selectedImage) ? "" : selectedImage;
            const chapterCoverSource = bmSelectedChapterFile || cleanSelectedChapterImage || "";
            let chapterImageFields = {};
            if (bmChapterImageChanged) {
                if (chapterCoverSource) {
                    const { fullUrl, thumbUrl } = await uploadCoverAndThumbToStorage({
                        folderPrefix: `articles/${chapterId}`,
                        coverSource: chapterCoverSource,
                        thumbSource: chapterCoverSource,
                        existingFullUrl: chapterImageFallback,
                        existingThumbUrl: chapterImageFallback,
                        uploadFileFn: uploadFile,
                        timeoutMs: ADMIN_IMAGE_UPLOAD_TIMEOUT_MS
                    });
                    chapterImageFields = buildStorageImageFields(fullUrl, thumbUrl);
                } else {
                    chapterImageFields = buildStorageImageFields("", "");
                }
            } else if (!editingChapterId && chapterCoverSource) {
                const { fullUrl, thumbUrl } = await uploadCoverAndThumbToStorage({
                    folderPrefix: `articles/${chapterId}`,
                    coverSource: chapterCoverSource,
                    thumbSource: chapterCoverSource,
                    existingFullUrl: chapterImageFallback,
                    existingThumbUrl: chapterImageFallback,
                    uploadFileFn: uploadFile,
                    timeoutMs: ADMIN_IMAGE_UPLOAD_TIMEOUT_MS
                });
                chapterImageFields = buildStorageImageFields(fullUrl, thumbUrl);
            } else {
                chapterImageFields = buildPreservedOrStorageImageFields(chapterImageFallback, chapterImageFallback);
            }

            // Sequential order number
            const nextOrder = (activeBookChapters && activeBookChapters.length > 0)
                ? Math.max(...activeBookChapters.map(c => Number(c.order !== undefined ? c.order : (c.priority || 0))), 0) + 1
                : 1;

            // Define author and authorId robustly
            const author = (targetBookDoc.author || activeBookAuthor || "NUQTHA AUTHOR").trim();
            const authorId = window.currentUser?.uid || localStorage.getItem("nuqtha_admin_uid") || targetBookDoc?.authorId || "admin";
            const bookTag = document.getElementById("book-meta-tag")?.value?.trim() || targetBookDoc.category || "Chapter";

            if (editingChapterId) {
                // Update existing chapter preserving current order
                const existingChapter = (activeBookChapters && activeBookChapters.find(c => c.id === editingChapterId)) ||
                                        (currentArticlesList && currentArticlesList.find(a => a.id === editingChapterId));
                const chapterOrder = existingChapter ? (existingChapter.order !== undefined ? existingChapter.order : (existingChapter.priority || 1)) : nextOrder;
                const customChapterSlugEl = document.getElementById("bm-customSlug");
                const customChapterSlugVal = customChapterSlugEl ? customChapterSlugEl.value.trim() : "";
                const chapterSlug = cleanCustomPath(customChapterSlugVal, title);
                const resolvedBookSlug = targetBookDoc.slug || targetBookDoc.bookSlug || slugifyText(targetBookDoc.bookName || targetBookDoc.title || activeBookName);
                const raw = {
                    title,
                    slug: chapterSlug,
                    bookSlug: resolvedBookSlug,
                    author,
                    authorId,
                    category: "Chapter",
                    transcription,
                    excerpt,
                    titleColor,
                    contentColor,
                    fontSize,
                    order: chapterOrder,
                    priority: chapterOrder,
                    content: uploadedChapterContent,
                    ...chapterImageFields,
                    audioUrl: existingChapter?.audioUrl || "",
                    bookId: activeBookId,
                    parentBookId: activeBookId,
                    bookName: targetBookDoc.bookName || targetBookDoc.title || activeBookName,
                    status: "published",
                    publishedAt: serverTimestamp(),
                    type: "ARTICLE",
                    isBook: false,
                    isChapter: true,
                    placement: "AUTO",
                    date: new Date().toLocaleDateString("en-GB")
                };

                const sanitized = validateAndSanitizeArticleForSave(raw);
                Object.assign(sanitized, chapterImageFields);
                await updateDoc(doc(db, "articles", editingChapterId), {
                    ...sanitized,
                    publishedAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                });
                bmSelectedChapterFile = null;
                invalidateAdminArticleCache();
                purgePublicCaches();
                await bumpContentMetaVersion({ docId: editingChapterId, action: "update-chapter" });

                const updatedArt = {
                    ...(currentArticlesList.find(article => article.id === editingChapterId) || {}),
                    ...sanitized,
                    id: editingChapterId,
                    __adminCollection: "articles",
                    updatedAt: new Date()
                };
                const cIndex = currentArticlesList.findIndex(a => a.id === editingChapterId);
                if (cIndex !== -1) currentArticlesList[cIndex] = updatedArt;
                else currentArticlesList.unshift(updatedArt);

                activeBookChapters = filterAndSortChapters(targetBookDoc, currentArticlesList, { includeDrafts: true });
                renderBookChaptersReorderList(activeBookChapters);
                updateActiveBookOverview(currentArticlesList);
                renderBookManagerCompactArticles(currentArticlesList, activeBookName);
                renderAdminBooksTab(currentArticlesList);

                showChapterInlineMsg(`✨ അധ്യായം '${title}' വിജയകരമായി അപ്‌ഡേറ്റ് ചെയ്തു!`, "success");
                showGlobalStatus(`✨ അധ്യായം '${title}' വിജയകരമായി അപ്‌ഡേറ്റ് ചെയ്തു!`, "success");
            } else {
                // Save new chapter as article in Firestore with bookId, order, status published, author from book
                const customChapterSlugEl = document.getElementById("bm-customSlug");
                const customChapterSlugVal = customChapterSlugEl ? customChapterSlugEl.value.trim() : "";
                const chapterSlug = cleanCustomPath(customChapterSlugVal, title);
                const bookSlug = targetBookDoc.slug || slugifyText(targetBookDoc.bookName || targetBookDoc.title || activeBookName);
                const raw = {
                    title,
                    slug: chapterSlug,
                    bookSlug: bookSlug,
                    author,
                    authorId,
                    category: "Chapter",
                    transcription,
                    excerpt,
                    titleColor,
                    contentColor,
                    fontSize,
                    order: nextOrder,
                    priority: nextOrder,
                    content: uploadedChapterContent,
                    ...chapterImageFields,
                    bookId: activeBookId,
                    parentBookId: activeBookId,
                    bookName: targetBookDoc.bookName || targetBookDoc.title || activeBookName,
                    status: "published",
                    publishedAt: serverTimestamp(),
                    type: "ARTICLE",
                    isBook: false,
                    isChapter: true,
                    placement: "AUTO",
                    date: new Date().toLocaleDateString("en-GB")
                };

                const sanitized = validateAndSanitizeArticleForSave(raw);
                Object.assign(sanitized, chapterImageFields);

                const docRef = doc(db, "articles", chapterId);
                await setDoc(docRef, {
                    ...sanitized,
                    publishedAt: serverTimestamp(),
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                });
                bmSelectedChapterFile = null;
                invalidateAdminArticleCache();
                purgePublicCaches();
                await bumpContentMetaVersion({ docId: docRef.id, action: "create-chapter" });

                console.log("[ChapterWriter] Chapter saved to Firestore with ID:", docRef.id);

                const newArt = { id: docRef.id, ...sanitized };
                currentArticlesList.unshift(newArt);

                // Update book document's chapters array in Firestore
                const existingChapters = Array.isArray(targetBookDoc.chapters) ? [...targetBookDoc.chapters] : [];
                const chIdList = existingChapters.map(c => (typeof c === "string" ? c : (c?.id || c?.chapterId || c?.articleId))).filter(Boolean);
                if (!chIdList.includes(docRef.id)) {
                    existingChapters.push(docRef.id);
                    targetBookDoc.chapters = existingChapters;
                    await syncBookChapterReferences(targetBookDoc, existingChapters);
                    console.log("[ChapterWriter] Appended chapter ID to book doc chapters array:", targetBookDoc.id);
                }

                const bIdx = currentArticlesList.findIndex(a => a.id === targetBookDoc.id);
                if (bIdx !== -1) {
                    currentArticlesList[bIdx].chapters = existingChapters;
                }
                if (activeBookCoverDoc && activeBookCoverDoc.id === targetBookDoc.id) {
                    activeBookCoverDoc.chapters = existingChapters;
                }

                // Immediately update in-memory chapters and render Step 3
                activeBookChapters = filterAndSortChapters(targetBookDoc, currentArticlesList, { includeDrafts: true });
                renderBookChaptersReorderList(activeBookChapters);
                updateActiveBookOverview(currentArticlesList);
                renderBookManagerCompactArticles(currentArticlesList, activeBookName);
                renderAdminBooksTab(currentArticlesList);

                showChapterInlineMsg(`✨ അധ്യായം '${title}' (#${nextOrder}) വിജയകരമായി ചേർത്തു!`, "success");
                showGlobalStatus(`✨ അധ്യായം '${title}' (#${nextOrder}) വിജയകരമായി ചേർത്തു! ഘട്ടം 3-ലേക്ക് നീങ്ങി.`, "success");
            }
            showOptionalImageUploadWarning(chapterImageUploadFailures, "Chapter");

            // Clear inputs
            if (titleInput) {
                titleInput.value = "";
                titleInput.classList.remove("border-rose-500", "ring-2", "ring-rose-200");
            }
            if (contentInput) {
                contentInput.value = "";
                contentInput.classList.remove("border-rose-500", "ring-2", "ring-rose-200");
            }
            if (transcriptionInput) transcriptionInput.value = "";
            if (excerptInput) excerptInput.value = "";
            const bmResetColorsBtn = document.getElementById("bm-reset-colors-btn");
            if (bmResetColorsBtn) bmResetColorsBtn.click();

            resetChapterEditMode();

            // Smoothly scroll down to Step 3 so user immediately sees their chapter in the Reading Sequence
            const step3El = document.getElementById("bm-step3-section") || document.getElementById("book-chapters-reorder-list")?.closest("div.bg-white");
            if (step3El) {
                setTimeout(() => {
                    step3El.scrollIntoView({ behavior: "smooth", block: "start" });
                }, 100);
            }
            return { edited: wasEditingChapter };
        } catch (err) {
            console.error("[ChapterWriter] Add chapter error:", err);
            showChapterInlineMsg("അധ്യായം ചേർക്കാൻ കഴിഞ്ഞില്ല: " + (err.message || err), "error");
            showGlobalStatus("അധ്യായം ചേർക്കാൻ കഴിഞ്ഞില്ല: " + (err.message || err), "error");
            throw err;
        } finally {
            isSavingChapter = false;
            restoreChapterSubmitButton();
        }
    }

    window.handleAddChapterToBook = event => runAction(publishBtn, () => handleAddChapterToBook(event), {
        event,
        loadingText: "Saving...",
        successMsg: result => (result?.edited ? "Chapter updated successfully." : "Chapter saved successfully."),
        successButtonText: result => (result?.edited ? "Updated" : "Saved"),
        onTimeout() {
            restoreChapterSubmitButton();
            showGlobalStatus("Chapter save is taking longer than usual and may still complete. Check before retrying.", "info");
        },
        validate() {
            requireAdminField(document.getElementById("bm-art-title"), "Chapter title", 2);
            requireAdminField(document.getElementById("bm-art-content"), "Chapter content", 5);
        }
    });

    const cancelEditBtn = document.getElementById("bm-cancel-edit-chapter-btn");
    if (cancelEditBtn) {
        cancelEditBtn.addEventListener("click", () => {
            resetChapterEditMode();
            const titleInput = document.getElementById("bm-art-title");
            const contentInput = document.getElementById("bm-art-content");
            const transcriptionInput = document.getElementById("bm-art-transcription");
            if (titleInput) titleInput.value = "";
            if (contentInput) contentInput.value = "";
            if (transcriptionInput) transcriptionInput.value = "";
            const bmExcerptInput = document.getElementById("bm-art-excerpt");
            if (bmExcerptInput) bmExcerptInput.value = "";
            const bmResetColorsBtn = document.getElementById("bm-reset-colors-btn");
            if (bmResetColorsBtn) bmResetColorsBtn.click();
            clearChapterInlineMsg();
            showChapterInlineMsg("എഡിറ്റിംഗ് റദ്ദാക്കി.", "success");
        });
    }

        // Attach input listeners to clear validation errors when user types
    const chapterTitleInputEl = document.getElementById("bm-art-title");
    if (chapterTitleInputEl) {
        chapterTitleInputEl.addEventListener("input", () => {
            chapterTitleInputEl.classList.remove("border-rose-500", "ring-2", "ring-rose-200");
        });
    }

    const chapterContentInputEl = document.getElementById("bm-art-content");
    if (chapterContentInputEl) {
        chapterContentInputEl.addEventListener("input", () => {
            chapterContentInputEl.classList.remove("border-rose-500", "ring-2", "ring-rose-200");
        });
    }
}

/* ═══════════ 4. STEP 3: DRAG & DROP CHAPTER REORDERING ═══════════ */
function initChapterReordering() {
    const saveOrderBtn = document.getElementById("bm-save-order-btn");
    if (saveOrderBtn) {
        saveOrderBtn.addEventListener("click", event => {
            runAction(saveOrderBtn, () => saveAndApplyChapterOrder(true), {
                event,
                loadingText: "Saving chapter order...",
                successMsg: "Chapter order saved.",
                successButtonText: "Saved",
                onTimeout() {
                    showGlobalStatus("Chapter order save is taking longer than usual and may still complete. Check before retrying.", "info");
                }
            });
        });
    }
}

function renderBookChaptersReorderList(chapters) {
    const listEl = document.getElementById("book-chapters-reorder-list");
    const countEl = document.getElementById("bm-chapters-count");
    if (countEl) countEl.textContent = chapters.length;

    const summaryBox = document.getElementById("bm-book-views-summary");
    if (summaryBox) {
        if (Array.isArray(chapters) && chapters.length > 0) {
            const summary = getBookTotalViewsSummary(activeBookCoverDoc, chapters);
            summaryBox.classList.remove("hidden");
            const totEl = document.getElementById("bm-book-views-total");
            const uniqEl = document.getElementById("bm-book-views-unique");
            const logEl = document.getElementById("bm-book-views-loggedin");
            const pfEl = document.getElementById("bm-book-views-paidfree");
            if (totEl) totEl.textContent = `${summary.totalViews} total`;
            if (uniqEl) uniqEl.textContent = `${summary.uniqueViewers} unique`;
            if (logEl) logEl.textContent = `${summary.loggedInViews} logged-in`;
            if (pfEl) pfEl.textContent = `${summary.paidViews} paid / ${summary.freeViews} free`;
        } else {
            summaryBox.classList.add("hidden");
        }
    }

    if (!listEl) return;

    if (chapters.length === 0) {
        listEl.innerHTML = `
            <div class="text-center py-8 px-4 bg-slate-50/60 rounded-2xl border border-dashed border-slate-200 space-y-1.5">
                <span class="text-2xl">📖</span>
                <p class="text-xs font-bold text-slate-600 font-['Noto_Sans_Malayalam']">
                    ഈ പുസ്തകത്തിൽ അധ്യായങ്ങളൊന്നും നിലവിൽ ചേർത്തിട്ടില്ല.
                </p>
                <p class="text-[11px] text-slate-400">
                    മുകളിലെ ഫോമിൽ നിന്ന് പുതിയ അധ്യായം എഴുതി ചേർക്കുക അല്ലെങ്കിൽ താഴെയുള്ള ലേഖനങ്ങൾ അറ്റാച്ച് ചെയ്യുക.
                </p>
            </div>
        `;
        return;
    }

    const safeChapters = Array.isArray(chapters) ? chapters : [];
    listEl.innerHTML = safeChapters.map((art, idx) => {
        const chapterThumbUrl = getArticleImageUrl(art, "");
        const chStats = getItemViewStats("chapter", art.id);
        return `
        <div class="chapter-reorder-item flex items-center justify-between p-3 bg-white hover:bg-slate-50 border border-slate-200/90 rounded-2xl gap-3 transition cursor-grab shadow-2xs select-none flex-wrap sm:flex-nowrap" draggable="true" data-index="${idx}" data-id="${escapeAdminHtml(art.id)}">
            <div class="flex items-center gap-3 min-w-0">
                <span class="text-slate-400 hover:text-slate-600 font-bold text-lg px-1 cursor-grab" title="Drag to reorder">⠿</span>
                <span class="w-7 h-7 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-800 font-bold text-xs flex items-center justify-center flex-shrink-0 font-english">
                    #${idx + 1}
                </span>
                ${chapterThumbUrl ? `
                    <img src="${escapeAdminHtml(chapterThumbUrl)}" alt="Thumb" class="w-10 h-10 rounded-lg object-cover flex-shrink-0 border border-slate-200" width="40" height="40" loading="lazy" data-nuqtha-cover="true">
                ` : `
                    <span class="w-10 h-10 rounded-lg bg-amber-50 text-amber-700 flex items-center justify-center text-sm flex-shrink-0 border border-amber-200/60">📄</span>
                `}
                <div class="min-w-0">
                    <h5 class="text-xs font-bold text-[#1e1b18] truncate font-['Anek_Malayalam']">${escapeAdminHtml(art.title || '')}</h5>
                    <p class="text-[10px] text-slate-400 font-english truncate">
                        ${escapeAdminHtml(art.author || activeBookAuthor || 'NUQTHA')} • ${escapeAdminHtml(art.date || 'Recent')}
                    </p>
                    <p class="text-[10px] font-bold text-indigo-700 font-english truncate mt-0.5">
                        👁️ ${chStats.totalViews} • 👤 ${chStats.uniqueViewers} • 🔑 ${chStats.loggedInViews} • 💳 ${chStats.paidViews} / 🆓 ${chStats.freeViews}
                    </p>
                </div>
            </div>
            <div class="flex items-center gap-1.5 flex-shrink-0">
                <button type="button" data-action="view-item-stats" data-type="chapter" data-id="${escapeAdminHtml(art.id)}" data-title="${escapeAdminHtml(art.title || '')}" class="px-2 h-7 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 flex items-center justify-center text-[11px] font-bold font-english transition cursor-pointer" title="Chapter Views &amp; Audience">📊 Views</button>
                <button type="button" class="btn-move-up w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center text-xs font-bold transition" data-index="${idx}" title="Move Up" ${idx === 0 ? 'disabled style="opacity:0.25; cursor:not-allowed;"' : ''}>▲</button>
                <button type="button" class="btn-move-down w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center text-xs font-bold transition" data-index="${idx}" title="Move Down" ${idx === chapters.length - 1 ? 'disabled style="opacity:0.25; cursor:not-allowed;"' : ''}>▼</button>
                <button type="button" class="btn-edit-chapter px-2.5 h-7 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 flex items-center justify-center text-xs font-bold transition gap-1 cursor-pointer" data-id="${escapeAdminHtml(art.id)}" title="ഈ അധ്യായം എഡിറ്റ് ചെയ്യുക (Edit Chapter)">
                    <span>✏️</span><span class="text-[11px] font-english hidden sm:inline">Edit</span>
                </button>
                <button type="button" class="btn-detach-chapter w-7 h-7 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 flex items-center justify-center text-xs font-bold transition ml-0.5 cursor-pointer" data-id="${escapeAdminHtml(art.id)}" data-title="${(art.title || '').replace(/"/g, '&quot;')}" title="Remove from this book">✕</button>
            </div>
        </div>
        `;
    }).join("");

    // Bind Drag & Drop Listeners
    const items = listEl.querySelectorAll(".chapter-reorder-item");
    items.forEach(item => {
        if (!item) return;
        item.addEventListener("dragstart", (e) => {
            dragSrcChapterIndex = parseInt(item.dataset.index, 10);
            item.style.opacity = "0.4";
            e.dataTransfer.effectAllowed = "move";
        });

        item.addEventListener("dragover", (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            item.classList.add("border-indigo-500", "bg-indigo-50/30");
        });

        item.addEventListener("dragleave", () => {
            item.classList.remove("border-indigo-500", "bg-indigo-50/30");
        });

        item.addEventListener("drop", (e) => {
            e.preventDefault();
            item.classList.remove("border-indigo-500", "bg-indigo-50/30");
            const targetIndex = parseInt(item.dataset.index, 10);
            if (
                Number.isInteger(dragSrcChapterIndex) &&
                dragSrcChapterIndex >= 0 &&
                dragSrcChapterIndex < activeBookChapters.length &&
                Number.isInteger(targetIndex) &&
                targetIndex >= 0 &&
                targetIndex < activeBookChapters.length &&
                dragSrcChapterIndex !== targetIndex
            ) {
                // Move item in array
                const moved = activeBookChapters.splice(dragSrcChapterIndex, 1)[0];
                activeBookChapters.splice(targetIndex, 0, moved);
                renderBookChaptersReorderList(activeBookChapters);
                saveAndApplyChapterOrder(false).catch(() => {});
            }
        });

        item.addEventListener("dragend", () => {
            item.style.opacity = "1";
            dragSrcChapterIndex = null;
            items.forEach(el => el.classList.remove("border-indigo-500", "bg-indigo-50/30"));
        });
    });

    // Bind Up & Down Buttons
    listEl.querySelectorAll(".btn-move-up").forEach(btn => {
        if (!btn) return;
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const idx = parseInt(btn.dataset.index, 10);
            if (idx > 0) {
                const temp = activeBookChapters[idx];
                activeBookChapters[idx] = activeBookChapters[idx - 1];
                activeBookChapters[idx - 1] = temp;
                renderBookChaptersReorderList(activeBookChapters);
                saveAndApplyChapterOrder(false).catch(() => {});
            }
        });
    });

    listEl.querySelectorAll(".btn-move-down").forEach(btn => {
        if (!btn) return;
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const idx = parseInt(btn.dataset.index, 10);
            if (idx < activeBookChapters.length - 1) {
                const temp = activeBookChapters[idx];
                activeBookChapters[idx] = activeBookChapters[idx + 1];
                activeBookChapters[idx + 1] = temp;
                renderBookChaptersReorderList(activeBookChapters);
                saveAndApplyChapterOrder(false).catch(() => {});
            }
        });
    });

    // Bind Edit Chapter Button
    listEl.querySelectorAll(".btn-edit-chapter").forEach(btn => {
        if (!btn) return;
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const id = btn.dataset.id;
            if (id && typeof window.startEditChapter === "function") {
                window.startEditChapter(id);
            }
        });
    });

    // Bind Detach Button
    listEl.querySelectorAll(".btn-detach-chapter").forEach(btn => {
        if (!btn) return;
        btn.addEventListener("click", async (e) => {
            e.stopPropagation();
            const id = extractChapterRefId(btn.dataset.id);
            const title = btn.dataset.title || "";
            if (!id) return;
            if (!confirm(`'${title}' ഈ പുസ്തകത്തിൽ നിന്ന് മാറ്റണോ (Remove from book)?`)) return;
            if (btn.disabled) return;
            btn.disabled = true;

            try {
                // 1. Clear book link fields on chapter article in Firestore if the document exists
                //    (safely ignores 'not-found' for embedded-only or already-deleted chapter references).
                const detachResult = await safeUpdateArticleDocIfExists(id, {
                    bookName: "",
                    bookId: "",
                    parentBookId: "",
                    bookSlug: "",
                    playlistName: "",
                    isChapter: false,
                    updatedAt: serverTimestamp()
                });

                // 2. Remove chapter ID from active book doc & any other book doc chapters/articleIds arrays in Firestore
                const modifiedBooks = [];
                const filterChapterRefs = (list) => (Array.isArray(list) ? list : []).filter(ch => extractChapterRefId(ch) !== id);
                if (activeBookCoverDoc && activeBookCoverDoc.id) {
                    const updatedChs = filterChapterRefs(activeBookCoverDoc.chapters);
                    activeBookCoverDoc.chapters = updatedChs;
                    if (Array.isArray(activeBookCoverDoc.articleIds)) {
                        activeBookCoverDoc.articleIds = filterChapterRefs(activeBookCoverDoc.articleIds);
                    }
                    modifiedBooks.push([activeBookCoverDoc, updatedChs]);
                }
                currentArticlesList.forEach(bookDoc => {
                    if (!bookDoc || !bookDoc.id || !Array.isArray(bookDoc.chapters)) return;
                    const filtered = filterChapterRefs(bookDoc.chapters);
                    const hadMatch = filtered.length !== bookDoc.chapters.length;
                    const sameAsActive = activeBookCoverDoc?.id && bookDoc.id === activeBookCoverDoc.id;
                    if (hadMatch || sameAsActive) {
                        bookDoc.chapters = filtered;
                        if (Array.isArray(bookDoc.articleIds)) {
                            bookDoc.articleIds = filterChapterRefs(bookDoc.articleIds);
                        }
                        if (!sameAsActive) {
                            modifiedBooks.push([bookDoc, filtered]);
                        }
                    }
                });
                await Promise.all(modifiedBooks.map(([bookDoc, chs]) => syncBookChapterReferences(bookDoc, chs)));

                // 3. Update local state & re-sequence remaining chapters cleanly
                const found = currentArticlesList.find(a => a.id === id);
                if (found) {
                    found.bookName = "";
                    found.bookId = "";
                    found.parentBookId = "";
                    found.bookSlug = "";
                    found.playlistName = "";
                    found.isChapter = false;
                }

                activeBookChapters = activeBookChapters.filter(a => extractChapterRefId(a?.id) !== id);
                renderBookChaptersReorderList(activeBookChapters);
                await saveAndApplyChapterOrder(false);
                invalidateAdminArticleCache();
                purgePublicCaches();
                await bumpContentMetaVersion({ docId: activeBookCoverDoc?.id || id, action: "detach-chapter" });
                updateActiveBookOverview(currentArticlesList);
                renderBookManagerCompactArticles(currentArticlesList, activeBookName);
                renderAdminBooksTab(currentArticlesList);
                const statusMsg = detachResult.notFound
                    ? `'${title}' പുസ്തകത്തിന്റെ പട്ടികയിൽ നിന്ന് നീക്കം ചെയ്തു.`
                    : `'${title}' പുസ്തകത്തിൽ നിന്ന് മാറ്റി.`;
                showChapterInlineMsg(statusMsg, "success");
                showGlobalStatus(statusMsg, "info");
            } catch (err) {
                console.error("[ChapterWriter] Detach chapter error:", err);
                showChapterInlineMsg("മാറ്റാൻ കഴിഞ്ഞില്ല: " + (err.message || err), "error");
                showGlobalStatus("മാറ്റാൻ കഴിഞ്ഞില്ല: " + (err.message || err), "error");
            } finally {
                if (btn.isConnected) btn.disabled = false;
            }
        });
    });
}

let chapterOrderSaveQueue = Promise.resolve();

async function saveAndApplyChapterOrder(showToast = true) {
    const orderedChapters = Array.isArray(activeBookChapters) ? [...activeBookChapters] : [];
    const parentBook = activeBookCoverDoc;
    const parentBookId = parentBook?.id || "";
    const parentBookSlug = parentBook?.slug || parentBook?.bookSlug || "";
    const parentBookName = parentBook?.bookName || parentBook?.title || activeBookName || "";

    const executeSave = async () => {
        try {
            if (orderedChapters.length === 0) {
                if (parentBook && parentBook.id) {
                    parentBook.chapters = [];
                    if (Array.isArray(parentBook.articleIds)) parentBook.articleIds = [];
                    currentArticlesList.forEach(item => {
                        if (item && item.id === parentBook.id) {
                            item.chapters = [];
                            if (Array.isArray(item.articleIds)) item.articleIds = [];
                        }
                    });
                    await syncBookChapterReferences(parentBook, []);
                }
                invalidateAdminArticleCache();
                purgePublicCaches();
                updateActiveBookOverview(currentArticlesList);
                if (showToast) {
                    showGlobalStatus("💾 വായനാ ക്രമം വിജയകരമായി സേവ് ചെയ്തു!", "success");
                }
                return;
            }

            const existingRefMap = new Map();
            (Array.isArray(parentBook?.chapters) ? parentBook.chapters : []).forEach(ref => {
                const refId = extractChapterRefId(ref);
                if (refId && !existingRefMap.has(refId)) {
                    existingRefMap.set(refId, ref);
                }
            });

            const chapterEntries = await Promise.all(orderedChapters.map(async (art, i) => {
                const newPriority = i + 1;
                const updatePayload = {
                    priority: newPriority,
                    order: newPriority,
                    isChapter: true,
                    playlistName: "",
                    updatedAt: serverTimestamp()
                };
                if (parentBookId) {
                    updatePayload.bookId = parentBookId;
                    updatePayload.parentBookId = parentBookId;
                }
                if (parentBookSlug) updatePayload.bookSlug = parentBookSlug;
                if (parentBookName) updatePayload.bookName = parentBookName;

                Object.assign(art, {
                    priority: newPriority,
                    order: newPriority,
                    isChapter: true,
                    playlistName: "",
                    ...(parentBookId ? { bookId: parentBookId, parentBookId } : {}),
                    ...(parentBookSlug ? { bookSlug: parentBookSlug } : {}),
                    ...(parentBookName ? { bookName: parentBookName } : {})
                });
                const globalItem = currentArticlesList.find(a => a.id === art.id);
                if (globalItem) Object.assign(globalItem, art);

                const updateResult = await safeUpdateArticleDocIfExists(art.id, updatePayload);
                if (updateResult.notFound) {
                    const existingRef = existingRefMap.get(extractChapterRefId(art.id));
                    if ((existingRef && typeof existingRef === "object") || (art.title && art.content)) {
                        return {
                            ...(existingRef && typeof existingRef === "object" ? existingRef : {}),
                            id: art.id,
                            title: art.title || existingRef?.title || "",
                            ...(art.slug ? { slug: art.slug } : {}),
                            ...(art.author ? { author: art.author } : {}),
                            ...(art.excerpt ? { excerpt: art.excerpt } : {}),
                            ...(art.content ? { content: art.content } : {}),
                            ...(parentBookId ? { bookId: parentBookId, parentBookId } : {}),
                            ...(parentBookSlug ? { bookSlug: parentBookSlug } : {}),
                            ...(parentBookName ? { bookName: parentBookName } : {}),
                            order: newPriority,
                            priority: newPriority,
                            status: art.status || existingRef?.status || "published",
                            type: "CHAPTER",
                            isChapter: true
                        };
                    }
                }
                return art.id;
            }));

            // Also update book doc with ordered chapters array and prune from other books
            const chapterIdSet = new Set(orderedChapters.map(art => extractChapterRefId(art.id)).filter(Boolean));
            const syncCalls = [];
            if (parentBook && parentBook.id) {
                parentBook.chapters = chapterEntries;
                if (Array.isArray(parentBook.articleIds)) {
                    parentBook.articleIds = Array.from(chapterIdSet);
                }
                currentArticlesList.forEach(item => {
                    if (item && item.id === parentBook.id) {
                        item.chapters = chapterEntries;
                        if (Array.isArray(item.articleIds)) {
                            item.articleIds = Array.from(chapterIdSet);
                        }
                    }
                });
                syncCalls.push(syncBookChapterReferences(parentBook, chapterEntries));
            }
            currentArticlesList.forEach(bookDoc => {
                if (!bookDoc || !bookDoc.id || bookDoc.id === parentBookId || !Array.isArray(bookDoc.chapters)) return;
                const filtered = bookDoc.chapters.filter(ch => {
                    const cid = extractChapterRefId(ch);
                    return !cid || !chapterIdSet.has(cid);
                });
                if (filtered.length !== bookDoc.chapters.length) {
                    bookDoc.chapters = filtered;
                    syncCalls.push(syncBookChapterReferences(bookDoc, filtered));
                }
            });
            await Promise.all(syncCalls);

            invalidateAdminArticleCache();
            purgePublicCaches();
            await bumpContentMetaVersion({ docId: parentBookId || "book-order", action: "reorder-chapters" });
            updateActiveBookOverview(currentArticlesList);
            renderAdminBooksTab(currentArticlesList);
            if (showToast) {
                showGlobalStatus("💾 വായനാ ക്രമം വിജയകരമായി സേവ് ചെയ്തു!", "success");
            }
        } catch (err) {
            console.error("Save chapter order error:", err);
            showGlobalStatus("ക്രമം സേവ് ചെയ്യുന്നതിൽ തടസ്സം നേരിട്ടു.", "error");
            throw err;
        }
    };

    const nextRun = chapterOrderSaveQueue.then(executeSave, executeSave);
    chapterOrderSaveQueue = nextRun.catch(() => {});
    return nextRun;
}

/* ═══════════ 5. ATTACH EXISTING ARTICLES COLLAPSIBLE ═══════════ */
function initBookAttachExistingArticles() {
    const searchInput = document.getElementById("bm-articles-search");
    const attachBtn = document.getElementById("bm-attach-selected-btn");

    if (searchInput) {
        searchInput.addEventListener("input", () => {
            renderBookManagerCompactArticles(currentArticlesList, activeBookName);
        });
    }

        if (attachBtn) {
        const executeAttach = async () => {
            if (!activeBookName) {
                throw new Error("Select a book before attaching articles.");
            }

            const checked = Array.from(document.querySelectorAll(".bm-article-chk:checked"));
            const checkedIds = checked
                .map(chk => extractChapterRefId(chk.dataset.id))
                .filter(Boolean);
            if (checkedIds.length === 0) {
                throw new Error("Select at least one article to attach.");
            }

            const existingAttachedIds = new Set([
                ...(Array.isArray(activeBookChapters) ? activeBookChapters.map(ch => extractChapterRefId(ch)) : []),
                ...(Array.isArray(activeBookCoverDoc?.chapters) ? activeBookCoverDoc.chapters.map(ch => extractChapterRefId(ch)) : [])
            ].filter(Boolean));
            const newlySelectedIds = checkedIds.filter(id => !existingAttachedIds.has(id));
            if (newlySelectedIds.length === 0) {
                throw new Error("Select at least one new article to attach.");
            }

            try {
                let startPriority = Math.max(
                    activeBookChapters.length,
                    ...activeBookChapters.map(c => Number(c.order !== undefined ? c.order : (c.priority || 0)) || 0),
                    0
                );
                const attachBookId = activeBookCoverDoc?.id || "";
                const attachBookSlug = activeBookCoverDoc?.slug || activeBookCoverDoc?.bookSlug || "";
                const attachedIds = new Set();
                for (const id of newlySelectedIds) {
                    attachedIds.add(id);
                    startPriority++;
                    await updateDoc(doc(db, "articles", id), {
                        bookName: activeBookName,
                        bookId: attachBookId,
                        parentBookId: attachBookId,
                        bookSlug: attachBookSlug,
                        playlistName: "",
                        author: activeBookAuthor || "NUQTHA AUTHOR",
                        priority: startPriority,
                        order: startPriority,
                        type: "ARTICLE",
                        isBook: false,
                        isChapter: true,
                        updatedAt: serverTimestamp()
                    });
                    const item = currentArticlesList.find(a => a.id === id);
                    if (item) {
                        item.bookName = activeBookName;
                        item.author = activeBookAuthor || item.author;
                        item.priority = startPriority;
                        item.order = startPriority;
                        item.bookId = attachBookId;
                        item.parentBookId = attachBookId;
                        item.bookSlug = attachBookSlug;
                        item.playlistName = "";
                        item.type = "ARTICLE";
                        item.isBook = false;
                        item.isChapter = true;
                    }
                }

                const attachSyncs = [];
                if (activeBookCoverDoc && activeBookCoverDoc.id) {
                    const existingChs = Array.isArray(activeBookCoverDoc.chapters) ? [...activeBookCoverDoc.chapters] : [];
                    const existingRefSet = new Set(existingChs.map(ch => extractChapterRefId(ch)).filter(Boolean));
                    for (const id of newlySelectedIds) {
                        if (id && !existingRefSet.has(id)) {
                            existingChs.push(id);
                            existingRefSet.add(id);
                        }
                    }
                    activeBookCoverDoc.chapters = existingChs;
                    attachSyncs.push(syncBookChapterReferences(activeBookCoverDoc, existingChs));
                }
                currentArticlesList.forEach(bookDoc => {
                    if (!bookDoc || !bookDoc.id || bookDoc.id === attachBookId || !Array.isArray(bookDoc.chapters)) return;
                    const filtered = bookDoc.chapters.filter(ch => {
                        const cid = extractChapterRefId(ch);
                        return !cid || !attachedIds.has(cid);
                    });
                    if (filtered.length !== bookDoc.chapters.length) {
                        bookDoc.chapters = filtered;
                        attachSyncs.push(syncBookChapterReferences(bookDoc, filtered));
                    }
                });
                await Promise.all(attachSyncs);
                invalidateAdminArticleCache();
                purgePublicCaches();
                await bumpContentMetaVersion({ docId: attachBookId || newlySelectedIds[0], action: "attach-chapters" });

                showGlobalStatus(`✨ ${newlySelectedIds.length} ലേഖനങ്ങൾ '${activeBookName}' ലേക്ക് അറ്റാച്ച് ചെയ്തു!`, "success");
                loadAndRenderBookChapters();
                renderBookManagerCompactArticles(currentArticlesList, activeBookName);
                renderAdminBooksTab(currentArticlesList);
            } catch (err) {
                console.error("Attach articles error:", err);
                throw err;
            }
        };

        const runAttach = event => {
            event?.stopPropagation?.();
            return runAction(attachBtn, executeAttach, {
                event,
                loadingText: "Attaching...",
                successMsg: "Articles attached to the book.",
                successButtonText: "Saved",
                onTimeout() {
                    showGlobalStatus("Attaching is taking longer than usual and may still complete. Check before retrying.", "info");
                }
            });
        };
        attachBtn.addEventListener("click", runAttach);
        attachBtn.addEventListener("execute-attach", runAttach);
    }
}

function renderBookManagerCompactArticles(articles, activeBookParam) {
    const listEl = document.getElementById("bm-compact-articles-list");
    const loadMoreBtn = document.getElementById("bm-load-more-articles-btn");
    if (!listEl) return;

    const listToRender = Array.isArray(articles) ? articles : (Array.isArray(currentArticlesList) ? currentArticlesList : []);
    const activeBook = activeBookParam || activeBookName || "";
    const searchTerm = (document.getElementById("bm-articles-search")?.value || "").toLowerCase().trim();

    // Show only standalone articles (not covers)
    let filtered = listToRender.filter(a => a.type !== "BOOK");
    if (searchTerm) {
        filtered = filtered.filter(a => 
            (a.title || "").toLowerCase().includes(searchTerm) ||
            (a.author || "").toLowerCase().includes(searchTerm) ||
            (a.category || "").toLowerCase().includes(searchTerm) ||
            (a.bookName || "").toLowerCase().includes(searchTerm)
        );
    }

    if (filtered.length === 0) {
        listEl.innerHTML = `<p class="text-xs text-center py-4 text-slate-400">ലേഖനങ്ങളൊന്നും കണ്ടെത്താനായില്ല.</p>`;
        if (loadMoreBtn) loadMoreBtn.classList.add("hidden");
        return;
    }

    const totalCount = filtered.length;
    const paginated = filtered.slice(0, compactArticlesDisplayLimit);

    if (loadMoreBtn) {
        if (totalCount > compactArticlesDisplayLimit) {
            loadMoreBtn.classList.remove("hidden");
            loadMoreBtn.textContent = `കൂടുതൽ കാണിക്കുക (Showing ${paginated.length} of ${totalCount})`;
        } else {
            loadMoreBtn.classList.add("hidden");
        }
    }

    listEl.innerHTML = paginated.map(art => {
        const isBelong = Boolean(activeBook && normalizeStringClean(art.bookName) === normalizeStringClean(activeBook));
        const hasOtherBook = Boolean(art.bookName && art.bookName.trim() && !isBelong);

        let badgeHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-500">Unassigned</span>`;
        if (isBelong) {
            badgeHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">In this Book</span>`;
        } else if (hasOtherBook) {
            badgeHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800">${art.bookName}</span>`;
        }

        return `
            <label class="flex items-center justify-between p-2 bg-white rounded-xl border border-slate-200/60 hover:border-amber-300 transition cursor-pointer gap-2">
                <div class="flex items-center gap-2.5 min-w-0">
                    <input type="checkbox" class="bm-article-chk rounded text-amber-600 focus:ring-amber-500 w-4 h-4 cursor-pointer" data-id="${art.id}" ${isBelong ? "checked" : ""}>
                    ${art.imageUrl ? `<img src="${art.imageUrl}" alt="" class="w-8 h-8 rounded-lg object-cover flex-shrink-0" width="32" height="32" loading="lazy" data-nuqtha-cover="true">` : `<span class="w-8 h-8 rounded-lg bg-slate-100 text-slate-400 flex items-center justify-center text-xs flex-shrink-0">📄</span>`}
                    <div class="min-w-0">
                        <h5 class="text-xs font-bold text-[#1e1b18] truncate font-['Anek_Malayalam']">${art.title}</h5>
                        <p class="text-[10px] text-slate-400">${art.author || "NUQTHA"} • ${art.date || "Recent"}</p>
                    </div>
                </div>
                <div class="flex-shrink-0">
                    ${badgeHtml}
                </div>
            </label>
        `;
    }).join("");
}

/* ═══════════ 6. PRESENTATION UPLOAD ═══════════ */
function initBookPresentationUpload() {
    const fileInput = document.getElementById("bm-presentation-file-input");
    const dropzone = document.getElementById("bm-presentation-dropzone");
    const placeholder = document.getElementById("bm-presentation-placeholder");
    const progressEl = document.getElementById("bm-presentation-progress");
    const fileInfo = document.getElementById("bm-presentation-file-info");
    const fileNameEl = document.getElementById("bm-presentation-file-name");
    const removeBtn = document.getElementById("bm-remove-presentation-btn");
    const saveBtn = document.getElementById("bm-save-presentation-btn");
    const linkInput = document.getElementById("bm-presentation-link");

    function validateAndProcessPdfFile(file) {
        if (!file) return;

        // Size limit: 25MB
        if (file.size > 25 * 1024 * 1024) {
            showGlobalStatus("ഫയൽ വലിപ്പം 25MB-ൽ താഴെയായിരിക്കണം.", "error");
            return;
        }

        const validExts = [".pdf", ".ppt", ".pptx", ".key"];
        const lowerName = file.name.toLowerCase();
        const hasValidExt = validExts.some(ext => lowerName.endsWith(ext));
        if (!hasValidExt && !file.type.includes("pdf") && !file.type.includes("presentation")) {
            showGlobalStatus("സാധുവായ PDF അല്ലെങ്കിൽ Presentation ഫയൽ തിരഞ്ഞെടുക്കുക (.pdf, .ppt, .pptx).", "error");
            return;
        }

        bmPresentationFile = file;
        bmPresentationFileName = file.name;
        if (placeholder) placeholder.classList.add("hidden");
        if (progressEl) progressEl.classList.add("hidden");
        if (fileNameEl) fileNameEl.textContent = file.name;
        if (fileInfo) fileInfo.classList.remove("hidden");
    }

    if (fileInput) {
        fileInput.addEventListener("change", (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) validateAndProcessPdfFile(file);
        });
    }

    if (dropzone) {
        dropzone.addEventListener("click", (e) => {
            if (e.target !== fileInput && !e.target.closest("button")) {
                if (fileInput) fileInput.click();
            }
        });
        ["dragenter", "dragover"].forEach(evt => {
            dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.classList.add("border-indigo-600", "bg-indigo-100/50");
            });
        });
        ["dragleave", "drop"].forEach(evt => {
            dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropzone.classList.remove("border-indigo-600", "bg-indigo-100/50");
            });
        });
        dropzone.addEventListener("drop", (e) => {
            const dt = e.dataTransfer;
            const file = dt && dt.files && dt.files[0];
            if (file) validateAndProcessPdfFile(file);
        });
    }

    function handleRemovePresentation() {
        bmPresentationFile = null;
        bmPresentationFileName = "";
        if (fileInput) fileInput.value = "";
        if (fileInfo) fileInfo.classList.add("hidden");
        if (progressEl) progressEl.classList.add("hidden");
        if (placeholder) placeholder.classList.remove("hidden");
    }

    if (removeBtn) {
        removeBtn.addEventListener("click", handleRemovePresentation);
        removeBtn.addEventListener("execute-remove", handleRemovePresentation);
    }

    async function handleSavePresentation() {
        const externalLink = linkInput ? linkInput.value.trim() : "";
        if (!activeBookName) {
            throw new Error("Select a book before uploading a presentation.");
        }
        if (!bmPresentationFile && !externalLink) {
            throw new Error("Select a presentation file or enter a presentation URL.");
        }

        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = "സേവ് ചെയ്യുന്നു...";
        }

        try {
            const existingBook = currentArticlesList.find(a => a.type === "BOOK" && (
                normalizeStringClean(a.bookName) === normalizeStringClean(activeBookName) ||
                normalizeStringClean(a.title) === normalizeStringClean(activeBookName)
            ));
            if (!existingBook) throw new Error("Save the book details before uploading a presentation.");
            let presentationUrl = externalLink;
            if (bmPresentationFile) {
                const extension = bmPresentationFile.name.toLowerCase().split(".").pop();
                const contentTypes = {
                    pdf: "application/pdf",
                    ppt: "application/vnd.ms-powerpoint",
                    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                    key: "application/vnd.apple.keynote"
                };
                const contentType = bmPresentationFile.type || contentTypes[extension] || "";
                presentationUrl = await uploadFile(bmPresentationFile, `books/${existingBook.id}/presentation`, {
                    maxBytes: 25 * 1024 * 1024,
                    timeoutMs: 10000,
                    contentType,
                    allowedTypes: Object.values(contentTypes),
                    onProgress(progress) {
                        if (progressEl) progressEl.classList.remove("hidden");
                        const bar = progressEl?.querySelector("div > div");
                        if (bar) {
                            bar.classList.remove("w-2/3", "animate-pulse");
                            bar.style.width = `${Math.max(0, Math.min(100, progress.percent))}%`;
                        }
                    }
                });
                if (linkInput) linkInput.value = presentationUrl;
            }
            const payload = {
                presentationUrl,
                presentationName: bmPresentationFileName || "Book Presentation",
                updatedAt: serverTimestamp()
            };

            await updateExistingBookCopies(existingBook, payload);
            Object.assign(existingBook, payload);
            if (bmPresentationFile) {
                bmPresentationFile = null;
                bmPresentationFileName = "";
                if (fileInput) fileInput.value = "";
                if (fileInfo) fileInfo.classList.add("hidden");
                if (placeholder) placeholder.classList.remove("hidden");
            }

            showGlobalStatus(`പ്രസന്റേഷൻ '${activeBookName}' ലേക്ക് വിജയകരമായി സേവ് ചെയ്തു! 📑`, "success");
        } catch (err) {
            console.error("Presentation save error:", err);
            showGlobalStatus(getAdminWriteErrorMessage(err, "Presentation save"), "error");
            throw err;
        } finally {
            if (progressEl) progressEl.classList.add("hidden");
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.innerHTML = "Save Presentation to Book";
            }
        }
    }

    if (saveBtn) {
        saveBtn.addEventListener("click", event => {
            runAction(saveBtn, handleSavePresentation, {
                event,
                loadingText: "Uploading...",
                successMsg: "Presentation saved successfully.",
                successButtonText: "Saved",
                onTimeout() {
                    if (progressEl) progressEl.classList.add("hidden");
                    if (saveBtn) {
                        saveBtn.disabled = false;
                        saveBtn.innerHTML = "Save Presentation to Book";
                    }
                    showGlobalStatus("Presentation save is taking longer than usual and may still complete. Check before retrying.", "info");
                }
            });
        });
    }
}


/* ═══════════ 7. ACTIVE BOOKS OVERVIEW, DEDICATED BOOKS TAB & DROPDOWN ═══════════ */
function sortAdminBooks(books) {
    const parseNum = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))) ? Number(v) : Number.POSITIVE_INFINITY;
    return [...books].sort((a, b) => {
        const oA = parseNum(a.order);
        const oB = parseNum(b.order);
        if (oA !== oB) return oA - oB;
        const pA = parseNum(a.priority);
        const pB = parseNum(b.priority);
        if (pA !== pB) return pA - pB;
        const tsB = parseTimestampMillis(b.createdAt) || parseTimestampMillis(b.updatedAt) || 0;
        const tsA = parseTimestampMillis(a.createdAt) || parseTimestampMillis(a.updatedAt) || 0;
        return tsB - tsA;
    });
}

function updateActiveBookOverview(articles) {
    const activeSelect = document.getElementById("bm-active-book-select");
    const pool = (articles && articles.length > 0) ? articles : (currentArticlesList || []);
    const books = sortAdminBooks(dedupeAdminRecords(pool.filter(isBookCatalogRecord)));

    if (activeSelect) {
        const cur = activeSelect.value;
        activeSelect.innerHTML = '<option value="">-- പുസ്തകം തിരഞ്ഞെടുക്കുക (Select Book to Manage) --</option>' + 
            books.map(book => {
                const title = getValidBookTitle(book);
                const count = countBookChapters(book, pool);
                return `<option value="${escapeAdminHtml(book.id)}">📚 ${escapeAdminHtml(title)} (${count} chapters)</option>`;
            }).join("");
        const activeBook = books.find(book => book.id === cur) ||
            books.find(book => normalizeStringClean(getValidBookTitle(book)) === normalizeStringClean(activeBookName));
        if (activeBook) {
            activeSelect.value = activeBook.id;
        } else if (cur && books.some(book => book.id === cur)) {
            activeSelect.value = cur;
        }
    }
}

function updateBooksCounter(count) {
    const total = count;
    const tabBadge = document.getElementById("tab-book-badge");
    const bmBadge = document.getElementById("bm-books-count-badge");
    const totalEl = document.getElementById("bm-total-books-counter");
    if (tabBadge) tabBadge.textContent = String(total);
    if (bmBadge) bmBadge.textContent = `${total} Books`;
    if (totalEl) totalEl.textContent = `${total} Books`;
}

function renderAdminBooksTab(articles) {
    const gridEl = document.getElementById("bm-published-books-grid");
    const totalCounterEl = document.getElementById("bm-total-books-counter");
    const badgeEl = document.getElementById("bm-books-count-badge");
    const tabBadgeEl = document.getElementById("tab-book-badge");

    const pool = Array.isArray(articles) ? articles : (currentArticlesList || []);
    const books = sortAdminBooks(dedupeAdminRecords(pool.filter(isBookCatalogRecord)));
    const publishedBooks = books.filter(book => isAdminPublishedStatus(getAdminContentStatus(book))).length;
    const draftBooks = books.filter(book => getAdminContentStatus(book) === "draft").length;

    const totalBooks = books.length;
    if (totalCounterEl) totalCounterEl.textContent = `${totalBooks} Books`;
    if (badgeEl) badgeEl.textContent = `${totalBooks} Books`;
    if (tabBadgeEl) tabBadgeEl.textContent = String(totalBooks);
    const publishedCountEl = document.getElementById("book-status-published-count");
    const draftCountEl = document.getElementById("book-status-draft-count");
    if (publishedCountEl) publishedCountEl.textContent = String(publishedBooks);
    if (draftCountEl) draftCountEl.textContent = String(draftBooks);
    syncContentStatusFilters("[data-book-status-filter]", "bookStatusFilter", bookStatusFilter);

    if (!gridEl) return;

    const visibleBooks = books.filter(book =>
        bookStatusFilter === "all" ||
        (bookStatusFilter === "published"
            ? isAdminPublishedStatus(getAdminContentStatus(book))
            : getAdminContentStatus(book) === bookStatusFilter)
    );

    if (visibleBooks.length === 0) {
        const emptyMessage = books.length === 0
            ? "പുസ്തകങ്ങൾ ഒന്നും നിലവിൽ ചേർത്തിട്ടില്ല"
            : bookStatusFilter === "draft"
                ? "ഡ്രാഫ്റ്റ് പുസ്തകങ്ങളൊന്നും കണ്ടെത്തിയില്ല"
                : "പ്രസിദ്ധീകരിച്ച പുസ്തകങ്ങളൊന്നും കണ്ടെത്തിയില്ല";
        gridEl.innerHTML = `
            <div class="col-span-full text-center py-12 px-4 bg-amber-50/40 rounded-2xl border-2 border-dashed border-amber-200 space-y-2">
                <span class="text-3xl">📚</span>
                <p class="text-xs font-bold text-amber-900">${emptyMessage}</p>
                <p class="text-[11px] text-amber-700">പുതിയ പുസ്തകം ചേർക്കാൻ മുകളിലെ '+ പുതിയ പുസ്തകം നിർമ്മിക്കുക' ക്ലിക്ക് ചെയ്യുക.</p>
            </div>
        `;
        return;
    }

    gridEl.innerHTML = visibleBooks.map(book => {
        const bookTitle = getValidBookTitle(book);
        const safeId = escapeAdminHtml(book.id);
        const safeTitle = escapeAdminHtml(bookTitle);
        const previewUrl = escapeAdminHtml(getStoryUrl(book));
        const bookChaptersList = filterAndSortChapters(book, pool);
        const allBookChaptersList = filterAndSortChapters(book, pool, { includeDrafts: true });
        const chapterCount = bookChaptersList.length;
        const draftChapterCount = Math.max(0, allBookChaptersList.length - chapterCount);
        const bookViewSummary = getBookTotalViewsSummary(book, allBookChaptersList);
        const coverImage = getArticleImageUrl(book);
        const bookDate = book.date || book.publishDate || "";
        const isPremium = book.isPremium === true ||
            String(book.type || "").toLowerCase() === "premium" ||
            String(book.bookType || "").toLowerCase() === "premium" ||
            /premium/i.test(String(book.category || ""));
        const price = Number(book.price) > 0 ? Number(book.price) : (isPremium ? 49 : 0);
        const isActive = activeBookCoverDoc && (activeBookCoverDoc.id === book.id || activeBookName === bookTitle);
        const status = getAdminContentStatus(book);
        const statusBadge = status === "draft"
            ? `<span class="text-[9px] font-black uppercase tracking-wider text-amber-900 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-full font-english">Draft</span>`
            : `<span class="text-[9px] font-black uppercase tracking-wider text-emerald-800 bg-emerald-100 border border-emerald-300 px-2 py-0.5 rounded-full font-english">${escapeAdminHtml(status)}</span>`;

        return `
            <div class="p-4 bg-white rounded-2xl border-2 ${isActive ? 'border-amber-500 bg-amber-50/20 ring-2 ring-amber-200' : 'border-[#ebdccb] hover:border-amber-300'} transition shadow-xs flex flex-col justify-between gap-3">
                <div class="flex items-start gap-3">
                    <div class="w-16 h-22 rounded-xl overflow-hidden flex-shrink-0 bg-gradient-to-br from-amber-600 to-amber-900 border border-amber-200 shadow-xs flex items-center justify-center text-white">
                        ${coverImage ? `<img src="${escapeAdminHtml(coverImage)}" alt="${safeTitle}" class="w-full h-full object-cover" width="64" height="85" loading="lazy" data-nuqtha-cover="true">` : `<span class="text-2xl">📚</span>`}
                    </div>
                    <div class="flex-1 min-w-0 space-y-1">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            ${statusBadge}
                            <span class="text-[9px] font-black uppercase tracking-wider text-amber-900 bg-amber-100 px-2 py-0.5 rounded-md font-english">
                                ${escapeAdminHtml(book.category || 'Premium Book')}
                            </span>
                            <span class="text-[9px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-full font-english">
                                📖 ${chapterCount} Chapters${draftChapterCount > 0 ? ` (+${draftChapterCount} Draft)` : ""}
                            </span>
                            <span class="text-[9px] font-bold text-slate-700 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-full font-english" title="Total chapter views across this book">
                                👁️ ${bookViewSummary.totalViews} views
                            </span>
                            <span class="text-[9px] font-black text-amber-900 bg-amber-100 px-2 py-0.5 rounded-full font-english">
                                ${price > 0 ? `₹${escapeAdminHtml(price)} · PREMIUM` : "FREE"}
                            </span>
                            ${isActive ? `<span class="text-[9px] font-black text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-md font-english">● ACTIVE</span>` : ''}
                        </div>
                        <h4 class="text-sm font-extrabold text-[#1e1b18] truncate leading-tight">${safeTitle}</h4>
                        <p class="text-[11px] font-bold text-[#8c7a6b] truncate">✍️ ${escapeAdminHtml(book.author || book.authorName || 'Single Author')}</p>
                        ${bookDate ? `<p class="text-[10px] text-slate-400 font-english">📅 ${escapeAdminHtml(bookDate)}</p>` : ''}
                    </div>
                </div>

                <div class="flex items-center justify-between pt-2.5 border-t border-[#f0e6d6] gap-2 flex-wrap">
                    <a href="${previewUrl}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:underline font-english">
                        <span>👁️ Live</span>
                        <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"></path></svg>
                    </a>

                    <div class="flex items-center gap-1.5 flex-wrap">
                        <button type="button" data-action="add-chapter-to-book" data-id="${safeId}" title="ഈ പുസ്തകത്തിലേക്ക് പുതിയ അധ്യായം ചേർക്കുക" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1 shadow-xs font-['Noto_Sans_Malayalam'] cursor-pointer">
                            <span>➕ അധ്യായം ചേർക്കുക</span>
                        </button>
                        <button type="button" data-action="manage-book" data-id="${safeId}" title="അധ്യായങ്ങൾ മാനേജ് ചെയ്യുക & പുനഃക്രമീകരിക്കുക" class="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-xl text-xs font-bold transition flex items-center gap-1 font-english cursor-pointer">
                            <span>📖 Chapters</span>
                        </button>
                        <button type="button" data-action="edit-book-meta" data-id="${safeId}" title="പുസ്തക വിവരങ്ങൾ എഡിറ്റ് ചെയ്യുക" class="px-2.5 py-1.5 bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 rounded-xl text-xs font-bold transition flex items-center gap-1 font-english cursor-pointer">
                            <span>✏️ Edit</span>
                        </button>
                        <button type="button" data-action="delete-book" data-id="${safeId}" data-title="${safeTitle}" title="ഈ പുസ്തകം ഒഴിവാക്കുക" class="px-2 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 rounded-xl text-xs font-bold transition font-english cursor-pointer">
                            <span>✕</span>
                        </button>
                    </div>
                </div>
            </div>
        `;
    }).join("");
}
window.renderAdminBooksTab = renderAdminBooksTab;

window.addChapterToBookById = function(bookId) {
    const book = currentArticlesList.find(a => a.id === bookId);
    if (!book) return;
    const name = book.bookName || book.title;
    selectActiveBook(name, bookId);
    resetChapterEditMode();

    const titleInput = document.getElementById("bm-art-title");
    const contentInput = document.getElementById("bm-art-content");
    const transcriptionInput = document.getElementById("bm-art-transcription");
    const excerptInput = document.getElementById("bm-art-excerpt");
    if (titleInput) {
        titleInput.value = "";
    }
    if (contentInput) contentInput.value = "";
    if (transcriptionInput) transcriptionInput.value = "";
    if (excerptInput) excerptInput.value = "";

    const wrapper = document.getElementById("bm-step2-3-wrapper");
    if (wrapper) {
        wrapper.classList.remove("hidden");
        const step2El = document.getElementById("bm-step2-section") || document.getElementById("bm-art-title")?.closest("div.bg-white") || wrapper;
        setTimeout(() => {
            step2El.scrollIntoView({ behavior: "smooth", block: "start" });
            if (titleInput) titleInput.focus();
        }, 100);
    }
    showGlobalStatus(`📖 '${name}' ലേക്ക് പുതിയ അധ്യായം ചേർക്കാൻ താഴെയുള്ള ഘട്ടം 2 ഫോം ഉപയോഗിക്കുക.`, "info");
};

window.manageBookById = function(bookId) {
    const book = currentArticlesList.find(a => a.id === bookId);
    if (!book) return;
    const name = book.bookName || book.title;
    selectActiveBook(name, bookId);
    renderAdminBooksTab(currentArticlesList);
    const step3 = document.getElementById("bm-step3-section") || document.getElementById("bm-step2-3-wrapper");
    if (step3) {
        step3.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    showGlobalStatus(`📖 '${name}' തുറന്നു. അധ്യായങ്ങൾ താഴെ ക്രമീകരിക്കാം.`, "info");
};

window.editBookMetadataById = function(bookId) {
    const book = currentArticlesList.find(a => a.id === bookId);
    if (!book) return;
    const name = book.bookName || book.title;
    selectActiveBook(name, bookId);
    renderAdminBooksTab(currentArticlesList);
    const step1 = document.getElementById("bm-step1-section");
    if (step1) {
        step1.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    const nameInput = document.getElementById("book-meta-name");
    if (nameInput) {
        nameInput.focus();
        nameInput.classList.add("ring-2", "ring-blue-300");
        setTimeout(() => nameInput.classList.remove("ring-2", "ring-blue-300"), 1500);
    }
    showGlobalStatus(`✏️ '${name}' വിവരങ്ങൾ എഡിറ്റ് ചെയ്യുക.`, "info");
};

window.deleteBookById = async function(bookId, bookTitle) {
    if (!bookId) return;
    const cleanTitle = bookTitle || "ഈ പുസ്തകം";
    if (!confirm(`'${cleanTitle}' എന്ന പുസ്തകം പൂർണ്ണമായി നീക്കം ചെയ്യണോ (Delete Book)?`)) return;

    try {
        const book = currentArticlesList.find(article => article.id === bookId);
        const chapterIds = new Set((Array.isArray(book?.chapters) ? book.chapters : [])
            .map(chapter => typeof chapter === "string" ? chapter : chapter?.id || chapter?.articleId || chapter?.chapterId)
            .filter(Boolean));
        const normalizedTitle = normalizeStringClean(cleanTitle);
        const linkedChapters = currentArticlesList.filter(article =>
            article.id !== bookId && (
                article.bookId === bookId ||
                article.parentBookId === bookId ||
                chapterIds.has(article.id) ||
                (normalizedTitle && normalizeStringClean(article.bookName || article.playlistName) === normalizedTitle)
            )
        );

        await Promise.all(linkedChapters.map(chapter => safeUpdateArticleDocIfExists(chapter.id, {
            bookId: "",
            parentBookId: "",
            bookName: "",
            playlistName: "",
            bookSlug: "",
            updatedAt: serverTimestamp()
        })));
        const deleteBookWrites = ["books", "articles"].map(colName =>
            deleteDoc(doc(db, colName, bookId)).catch(err => {
                if (isFirestoreNotFoundError(err)) return;
                throw err;
            })
        );
        await Promise.all(deleteBookWrites);

        for (const chapter of linkedChapters) {
            chapter.bookId = "";
            chapter.parentBookId = "";
            chapter.bookName = "";
            chapter.playlistName = "";
            chapter.bookSlug = "";
        }

        currentArticlesList = currentArticlesList.filter(a => a.id !== bookId);
        purgePublicCaches();
        await bumpContentMetaVersion({ docId: bookId, action: "delete-book" });

        if (activeBookCoverDoc?.id === bookId || activeBookName === cleanTitle) {
            resetBookManagerForm();
        }

        const allBooks = dedupeAdminRecords(currentArticlesList.filter(isBookCatalogRecord));
        updateBooksCounter(allBooks.length);
        updateActiveBookOverview(currentArticlesList);
        renderAdminBooksTab(currentArticlesList);
        renderBookManagerCompactArticles(currentArticlesList, activeBookName);

        showGlobalStatus(`📚 '${cleanTitle}' വിജയകരമായി നീക്കം ചെയ്തു.`, "success");
    } catch (err) {
        console.error("[BookManager] Delete book error:", err?.code || "", err?.message || err);
        showGlobalStatus(getAdminWriteErrorMessage(err, "Book deletion"), "error");
    }
};

window.setPlaylistInput = function(name) {
    selectActiveBook(name);
};

window.manageBookFromPublished = function(bookName) {
    switchAdminTab("book");
    selectActiveBook(bookName);
};

/* ═══════════════════════════════════════════════════════════
   7. LIVE FIRESTORE SYNC & PUBLISHED ARTICLES LIST (TAB 4)
   ═══════════════════════════════════════════════════════════ */
function listenToFirestoreArticles() {
    const listContainer = document.getElementById("admin-articles-list");
    const colRef = collection(db, "articles");
    const cacheKey = "nuqtha_cached_articles";
    const cacheLimitBytes = 900 * 1024;
    const inlineImageLimitChars = 185 * 1024;
    const imageCacheFields = [
        "thumbnailUrl", "thumbnail", "thumbUrl", "thumb",
        "imageUrl", "ogImage", "coverUrl", "coverImage", "cover", "image",
        "imageBase64", "coverBase64", "base64"
    ];
    const cacheFields = [
        "title", "bookTitle", "name", "author", "authorId", "transcription", "audioUrl", "audio",
        "titleColor", "contentColor", "fontSize", "views", "viewCount",
        "date", "createdAt", "updatedAt",
        "type", "category", "categoryId", "categorySlug", "status", "slug", "bookSlug", "bookId", "parentBookId", "bookName",
        "playlistName", "volume", "issue", "order", "priority", "placement", "showOnTable",
        "isBook", "isChapter", "isPremium", "price", "visible", "excerpt", "introduction",
        ...imageCacheFields
    ];

    function buildLightweightAdminCacheList(items, allowInlineImages = true) {
        return items.map(item => {
            const cached = {
                id: String(item.id || ""),
                __adminCollection: item.__adminCollection === "books" ? "books" : "articles"
            };
            cacheFields.forEach(field => {
                const value = item[field];
                if (value === undefined || value === null) return;
                if (imageCacheFields.includes(field)) {
                    if (typeof value !== "string") return;
                    if (/^data:/i.test(value)) {
                        if (!allowInlineImages || value.length > inlineImageLimitChars) return;
                    } else if (value.length > 2048) {
                        return;
                    }
                }
                if (field === "excerpt" || field === "introduction") {
                    if (typeof value !== "string") return;
                    cached[field] = value.slice(0, 300);
                    return;
                }
                cached[field] = value;
            });
            if (Array.isArray(item.chapters)) {
                cached.chapters = item.chapters.slice(0, 100).map((chapter, index) => {
                    if (typeof chapter === "string") return chapter;
                    if (!chapter || typeof chapter !== "object") return null;
                    return {
                        id: chapter.id || chapter.articleId || chapter.chapterId || "",
                        title: typeof chapter.title === "string" ? chapter.title.slice(0, 180) : "",
                        order: Number.isFinite(Number(chapter.order)) ? Number(chapter.order) : index + 1
                    };
                }).filter(Boolean);
            }
            return cached;
        });
    }

    function saveAdminArticleCache(items) {
        if (!Array.isArray(items) || items.length === 0) return;
        const persistSerialized = (payload) => {
            let stored = false;
            for (const store of [sessionStorage, localStorage]) {
                try {
                    store.setItem(cacheKey, payload);
                    stored = true;
                } catch (_) {}
            }
            return stored;
        };
        try {
            let serialized = JSON.stringify(buildLightweightAdminCacheList(items, true));
            if (serialized.length * 2 > cacheLimitBytes) {
                serialized = JSON.stringify(buildLightweightAdminCacheList(items, false));
            }
            if (serialized.length * 2 <= cacheLimitBytes) {
                persistSerialized(serialized);
            }
            writeArticlesListCache(items);
        } catch (error) {
            try {
                const compact = JSON.stringify(buildLightweightAdminCacheList(items, false));
                if (compact.length * 2 <= cacheLimitBytes) {
                    persistSerialized(compact);
                }
                writeArticlesListCache(items);
            } catch (retryError) {
                console.warn("[NUQTHA ADMIN] Offline article cache unavailable; live fetching remains enabled.", retryError?.name || "StorageError");
            }
        }
    }

    function readBestCachedAdminRecords() {
        for (const store of [sessionStorage, localStorage]) {
            try {
                const raw = store.getItem(cacheKey);
                if (!raw) continue;
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.length > 0) return parsed;
            } catch (_) {}
        }
        const sharedListCache = readArticlesListCache({ allowExpired: true });
        if (Array.isArray(sharedListCache?.data) && sharedListCache.data.length > 0) {
            return sharedListCache.data;
        }
        return [];
    }

    function processArticlesData(rawItems) {
        if (!Array.isArray(rawItems) || rawItems.length === 0) return;

        const previousById = new Map(
            (Array.isArray(currentArticlesList) ? currentArticlesList : [])
                .filter(item => item && item.id)
                .map(item => [item.id, item])
        );
        const items = rawItems
            .filter(d => d && !isExcludedAdminRecord(d))
            .map(d => {
                const prev = d?.id ? previousById.get(d.id) : null;
                const rawStatus = String(d?.status || "").trim().toLowerCase();
                const mergedRaw = {
                    ...d,
                    ...(extractArticleContent(d) ? {} : (extractArticleContent(prev) ? { content: extractArticleContent(prev) } : {})),
                    status: rawStatus || (d?.visible === false ? "draft" : "published")
                };
                const normalized = normalizeArticleDoc(mergedRaw, d?.id);
                return {
                    ...normalized,
                    ...(prev?.views !== undefined && d?.views === undefined ? { views: prev.views } : (d?.views !== undefined ? { views: d.views } : {})),
                    ...(prev?.viewCount !== undefined && d?.viewCount === undefined ? { viewCount: prev.viewCount } : (d?.viewCount !== undefined ? { viewCount: d.viewCount } : {})),
                    ...(normalized.audioUrl ? {} : (prev?.audioUrl ? { audioUrl: prev.audioUrl } : {})),
                    categorySlug: String(d?.categorySlug || ""),
                    __adminCollection: d?.__adminCollection === "books" ? "books" : "articles"
                };
            });

        if (items.length === 0) return;

        items.sort((a, b) => {
            const getMillis = (item) => {
                return parseTimestampMillis(item.createdAt) ||
                       parseTimestampMillis(item.updatedAt) ||
                       parseTimestampMillis(item.date) || 0;
            };
            return getMillis(b) - getMillis(a);
        });

        currentArticlesList = items;
        setAnalyticsArticlesIndex(items);
        void populateCategoryControls();

        saveAdminArticleCache(items);

        const standardArticles = dedupeAdminRecords(items.filter(isPublishedArticle));
        const allBooks = dedupeAdminRecords(items.filter(isBookCatalogRecord));

        console.debug(`[NUQTHA ADMIN] ${items.length} records loaded (${allBooks.length} books, ${standardArticles.length} articles).`);

        safeArticles = Array.isArray(standardArticles) ? standardArticles : [];
        if (typeof window !== "undefined") {
            window.safeArticles = safeArticles;
        }

        updateArticleCounters(standardArticles.length);
        updateBooksCounter(allBooks.length);

        renderAdminPublishedList(standardArticles);
        updateActiveBookOverview(items);
        renderAdminBooksTab(items);
        renderBookManagerCompactArticles(items, activeBookName);
        renderLayoutManagerList(items);
    }

    // 1. Instant offline cache / fallback hydration so counts never start stuck at 0
    try {
        const cachedItems = readBestCachedAdminRecords();
        if (cachedItems.length > 0) {
            processArticlesData(cachedItems);
        } else if (Array.isArray(FALLBACK_ARTICLES) && FALLBACK_ARTICLES.length > 0) {
            processArticlesData(FALLBACK_ARTICLES);
        }
    } catch (e) {
        console.warn("[NUQTHA ADMIN] Error reading cached articles:", e);
    }

    function reportLoadError(error) {
        console.error("[NUQTHA ADMIN] Unable to load articles from Firestore:", error);

        if (currentArticlesList.length > 0) {
            return;
        }

        try {
            const cachedItems = readBestCachedAdminRecords();
            if (cachedItems.length > 0) {
                processArticlesData(cachedItems);
                showGlobalStatus("ഓഫ്‌ലൈൻ കാഷെയിൽ നിന്നുള്ള ലേഖനങ്ങൾ ലോഡ് ചെയ്തു. നെറ്റ്‌വർക്ക് പരിശോധിക്കുക.", "info");
                return;
            }
            if (Array.isArray(FALLBACK_ARTICLES) && FALLBACK_ARTICLES.length > 0) {
                processArticlesData(FALLBACK_ARTICLES);
                showGlobalStatus("ബാക്കപ്പ് വിവരങ്ങളിൽ നിന്നുള്ള ലേഖനങ്ങൾ ലോഡ് ചെയ്തു.", "info");
                return;
            }
        } catch (e) {}

        if (currentArticlesList.length === 0 && listContainer) {
            listContainer.innerHTML = `
                <div class="text-center py-12 px-6 bg-amber-50/70 dark:bg-white/5 rounded-3xl border border-amber-200 dark:border-white/10 space-y-3">
                    <div class="w-12 h-12 mx-auto rounded-full bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 flex items-center justify-center text-xl">⚠️</div>
                    <h4 class="text-sm font-bold text-[#1e1b18] dark:text-[#f8fafc]">ലേഖനങ്ങൾ ലോഡ് ചെയ്യുന്നതിൽ തടസ്സം നേരിട്ടു</h4>
                    <p class="text-xs text-[#8c7a6b] dark:text-[#94a3b8] max-w-md mx-auto">നെറ്റ്‌വർക്ക് കണക്ഷൻ അല്ലെങ്കിൽ ഫയർസ്റ്റോർ താൽക്കാലികമായി ലഭ്യമല്ല. ദയവായി വീണ്ടും ശ്രമിക്കുക.</p>
                    <div class="pt-2">
                        <button type="button" onclick="window.retryFirestoreAdminFetch()" class="px-5 py-2.5 bg-[#b4532c] hover:bg-[#923e1b] text-white text-xs font-bold rounded-xl shadow-xs transition cursor-pointer font-english inline-flex items-center gap-1.5">
                            <span>🔄</span>
                            <span>വീണ്ടും ശ്രമിക്കുക (Retry Now)</span>
                        </button>
                    </div>
                </div>
            `;
        }
    }

    if (adminArticlesUnsubscribe) adminArticlesUnsubscribe();
    if (adminBooksUnsubscribe) adminBooksUnsubscribe();
    adminArticlesUnsubscribe = null;
    adminBooksUnsubscribe = null;
    const listenerGeneration = ++adminListenerGeneration;
    let latestArticles = null;
    let latestBooks = null;
    let articlesSettled = false;
    let booksSettled = false;

    const processSnapshots = () => {
        if (listenerGeneration !== adminListenerGeneration) return;
        if (!articlesSettled && !booksSettled) return;

        const articleSource = Array.isArray(latestArticles) ? latestArticles : [];
        const bookSource = Array.isArray(latestBooks) ? latestBooks : [];
        const cachedFallback = readBestCachedAdminRecords();

        const existingLiveArticles = currentArticlesList.filter(item =>
            item && item.__adminCollection !== "books" && !isBookCatalogRecord(item) && !isExcludedAdminRecord(item)
        );
        const items = articleSource.length > 0
            ? articleSource.map(articleDoc => {
                const raw = typeof articleDoc.data === "function" ? (articleDoc.data() || {}) : articleDoc;
                const docId = articleDoc.id || raw.id;
                const statusVal = String(raw.status || "").trim().toLowerCase() || (raw.visible === false ? "draft" : "published");
                const normalized = normalizeArticleDoc({
                    ...raw,
                    status: statusVal,
                    title: raw.title || raw.bookTitle || raw.name,
                    id: articleDoc.id || docId
                }, docId);
                return {
                    ...normalized,
                    ...(raw.views !== undefined ? { views: raw.views } : {}),
                    ...(raw.viewCount !== undefined ? { viewCount: raw.viewCount } : {}),
                    categorySlug: String(raw.categorySlug || ""),
                    __adminCollection: "articles"
                };
            }).filter(item => !isExcludedAdminRecord(item))
            : (!articlesSettled && existingLiveArticles.length > 0
                ? existingLiveArticles
                : cachedFallback.filter(item => item.__adminCollection !== "books" && !isBookCatalogRecord(item) && !isExcludedAdminRecord(item)));

        const itemsById = new Map();
        const itemIndexBySlug = new Map();
        const normalizedOutput = [];

        const upsertAdminRecord = (rec) => {
            if (!rec || isExcludedAdminRecord(rec)) return;
            const id = String(rec.id || "").trim();
            const slug = normalizeStringClean(rec.slug || rec.bookSlug || "");
            const existingIdx = (id && itemsById.has(id))
                ? itemsById.get(id)
                : (slug && itemIndexBySlug.has(slug) ? itemIndexBySlug.get(slug) : -1);
            if (existingIdx === -1) {
                const idx = normalizedOutput.length;
                normalizedOutput.push(rec);
                if (id) itemsById.set(id, idx);
                if (slug) itemIndexBySlug.set(slug, idx);
            } else if (isBookCatalogRecord(rec) || isBookCatalogRecord(normalizedOutput[existingIdx])) {
                const merged = mergeAdminBookPair(normalizedOutput[existingIdx], rec);
                normalizedOutput[existingIdx] = merged;
                if (id) itemsById.set(id, existingIdx);
                if (slug) itemIndexBySlug.set(slug, existingIdx);
            }
        };

        items.forEach(upsertAdminRecord);

        const resolvedBookSource = bookSource.length > 0
            ? bookSource
            : cachedFallback.filter(item => (item.__adminCollection === "books" || isBookCatalogRecord(item)) && !isExcludedAdminRecord(item));

        resolvedBookSource.forEach(bookDoc => {
            const raw = typeof bookDoc.data === "function" ? (bookDoc.data() || {}) : bookDoc;
            const id = bookDoc.id || raw.id;
            const rawTitle = String(raw.title || raw.bookTitle || raw.bookName || raw.name || "").trim();
            if (id === "B82Bw3OHhsMnWmEB8nPV" && !rawTitle && typeof bookDoc.data === "function") {
                deleteDoc(doc(db, "books", id)).catch(() => {});
                return;
            }
            const statusVal = String(raw.status || "").trim().toLowerCase() || (raw.visible === false ? "draft" : "published");
            const normalized = normalizeArticleDoc({
                ...raw,
                status: statusVal,
                title: raw.title || raw.bookTitle || raw.bookName || raw.name,
                type: isExplicitChapterRecord(raw) ? raw.type : (raw.type || "BOOK"),
                isBook: isExplicitChapterRecord(raw) ? raw.isBook === true : true,
                id
            }, id);
            normalized.__adminCollection = "books";
            normalized.categorySlug = String(raw.categorySlug || "");
            if (isExcludedAdminRecord(normalized) || !isMainBook(normalized)) return;
            upsertAdminRecord(normalized);
        });

        if (normalizedOutput.length > 0) {
            processArticlesData(normalizedOutput);
        } else {
            reportLoadError(new Error("Empty Firestore response without cached items"));
        }
    };

    try {
        console.log(`[NUQTHA ADMIN] Subscribing to Firestore collections 'articles' and 'books' in project '${firebaseConfig.projectId}'...`);

        adminArticlesUnsubscribe = onSnapshot(colRef, (querySnapshot) => {
            if (listenerGeneration !== adminListenerGeneration) return;
            latestArticles = querySnapshot.docs;
            articlesSettled = true;
            processSnapshots();
        }, (err) => {
            if (listenerGeneration !== adminListenerGeneration) return;
            console.error("[NUQTHA ADMIN] Articles listener failed:", err.code || "", err.message || err);
            articlesSettled = true;
            processSnapshots();
            reportLoadError(err);
        });
        adminBooksUnsubscribe = onSnapshot(collection(db, "books"), (querySnapshot) => {
            if (listenerGeneration !== adminListenerGeneration) return;
            latestBooks = querySnapshot.docs;
            booksSettled = true;
            processSnapshots();
        }, (err) => {
            if (listenerGeneration !== adminListenerGeneration) return;
            console.error("[NUQTHA ADMIN] Books listener failed:", err.code || "", err.message || err);
            booksSettled = true;
            processSnapshots();
            reportLoadError(err);
        });

    } catch (error) {
        reportLoadError(error);
    }

    window.retryFirestoreAdminFetch = async function() {
        if (listContainer) {
            listContainer.innerHTML = '<p class="text-xs text-slate-400 p-4 text-center">ലേഖനങ്ങൾ വീണ്ടും ലോഡ് ചെയ്യുന്നു...</p>';
        }
        try {
            const [artRes, bookRes] = await Promise.allSettled([
                getDocs(colRef),
                getDocs(collection(db, "books"))
            ]);
            latestArticles = artRes.status === "fulfilled" ? artRes.value.docs : [];
            latestBooks = bookRes.status === "fulfilled" ? bookRes.value.docs : [];
            articlesSettled = true;
            booksSettled = true;
            processSnapshots();
        } catch (error) {
            reportLoadError(error);
        }
    };
}

function updateArticleCounters(count) {
    const countBadge = document.getElementById("article-count");
    const tabBadge = document.getElementById("tab-published-badge");
    if (countBadge) countBadge.textContent = String(count);
    if (tabBadge) tabBadge.textContent = String(count);
}

export function renderAdminPublishedList(items) {
    const listContainer = document.getElementById("admin-articles-list");
    if (!listContainer) return;

    // Exclude book cover documents but keep article documents attached to books.
    const sourceList = Array.isArray(items) ? items : (Array.isArray(currentArticlesList) ? currentArticlesList : []);
    const articles = dedupeAdminRecords(sourceList.filter(isPublishedArticle));
    const publishedCount = articles.filter(article => isAdminPublishedStatus(getAdminContentStatus(article))).length;
    const draftCount = articles.filter(article => getAdminContentStatus(article) === "draft").length;
    updateArticleCounters(articles.length);
    const publishedCountEl = document.getElementById("article-status-published-count");
    const draftCountEl = document.getElementById("article-status-draft-count");
    if (publishedCountEl) publishedCountEl.textContent = String(publishedCount);
    if (draftCountEl) draftCountEl.textContent = String(draftCount);
    syncContentStatusFilters("[data-article-status-filter]", "articleStatusFilter", articleStatusFilter);

    const queryText = document.getElementById("search-published-input")?.value.toLowerCase().trim() || "";
    const category = document.getElementById("filter-published-category")?.value || "ALL";
    const visibleArticles = articles.filter(article => {
        const status = getAdminContentStatus(article);
        const matchesStatus = articleStatusFilter === "all" ||
            (articleStatusFilter === "published" ? isAdminPublishedStatus(status) : status === articleStatusFilter);
        const matchesQuery = !queryText ||
            String(article.title || "").toLowerCase().includes(queryText) ||
            String(article.author || "").toLowerCase().includes(queryText) ||
            String(article.transcription || "").toLowerCase().includes(queryText);
        const matchesCategory = category === "ALL" || getArticleCategoryId(article) === category;
        return matchesStatus && matchesQuery && matchesCategory;
    });

    safeArticles = visibleArticles;
    if (typeof window !== "undefined") {
        window.safeArticles = safeArticles;
    }

    if (visibleArticles.length === 0) {
        const emptyMessage = articles.length === 0
            ? "ലേഖനങ്ങൾ ഒന്നും ചേർത്തിട്ടില്ല"
            : articleStatusFilter === "draft"
                ? "ഡ്രാഫ്റ്റുകൾ ഒന്നും കണ്ടെത്തിയില്ല"
                : articleStatusFilter === "published"
                    ? "പ്രസിദ്ധീകരിച്ച ലേഖനങ്ങളൊന്നും കണ്ടെത്തിയില്ല"
                    : "തിരയലിൽ ലേഖനങ്ങൾ ഒന്നും കണ്ടെത്തിയില്ല";
        listContainer.innerHTML = `
            <div class="text-center py-12 px-4 bg-white/60 dark:bg-white/5 rounded-3xl border border-[#ebdccb] dark:border-white/10 space-y-3">
                <div class="w-12 h-12 mx-auto rounded-full bg-[#b4532c]/10 text-[#b4532c] flex items-center justify-center text-xl">📄</div>
                <h4 class="text-sm font-bold text-[#1e1b18] dark:text-[#f8fafc]">${emptyMessage}</h4>
                <p class="text-xs text-[#8c7a6b] dark:text-[#94a3b8]">ആദ്യത്തെ ലേഖനം പ്രസിദ്ധീകരിക്കാൻ 'പുതിയ ലേഖനം' ടാബ് തുറക്കുക. (പുസ്തകങ്ങൾ കാണാൻ 'Books' ടാബ് സന്ദർശിക്കുക).</p>
                <button type="button" onclick="window.switchAdminTab('create')" class="px-4 py-2 bg-[#b4532c] text-white text-xs font-bold rounded-xl shadow-sm hover:bg-[#923e1b] transition cursor-pointer">
                    + പുതിയ ലേഖനം എഴുതുക
                </button>
            </div>
        `;
        return;
    }

    listContainer.innerHTML = visibleArticles.map(data => {
        const titleCol = data.titleColor || "#1e1b18";
        const placementLabel = data.placement === 'CAROUSEL' ? '🎠 CAROUSEL' : data.placement === 'FEED' ? '📰 FEED' : '⚡ AUTO';
        const priorityBadge = (data.priority !== undefined && data.priority !== null) ? `P${data.priority}` : '';
        const status = getAdminContentStatus(data);
        const statusBadge = status === "draft"
            ? `<span class="text-[9px] font-black uppercase tracking-wider text-amber-900 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-md font-english">Draft</span>`
            : `<span class="text-[9px] font-black uppercase tracking-wider text-emerald-800 bg-emerald-100 border border-emerald-300 px-2 py-0.5 rounded-md font-english">${escapeAdminHtml(status)}</span>`;

        return `
            <div class="p-4 bg-white/90 dark:bg-[#12141d]/90 rounded-2xl border border-[#ebdccb] dark:border-white/10 hover:border-[#b4532c]/60 dark:hover:border-white/20 transition shadow-sm space-y-3">
                <div class="flex items-start justify-between gap-3">
                    <div class="flex items-center gap-2 flex-wrap">
                        ${statusBadge}
                        <span class="text-[10px] font-black text-[#b4532c] dark:text-[#f87171] uppercase font-english bg-[#b4532c]/10 px-2 py-0.5 rounded-md">
                            ${escapeAdminHtml(getAdminArticleCategoryName(data))}
                        </span>
                        <span class="text-[9px] font-bold px-2 py-0.5 rounded-full bg-[#fbf7ee] dark:bg-white/10 border border-[#ebdccb] dark:border-white/10 text-[#4a3c33] dark:text-[#cbd5e1] font-english">
                            ${placementLabel}
                        </span>
                        ${priorityBadge ? `<span class="text-[9px] font-bold px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-500/20 border border-amber-200 dark:border-amber-400/30 text-amber-800 dark:text-amber-300 font-mono">${priorityBadge}</span>` : ''}
                    </div>
                    <span class="text-[10px] text-slate-400 font-english">${data.date || ''}</span>
                </div>

                <div class="flex items-center gap-3">
                    <div class="w-16 h-16 rounded-xl overflow-hidden flex-shrink-0 bg-[#f7eddd] border border-[#ebdccb]">
                        ${getArticleImageUrl(data, "") ? `
                            <img src="${getArticleImageUrl(data)}" alt="${data.title || 'Article'} cover" class="w-full h-full object-cover" width="400" height="300" loading="lazy" data-nuqtha-cover="true">
                        ` : `
                            <div class="w-full h-full flex items-center justify-center text-[#b4532c] text-xl" aria-hidden="true">📄</div>
                        `}
                    </div>
                    <div class="flex-1 min-w-0">
                        <h4 class="text-sm font-extrabold line-clamp-2 leading-snug" style="color: ${titleCol};">${data.title}</h4>
                        <p class="text-[11px] font-bold text-[#1e1b18] dark:text-white mt-1"><span class="text-[#1e1b18] dark:text-white font-bold">${data.author || 'NUQTHA'}</span> ${data.transcription ? `<span class="text-[#8c7a6b] dark:text-[#94a3b8] font-semibold ml-2">(📝 കേട്ടെഴുത്ത്: ${data.transcription})</span>` : ''}</p>
                    </div>
                </div>

                <div class="flex items-center justify-between pt-2.5 border-t border-[#ebdccb]/60 dark:border-white/10 flex-wrap gap-2">
                    <div class="flex items-center gap-2.5 flex-wrap">
                        <a href="${getStoryUrl(data)}" target="_blank" class="inline-flex items-center gap-1 text-[11px] font-bold text-[#b4532c] hover:underline font-english">
                            <span>Live Preview</span>
                            <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"></path></svg>
                        </a>
                        ${(() => {
                            const artStats = getItemViewStats("article", data.id);
                            return `<span class="inline-flex items-center gap-1 text-[11px] font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-white/10 border border-slate-200 dark:border-white/10 px-2.5 py-0.5 rounded-full font-english" title="Total views and unique viewers">👁️ ${artStats.totalViews} &bull; 👤 ${artStats.uniqueViewers}</span>`;
                        })()}
                    </div>

                    <div class="flex items-center gap-2 flex-wrap">
                        <button type="button" data-action="view-item-stats" data-type="article" data-id="${escapeAdminHtml(data.id)}" data-title="${escapeAdminHtml(data.title || '')}" title="ലേഖനത്തിന്റെ വ്യൂ ചാർട്ടും വായനക്കാരും കാണുക" class="inline-flex items-center gap-1 text-xs font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-500/20 border border-indigo-200 px-3 py-1 rounded-xl transition font-english cursor-pointer">
                            <span>📊 Views</span>
                        </button>
                        <button type="button" onclick="window.viewArticleComments('${data.id}', '${(data.title || '').replace(/'/g, "\\'")}')" title="ലേഖന അഭിപ്രായങ്ങളും ഇമെയിലുകളും കാണുക" class="inline-flex items-center gap-1 text-xs font-bold text-blue-700 dark:text-blue-300 bg-blue-50 hover:bg-blue-100 dark:bg-blue-500/20 border border-blue-200 px-3 py-1 rounded-xl transition font-english cursor-pointer">
                            <span>💬 Comments</span>
                        </button>
                        <button type="button" data-action="edit-article" data-id="${escapeAdminHtml(data.id)}" title="ലേഖനം എഡിറ്റ് ചെയ്യുക" class="inline-flex items-center gap-1 text-xs font-bold text-amber-800 dark:text-amber-200 bg-amber-100/70 hover:bg-amber-200 dark:bg-amber-500/20 border border-amber-300 px-3 py-1 rounded-xl transition font-english cursor-pointer">
                            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"></path></svg>
                            <span>Edit</span>
                        </button>
                        <button type="button" data-action="delete-article" data-id="${escapeAdminHtml(data.id)}" title="ലേഖനം ഒഴിവാക്കുക" class="inline-flex items-center gap-1 text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 dark:bg-rose-500/10 border border-rose-200 px-3 py-1 rounded-xl transition font-english cursor-pointer">
                            <span>✕ Delete</span>
                        </button>
                    </div>
                </div>
            </div>
        `;
    }).join("");
}
window.renderAdminPublishedList = renderAdminPublishedList;

/* ═══════════════════════════════════════════════════════════
   8. TAB 4 SEARCH & FILTER IN ARTICLES LIST
   ═══════════════════════════════════════════════════════════ */
function initPublishedSearchFilter() {
    const searchInput = document.getElementById("search-published-input");
    const categoryFilter = document.getElementById("filter-published-category");
    const render = () => renderAdminPublishedList(currentArticlesList);

    if (searchInput) searchInput.addEventListener("input", render);
    if (categoryFilter) categoryFilter.addEventListener("change", render);
    document.querySelectorAll("[data-article-status-filter]").forEach(button => {
        button.addEventListener("click", () => {
            articleStatusFilter = button.dataset.articleStatusFilter || "published";
            syncContentStatusFilters("[data-article-status-filter]", "articleStatusFilter", articleStatusFilter);
            render();
        });
    });
}


/* ═══════════════════════════════════════════════════════════
   9. GLOBAL NOTIFICATION SYSTEM
   ═══════════════════════════════════════════════════════════ */
function showGlobalStatus(message, type = "success") {
    const container = document.getElementById("admin-global-status");
    if (!container) return;

    const isSuccess = type === "success";
    if (isSuccess) {
        purgePublicCaches();
    }
    const isInfo = type === "info";

    const bgClass = isSuccess 
        ? "bg-emerald-50 border-emerald-300 text-emerald-800 dark:bg-emerald-950/80 dark:border-emerald-700 dark:text-emerald-200" 
        : isInfo
        ? "bg-amber-50 border-amber-300 text-amber-800 dark:bg-amber-950/80 dark:border-amber-700 dark:text-amber-200"
        : "bg-rose-50 border-rose-300 text-rose-800 dark:bg-rose-950/80 dark:border-rose-700 dark:text-rose-200";

    const icon = isSuccess ? "✅" : isInfo ? "💡" : "⚠️";

    container.innerHTML = `
        <div class="p-3.5 rounded-2xl border ${bgClass} text-xs font-bold flex items-center justify-between gap-3 shadow-md animate-in fade-in slide-in-from-top-2 duration-200">
            <div class="flex items-center gap-2">
                <span>${icon}</span>
                <span>${message}</span>
            </div>
            <button type="button" onclick="this.parentElement.remove()" class="text-xs opacity-60 hover:opacity-100">✕</button>
        </div>
    `;
    container.classList.remove("hidden");

    setTimeout(() => {
        if (container.firstElementChild) {
            container.classList.add("hidden");
            container.innerHTML = "";
        }
    }, 6000);
}

/* ═══════════════════════════════════════════════════════════
   10. TAB 3: DEDICATED LAYOUT MANAGER LOGIC
   ═══════════════════════════════════════════════════════════ */
function initLayoutManagerControls() {
    const searchInput = document.getElementById("search-layout-input");
    const placementFilter = document.getElementById("filter-layout-placement");

    function applyLayoutFilter() {
        const query = searchInput ? searchInput.value.toLowerCase().trim() : "";
        const filterVal = placementFilter ? placementFilter.value : "ALL";

        const filtered = currentArticlesList.filter(art => {
            if (art.bookName || art.type === "BOOK") return false;
            const matchesQuery = !query ||
                (art.title && art.title.toLowerCase().includes(query)) ||
                (art.author && art.author.toLowerCase().includes(query));

            const artPlacement = (art.placement || "AUTO").toUpperCase();
            const matchesPlacement = filterVal === "ALL" || artPlacement === filterVal;

            return matchesQuery && matchesPlacement;
        });

        renderLayoutManagerList(filtered);
    }

    if (searchInput) searchInput.addEventListener("input", applyLayoutFilter);
    if (placementFilter) placementFilter.addEventListener("change", applyLayoutFilter);
}

export function renderLayoutManagerList(items) {
    const safeItems = Array.isArray(items) ? items : (Array.isArray(currentArticlesList) ? currentArticlesList : []);
    const container = document.getElementById("layout-manager-list");
    if (!container) return;

    if (!items || items.length === 0) {
        container.innerHTML = `
            <div class="text-center py-10 px-4 bg-[#fbf7ee]/40 rounded-2xl border border-[#ebdccb] space-y-2">
                <span class="text-2xl">🔍</span>
                <p class="text-xs font-bold text-[#8c7a6b]">ലേഖനങ്ങൾ ഒന്നും കണ്ടെത്തിയില്ല</p>
            </div>
        `;
        return;
    }

    container.innerHTML = safeItems.map(art => {
        const currentPlacement = art.placement || "AUTO";
        const currentPriority = (art.priority !== undefined && art.priority !== null) ? art.priority : 10;
        const currentPlaylist = art.playlistName || "";

        return `
            <div class="p-4 sm:p-5 bg-white rounded-2xl border border-[#ebdccb] hover:border-amber-400 transition shadow-sm space-y-3" id="layout-card-${art.id}">
                <div class="flex items-start justify-between gap-3 flex-wrap">
                    <div class="flex items-center gap-2 flex-wrap">
                        <span class="text-[10px] font-black uppercase font-english bg-[#b4532c]/10 text-[#b4532c] px-2.5 py-0.5 rounded-md">
                            ${escapeAdminHtml(getAdminArticleCategoryName(art))}
                        </span>
                        <span class="text-[10px] text-[#8c7a6b] font-english">${art.date || ''}</span>
                        ${art.bookName ? `<span class="text-[10px] font-bold text-amber-800 bg-amber-100 px-2.5 py-0.5 rounded-md">📚 ${art.bookName}</span>` : ''}
                        ${art.type === 'BOOK' ? `<span class="text-[10px] font-bold text-blue-800 bg-blue-100 px-2.5 py-0.5 rounded-md">📘 COVER</span>` : ''}
                    </div>
                    <span class="text-[10px] font-mono text-slate-400">ID: ${art.id.substring(0, 8)}…</span>
                </div>

                <div class="flex items-center gap-3">
                    ${art.imageUrl ? `
                        <div class="w-14 h-14 rounded-xl overflow-hidden flex-shrink-0 bg-slate-100 border border-[#ebdccb]">
                            <img src="${art.imageUrl}" alt="" class="w-full h-full object-cover" width="400" height="300" loading="lazy" data-nuqtha-cover="true">
                        </div>
                    ` : ''}
                    <div class="flex-1 min-w-0">
                        <h4 class="text-sm font-extrabold text-[#1e1b18] truncate leading-tight">${art.title}</h4>
                        <p class="text-[11px] font-bold text-[#1e1b18] dark:text-white mt-0.5">${art.author || 'Author'}</p>
                    </div>
                </div>

                <!-- Interactive Layout Adjuster Row -->
                <div class="grid grid-cols-1 sm:grid-cols-12 gap-2.5 pt-2 border-t border-[#f0e6d6] items-center">
                    <div class="sm:col-span-5">
                        <label class="block text-[10px] font-bold uppercase text-[#4a3c33] font-english mb-1">സ്ഥാനം (Placement)</label>
                        <select id="placement-select-${art.id}" class="w-full text-xs font-bold p-2.5 rounded-xl border border-[#ebdccb] focus:outline-none focus:border-[#b4532c] bg-[#fbf7ee]/40 text-[#1e1b18]">
                            <option value="AUTO" ${currentPlacement === 'AUTO' ? 'selected' : ''}>⚡ Automatic</option>
                            <option value="CAROUSEL" ${currentPlacement === 'CAROUSEL' ? 'selected' : ''}>🎠 Carousel</option>
                            <option value="FEED" ${currentPlacement === 'FEED' ? 'selected' : ''}>📰 Feed</option>
                        </select>
                    </div>

                    <div class="sm:col-span-4">
                        <label class="block text-[10px] font-bold uppercase text-[#4a3c33] font-english mb-1">മുൻഗണന (Priority)</label>
                        <input type="number" id="priority-input-${art.id}" min="1" max="999" value="${currentPriority}" class="w-full text-xs font-bold p-2.5 rounded-xl border border-[#ebdccb] focus:outline-none focus:border-[#b4532c] bg-[#fbf7ee]/40 text-[#b4532c]">
                    </div>

                    <div class="sm:col-span-3 pt-4 sm:pt-4">
                        <button type="button" onclick="window.saveArticleLayoutQuick('${art.id}')" id="save-layout-btn-${art.id}" class="w-full px-3 py-2.5 bg-[#b4532c] hover:bg-[#923e1b] text-white text-xs font-bold rounded-xl transition shadow-sm font-english flex items-center justify-center gap-1.5">
                            <span>Save</span>
                            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"></path></svg>
                        </button>
                    </div>
                </div>
            </div>
        `;
    }).join("");
}

// Quick Save Layout for a specific article
window.saveArticleLayoutQuick = async function(articleId) {
    const placementSelect = document.getElementById(`placement-select-${articleId}`);
    const priorityInput = document.getElementById(`priority-input-${articleId}`);
    const saveBtn = document.getElementById(`save-layout-btn-${articleId}`);

    if (!placementSelect || !priorityInput) return;

    const newPlacement = sanitizePlacement(placementSelect.value);
    const newPriority = sanitizePriority(priorityInput.value, 10);

    return runAction(saveBtn, async () => {
        const articleRef = doc(db, "articles", articleId);
        await updateDoc(articleRef, {
            placement: newPlacement,
            priority: newPriority,
            updatedAt: serverTimestamp()
        });
        invalidateAdminArticleCache();
        await bumpContentMetaVersion({ docId: articleId, action: "layout-update" });
        showGlobalStatus(`ലേഔട്ട് വിജയകരമായി മാറ്റി! (${newPlacement}, Priority: ${newPriority})`, "success");
    }, {
        loadingText: "Saving...",
        successMsg: "Article layout saved.",
        successButtonText: "Saved",
        onTimeout() {
            showGlobalStatus("Layout save is taking longer than usual and may still complete. Check before retrying.", "info");
        }
    });
};


/* ═══════════════════════════════════════════════════════════
   AUTHORS PROFILE MANAGER LOGIC
   ═══════════════════════════════════════════════════════════ */
let managedAuthorsList = [];
let authorPhotoFile = null;

function slugifyAuthor(name) {
    return (name || '').trim().toLowerCase().replace(/[^a-z0-9\u0D00-\u0D7F]+/g, '-');
}

export const PRIMARY_AUTHORS = [
    {
        name: "സയ്യിദ് സൽമാൻ അദനി കരിപ്പൂർ",
        role: "CHIEF EDITOR · മുഖ്യ പത്രാധിപർ",
        slug: slugifyAuthor("സയ്യിദ് സൽമാൻ അദനി കരിപ്പൂർ"),
        bio: "NUQTHA മുഖ്യ പത്രാധിപർ, ചരിത്ര-സാഹിത്യ ഗവേഷകൻ",
        photoUrl: ""
    },
    {
        name: "സുലൈമാൻ ഫൈസി കിഴിശ്ശേരി",
        role: "AUTHOR · എഴുത്തുകാരൻ",
        slug: slugifyAuthor("സുലൈമാൻ ഫൈസി കിഴിശ്ശേരി"),
        bio: "ഇസ്ലാമിക ചരിത്ര പണ്ഡിതൻ, പ്രഭാഷകൻ, NUQTHA കോളമിസ്റ്റ്",
        photoUrl: ""
    }
];

function initAuthorManager() {
    const authorForm = document.getElementById("admin-author-form");
    const photoFileInput = document.getElementById("admin-author-photo-file");
    const photoUrlInput = document.getElementById("admin-author-photo");
    const photoPreview = document.getElementById("admin-author-photo-preview");
    const newAuthorBtn = document.getElementById("admin-author-new-btn");

    if (photoFileInput) {
        photoFileInput.addEventListener("change", (e) => {
            const file = e.target.files && e.target.files[0];
            if (!file) return;
            if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type) || file.size > 5 * 1024 * 1024) {
                showGlobalStatus("Choose an image smaller than 5 MB.", "error");
                photoFileInput.value = "";
                return;
            }
            authorPhotoFile = file;
            if (photoPreview) {
                const previewUrl = URL.createObjectURL(file);
                photoPreview.innerHTML = `<img src="${previewUrl}" class="w-full h-full object-cover rounded-2xl" />`;
                photoPreview.querySelector("img")?.addEventListener("load", () => URL.revokeObjectURL(previewUrl), { once: true });
                photoPreview.querySelector("img")?.addEventListener("error", () => URL.revokeObjectURL(previewUrl), { once: true });
            }
        });
    }

    if (photoUrlInput) {
        photoUrlInput.addEventListener("input", (e) => {
            const val = e.target.value.trim();
            if (val && photoPreview) {
                photoPreview.innerHTML = `<img src="${val}" class="w-full h-full object-cover rounded-2xl" onerror="this.onerror=null;this.parentElement.textContent='?'" />`;
            }
        });
    }

    if (newAuthorBtn) {
        newAuthorBtn.addEventListener("click", () => {
            resetAuthorForm();
        });
    }

    if (authorForm) {
        authorForm.addEventListener("submit", e => {
            const nameEl = document.getElementById("admin-author-name");
            const roleEl = document.getElementById("admin-author-role");
            const photoEl = document.getElementById("admin-author-photo");
            const bioEl = document.getElementById("admin-author-bio");
            const editSlugEl = document.getElementById("author-edit-slug");

            const name = nameEl ? nameEl.value.trim() : "";
            const role = (roleEl ? roleEl.value.trim() : "") || "CONTRIBUTOR";
            let photoUrl = photoEl ? photoEl.value.trim() : "";
            const bio = bioEl ? bioEl.value.trim() : "";
            const editSlug = editSlugEl ? editSlugEl.value.trim() : "";

            const slug = editSlug || slugifyAuthor(name);
            const submitBtn = document.getElementById("admin-author-submit-btn");
            const toast = document.getElementById("admin-author-save-toast");

            runAction(submitBtn, async () => {
                const photoUploadFailures = [];
                if (authorPhotoFile) {
                    try {
                        const photoBlob = await resizeImageToJpegBlob(authorPhotoFile, AUTHOR_IMAGE_MAX_DIM, AUTHOR_IMAGE_QUALITY);
                        const uploadedPhotoUrl = await uploadFile(photoBlob, `authors/${slug}/profile`, {
                            maxBytes: 5 * 1024 * 1024,
                            timeoutMs: ADMIN_IMAGE_UPLOAD_TIMEOUT_MS,
                            contentType: "image/jpeg",
                            cacheControl: STORAGE_CACHE_CONTROL,
                            allowedTypes: ["image/jpeg", "image/png", "image/webp", "image/gif"]
                        });
                        if (uploadedPhotoUrl && /^https?:\/\//i.test(uploadedPhotoUrl)) {
                            photoUrl = uploadedPhotoUrl;
                            if (photoEl) photoEl.value = photoUrl;
                        }
                    } catch (uploadError) {
                        console.warn("[NUQTHA ADMIN] Author photo upload failed:", uploadError);
                        photoUploadFailures.push({ label: "profile photo", error: uploadError });
                    }
                    authorPhotoFile = null;
                } else if (photoUrl && /^data:image\//i.test(photoUrl)) {
                    try {
                        const photoBlob = await resizeImageToJpegBlob(photoUrl, AUTHOR_IMAGE_MAX_DIM, AUTHOR_IMAGE_QUALITY);
                        const uploadedPhotoUrl = await uploadFile(photoBlob, `authors/${slug}/profile`, {
                            maxBytes: 5 * 1024 * 1024,
                            timeoutMs: ADMIN_IMAGE_UPLOAD_TIMEOUT_MS,
                            contentType: "image/jpeg",
                            cacheControl: STORAGE_CACHE_CONTROL
                        });
                        if (uploadedPhotoUrl && /^https?:\/\//i.test(uploadedPhotoUrl)) {
                            photoUrl = uploadedPhotoUrl;
                            if (photoEl) photoEl.value = photoUrl;
                        }
                    } catch (uploadError) {
                        console.warn("[NUQTHA ADMIN] Author data URI photo upload failed:", uploadError);
                        photoUrl = "";
                    }
                }
                const payload = { name, role, photoUrl, bio, slug, updatedAt: serverTimestamp() };
                await setDoc(doc(db, "authors", slug), payload);
                showOptionalImageUploadWarning(photoUploadFailures, "Author");
                if (toast) {
                    toast.classList.remove("hidden");
                    setTimeout(() => toast.classList.add("hidden"), 3000);
                }
                resetAuthorForm();
            }, {
                event: e,
                form: authorForm,
                loadingText: authorPhotoFile ? "Uploading..." : "Saving...",
                successMsg: "Author profile saved.",
                successButtonText: "Saved",
                validate() {
                    requireAdminField(nameEl, "Name");
                }
            });
        });
    }

    listenToFirestoreAuthors();
}

function resetAuthorForm() {
    const editSlug = document.getElementById("author-edit-slug");
    const nameInput = document.getElementById("admin-author-name");
    const roleInput = document.getElementById("admin-author-role");
    const photoInput = document.getElementById("admin-author-photo");
    const bioInput = document.getElementById("admin-author-bio");
    const photoPreview = document.getElementById("admin-author-photo-preview");
    const heading = document.getElementById("author-form-heading");
    const newBtn = document.getElementById("admin-author-new-btn");
    const photoFileInput = document.getElementById("admin-author-photo-file");

    if (editSlug) editSlug.value = "";
    if (nameInput) nameInput.value = "";
    if (roleInput) roleInput.value = "";
    if (photoInput) photoInput.value = "";
    if (photoFileInput) photoFileInput.value = "";
    if (bioInput) bioInput.value = "";
    if (photoPreview) photoPreview.textContent = "?";
    if (heading) heading.textContent = "എഴുത്തുകാരന്റെ പ്രൊഫൈൽ മാനേജർ (Author Profile Manager)";
    if (newBtn) newBtn.classList.add("hidden");
    authorPhotoFile = null;
}

function listenToFirestoreAuthors() {
    try {
        const authorsCol = collection(db, "authors");
        onSnapshot(authorsCol, (snapshot) => {
            const list = [];
            snapshot.forEach(docSnap => {
                list.push({ id: docSnap.id, ...docSnap.data() });
            });
            managedAuthorsList = list;
            renderAdminAuthorsTab();
        }, (err) => {
            console.warn("[admin.js] Authors listener warning:", err);
        });
    } catch (e) {
        console.warn("[admin.js] Authors listener init failed:", e);
    }
}

function renderAdminAuthorsTab() {
    const grid = document.getElementById("admin-authors-grid");
    const badge = document.getElementById("admin-authors-count");
    const tabBadge = document.getElementById("tab-authors-badge");

    if (!grid) return;

    // Combine primary authors + managed authors + unique authors found in published articles
    const articleAuthorsMap = {};
    currentArticlesList.forEach(art => {
        const aName = (art.author || "").trim();
        if (aName) {
            const s = slugifyAuthor(aName);
            if (!articleAuthorsMap[s]) articleAuthorsMap[s] = { name: aName, count: 0 };
            articleAuthorsMap[s].count++;
        }
    });

    const safeManaged = Array.isArray(managedAuthorsList) ? managedAuthorsList : [];
    const safePrimary = Array.isArray(PRIMARY_AUTHORS) ? PRIMARY_AUTHORS : [];

    // Ensure PRIMARY_AUTHORS are always included
    const allKeys = new Set([
        ...safePrimary.map(a => a.slug),
        ...safeManaged.map(a => a.id || a.slug),
        ...Object.keys(articleAuthorsMap)
    ]);
    const count = allKeys.size;
    if (badge) badge.textContent = count;
    if (tabBadge) tabBadge.textContent = count;

    if (count === 0) {
        grid.innerHTML = `
        <div class="col-span-full py-8 text-center text-xs text-[#8c7a6b]">
            എഴുത്തുകാരെ ചേർത്തിട്ടില്ല. മുകളിലെ ഫോമിലൂടെ ചേർക്കാം.
        </div>
        `;
        return;
    }

    grid.innerHTML = Array.from(allKeys).map(key => {
        const managed = managedAuthorsList.find(a => (a.id || a.slug) === key) ||
                        PRIMARY_AUTHORS.find(a => a.slug === key);
        const artInfo = articleAuthorsMap[key];
        const name = (managed && managed.name) || (artInfo && artInfo.name) || key;
        const role = (managed && managed.role) || "Contributor";
        const photo = (managed && managed.photoUrl) || "";
        const bio = (managed && managed.bio) || "NUQTHA രചയിതാവ്";
        const articleCount = (artInfo && artInfo.count) || 0;
        const initial = name.trim().charAt(0).toUpperCase() || "A";
        const isPrimary = PRIMARY_AUTHORS.some(p => p.slug === key);

        return `
        <div class="p-4 rounded-2xl border ${isPrimary ? 'border-[#b4532c]/50 bg-[#fffbf7]' : 'border-[#ebdccb] bg-[#fbf7ee]/40'} space-y-3 flex flex-col justify-between shadow-xs hover:border-[#b4532c] transition">
            <div class="flex items-start gap-3">
                <div class="w-12 h-12 rounded-2xl bg-gradient-to-tr from-[#b4532c] to-[#d97706] text-white flex items-center justify-center font-bold text-base flex-shrink-0 overflow-hidden border border-white shadow-xs">
                    ${photo ? `<img src="${photo}" alt="${name}" class="w-full h-full object-cover" />` : initial}
                </div>
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <h4 class="text-xs sm:text-sm font-bold text-[#1e1b18] truncate font-['Anek_Malayalam']">
                            ${name}
                        </h4>
                        ${isPrimary ? `<span class="text-[9px] font-black uppercase text-[#b4532c] bg-[#b4532c]/10 px-1.5 py-0.2 rounded font-english">PRIMARY</span>` : ''}
                    </div>
                    <p class="text-[10px] text-[#b4532c] font-black uppercase font-english">
                        ${role}
                    </p>
                    <p class="text-[11px] text-[#7a6758] line-clamp-2 mt-1">
                        ${bio}
                    </p>
                </div>
            </div>

            <div class="pt-2 border-t border-[#ebdccb]/60 flex items-center justify-between text-[11px] font-english">
                <span class="font-bold text-[#1e1b18]">
                    📚 ${articleCount} Articles
                </span>
                <div class="flex items-center gap-1.5">
                    <button type="button" onclick="editAuthorProfile('${key}')" class="px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 font-bold transition text-[10px] cursor-pointer">
                        ✏️ Edit
                    </button>
                    <a href="author.html?id=${encodeURIComponent(key)}&name=${encodeURIComponent(name)}" target="_blank" class="px-2.5 py-1 rounded-lg bg-[#b4532c]/10 hover:bg-[#b4532c]/20 text-[#b4532c] font-bold transition text-[10px]">
                        👁️ View
                    </a>
                </div>
            </div>
        </div>
        `;
    }).join('');
}

window.editAuthorProfile = function(key) {
    const managed = managedAuthorsList.find(a => (a.id || a.slug) === key) ||
                    PRIMARY_AUTHORS.find(a => a.slug === key);
    let name = (managed && managed.name) || key;
    if (!managed || !managed.name) {
        currentArticlesList.forEach(art => {
            if (slugifyAuthor(art.author) === key) name = art.author;
        });
    }

    const editSlug = document.getElementById("author-edit-slug");
    const nameInput = document.getElementById("admin-author-name");
    const roleInput = document.getElementById("admin-author-role");
    const photoInput = document.getElementById("admin-author-photo");
    const bioInput = document.getElementById("admin-author-bio");
    const photoPreview = document.getElementById("admin-author-photo-preview");
    const heading = document.getElementById("author-form-heading");
    const newBtn = document.getElementById("admin-author-new-btn");

    if (editSlug) editSlug.value = key;
    if (nameInput) nameInput.value = name;
    if (roleInput) roleInput.value = (managed && managed.role) || "";
    if (photoInput) photoInput.value = (managed && managed.photoUrl) || "";
    if (bioInput) bioInput.value = (managed && managed.bio) || "";
    if (heading) heading.textContent = `എഡിറ്റ് ചെയ്യുന്നു: ${name}`;
    if (newBtn) newBtn.classList.remove("hidden");

    if (photoPreview) {
        if (managed && managed.photoUrl) {
            photoPreview.innerHTML = `<img src="${managed.photoUrl}" class="w-full h-full object-cover rounded-2xl" />`;
        } else {
            photoPreview.textContent = name.trim().charAt(0).toUpperCase() || "?";
        }
    }

    const authorForm = document.getElementById("admin-author-form");
    if (authorForm) {
        authorForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
};

window.resetAuthorForm = resetAuthorForm;

window.renderAdminAuthorsTab = renderAdminAuthorsTab;


window.setBmSeriesTag = function(tag) {
    const el = document.getElementById("bm-art-category");
    if (el) el.value = tag;
};

/* ═══════════════════════════════════════════════════════════
   ADMIN COMMENTS MODAL & VISIBILITY CONTROLLER
   ═══════════════════════════════════════════════════════════ */
window.viewArticleComments = async function(articleId, articleTitle) {
    const modal = document.getElementById("admin-comments-modal");
    const titleEl = document.getElementById("modal-article-title");
    const countEl = document.getElementById("modal-comments-count");
    const bodyEl = document.getElementById("modal-comments-body");
    if (!modal || !bodyEl) return;

    modal.classList.remove("hidden");
    if (titleEl) titleEl.textContent = articleTitle || "Article";
    if (countEl) countEl.textContent = "...";
    bodyEl.innerHTML = `<p class="text-xs text-slate-400 text-center py-8">അഭിപ്രായങ്ങൾ ലോഡ് ചെയ്യുന്നു...</p>`;

    try {
        const commentsCol = collection(db, "articles", articleId, "comments");
        const q = query(commentsCol, orderBy("createdAt", "desc"));
        const snap = await getDocs(q);
        const comments = [];
        snap.forEach(d => comments.push({ id: d.id, ...d.data() }));

        if (countEl) countEl.textContent = comments.length;

        if (comments.length === 0) {
            bodyEl.innerHTML = `
                <div class="text-center py-10 text-xs text-[#8c7a6b] space-y-1">
                    <p class="font-bold text-sm">അഭിപ്രായങ്ങളൊന്നും ഇല്ല</p>
                    <p>ഈ ലേഖനത്തിൽ ഇതുവരെ അഭിപ്രായങ്ങൾ രേഖപ്പെടുത്തിയിട്ടില്ല.</p>
                </div>
            `;
            return;
        }

        bodyEl.innerHTML = comments.map(c => {
            const cleanName = (c.name || "വായനക്കാരൻ").replace(/<[^>]*>?/gm, '');
            const cleanEmail = (c.email || "ലോഗിൻ ചെയ്യാത്ത ഇമെയിൽ").replace(/<[^>]*>?/gm, '');
            const cleanComment = (c.comment || "").replace(/<[^>]*>?/gm, '');
            const initial = cleanName.charAt(0).toUpperCase() || "W";
            let dateStr = "ഇപ്പോൾ";
            if (c.createdAt) {
                try {
                    const ms = typeof c.createdAt === "number" ? c.createdAt : (c.createdAt.toMillis ? c.createdAt.toMillis() : Date.parse(c.createdAt));
                    if (ms) dateStr = new Date(ms).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
                } catch {}
            }

            return `
                <div class="p-3.5 rounded-2xl bg-[#fbf7ee]/60 border border-[#ebdccb] space-y-2">
                    <div class="flex items-start justify-between gap-2">
                        <div class="flex items-center gap-2.5 min-w-0">
                            ${c.avatar ? `
                                <img src="${c.avatar}" class="w-8 h-8 rounded-full object-cover border border-[#ebdccb] flex-shrink-0" alt="Avatar">
                            ` : `
                                <div class="w-8 h-8 rounded-full bg-[#b4532c] text-white flex items-center justify-center font-bold text-xs flex-shrink-0">
                                    ${initial}
                                </div>
                            `}
                            <div class="min-w-0">
                                <h5 class="text-xs font-bold text-[#1e1b18] truncate">${cleanName}</h5>
                                <div class="flex items-center gap-1.5 flex-wrap">
                                    <span class="text-[10px] text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded font-mono font-semibold truncate max-w-xs">
                                        📧 ${cleanEmail}
                                    </span>
                                    <span class="text-[10px] text-slate-400 font-english">${dateStr}</span>
                                </div>
                            </div>
                        </div>
                        <button type="button" onclick="window.deleteAdminComment('${articleId}', '${c.id}')" title="അഭിപ്രായം ഡിലീറ്റ് ചെയ്യുക" class="text-rose-600 hover:text-rose-700 bg-rose-50 hover:bg-rose-100 text-xs px-2.5 py-1 rounded-lg border border-rose-200 transition font-bold font-english cursor-pointer flex-shrink-0">
                            Delete
                        </button>
                    </div>
                    <p class="text-xs text-[#4a3c33] pl-10 leading-relaxed font-sans">${cleanComment}</p>
                </div>
            `;
        }).join('');
    } catch (err) {
        console.error("Load comments error:", err);
        bodyEl.innerHTML = `<p class="text-xs text-rose-600 text-center py-6">അഭിപ്രായങ്ങൾ ലോഡ് ചെയ്യുന്നതിൽ തടസ്സം നേരിട്ടു.</p>`;
    }
};

window.closeCommentsModal = function() {
    const modal = document.getElementById("admin-comments-modal");
    if (modal) modal.classList.add("hidden");
};

window.deleteAdminComment = async function(articleId, commentId) {
    if (!confirm("ഈ അഭിപ്രായം ശാശ്വതമായി ഒഴിവാക്കണോ?")) return;
    try {
        await deleteDoc(doc(db, "articles", articleId, "comments", commentId));
        showGlobalStatus("അഭിപ്രായം ഒഴിവാക്കി.", "error");
        window.viewArticleComments(articleId, document.getElementById("modal-article-title")?.textContent || "");
    } catch (err) {
        console.error("Delete comment error:", err);
        showGlobalStatus("ഡിലീറ്റ് ചെയ്യുന്നതിൽ പരാജയപ്പെട്ടു: " + err.message, "error");
    }
};

/* ═══════════ GLOBAL DELEGATED ACTION DISPATCHER (STABLE EVENT CONTAINER) ═══════════ */
document.addEventListener("click", async (e) => {
    const actionEl = e.target.closest("[data-action]");
    if (!actionEl) return;

    const action = actionEl.dataset.action;
    switch (action) {
        case "toggle-collapsible": {
            e.preventDefault();
            const targetId = actionEl.dataset.target;
            const targetEl = document.getElementById(targetId);
            if (!targetEl) return;
            const isExpanded = actionEl.getAttribute("aria-expanded") === "true";
            actionEl.setAttribute("aria-expanded", String(!isExpanded));
            targetEl.classList.toggle("hidden", isExpanded);
            const icon = actionEl.querySelector(".collapsible-icon");
            if (icon) icon.innerHTML = isExpanded ? "&darr;" : "&uarr;";

            // If opening attach collapsible, lazy-render first 20 articles
            if (!isExpanded && targetId === "bm-attach-collapsible-body") {
                compactArticlesDisplayLimit = 20;
                renderBookManagerCompactArticles(currentArticlesList, activeBookName);
            }
            break;
        }
        case "load-more-articles": {
            e.preventDefault();
            compactArticlesDisplayLimit += 20;
            renderBookManagerCompactArticles(currentArticlesList, activeBookName);
            break;
        }
        case "attach-selected-articles": {
            e.preventDefault();
            const btn = document.getElementById("bm-attach-selected-btn");
            if (btn && btn.click) btn.dispatchEvent(new CustomEvent("execute-attach"));
            break;
        }
        case "add-chapter-to-book": {
            e.preventDefault();
            const bookId = actionEl.dataset.id;
            if (bookId && typeof window.addChapterToBookById === "function") {
                window.addChapterToBookById(bookId);
            } else if (typeof window.handleAddChapterToBook === "function") {
                window.handleAddChapterToBook(e);
            }
            break;
        }
        case "upload-book-cover": {
            const fileInput = document.getElementById("book-cover-input");
            if (fileInput && e.target !== fileInput && !e.target.closest("[data-action='remove-book-cover']")) {
                fileInput.click();
            }
            break;
        }
        case "remove-book-cover": {
            e.stopPropagation();
            if (typeof window.handleRemoveBookCover === "function") {
                window.handleRemoveBookCover(e);
            }
            break;
        }
        case "replace-presentation": {
            e.stopPropagation();
            const pInput = document.getElementById("bm-presentation-file-input");
            if (pInput) pInput.click();
            break;
        }
        case "remove-presentation": {
            e.stopPropagation();
            const removeBtn = document.getElementById("bm-remove-presentation-btn");
            if (removeBtn && removeBtn.click) removeBtn.dispatchEvent(new CustomEvent("execute-remove"));
            break;
        }
        case "edit-article": {
            const id = actionEl.dataset.id;
            if (id && typeof window.startEditArticle === "function") {
                await runAction(actionEl, () => window.startEditArticle(id), {
                    event: e,
                    loadingText: "Opening...",
                    successMsg: "Article opened for editing."
                });
            }
            break;
        }
        case "manage-book": {
            const id = actionEl.dataset.id;
            if (id && typeof window.manageBookById === "function") {
                await runAction(actionEl, () => window.manageBookById(id), {
                    event: e,
                    loadingText: "Opening...",
                    successMsg: "Book opened."
                });
            }
            break;
        }
        case "edit-book-meta": {
            const id = actionEl.dataset.id;
            if (id && typeof window.editBookMetadataById === "function") {
                await runAction(actionEl, () => window.editBookMetadataById(id), {
                    event: e,
                    loadingText: "Opening...",
                    successMsg: "Book opened for editing."
                });
            }
            break;
        }
        case "delete-book": {
            e.preventDefault();
            const id = actionEl.dataset.id;
            const title = actionEl.dataset.title;
            if (id && typeof window.deleteBookById === "function") {
                await window.deleteBookById(id, title);
            }
            break;
        }
        case "delete-article": {
            e.preventDefault();
            const id = actionEl.dataset.id;
            if (id && typeof window.deleteArticle === "function") {
                await window.deleteArticle(id);
            }
            break;
        }
    }
});

/* ═══════════════════════════════════════════════════════════
   7. MORE DROPDOWN MENU MANAGER SUITE
   ═══════════════════════════════════════════════════════════ */

export const DEFAULT_MORE_MENU_ITEMS = [
    { id: "menu-authors", label: "AUTHORS (എഴുത്തുകാർ)", url: "author.html?id=സയ്യിദ്-സൽമാൻ-അദനി-കരിപ്പൂർ", icon: "✍️", order: 1, targetBlank: false, isActive: true },
    { id: "menu-contact", label: "ABOUT & CONTACT", url: "contact.html", icon: "📬", order: 2, targetBlank: false, isActive: true },
    { id: "menu-admin", label: "ADMIN PORTAL", url: "admin.html", icon: "⚙️", order: 3, targetBlank: false, isActive: true }
];

let adminMenuItemsList = [];
let renderAdminMenuListGlobal = null;

function escapeMenuHtml(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function initMoreMenuManager() {
    const listContainer = document.getElementById("admin-menu-items-list");
    const editIdInput = document.getElementById("menu-item-edit-id");
    const labelInput = document.getElementById("menu-item-label");
    const urlInput = document.getElementById("menu-item-url");
    const iconInput = document.getElementById("menu-item-icon");
    const targetBlankInput = document.getElementById("menu-item-target-blank");
    const saveBtn = document.getElementById("btn-save-menu-item");
    const saveLabel = document.getElementById("btn-save-menu-label");
    const cancelBtn = document.getElementById("btn-cancel-menu-edit");
    const restoreBtn = document.getElementById("btn-restore-default-menu");
    const formHeading = document.getElementById("menu-form-heading");
    const editIndicator = document.getElementById("menu-edit-indicator");
    const badge = document.getElementById("tab-menu-badge");

    if (!listContainer || !saveBtn) return;

    // Quick emoji pills click handlers
    document.querySelectorAll(".quick-emoji-btn").forEach(btn => {
        btn.addEventListener("click", () => {
            const emoji = btn.dataset.emoji;
            if (emoji && iconInput) {
                iconInput.value = emoji;
                iconInput.focus();
            }
        });
    });

    function resetForm() {
        if (editIdInput) editIdInput.value = "";
        if (labelInput) labelInput.value = "";
        if (urlInput) urlInput.value = "";
        if (iconInput) iconInput.value = "🔗";
        if (targetBlankInput) targetBlankInput.checked = false;
        if (saveLabel) saveLabel.textContent = "Save Menu Link";
        if (cancelBtn) cancelBtn.classList.add("hidden");
        if (editIndicator) editIndicator.classList.add("hidden");
        if (formHeading) formHeading.innerHTML = `<span>➕</span><span>പുതിയ ലിങ്ക് ചേർക്കുക (Add Menu Link)</span>`;
    }

    if (cancelBtn) {
        cancelBtn.addEventListener("click", (e) => {
            e.preventDefault();
            resetForm();
        });
    }

    function renderMenuList() {
        if (!listContainer) return;
        if (badge) badge.textContent = String(adminMenuItemsList.length);

        if (!adminMenuItemsList || adminMenuItemsList.length === 0) {
            listContainer.innerHTML = `
                <div class="text-center py-8 text-xs text-[#8c7a6b] bg-[#fbf7ee] rounded-2xl border border-dashed border-[#ebdccb]">
                    ലിങ്കുകൾ ഒന്നും ചേർത്തിട്ടില്ല. "Restore Defaults" അമർത്തുകയോ പുതിയ ലിങ്ക് ചേർക്കുകയോ ചെയ്യാം.
                </div>
            `;
            return;
        }

        const sorted = [...adminMenuItemsList].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));

        listContainer.innerHTML = sorted.map((item, index) => {
            const isFirst = index === 0;
            const isLast = index === sorted.length - 1;
            const icon = item.icon || "🔗";
            const targetBadge = item.targetBlank ? `<span class="text-[10px] bg-sky-100 text-sky-800 font-english font-bold px-1.5 py-0.5 rounded">New Tab</span>` : "";

            return `
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-2xl border border-[#ebdccb] bg-[#fbf7ee]/40 hover:bg-white transition" data-menu-id="${item.id}">
                    <div class="flex items-center gap-3 min-w-0">
                        <span class="w-7 h-7 rounded-lg bg-white border border-[#ebdccb] text-xs font-bold text-[#8c7a6b] flex items-center justify-center font-english shrink-0">${index + 1}</span>
                        <span class="text-xl shrink-0">${icon}</span>
                        <div class="min-w-0">
                            <div class="flex items-center gap-2">
                                <span class="text-xs font-extrabold text-[#1e1b18] truncate">${escapeMenuHtml(item.label || "")}</span>
                                ${targetBadge}
                            </div>
                            <span class="text-[11px] text-[#8c7a6b] truncate block font-english">${escapeMenuHtml(item.url || "")}</span>
                        </div>
                    </div>

                    <div class="flex items-center gap-1.5 self-end sm:self-center shrink-0">
                        <button type="button" class="btn-menu-move-up w-8 h-8 rounded-xl bg-white hover:bg-slate-100 border border-[#ebdccb] text-xs text-slate-700 font-bold transition flex items-center justify-center cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed" data-id="${item.id}" ${isFirst ? "disabled" : ""} title="Move Up">↑</button>
                        <button type="button" class="btn-menu-move-down w-8 h-8 rounded-xl bg-white hover:bg-slate-100 border border-[#ebdccb] text-xs text-slate-700 font-bold transition flex items-center justify-center cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed" data-id="${item.id}" ${isLast ? "disabled" : ""} title="Move Down">↓</button>
                        <button type="button" class="btn-menu-edit px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold transition flex items-center gap-1 cursor-pointer font-english" data-id="${item.id}" title="Edit">
                            <span>✏️</span>
                            <span>Edit</span>
                        </button>
                        <button type="button" class="btn-menu-delete px-2.5 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-bold transition flex items-center gap-1 cursor-pointer font-english" data-id="${item.id}" title="Delete">
                            <span>🗑️</span>
                        </button>
                    </div>
                </div>
            `;
        }).join("");

        listContainer.querySelectorAll(".btn-menu-move-up").forEach(btn => {
            btn.addEventListener("click", () => moveMenuItem(btn.dataset.id, -1));
        });
        listContainer.querySelectorAll(".btn-menu-move-down").forEach(btn => {
            btn.addEventListener("click", () => moveMenuItem(btn.dataset.id, 1));
        });
        listContainer.querySelectorAll(".btn-menu-edit").forEach(btn => {
            btn.addEventListener("click", () => editMenuItem(btn.dataset.id));
        });
        listContainer.querySelectorAll(".btn-menu-delete").forEach(btn => {
            btn.addEventListener("click", () => deleteMenuItem(btn.dataset.id));
        });
    }

    renderAdminMenuListGlobal = renderMenuList;

    async function persistMenuItems(itemsToSave) {
        try {
            const menuDocRef = doc(db, "settings", "more_menu");
            await setDoc(menuDocRef, {
                items: itemsToSave,
                updatedAt: serverTimestamp()
            });
            purgePublicCaches();
            return true;
        } catch (err) {
            console.error("[MoreMenu] Failed to save menu to Firestore:", err);
            showGlobalStatus("More മെനു സേവ് ചെയ്യുന്നതിൽ തടസ്സം നേരിട്ടു: " + (err?.message || err), "error");
            return false;
        }
    }

    function moveMenuItem(id, direction) {
        const sorted = [...adminMenuItemsList].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
        const idx = sorted.findIndex(i => i.id === id);
        if (idx === -1) return;
        const targetIdx = idx + direction;
        if (targetIdx < 0 || targetIdx >= sorted.length) return;

        const temp = sorted[idx];
        sorted[idx] = sorted[targetIdx];
        sorted[targetIdx] = temp;

        sorted.forEach((item, i) => {
            item.order = i + 1;
        });

        adminMenuItemsList = sorted;
        renderMenuList();
        persistMenuItems(adminMenuItemsList);
    }

    function editMenuItem(id) {
        const item = adminMenuItemsList.find(i => i.id === id);
        if (!item) return;

        if (editIdInput) editIdInput.value = item.id;
        if (labelInput) labelInput.value = item.label || "";
        if (urlInput) urlInput.value = item.url || "";
        if (iconInput) iconInput.value = item.icon || "🔗";
        if (targetBlankInput) targetBlankInput.checked = Boolean(item.targetBlank);
        if (saveLabel) saveLabel.textContent = "Update Menu Link";
        if (cancelBtn) cancelBtn.classList.remove("hidden");
        if (editIndicator) editIndicator.classList.remove("hidden");
        if (formHeading) formHeading.innerHTML = `<span>✏️</span><span>ലിങ്ക് എഡിറ്റ് ചെയ്യുക (Edit Menu Link)</span>`;

        labelInput?.focus();
    }

    async function deleteMenuItem(id) {
        const item = adminMenuItemsList.find(i => i.id === id);
        if (!item) return;

        if (!confirm(`"${item.label}" എന്ന ലിങ്ക് More മെനുവിൽ നിന്നും നീക്കം ചെയ്യണോ?`)) return;

        adminMenuItemsList = adminMenuItemsList.filter(i => i.id !== id);
        adminMenuItemsList.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)).forEach((item, i) => {
            item.order = i + 1;
        });

        renderMenuList();
        const success = await persistMenuItems(adminMenuItemsList);
        if (success) {
            showGlobalStatus("ലിങ്ക് വിജയകരമായി നീക്കം ചെയ്തു.", "success");
        }
    }

    saveBtn.addEventListener("click", async (e) => {
        e.preventDefault();
        const label = (labelInput?.value || "").trim();
        const url = (urlInput?.value || "").trim();
        const icon = (iconInput?.value || "").trim() || "🔗";
        const targetBlank = Boolean(targetBlankInput?.checked);
        const editId = (editIdInput?.value || "").trim();

        if (!label) {
            showGlobalStatus("ദയവായി ലിങ്കിന്റെ പേര് നൽകുക.", "error");
            labelInput?.focus();
            return;
        }

        if (!url) {
            showGlobalStatus("ദയവായി ലിങ്കിന്റെ URL നൽകുക.", "error");
            urlInput?.focus();
            return;
        }

        saveBtn.disabled = true;
        saveBtn.classList.add("opacity-60");

        try {
            if (editId) {
                const existing = adminMenuItemsList.find(i => i.id === editId);
                if (existing) {
                    existing.label = label;
                    existing.url = url;
                    existing.icon = icon;
                    existing.targetBlank = targetBlank;
                }
            } else {
                const newId = "menu-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
                const maxOrder = adminMenuItemsList.reduce((max, i) => Math.max(max, Number(i.order) || 0), 0);
                adminMenuItemsList.push({
                    id: newId,
                    label,
                    url,
                    icon,
                    order: maxOrder + 1,
                    targetBlank,
                    isActive: true
                });
            }

            renderMenuList();
            const success = await persistMenuItems(adminMenuItemsList);
            if (success) {
                showGlobalStatus(editId ? "ലിങ്ക് വിജയകരമായി അപ്‌ഡേറ്റ് ചെയ്തു." : "പുതിയ ലിങ്ക് ചേർത്തു. ✨", "success");
                resetForm();
            }
        } finally {
            saveBtn.disabled = false;
            saveBtn.classList.remove("opacity-60");
        }
    });

    if (restoreBtn) {
        restoreBtn.addEventListener("click", async (e) => {
            e.preventDefault();
            if (!confirm("More മെനുവിലെ എല്ലാ ലിങ്കുകളും ഡിഫോൾട്ട് രൂപത്തിലേക്ക് പുനഃസ്ഥാപിക്കണോ?")) return;

            restoreBtn.disabled = true;
            try {
                adminMenuItemsList = JSON.parse(JSON.stringify(DEFAULT_MORE_MENU_ITEMS));
                renderMenuList();
                const success = await persistMenuItems(adminMenuItemsList);
                if (success) {
                    showGlobalStatus("More മെനു വിജയകരമായി പുനഃസ്ഥാപിച്ചു. 🔄", "success");
                    resetForm();
                }
            } finally {
                restoreBtn.disabled = false;
            }
        });
    }

    // Load initial menu configuration from Firestore
    try {
        const menuDocRef = doc(db, "settings", "more_menu");
        onSnapshot(menuDocRef, (snap) => {
            if (snap.exists()) {
                const data = snap.data();
                if (Array.isArray(data.items) && data.items.length > 0) {
                    adminMenuItemsList = data.items;
                } else {
                    adminMenuItemsList = JSON.parse(JSON.stringify(DEFAULT_MORE_MENU_ITEMS));
                }
            } else {
                adminMenuItemsList = JSON.parse(JSON.stringify(DEFAULT_MORE_MENU_ITEMS));
            }
            renderMenuList();
        }, (err) => {
            console.warn("[MoreMenu] Firestore snapshot fallback:", err);
            if (adminMenuItemsList.length === 0) {
                adminMenuItemsList = JSON.parse(JSON.stringify(DEFAULT_MORE_MENU_ITEMS));
                renderMenuList();
            }
        });
    } catch (err) {
        console.warn("[MoreMenu] Initialization error:", err);
        adminMenuItemsList = JSON.parse(JSON.stringify(DEFAULT_MORE_MENU_ITEMS));
        renderMenuList();
    }
}

/* ═══════════════════════════════════════════════════════════
   8. USER ACTIVITY & ADVANCED READING ANALYTICS (TAB 7)
   ═══════════════════════════════════════════════════════════ */
let rawReadingLogs = [];
let rawRegisteredUsers = [];
let activeAnalyticsFilter = "all";

export function initUserAnalyticsDashboard() {
    const readingTbody = document.getElementById("analytics-reading-history-tbody");
    const usersTbody = document.getElementById("analytics-users-tbody");
    const filterSelect = document.getElementById("filter-engagement-status");
    const refreshBtn = document.getElementById("refresh-analytics-btn");

    if (filterSelect) {
        filterSelect.addEventListener("change", () => {
            activeAnalyticsFilter = filterSelect.value;
            renderReadingActivityTable();
        });
    }

    if (refreshBtn) {
        refreshBtn.addEventListener("click", () => {
            refreshBtn.classList.add("opacity-50", "pointer-events-none");
            renderReadingActivityTable();
            renderRegisteredUsersTable();
            void refreshAdminAnalyticsData();
            setTimeout(() => refreshBtn.classList.remove("opacity-50", "pointer-events-none"), 350);
        });
    }

    // 1. Realtime Listener on `reading_history`
    try {
        const historyCol = collection(db, "reading_history");
        onSnapshot(historyCol, (snapshot) => {
            const logs = [];
            snapshot.forEach(docSnap => {
                logs.push({ id: docSnap.id, ...docSnap.data() });
            });

            // Sort newest first
            logs.sort((a, b) => {
                const timeA = parseTimestampMillis(a.updatedAt) || parseTimestampMillis(a.createdAt) || 0;
                const timeB = parseTimestampMillis(b.updatedAt) || parseTimestampMillis(b.createdAt) || 0;
                return timeB - timeA;
            });

            rawReadingLogs = logs;
            updateReadingAnalyticsCounters(logs);
            renderReadingActivityTable();
        }, (err) => {
            console.warn("[Admin Analytics] reading_history listener notice:", err);
            if (readingTbody && rawReadingLogs.length === 0) {
                readingTbody.innerHTML = `<tr><td colspan="4" class="py-6 text-center text-xs text-[#8c7a6b]">വായനകളുടെ രേഖകൾ ഇതുവരെ ലഭ്യമായിട്ടില്ല.</td></tr>`;
            }
        });
    } catch (err) {
        console.warn("[Admin Analytics] Failed to listen to reading_history:", err);
    }

    // 2. Realtime Listener on `users`
    try {
        const usersCol = collection(db, "users");
        onSnapshot(usersCol, (snapshot) => {
            const users = [];
            snapshot.forEach(docSnap => {
                users.push({ id: docSnap.id, ...docSnap.data() });
            });

            // Sort by latest active / login first
            users.sort((a, b) => {
                const timeA = parseTimestampMillis(a.lastLogin) || parseTimestampMillis(a.lastActive) || 0;
                const timeB = parseTimestampMillis(b.lastLogin) || parseTimestampMillis(b.lastActive) || 0;
                return timeB - timeA;
            });

            rawRegisteredUsers = users;
            const usersCountEl = document.getElementById("stat-google-users");
            const usersBadgeEl = document.getElementById("registered-users-count");
            if (usersCountEl) usersCountEl.textContent = users.length;
            if (usersBadgeEl) usersBadgeEl.textContent = `${users.length} Users`;
            renderRegisteredUsersTable();
        }, (err) => {
            console.warn("[Admin Analytics] users listener notice:", err);
            if (usersTbody && rawRegisteredUsers.length === 0) {
                usersTbody.innerHTML = `<tr><td colspan="4" class="py-6 text-center text-xs text-[#8c7a6b]">ഉപയോക്താക്കളുടെ വിവരങ്ങൾ ലഭ്യമല്ല.</td></tr>`;
            }
        });
    } catch (err) {
        console.warn("[Admin Analytics] Failed to listen to users:", err);
    }
}

export function updateReadingAnalyticsCounters(logs) {
    const totalViewsEl = document.getElementById("stat-total-views");
    const engagedReadersEl = document.getElementById("stat-engaged-readers");
    const fullReadsEl = document.getElementById("stat-full-reads");
    const activityBadgeEl = document.getElementById("reading-activity-count");
    const tabAnalyticsBadgeEl = document.getElementById("tab-analytics-badge");

    const totalViews = logs.length;
    const engagedCount = logs.filter(r => r.event === "engaged_read" || r.event === "full_read" || r.durationSeconds >= 5).length;
    const fullReadsCount = logs.filter(r => r.event === "full_read" || (r.scrollPercent && r.scrollPercent >= 80)).length;

    if (totalViewsEl) totalViewsEl.textContent = totalViews;
    if (engagedReadersEl) engagedReadersEl.textContent = engagedCount;
    if (fullReadsEl) fullReadsEl.textContent = fullReadsCount;
    if (activityBadgeEl) activityBadgeEl.textContent = `${totalViews} Logs`;
    if (tabAnalyticsBadgeEl) tabAnalyticsBadgeEl.textContent = totalViews;
}

export function renderReadingActivityTable() {
    const tbody = document.getElementById("analytics-reading-history-tbody");
    if (!tbody) return;

    let filtered = rawReadingLogs;
    if (activeAnalyticsFilter === "full_read") {
        filtered = rawReadingLogs.filter(r => r.event === "full_read" || (r.scrollPercent && r.scrollPercent >= 80));
    } else if (activeAnalyticsFilter === "engaged_read") {
        filtered = rawReadingLogs.filter(r => r.event === "engaged_read" || r.durationSeconds >= 5);
    } else if (activeAnalyticsFilter === "page_view") {
        filtered = rawReadingLogs.filter(r => r.event === "page_view" && !r.hasEngaged && !r.hasFullRead);
    } else if (activeAnalyticsFilter === "google_only") {
        filtered = rawReadingLogs.filter(r => r.userType === "google" || (!r.isGuest && r.uid));
    } else if (activeAnalyticsFilter === "guest_only") {
        filtered = rawReadingLogs.filter(r => r.isGuest || r.userType === "guest");
    }

    if (filtered.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="4" class="py-10 text-center text-[#8c7a6b] font-medium">
                    <span class="text-2xl block mb-1">🔍</span>
                    തിരഞ്ഞെടുത്ത ഫിൽട്ടറിൽ വിവരങ്ങൾ ലഭ്യമല്ല (No activity found).
                </td>
            </tr>
        `;
        return;
    }

    // Display latest 100 entries for smooth UI performance
    const displayed = filtered.slice(0, 100);

    tbody.innerHTML = displayed.map(log => {
        const isGoogle = log.userType === "google" || (!log.isGuest && log.uid);
        const name = log.displayName || (isGoogle ? "Google User" : "Guest Visitor");
        const email = log.email || "";
        const photo = log.photoURL || "";
        const guestId = log.guestId || "";

        // User Identity Cell
        let userCell = "";
        if (isGoogle) {
            const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=3b82f6&color=fff&size=64`;
            userCell = `
                <div class="flex items-center gap-2.5 py-1">
                    <img src="${photo || fallbackAvatar}" alt="${name}" class="w-8 h-8 rounded-full object-cover border border-[#ebdccb] shadow-2xs" onerror="this.onerror=null;this.src='${fallbackAvatar}'">
                    <div class="min-w-0">
                        <div class="font-bold text-[#1e1b18] truncate max-w-[150px] sm:max-w-[180px]">${name}</div>
                        <div class="flex items-center gap-1.5 mt-0.5">
                            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-blue-100 text-blue-800 font-english uppercase tracking-wider">Google</span>
                            ${email ? `<span class="text-[10px] text-[#8c7a6b] truncate max-w-[120px]" title="${email}">${email}</span>` : ''}
                        </div>
                    </div>
                </div>
            `;
        } else {
            const shortId = guestId ? (guestId.startsWith("guest_") ? guestId.replace("guest_", "").slice(0, 8) : guestId.slice(0, 8)) : "anon";
            userCell = `
                <div class="flex items-center gap-2.5 py-1">
                    <div class="w-8 h-8 rounded-full bg-amber-100 text-amber-800 flex items-center justify-center font-bold text-xs font-english shadow-2xs">
                        G
                    </div>
                    <div class="min-w-0">
                        <div class="font-bold text-[#4a3c33] font-english">Guest Visitor</div>
                        <div class="flex items-center gap-1.5 mt-0.5">
                            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-stone-100 text-stone-700 font-english font-mono">id: ${shortId}</span>
                        </div>
                    </div>
                </div>
            `;
        }

        // Engagement Status Badge Cell
        let statusBadge = "";
        if (log.event === "full_read" || (log.scrollPercent && log.scrollPercent >= 80)) {
            statusBadge = `
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-300 font-english shadow-2xs">
                    <svg class="w-3.5 h-3.5 text-emerald-600 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd"></path></svg>
                    <span>Full Read (80%+)</span>
                </span>
            `;
        } else if (log.event === "engaged_read" || log.durationSeconds >= 5) {
            statusBadge = `
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900 border border-amber-300 font-english shadow-2xs">
                    <svg class="w-3.5 h-3.5 text-amber-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>
                    <span>Engaged (5s+)</span>
                </span>
            `;
        } else {
            statusBadge = `
                <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold bg-blue-50 text-blue-800 border border-blue-200 font-english shadow-2xs">
                    <svg class="w-3.5 h-3.5 text-blue-500 shrink-0" fill="currentColor" viewBox="0 0 20 20"><path d="M10 12a2 2 0 100-4 2 2 0 000 4z"></path><path fill-rule="evenodd" d="M.458 10C1.732 5.943 5.522 3 10 3s8.268 2.943 9.542 7c-1.274 4.057-5.064 7-9.542 7S1.732 14.057.458 10zM14 10a4 4 0 11-8 0 4 4 0 018 0z" clip-rule="evenodd"></path></svg>
                    <span>Just Opened</span>
                </span>
            `;
        }

        // Article Title & Link
        const title = log.articleTitle || "Untitled Story";
        const cat = log.category || "General";
        const storyHref = log.slug ? `/story/${encodeURIComponent(log.slug)}` : (log.articleId ? `/article.html?id=${encodeURIComponent(log.articleId)}` : '#');

        // Formatted Activity Time
        const millis = parseTimestampMillis(log.updatedAt) || parseTimestampMillis(log.createdAt) || 0;
        const formattedTime = formatAnalyticsTime(millis);

        return `
            <tr class="hover:bg-[#fbf7ee]/60 transition">
                <td class="py-3 px-3">${userCell}</td>
                <td class="py-3 px-3">${statusBadge}</td>
                <td class="py-3 px-3">
                    <div class="font-bold text-[#1e1b18] hover:text-[#b4532c] transition line-clamp-1 max-w-[260px] sm:max-w-xs">
                        <a href="${storyHref}" target="_blank" rel="noopener noreferrer" class="hover:underline flex items-center gap-1">
                            <span>${title}</span>
                            <span class="text-[10px] text-[#8c7a6b] font-normal">↗</span>
                        </a>
                    </div>
                    <span class="inline-block mt-0.5 text-[10px] font-bold text-[#8c7a6b] font-english uppercase tracking-wider">${cat}</span>
                </td>
                <td class="py-3 px-3 text-right whitespace-nowrap text-[#8c7a6b] font-english text-[11px] font-medium">
                    ${formattedTime}
                </td>
            </tr>
        `;
    }).join("");
}

export function renderRegisteredUsersTable() {
    const tbody = document.getElementById("analytics-users-tbody");
    if (!tbody) return;

    if (rawRegisteredUsers.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="4" class="py-10 text-center text-[#8c7a6b] font-medium">
                    <span class="text-2xl block mb-1">👤</span>
                    ഇതുവരെ ലോഗിൻ ചെയ്ത ഉപയോക്താക്കൾ ഇല്ല (No registered users yet).
                </td>
            </tr>
        `;
        return;
    }

    tbody.innerHTML = rawRegisteredUsers.map(user => {
        const name = user.displayName || user.name || "Google User";
        const email = user.email || "No email";
        const photo = user.photoURL || user.avatar || "";
        const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=4f46e5&color=fff&size=64`;
        const uid = user.uid || user.id || "";
        const shortUid = uid.length > 14 ? `${uid.slice(0, 10)}...${uid.slice(-4)}` : uid;

        const millis = parseTimestampMillis(user.lastLogin) || parseTimestampMillis(user.lastActive) || 0;
        const formattedTime = formatAnalyticsTime(millis);

        return `
            <tr class="hover:bg-[#fbf7ee]/60 transition">
                <td class="py-3 px-3">
                    <div class="flex items-center gap-2.5">
                        <img src="${photo || fallbackAvatar}" alt="${name}" class="w-8 h-8 rounded-full object-cover border border-[#ebdccb] shadow-2xs" onerror="this.onerror=null;this.src='${fallbackAvatar}'">
                        <div class="font-bold text-[#1e1b18]">${name}</div>
                    </div>
                </td>
                <td class="py-3 px-3 font-english text-[#4a3c33] font-medium">
                    <a href="mailto:${email}" class="hover:text-[#b4532c] hover:underline">${email}</a>
                </td>
                <td class="py-3 px-3 font-mono text-[10px] text-[#8c7a6b] font-english">
                    <span class="bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200" title="${uid}">${shortUid}</span>
                </td>
                <td class="py-3 px-3 text-right whitespace-nowrap text-[#8c7a6b] font-english text-[11px] font-medium">
                    ${formattedTime}
                </td>
            </tr>
        `;
    }).join("");
}

export function formatAnalyticsTime(millis) {
    if (!millis) return "Recently";
    const diff = Date.now() - millis;
    if (diff < 60000) return "Just now (ഇപ്പോൾ)";
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
    const date = new Date(millis);
    return date.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

async function runImageMigration({ dryRun = false } = {}) {
    await assertApprovedAdmin();
    const progressBanner = document.getElementById("admin-migration-progress");
    const progressLabel = document.getElementById("admin-migration-progress-label");
    const progressCount = document.getElementById("admin-migration-progress-count");
    const progressBar = document.getElementById("admin-migration-progress-bar");
    const progressDetail = document.getElementById("admin-migration-progress-detail");

    function updateProgress(done, total, detailText) {
        if (progressBanner) progressBanner.classList.remove("hidden");
        if (progressCount) progressCount.textContent = `${done} / ${total}`;
        if (progressBar) {
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            progressBar.style.width = `${pct}%`;
        }
        if (progressDetail && detailText) progressDetail.textContent = detailText;
    }

    const [articlesSnap, booksSnap, authorsSnap] = await Promise.all([
        getDocs(collection(db, "articles")),
        getDocs(collection(db, "books")),
        getDocs(collection(db, "authors"))
    ]);

    const report = { scanned: 0, migrated: 0, skipped: 0, errors: 0, details: [] };
    const queue = [];

    // Articles
    for (const snap of articlesSnap.docs) {
        report.scanned += 1;
        const raw = snap.data() || {};
        const id = snap.id;
        if (isExcludedAdminRecord({ ...raw, id }) || id === "CCReELqC4iHBquoiwEPf") {
            report.skipped += 1;
            continue;
        }
        const needs = inspectDocumentMigrationNeeds(raw);
        if (needs.needsMigration) {
            queue.push({ type: "content", colName: "articles", id, raw, title: raw.title || id, needs });
        } else {
            report.skipped += 1;
        }
    }

    // Books
    for (const snap of booksSnap.docs) {
        report.scanned += 1;
        const raw = snap.data() || {};
        const id = snap.id;
        if (isExcludedAdminRecord({ ...raw, id }) || id === "CCReELqC4iHBquoiwEPf") {
            report.skipped += 1;
            continue;
        }
        const needs = inspectDocumentMigrationNeeds(raw);
        if (needs.needsMigration) {
            queue.push({ type: "content", colName: "books", id, raw, title: raw.title || raw.bookName || id, needs });
        } else {
            report.skipped += 1;
        }
    }

    // Authors
    for (const snap of authorsSnap.docs) {
        report.scanned += 1;
        const raw = snap.data() || {};
        const id = snap.id;
        if (raw.photoUrl && isInlineDataImageUrl(raw.photoUrl)) {
            queue.push({ type: "author", colName: "authors", id, raw, title: raw.name || id, photoData: raw.photoUrl });
        } else {
            report.skipped += 1;
        }
    }

    const totalToMigrate = queue.length;
    if (totalToMigrate === 0) {
        updateProgress(0, 0, "No base64 images found. Everything is already in Firebase Storage!");
        setTimeout(() => {
            if (progressBanner) progressBanner.classList.add("hidden");
        }, 3000);
        return report;
    }

    updateProgress(0, totalToMigrate, `Starting migration of ${totalToMigrate} items...`);

    let doneCount = 0;
    for (const item of queue) {
        doneCount += 1;
        try {
            if (item.type === "content") {
                updateProgress(doneCount, totalToMigrate, `[${item.colName}/${item.id}] Resizing & uploading "${item.title}"...`);
                const { coverDataCandidate, thumbDataCandidate, existingHttpsFull, existingHttpsThumb } = item.needs;
                const coverSource = coverDataCandidate || existingHttpsFull;
                const thumbSource = thumbDataCandidate || coverDataCandidate || existingHttpsThumb;

                if (!dryRun) {
                    const { fullUrl, thumbUrl } = await uploadCoverAndThumbToStorage({
                        folderPrefix: `${item.colName}/${item.id}`,
                        coverSource,
                        thumbSource,
                        existingFullUrl: existingHttpsFull,
                        existingThumbUrl: existingHttpsThumb,
                        uploadFileFn: uploadFile,
                        timeoutMs: ADMIN_IMAGE_UPLOAD_TIMEOUT_MS
                    });

                    if (!isRemoteHttpsImageUrl(fullUrl) || !isRemoteHttpsImageUrl(thumbUrl)) {
                        throw new Error(`Upload returned invalid URLs: full=${fullUrl}, thumb=${thumbUrl}`);
                    }

                    const storageFields = buildStorageImageFields(fullUrl, thumbUrl);
                    await updateDoc(doc(db, item.colName, item.id), {
                        ...storageFields,
                        updatedAt: serverTimestamp()
                    });
                }
            } else if (item.type === "author") {
                updateProgress(doneCount, totalToMigrate, `[authors/${item.id}] Resizing & uploading profile for "${item.title}"...`);
                if (!dryRun) {
                    const photoBlob = await resizeImageToJpegBlob(item.photoData, AUTHOR_IMAGE_MAX_DIM, AUTHOR_IMAGE_QUALITY);
                    const uploadedUrl = await uploadFile(photoBlob, `authors/${item.id}/profile`, {
                        contentType: "image/jpeg",
                        cacheControl: STORAGE_CACHE_CONTROL,
                        timeoutMs: ADMIN_IMAGE_UPLOAD_TIMEOUT_MS
                    });
                    if (!isRemoteHttpsImageUrl(uploadedUrl)) {
                        throw new Error(`Upload returned invalid URL: ${uploadedUrl}`);
                    }
                    await updateDoc(doc(db, "authors", item.id), {
                        photoUrl: uploadedUrl,
                        updatedAt: serverTimestamp()
                    });
                }
            }
            report.migrated += 1;
            report.details.push({ collection: item.colName, id: item.id, title: item.title });
        } catch (err) {
            report.errors += 1;
            console.error(`[NUQTHA MIGRATION] Failed ${item.colName}/${item.id}:`, err);
            updateProgress(doneCount, totalToMigrate, `⚠️ Error on ${item.colName}/${item.id}: ${err.message}`);
        }
    }

    if (!dryRun && report.migrated > 0) {
        purgePublicCaches();
    }
    updateProgress(totalToMigrate, totalToMigrate, `Completed! Migrated: ${report.migrated}, Skipped: ${report.skipped}, Errors: ${report.errors}`);
    console.info("[NUQTHA MIGRATION] Completed:", report);
    return report;
}

window.migrateImagesToFirebaseStorage = async function() {
    if (!confirm("Before proceeding, please ensure you have exported a Firestore backup first! Click OK to start uploading base64 images to Firebase Storage non-destructively.")) {
        return;
    }
    const migrateBtn = document.getElementById("migrate-images-btn");
    showGlobalStatus("Starting image migration to Firebase Storage...", "info");
    try {
        const report = await runAction(migrateBtn, () => runImageMigration({ dryRun: false }), {
            loadingText: "Migrating...",
            successMsg: "Migration complete.",
            rethrow: true
        });
        showGlobalStatus(`Image migration completed successfully! Scanned: ${report.scanned}, Migrated: ${report.migrated}, Skipped: ${report.skipped}, Errors: ${report.errors}`, report.errors > 0 ? "info" : "success");
    } catch (err) {
        showGlobalStatus(`Migration failed: ${err.message}`, "error");
    }
};

if (typeof window !== "undefined") {
    window.initUserAnalyticsDashboard = initUserAnalyticsDashboard;
    window.renderReadingActivityTable = renderReadingActivityTable;
    window.renderRegisteredUsersTable = renderRegisteredUsersTable;
    window.runImageMigration = runImageMigration;
    window.migrateImagesToFirebaseStorage = migrateImagesToFirebaseStorage;
}

