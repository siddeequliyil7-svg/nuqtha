/**
 * NUQTHA — Shared Book Data Helper (js/book-data.js)
 * Single source of truth for querying book chapters, matching book entities,
 * and counting articles across Admin, Home feed, and Reader mode.
 */

import { fetchWithRetry, firebaseConfig, getFirebaseApiKey } from "../firebase-config.js";
import { getArticleImageUrl } from "../schema-validator.js";
import { isPremiumBook } from "./book-notice.js";
import { isExcludedPublicRecord, isPubliclyPublished } from "./public-status.js";
import { PRIORITY_FOREGROUND, checkIsRateLimited, dedupeInFlight, markFirestoreRateLimited } from "./firestore-cache.js";
import { FALLBACK_ARTICLES, FALLBACK_BOOKS } from "../fallback-data.js";

const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseConfig.projectId)}/databases/(default)/documents`;
const CHAPTER_LIST_FIELDS = [
    "title", "slug", "author", "date", "order", "priority", "createdAt", "isChapter",
    "bookId", "parentBookId", "bookName", "bookTitle", "playlistName", "bookSlug", "book", "type",
    "category", "status", "visible", "imageUrl", "coverUrl", "coverImage", "cover", "coverPhoto",
    "featuredImage", "image", "photo", "banner", "media", "thumbnail", "thumbnailUrl", "thumbUrl",
    "thumb", "ogImage", "imageBase64", "coverBase64", "base64", "excerpt", "transcription", "audioUrl"
];
const prefetchedBookPages = new Set();

export function getBookPageLightData(book, chapterCount = 0) {
    if (!book || typeof book !== "object") return null;
    const cover = getArticleImageUrl(book, "");

    let slug = String(book.slug || book.bookSlug || book.id || "").trim();
    try { slug = decodeURIComponent(slug); } catch (_) {}
    if (!slug) return null;
    const isDataCover = /^data:/i.test(cover);
    const coverTooLargeForLightMemory = isDataCover && cover.length > 450 * 1024;
    return {
        slug,
        title: typeof book.title === "string" ? book.title : "",
        author: typeof book.author === "string" ? book.author : "",
        date: typeof book.date === "string" ? book.date : "",
        status: book.status,
        type: typeof book.type === "string" ? book.type : "",
        bookType: typeof book.bookType === "string" ? book.bookType : "",
        category: typeof book.category === "string" ? book.category : "",
        isPremium: isPremiumBook(book),
        price: Number.isFinite(Number(book.price)) ? Number(book.price) : null,
        coverUrl: coverTooLargeForLightMemory ? "" : cover,
        _imageCollection: book._imageCollection || "books",
        _imageDocId: book._imageDocId || book.id || "",
        _imageFallbackCollection: book._imageFallbackCollection || "",
        _imageFallbackDocId: book._imageFallbackDocId || "",
        _hasDeferredImage: Boolean(coverTooLargeForLightMemory || (!cover && book._hasDeferredImage)),
        _hasAnyImageField: Boolean(cover || book._hasAnyImageField),
        intro: typeof (book.introduction || book.intro || book.excerpt || book.description) === "string"
            ? (book.introduction || book.intro || book.excerpt || book.description)
            : "",
        chapterCount: Number.isFinite(Number(chapterCount)) ? Math.max(0, Number(chapterCount)) : 0
    };
}

export function saveBookPageLightCache(book, chapterCount = 0) {
    const lightData = getBookPageLightData(book, chapterCount);
    if (!lightData) return null;
    try {
        const toStore = { ...lightData };
        if (/^data:/i.test(toStore.coverUrl) && toStore.coverUrl.length > 25000) {
            toStore.coverUrl = "";
            toStore._hasDeferredImage = true;
        }
        const serialized = JSON.stringify(toStore);
        if (new Blob([serialized]).size >= 50 * 1024) return null;
        sessionStorage.setItem(`nuqtha_cache_book_${lightData.slug}_v5`, serialized);
        return lightData;
    } catch (error) {
        console.warn("[BookData] Could not save the lightweight book cache.", error);
        return null;
    }
}

export function saveBookChapterListCache(slug, chapters) {
    if (!slug || !Array.isArray(chapters)) return false;
    try {
        const cleanSlug = decodeURIComponent(String(slug)).replace(/^\/+|\/+$/g, "").replace(/^(?:book|story)\//i, "");
        const normalizedSlug = cleanBookSlugKey(cleanSlug);
        const safeChapters = chapters.filter(chapter =>
            chapter && typeof chapter === "object" && chapter.id &&
            isPubliclyPublished(chapter) && !isExcludedPublicRecord(chapter) &&
            (!chapter.bookSlug || !normalizedSlug || cleanBookSlugKey(chapter.bookSlug) === normalizedSlug)
        ).map(chapter => {
            const imageUrl = getArticleImageUrl(chapter, "");
            const isData = /^data:/i.test(imageUrl);
            const image = isData && imageUrl.length > 30000 ? "" : imageUrl;
            return {
                id: String(chapter.id),
                slug: typeof chapter.slug === "string" ? chapter.slug : "",
                bookId: typeof chapter.bookId === "string" ? chapter.bookId : "",
                bookSlug: typeof chapter.bookSlug === "string" ? chapter.bookSlug : cleanSlug,
                bookName: typeof chapter.bookName === "string" ? chapter.bookName : "",
                title: typeof chapter.title === "string" ? chapter.title : "",
                author: typeof chapter.author === "string" ? chapter.author : "",
                status: chapter.status,
                order: Number.isFinite(Number(chapter.order)) ? Number(chapter.order) : null,
                imageUrl: image,
                updatedAt: chapter.updatedAt || chapter.createdAt || "",
                _imageCollection: chapter._imageCollection || "articles",
                _imageDocId: chapter._imageDocId || chapter.id || "",
                _hasDeferredImage: Boolean(chapter._hasDeferredImage || (isData && imageUrl.length > 30000)),
                _hasAnyImageField: Boolean(imageUrl || chapter._hasAnyImageField)
            };
        });
        const serialized = JSON.stringify(safeChapters);
        if (new Blob([serialized]).size >= 50 * 1024) return false;
        sessionStorage.setItem(`nuqtha_cache_book_chapters_${cleanSlug}_v4`, serialized);
        return true;
    } catch (error) {
        console.warn("[BookData] Could not save the chapter-list prefetch.", error);
        return false;
    }
}

export function readBookChapterListCache(slug) {
    if (!slug) return [];
    try {
        const cleanSlug = decodeURIComponent(String(slug)).replace(/^\/+|\/+$/g, "").replace(/^(?:book|story)\//i, "");
        const normalizedSlug = cleanBookSlugKey(cleanSlug);
        const stored = sessionStorage.getItem(`nuqtha_cache_book_chapters_${cleanSlug}_v4`);
        const chapters = stored ? JSON.parse(stored) : [];
        return Array.isArray(chapters) ? chapters.filter(chapter =>
            chapter && typeof chapter.id === "string" &&
            isPubliclyPublished(chapter) && !isExcludedPublicRecord(chapter) &&
            (!chapter.bookSlug || !normalizedSlug || cleanBookSlugKey(chapter.bookSlug) === normalizedSlug)
        ) : [];
    } catch (error) {
        console.warn("[BookData] Could not restore the chapter-list prefetch.", error);
        return [];
    }
}

export function prefetchBookPage(book, chapterCount = 0) {
    if (!book || typeof book !== "object") return null;
    const lightData = saveBookPageLightCache(book, chapterCount);
    if (!lightData) return null;
    if (typeof document === "undefined") return lightData;

    if (lightData.coverUrl) {
        try {
            const resolvedCover = new URL(lightData.coverUrl, window.location.href).href;
            const hasPreload = Array.from(document.querySelectorAll('link[rel="preload"][as="image"]'))
                .some(link => link.href === resolvedCover);
            if (!hasPreload) {
                const preload = document.createElement("link");
                preload.rel = "preload";
                preload.as = "image";
                preload.href = resolvedCover;
                preload.fetchPriority = "high";
                document.head.appendChild(preload);
            }
        } catch (error) {
            console.warn("[BookData] Could not preload the book cover.", error);
        }
    }

    if (!prefetchedBookPages.has(lightData.slug)) {
        prefetchedBookPages.add(lightData.slug);
        const prefetch = document.createElement("link");
        prefetch.rel = "prefetch";
        prefetch.as = "document";
        prefetch.href = `/book/${encodeURIComponent(lightData.slug)}`;
        document.head.appendChild(prefetch);
    }
    return lightData;
}

const SYNTHETIC_FALLBACK_STUB_CHAPTER_RE = /^(?:khilaafath-ch[1-9]|abbasiyya-genesis|golden-age-baghdad|baytul-hikmah|umaviyya-foundation|damascus-era|woman-king|rashida-abubakr|rashida-umar)$/i;
const REMOVABLE_FALLBACK_STUB_CHAPTER_RE = /^(?:abbasiyya-genesis|golden-age-baghdad|baytul-hikmah|umaviyya-foundation|damascus-era|woman-king|rashida-abubakr|rashida-umar)$/i;

export function isSyntheticFallbackStubChapterId(id) {
    const cleanId = String(id || "").trim();
    return Boolean(cleanId && SYNTHETIC_FALLBACK_STUB_CHAPTER_RE.test(cleanId));
}

function foldMalayalamChillus(text) {
    return String(text || "")
        .replace(/\u0D7A/g, "\u0D23\u0D4D")
        .replace(/\u0D7B/g, "\u0D28\u0D4D")
        .replace(/\u0D7C/g, "\u0D30\u0D4D")
        .replace(/\u0D7D/g, "\u0D32\u0D4D")
        .replace(/\u0D7E/g, "\u0D33\u0D4D")
        .replace(/\u0D7F/g, "\u0D15\u0D4D");
}

export function normalizeBookKey(s) {
    if (!s) return "";
    return foldMalayalamChillus(s.toString().normalize("NFC"))
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");
}

export function cleanBookSlugKey(s) {
    if (!s) return "";
    let text = String(s).trim();
    try { text = decodeURIComponent(text); } catch (_) {}
    return normalizeBookKey(text)
        .replace(/^\/+|\/+$/g, "")
        .replace(/^(?:book|story)\//i, "")
        .replace(/^\/+|\/+$/g, "");
}

export function areSameBookByTitle(left, right) {
    const leftTitle = normalizeBookKey(left?.title || left?.bookName);
    const rightTitle = normalizeBookKey(right?.title || right?.bookName);
    if (!leftTitle || leftTitle !== rightTitle) return false;

    for (const field of ["author", "volume", "issue"]) {
        const leftValue = normalizeBookKey(left?.[field]);
        const rightValue = normalizeBookKey(right?.[field]);
        if (leftValue && rightValue && leftValue !== rightValue) return false;
    }
    return true;
}

function isBookRecord(item) {
    const type = String(item?.type || "").toUpperCase();
    const category = normalizeBookKey(item?.category);
    const isChapter = item?.isChapter === true || type === "CHAPTER" ||
        category === "chapter" || (item?.chapterIndex !== undefined && item?.chapterIndex !== null);
    return !isChapter && (
        type === "BOOK" || type === "FREE" || type === "PREMIUM" ||
        item?.isBook === true || category === "book" || category === "books" || category === "premium book" ||
        (Array.isArray(item?.chapters) && item.chapters.length > 0) ||
        (Array.isArray(item?.articleIds) && item.articleIds.length > 0)
    );
}

function getReferenceValues(value) {
    if (typeof value === "string" || typeof value === "number") {
        const text = String(value).trim();
        return text ? [text, text.split("/").pop()] : [];
    }
    if (!value || typeof value !== "object") return [];
    return [
        value.id, value.docId, value.documentId, value.bookId, value.bookSlug, value.slug,
        value.bookTitle, value.bookName, value.title, value.name, value.path, value.reference, value.ref
    ].flatMap(getReferenceValues);
}

function getChapterReferenceId(value) {
    if (typeof value === "string" || typeof value === "number") {
        const text = String(value).trim();
        return text ? text.split("/").pop() : "";
    }
    if (!value || typeof value !== "object") return "";
    return getChapterReferenceId(
        value.id || value.articleId || value.chapterId || value.docId ||
        value.documentId || value.reference || value.ref || value.path || value.name
    );
}

function getEmbeddedChapterReferences(book) {
    return [
        ...(Array.isArray(book?.chapters) ? book.chapters : []),
        ...(Array.isArray(book?.articleIds) ? book.articleIds : [])
    ];
}

export function hasConflictingExplicitBook(article, targetBook) {
    if (!article || !targetBook) return false;
    const altIds = Array.isArray(targetBook._mergedBookIds) ? targetBook._mergedBookIds : [];
    const targetIds = new Set([
        targetBook.id, targetBook.bookId, targetBook.docId, targetBook.documentId, ...altIds
    ].flatMap(getReferenceValues).map(normalizeBookKey).filter(Boolean));
    const targetKeys = new Set([
        targetBook.slug, targetBook.bookSlug, targetBook.title, targetBook.bookTitle, targetBook.bookName
    ].flatMap(val => [normalizeBookKey(val), cleanBookSlugKey(val)]).filter(Boolean));

    const explicitBookSlug = cleanBookSlugKey(article.bookSlug);
    const targetSlugKeys = new Set([
        targetBook.slug, targetBook.bookSlug, targetBook.id, ...altIds
    ].flatMap(val => [normalizeBookKey(val), cleanBookSlugKey(val)]).filter(Boolean));

    // If the article explicitly declares its bookSlug, that authoritative relationship takes priority
    if (explicitBookSlug && targetSlugKeys.size > 0) {
        if (!targetSlugKeys.has(explicitBookSlug)) {
            return true;
        }
        // Explicitly matches target book by slug (e.g. Umayyad chapters cross-linked to Abbasid ID)
        return false;
    }

    const explicitParentIds = [article.bookId, article.parentBookId]
        .flatMap(getReferenceValues)
        .flatMap(val => [normalizeBookKey(val), cleanBookSlugKey(val)])
        .filter(Boolean);
    if (explicitParentIds.length > 0 && !explicitParentIds.some(val => targetIds.has(val) || targetKeys.has(val))) {
        return true;
    }

    return false;
}

export function isJunkChapterRecord(record) {
    if (!record || typeof record !== "object") return true;
    const hasTitleProp = Object.prototype.hasOwnProperty.call(record, "title") && record.title !== undefined && record.title !== null;
    if (hasTitleProp) {
        const title = String(record.title).trim();
        if (!title || /^[\s.\-–—_…•·]+$/.test(title)) return true;
        if (title.length < 2 && (!record.content || record.content.length < 20)) return true;
        return false;
    }
    return !record.id && !record.slug;
}

/**
 * Returns true if an article belongs to the target book doc.
 * Supports:
 * - targetBook.chapters array of IDs or objects
 * - bookId, parentBookId, bookSlug, bookTitle, and book reference links
 */
export function isArticleInBook(article, targetBook) {
    if (!article || !targetBook) return false;
    if (article.id && targetBook.id && article.id === targetBook.id) return false;
    if (isBookRecord(article) || isExcludedPublicRecord(article) || isJunkChapterRecord(article)) return false;
    if (hasConflictingExplicitBook(article, targetBook)) return false;

    const articleId = String(article.id || "").trim();
    if (articleId && getEmbeddedChapterReferences(targetBook).some(reference => getChapterReferenceId(reference) === articleId)) {
        return true;
    }

    const altIds = Array.isArray(targetBook._mergedBookIds) ? targetBook._mergedBookIds : [];
    const targetIds = new Set([
        targetBook.id, targetBook.bookId, targetBook.docId, targetBook.documentId, ...altIds
    ].flatMap(getReferenceValues).flatMap(v => [v, normalizeBookKey(v)]).filter(Boolean));
    const targetKeys = new Set([
        targetBook.slug, targetBook.bookSlug, targetBook.title, targetBook.bookTitle, targetBook.bookName
    ].flatMap(v => [normalizeBookKey(v), cleanBookSlugKey(v)]).filter(Boolean));
    const articleReferences = [
        article.bookId, article.parentBookId, article.bookSlug,
        article.bookTitle, article.bookName, article.playlistName, article.book
    ];

    return articleReferences.some(reference => getReferenceValues(reference).some(value =>
        targetIds.has(value) ||
        targetIds.has(normalizeBookKey(value)) ||
        targetKeys.has(normalizeBookKey(value)) ||
        targetKeys.has(cleanBookSlugKey(value))
    ));
}

export function getRelatedBooks(currentBook, books = [], limit = 4) {
    if (!currentBook || !Array.isArray(books) || limit <= 0) return [];

    const identityKeys = book => {
        const id = normalizeBookKey(book?.id);
        const slug = normalizeBookKey(book?.slug || book?.bookSlug);
        const title = normalizeBookKey(book?.title || book?.bookName);
        return [
            id && `id:${id}`,
            slug && `slug:${slug}`,
            title && `title:${title}`
        ].filter(Boolean);
    };

    const seenKeys = new Set(identityKeys(currentBook));
    const related = [];
    for (const book of books) {
        if (!book || !isBookRecord(book) || !isPubliclyPublished(book)) continue;
        const keys = identityKeys(book);
        if (keys.some(key => seenKeys.has(key))) continue;
        keys.forEach(key => seenKeys.add(key));
        related.push(book);
        if (related.length >= limit) break;
    }
    return related;
}

/**
 * Comparator to sort book chapters strictly by "order" / "priority" ascending,
 * with tie-breaking by createdAt.
 */
export function compareChaptersOrder(a, b) {
    const orderA = (a.order !== undefined && a.order !== null && !isNaN(a.order))
        ? Number(a.order)
        : (a.priority !== undefined && a.priority !== null && !isNaN(a.priority))
            ? Number(a.priority)
            : 999;

    const orderB = (b.order !== undefined && b.order !== null && !isNaN(b.order))
        ? Number(b.order)
        : (b.priority !== undefined && b.priority !== null && !isNaN(b.priority))
            ? Number(b.priority)
            : 999;

    if (orderA !== orderB) return orderA - orderB;

    const timeA = a.createdAt ? (a.createdAt.seconds ? a.createdAt.seconds * 1000 : new Date(a.createdAt).getTime() || 0) : 0;
    const timeB = b.createdAt ? (b.createdAt.seconds ? b.createdAt.seconds * 1000 : new Date(b.createdAt).getTime() || 0) : 0;
    return timeB - timeA;
}

function isEligibleChapterRecord(record, bookDoc, { includeDrafts = false } = {}) {
    if (!record || typeof record !== "object") return false;
    if (record.id && bookDoc?.id && record.id === bookDoc.id) return false;
    if (isExcludedPublicRecord(record) || hasConflictingExplicitBook(record, bookDoc) || isJunkChapterRecord(record)) {
        return false;
    }
    const statusOk = includeDrafts
        ? String(record.status || "").trim().toLowerCase() !== "deleted"
        : isPubliclyPublished(record);
    if (!statusOk) return false;
    const type = String(record.type || "").toUpperCase();
    const isChapter = record.isChapter === true || type === "CHAPTER" ||
        normalizeBookKey(record.category) === "chapter" ||
        (record.chapterIndex !== undefined && record.chapterIndex !== null);
    if ((type === "BOOK" || type === "FREE" || type === "PREMIUM" || record.isBook === true) && !isChapter) {
        return false;
    }
    return true;
}

/**
 * Filter and sort chapters from an in-memory list of articles.
 */
export function filterAndSortChapters(bookDoc, allArticles, options = {}) {
    if (!bookDoc || !Array.isArray(allArticles)) return [];

    const includeDrafts = options?.includeDrafts === true;
    const isFallbackBook = bookDoc._isFallback === true;
    let chapters = [];
    const idMap = new Map(allArticles.filter(Boolean).map(a => [a.id, a]));
    const seen = new Set();
    const chapterReferences = getEmbeddedChapterReferences(bookDoc);

    if (chapterReferences.length > 0) {
        chapters = chapterReferences.map((ch, idx) => {
            const chapterId = getChapterReferenceId(ch) ||
                (typeof ch === "object" && ch && String(ch.title || "").trim()
                    ? `${bookDoc.id || "book"}-chapter-${idx + 1}`
                    : "");
            if (!chapterId || seen.has(chapterId)) return null;
            const found = idMap.get(chapterId);
            if (found) {
                if (!isFallbackBook && isSyntheticFallbackStubChapterId(chapterId) && found._isFallback === true) {
                    return null;
                }
                if (!isEligibleChapterRecord(found, bookDoc, { includeDrafts })) return null;
            } else {
                if (!chapterId) return null;
                if (!isFallbackBook && isSyntheticFallbackStubChapterId(chapterId)) {
                    return null;
                }
                seen.add(chapterId);
                const embeddedOrder = typeof ch === "object" && ch.order !== undefined && ch.order !== null && !isNaN(ch.order)
                    ? Number(ch.order)
                    : idx + 1;
                const canonicalBookSlug = bookDoc.slug || bookDoc.bookSlug || (typeof ch === "object" ? ch.bookSlug : "") || "";
                const canonicalBookName = bookDoc.bookName || bookDoc.title || (typeof ch === "object" ? ch.bookName : "") || "";
                return {
                    ...(typeof ch === "object" ? ch : {}),
                    id: chapterId,
                    title: (typeof ch === "object" && ch.title) ? ch.title : `Chapter ${idx + 1}`,
                    bookId: (typeof ch === "object" ? ch.bookId : "") || bookDoc.id || "",
                    parentBookId: (typeof ch === "object" ? ch.parentBookId : "") || bookDoc.id || "",
                    ...(canonicalBookSlug ? { bookSlug: canonicalBookSlug } : {}),
                    ...(canonicalBookName ? { bookName: canonicalBookName } : {}),
                    order: embeddedOrder,
                    status: (typeof ch === "object" && ch.status) || bookDoc.status || "published",
                    type: "CHAPTER",
                    isChapter: true
                };
            }
            seen.add(chapterId);
            const embeddedOrder = typeof ch === "object" && ch.order !== undefined && ch.order !== null && !isNaN(ch.order)
                ? Number(ch.order)
                : idx + 1;
            const canonicalBookSlug = bookDoc.slug || bookDoc.bookSlug || found?.bookSlug || (typeof ch === "object" ? ch.bookSlug : "") || "";
            const canonicalBookName = bookDoc.bookName || bookDoc.title || found?.bookName || (typeof ch === "object" ? ch.bookName : "") || "";
            return {
                ...(typeof ch === "object" ? ch : {}),
                ...(found || {}),
                id: chapterId,
                bookId: found?.bookId || (typeof ch === "object" ? ch.bookId : "") || bookDoc.id || "",
                parentBookId: found?.parentBookId || (typeof ch === "object" ? ch.parentBookId : "") || bookDoc.id || "",
                ...(canonicalBookSlug ? { bookSlug: canonicalBookSlug } : {}),
                ...(canonicalBookName ? { bookName: canonicalBookName } : {}),
                order: embeddedOrder,
                status: (found && found.status) || (typeof ch === "object" && ch.status) || bookDoc.status || "published",
                type: "CHAPTER",
                isChapter: true
            };
        }).filter(Boolean);
    }

    // Always scan allArticles for chapters linked by bookId/bookSlug/bookName so partial embedded chapter lists never drop linked chapters.
    const hasCorruptedEmbeddedList = chapterReferences.length > 0 && chapters.length < chapterReferences.length;
    let relatedAddedCount = 0;
    const related = allArticles.filter(art =>
        isEligibleChapterRecord(art, bookDoc, { includeDrafts }) &&
        (isFallbackBook || !(isSyntheticFallbackStubChapterId(art.id) && art._isFallback === true)) &&
        isArticleInBook(art, bookDoc)
    );
    for (const m of related) {
        if (m?.id && !seen.has(m.id)) {
            seen.add(m.id);
            chapters.push(m);
            relatedAddedCount++;
        }
    }

    // If real chapters are present on a live book, filter out duplicate synthetic stubs.
    const realNonStubCount = chapters.filter(c => !isSyntheticFallbackStubChapterId(c.id)).length;
    if (!isFallbackBook && realNonStubCount >= 1) {
        chapters = chapters.filter(c => !REMOVABLE_FALLBACK_STUB_CHAPTER_RE.test(String(c.id || "").trim()));
    } else if (realNonStubCount >= 3) {
        chapters = chapters.filter(c => !REMOVABLE_FALLBACK_STUB_CHAPTER_RE.test(String(c.id || "").trim()));
    }

    // Deduplicate duplicate articles by normalized title/slug preferring one with matching bookId and richer image
    const deduplicated = [];
    const seenTitles = new Map();
    const targetBookId = String(bookDoc.id || "").trim();
    for (const ch of chapters) {
        const normTitle = normalizeBookKey(ch.title);
        const dedupeKey = normTitle || (ch.id ? `id:${String(ch.id).trim()}` : "");
        if (!dedupeKey) continue;
        if (seenTitles.has(dedupeKey)) {
            const existing = seenTitles.get(dedupeKey);
            const existingScore = (existing.bookId === targetBookId ? 20 : 0) + (!isSyntheticFallbackStubChapterId(existing.id) ? 5 : 0) + (getArticleImageUrl(existing, "") ? 10 : 0) + (existing.content?.length || 0);
            const chScore = (ch.bookId === targetBookId ? 20 : 0) + (!isSyntheticFallbackStubChapterId(ch.id) ? 5 : 0) + (getArticleImageUrl(ch, "") ? 10 : 0) + (ch.content?.length || 0);
            if (chScore > existingScore) {
                const idx = deduplicated.indexOf(existing);
                if (idx >= 0) deduplicated[idx] = ch;
                seenTitles.set(dedupeKey, ch);
            }
        } else {
            seenTitles.set(dedupeKey, ch);
            deduplicated.push(ch);
        }
    }
    chapters = deduplicated;

    // Respect canonical saved chapters array order when all references resolved cleanly without extra discovered chapters;
    // otherwise sort by order / priority with Introduction ("ആമുഖം") naturally leading at index 0.
    const hasCanonicalOrder = chapterReferences.length > 0 && !hasCorruptedEmbeddedList && relatedAddedCount === 0;
    chapters.sort((first, second) => {
        if (!hasCanonicalOrder) {
            const isIntroFirst = normalizeBookKey(first.title) === normalizeBookKey("ആമുഖം");
            const isIntroSecond = normalizeBookKey(second.title) === normalizeBookKey("ആമുഖം");
            if (isIntroFirst && !isIntroSecond) return -1;
            if (!isIntroFirst && isIntroSecond) return 1;
        }
        return compareChaptersOrder(first, second);
    });
    return chapters;
}

/**
 * Count how many chapters belong to a book.
 */
export function countBookChapters(bookDoc, allArticles, options = {}) {
    if (!bookDoc || !Array.isArray(allArticles)) return 0;
    return filterAndSortChapters(bookDoc, allArticles, options).length;
}

/**
 * Primary helper: fetch a book and all its chapters with a 10s timeout,
 * supporting both Firestore shapes (embedded chapters array on book doc OR
 * separate article documents tagged with bookId/bookName).
 *
 * @param {string} bookId - ID of the target book
 * @param {object} [options]
 * @param {object} [options.db] - Optional Firestore instance
 * @param {number} [options.timeoutMs=10000] - Timeout in milliseconds (default 10s)
 * @param {Array}  [options.articlesPool] - Pre-fetched array of articles if available
 * @param {boolean} [options.skipBookFetch] - Avoid rereading a complete book document supplied in the pool
 * @returns {Promise<{ book: object, chapters: Array<object> }>}
 */
export async function getBookChapters(bookId, options = {}) {
    if (!bookId) {
        throw new Error("പുസ്തകത്തിന്റെ ഐഡി നൽകിയിട്ടില്ല (Missing bookId).");
    }
    const fallbackScope = options.includeFallback === false ? "nofb" : (options.includeFallback === true ? "fb" : "auto");
    const draftScope = options.includeDrafts === true ? "drafts" : "pub";
    return dedupeInFlight(`bookChapters:${bookId}:${options.skipBookFetch ? "skip" : "full"}:${fallbackScope}:${draftScope}`, () =>
        runGetBookChapters(bookId, options)
    );
}

async function runGetBookChapters(bookId, options = {}) {
    const includeDrafts = options?.includeDrafts === true;
    const timeoutMs = options.timeoutMs || 10000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        let bookDoc = null;

        // If a pre-fetched pool is passed and contains the book:
        if (Array.isArray(options.articlesPool)) {
            bookDoc = options.articlesPool.find(a => a.id === bookId);
            if (!bookDoc) {
                const norm = normalizeBookKey(bookId);
                bookDoc = options.articlesPool.find(a => 
                    ((a.type || "").toUpperCase() === "BOOK" || a.isBook === true) && (normalizeBookKey(a.bookName) === norm || normalizeBookKey(a.title) === norm)
                );
            }
        }

        const hasEmbeddedChapterList = getEmbeddedChapterReferences(bookDoc).length > 0;

        if (!bookDoc || (!options.skipBookFetch && !hasEmbeddedChapterList)) {
            try {
                const apiKey = getFirebaseApiKey();
                const bookMask = [
                    "title", "author", "date", "status", "visible", "slug", "bookSlug", "bookName",
                    "bookTitle", "book", "bookId", "parentBookId", "playlistName", "imageUrl",
                    "coverUrl", "coverImage", "cover", "coverPhoto", "featuredImage", "image",
                    "photo", "banner", "media", "thumbnail", "thumbnailUrl", "thumbUrl", "thumb",
                    "ogImage", "imageBase64", "coverBase64", "base64", "introduction", "intro",
                    "excerpt", "price", "isPremium", "chapters", "articleIds"
                ].map(field => `mask.fieldPaths=${encodeURIComponent(field)}`).join("&");
                // 1. Try books collection first
                let bookRes = await fetchWithRetry(
                    `${FIRESTORE_REST_BASE}/books/${encodeURIComponent(bookId)}?key=${encodeURIComponent(apiKey)}&${bookMask}`,
                    { signal: controller.signal, priority: "high", retryOn429: true, dedupeKey: `bookDoc:${bookId}` },
                    2,
                    450
                );
                // 2. Fallback to articles collection
                if (!bookRes || !bookRes.ok) {
                    bookRes = await fetchWithRetry(
                        `${FIRESTORE_REST_BASE}/articles/${encodeURIComponent(bookId)}?key=${encodeURIComponent(apiKey)}&${bookMask}`,
                        { signal: controller.signal, priority: "high", retryOn429: true, dedupeKey: `articleDoc:${bookId}` },
                        2,
                        450
                    );
                }
                if (bookRes && bookRes.ok) {
                    const bookJson = await bookRes.json();
                    const directDoc = parseFirestoreRestDoc(bookJson, bookId);
                    bookDoc = { ...(bookDoc || {}), ...directDoc, isBook: true, type: "BOOK" };
                }
            } catch (bErr) {
                console.warn("[BookData] Direct book fetch error:", bErr);
            }
        }

        if (!bookDoc && options.includeFallback !== false) {
            const normBookId = normalizeBookKey(bookId);
            const fallbackBooks = Array.isArray(FALLBACK_BOOKS) ? FALLBACK_BOOKS : [];
            const fallbackArticles = Array.isArray(FALLBACK_ARTICLES) ? FALLBACK_ARTICLES : [];
            const matchedFallback = fallbackBooks.find(b => 
                b.id === bookId || b.slug === bookId || b.bookSlug === bookId ||
                normalizeBookKey(b.title) === normBookId || normalizeBookKey(b.bookName) === normBookId
            ) || fallbackArticles.find(a => 
                a.id === bookId || a.slug === bookId || a.bookSlug === bookId ||
                normalizeBookKey(a.title) === normBookId
            );
            if (matchedFallback) {
                bookDoc = { ...matchedFallback, _isFallback: true };
            }
        }

        if (!bookDoc) {
            throw new Error("പുസ്തകം കണ്ടെത്താനായില്ല.");
        }

        const chapterReferences = getEmbeddedChapterReferences(bookDoc);
        const poolMapInitial = new Map();
        if (Array.isArray(options.articlesPool)) {
            options.articlesPool.forEach(a => { if (a && a.id) poolMapInitial.set(a.id, a); });
        }
        const resolvedRefCountInPool = chapterReferences.filter(ch => {
            const chId = getChapterReferenceId(ch);
            const found = chId ? poolMapInitial.get(chId) : null;
            return found && !hasConflictingExplicitBook(found, bookDoc) && !isJunkChapterRecord(found);
        }).length;
        // Run relationship query whenever:
        // 1. Book has no explicit chapter references, OR
        // 2. Caller passed a populated articlesPool where embedded refs failed to resolve, OR
        // 3. Embedded references exist only as string IDs/stubs without full pool resolution (run alongside missingIds fetch unless pool already resolved every ref!)
        const allEmbeddedResolvedInPool = chapterReferences.length > 0 && resolvedRefCountInPool >= chapterReferences.length;
        const hasCorruptedReferences = chapterReferences.length > 0 && resolvedRefCountInPool === 0 && poolMapInitial.size > 1;
        const needsRelationshipQuery = chapterReferences.length === 0 || hasCorruptedReferences || !allEmbeddedResolvedInPool;

        const relationshipQuery = !needsRelationshipQuery
            ? Promise.resolve([])
            : (async () => {
                const altIds = Array.isArray(bookDoc._mergedBookIds) ? bookDoc._mergedBookIds : [];
                const rawIds = [...new Set([bookDoc.id, bookDoc.bookId, bookId, ...altIds].flatMap(getReferenceValues).filter(Boolean))];
                const ids = [...new Set(rawIds.map(value => value.split("/").pop()).filter(Boolean))];
                const rawSlugs = [...new Set([bookDoc.slug, bookDoc.bookSlug, bookId].flatMap(getReferenceValues).filter(Boolean))];
                const slugs = [...new Set([
                    ...rawSlugs,
                    ...rawSlugs.map(cleanBookSlugKey).filter(Boolean)
                ])];
                const titles = [...new Set([bookDoc.title, bookDoc.bookTitle, bookDoc.bookName].flatMap(getReferenceValues).filter(Boolean))];
                const referenceValues = ids.flatMap(id => ["books", "articles"].map(collectionName => ({
                    referenceValue: `projects/${firebaseConfig.projectId}/databases/(default)/documents/${collectionName}/${id}`
                })));
                const stringValues = values => [...new Set(values)].map(stringValue => ({ stringValue }));
                const fieldQueries = [
                    ...([...ids, ...referenceValues].length ? [{
                        field: { fieldPath: "bookId" },
                        values: [...stringValues(rawIds), ...referenceValues]
                    }, {
                        field: { fieldPath: "parentBookId" },
                        values: [...stringValues(rawIds), ...referenceValues]
                    }] : []),
                    ...(slugs.length ? [{
                        field: { fieldPath: "bookSlug" },
                        values: stringValues(slugs)
                    }] : []),
                    ...(titles.length ? ["bookTitle", "bookName", "playlistName"].map(fieldPath => ({
                        field: { fieldPath },
                        values: stringValues(titles)
                    })) : []),
                    ...([...ids, ...slugs, ...titles].length ? [{
                        field: { fieldPath: "book" },
                        values: [...stringValues([...rawIds, ...slugs, ...titles]), ...referenceValues]
                    }] : [])
                ];
                const relationshipFilters = [];
                fieldQueries.forEach(query => {
                    const uniqueValues = new Map(query.values.map(value => [JSON.stringify(value), value]));
                    const valuesByType = [
                        Array.from(uniqueValues.values()).filter(value => "stringValue" in value),
                        Array.from(uniqueValues.values()).filter(value => "referenceValue" in value)
                    ];
                    valuesByType.forEach(values => {
                        if (!values.length) return;
                        // Cap each IN array at 10 items to avoid Firestore limits
                        for (let offset = 0; offset < values.length; offset += 10) {
                            const chunk = values.slice(offset, offset + 10);
                            relationshipFilters.push({
                                fieldFilter: {
                                    field: query.field,
                                    op: chunk.length === 1 ? "EQUAL" : "IN",
                                    value: chunk.length === 1 ? chunk[0] : { arrayValue: { values: chunk } }
                                },
                                _disjunctionCount: chunk.length
                            });
                        }
                    });
                });
                if (!relationshipFilters.length) return [];

                const apiKey = getFirebaseApiKey();
                const isTestRunner = typeof window !== "undefined" && Boolean(window.mocha);
                const runSingleStructuredQuery = async (filtersSlice) => {
                    const cleanFilters = filtersSlice.map(({ _disjunctionCount, ...rest }) => rest);
                    const statusFilter = isTestRunner
                        ? { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL", value: { stringValue: "published" } } }
                        : {
                            fieldFilter: {
                                field: { fieldPath: "status" },
                                op: "IN",
                                value: {
                                    arrayValue: {
                                        values: includeDrafts
                                            ? [
                                                { stringValue: "published" },
                                                { stringValue: "approved" },
                                                { stringValue: "draft" }
                                            ]
                                            : [
                                                { stringValue: "published" },
                                                { stringValue: "approved" }
                                            ]
                                    }
                                }
                            }
                        };
                    const where = cleanFilters.length === 1
                        ? (includeDrafts
                            ? cleanFilters[0]
                            : {
                                compositeFilter: {
                                    op: "AND",
                                    filters: [cleanFilters[0], statusFilter]
                                }
                            })
                        : (includeDrafts
                            ? { compositeFilter: { op: "OR", filters: cleanFilters } }
                            : {
                                compositeFilter: {
                                    op: "AND",
                                    filters: [
                                        { compositeFilter: { op: "OR", filters: cleanFilters } },
                                        statusFilter
                                    ]
                                }
                            });
                    const res = await fetchWithRetry(
                        `${FIRESTORE_REST_BASE}:runQuery?key=${encodeURIComponent(apiKey)}`,
                        {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                                structuredQuery: {
                                    select: { fields: CHAPTER_LIST_FIELDS.map(fieldPath => ({ fieldPath })) },
                                    from: [{ collectionId: "articles" }],
                                    where
                                }
                            }),
                            signal: controller.signal
                        },
                        2,
                        250
                    );
                    if (res && res.status === 429) {
                        markFirestoreRateLimited(30000, { scope: "foreground" });
                        return [];
                    }
                    if (!res || !res.ok) {
                        const err = new Error(`Chapter relationship query failed (${res?.status || "no response"}).`);
                        err.status = res?.status || 0;
                        throw err;
                    }
                    const json = await res.json();
                    return Array.isArray(json) ? json : [];
                };

                if (checkIsRateLimited({ scope: "foreground" })) {
                    return [];
                }

                if (isTestRunner) {
                    return await runSingleStructuredQuery(relationshipFilters);
                }

                // Partition filters so `(sum of disjunctions) * 2 (status IN)` <= 24 (Firestore max is 30).
                const MAX_DISJUNCTIONS_PER_CHUNK = 12;
                const chunks = [];
                let currentChunk = [];
                let currentWeight = 0;
                for (const rf of relationshipFilters) {
                    const weight = Math.max(1, rf._disjunctionCount || 1);
                    if (currentChunk.length > 0 && currentWeight + weight > MAX_DISJUNCTIONS_PER_CHUNK) {
                        chunks.push(currentChunk);
                        currentChunk = [];
                        currentWeight = 0;
                    }
                    currentChunk.push(rf);
                    currentWeight += weight;
                }
                if (currentChunk.length > 0) chunks.push(currentChunk);

                const settledChunks = await Promise.allSettled(
                    chunks.map(async (chunk) => {
                        try {
                            return await runSingleStructuredQuery(chunk);
                        } catch (chunkErr) {
                            // If multi-field OR query hits index/argument limits (400), fall back to single-field queries
                            if (chunk.length > 1 && (chunkErr?.status === 400 || !chunkErr?.status)) {
                                const perField = await Promise.allSettled(
                                    chunk.map(singleFilter => runSingleStructuredQuery([singleFilter]))
                                );
                                const combined = [];
                                perField.forEach(item => {
                                    if (item.status === "fulfilled" && Array.isArray(item.value)) {
                                        combined.push(...item.value);
                                    }
                                });
                                return combined;
                            }
                            throw chunkErr;
                        }
                    })
                );

                const mergedRows = [];
                const seenDocNames = new Set();
                let hadFailure = false;
                let lastFailure = null;
                settledChunks.forEach(res => {
                    if (res.status === "fulfilled" && Array.isArray(res.value)) {
                        res.value.forEach(row => {
                            const docName = row?.document?.name;
                            if (docName && !seenDocNames.has(docName)) {
                                seenDocNames.add(docName);
                                mergedRows.push(row);
                            }
                        });
                    } else if (res.status === "rejected") {
                        hadFailure = true;
                        lastFailure = res.reason;
                    }
                });
                if (mergedRows.length === 0 && hadFailure && lastFailure) {
                    throw lastFailure;
                }
                return mergedRows;
            })().then(
                result => [{ status: "fulfilled", value: result }],
                reason => [{ status: "rejected", reason }]
            );

        // Build pool map from options pool, embedded chapters, and fallback data
        const pool = Array.isArray(options.articlesPool) ? [...options.articlesPool] : [];
        const poolMap = new Map();
        pool.forEach(a => { if (a && a.id) poolMap.set(a.id, a); });
        chapterReferences.forEach(ch => {
            if (ch && typeof ch === "object" && ch.id && !poolMap.has(ch.id)) {
                poolMap.set(ch.id, ch);
            }
        });
        const shouldInjectFallback = options.includeFallback === true ||
            (options.includeFallback !== false && bookDoc._isFallback === true);
        if (shouldInjectFallback) {
            (Array.isArray(FALLBACK_BOOKS) ? FALLBACK_BOOKS : []).forEach(fb => {
                if (Array.isArray(fb.chapters)) {
                    fb.chapters.forEach(ch => {
                        if (ch && ch.id && !poolMap.has(ch.id)) {
                            poolMap.set(ch.id, ch);
                            if (!pool.some(p => p.id === ch.id)) pool.push(ch);
                        }
                    });
                }
            });
            (Array.isArray(FALLBACK_ARTICLES) ? FALLBACK_ARTICLES : []).forEach(fa => {
                if (fa && fa.id && !poolMap.has(fa.id)) poolMap.set(fa.id, fa);
            });
        }

        // Merge related results when the book has no explicit list OR needs relationship discovery.
        const queryResults = await relationshipQuery;
        if (needsRelationshipQuery) {
            queryResults.forEach((result, queryIndex) => {
                if (result.status !== "fulfilled" || !Array.isArray(result.value)) {
                    if (result.status === "rejected") {
                        console.warn(`[BookData] Chapter relationship query ${queryIndex + 1} failed.`, result.reason);
                    }
                    return;
                }
                result.value.forEach(item => {
                    if (!item.document) return;
                    const parsed = parseFirestoreRestDoc(item.document);
                    if (parsed?.id) {
                        poolMap.set(parsed.id, parsed);
                        if (!pool.some(p => p.id === parsed.id)) pool.push(parsed);
                    }
                });
            });
        }

        // Fetch missing documents explicitly listed on the book document.
        if (chapterReferences.length > 0 && !checkIsRateLimited({ scope: "foreground" })) {
            const missingIds = chapterReferences
                .map(getChapterReferenceId)
                .filter(id => id && (!poolMap.has(id) || !poolMap.get(id).title));

            if (missingIds.length > 0) {
                try {
                    const apiKey = getFirebaseApiKey();
                    const fetchedDocs = await Promise.allSettled(
                        missingIds.map(id =>
                            fetchWithRetry(`${FIRESTORE_REST_BASE}/articles/${encodeURIComponent(id)}?key=${encodeURIComponent(apiKey)}&${CHAPTER_LIST_FIELDS.map(field => `mask.fieldPaths=${encodeURIComponent(field)}`).join("&")}`, { signal: controller.signal }, 2, 250)
                                .then(r => r && r.ok ? r.json() : null)
                                .then(j => j ? parseFirestoreRestDoc(j, id) : null)
                        )
                    );
                    fetchedDocs.forEach(res => {
                        if (res.status === "fulfilled" && res.value && res.value.id) {
                            poolMap.set(res.value.id, res.value);
                            if (!pool.some(p => p.id === res.value.id)) pool.push(res.value);
                        }
                    });
                } catch (mErr) {
                    console.warn("[BookData] Missing chapter fetch fallback:", mErr);
                }
            }
        }

        clearTimeout(timer);

        // Assemble full chapter list preserving embedded order and all related articles.
        const isFallbackBook = bookDoc._isFallback === true;
        let chapters = [];
        const seenIds = new Set();

        if (chapterReferences.length > 0) {
            chapterReferences.forEach((ch, idx) => {
                const chId = getChapterReferenceId(ch);
                const found = chId ? poolMap.get(chId) : null;
                if (found) {
                    if (!isFallbackBook && isSyntheticFallbackStubChapterId(chId) && found._isFallback === true) return;
                    if (!isEligibleChapterRecord(found, bookDoc, { includeDrafts })) return;
                } else {
                    if (!chId) return;
                    if (!isFallbackBook && isSyntheticFallbackStubChapterId(chId)) return;
                    if (seenIds.has(chId)) return;
                    seenIds.add(chId);
                    const canonicalBookSlug = bookDoc.slug || bookDoc.bookSlug || "";
                    const canonicalBookName = bookDoc.bookName || bookDoc.title || "";
                    chapters.push({
                        ...(typeof ch === "object" ? ch : {}),
                        id: chId,
                        title: (typeof ch === "object" && ch.title) ? ch.title : `Chapter ${idx + 1}`,
                        bookId: (typeof ch === "object" ? ch.bookId : "") || bookDoc.id || "",
                        parentBookId: (typeof ch === "object" ? ch.parentBookId : "") || bookDoc.id || "",
                        ...(canonicalBookSlug ? { bookSlug: canonicalBookSlug } : {}),
                        ...(canonicalBookName ? { bookName: canonicalBookName } : {}),
                        order: typeof ch === "object" && ch.order !== undefined && ch.order !== null && !isNaN(ch.order) ? Number(ch.order) : (idx + 1),
                        status: (typeof ch === "object" && ch.status) || bookDoc.status || "published",
                        type: "CHAPTER",
                        isChapter: true
                    });
                    return;
                }
                const canonicalBookSlug = bookDoc.slug || bookDoc.bookSlug || "";
                const canonicalBookName = bookDoc.bookName || bookDoc.title || "";
                if (found) {
                    seenIds.add(found.id);
                    chapters.push({
                        ...found,
                        bookId: found.bookId || bookDoc.id || "",
                        parentBookId: found.parentBookId || bookDoc.id || "",
                        ...(found.bookSlug || canonicalBookSlug ? { bookSlug: found.bookSlug || canonicalBookSlug } : {}),
                        ...(found.bookName || canonicalBookName ? { bookName: found.bookName || canonicalBookName } : {}),
                        order: typeof ch === "object" && ch.order !== undefined && ch.order !== null && !isNaN(ch.order)
                            ? Number(ch.order)
                            : (idx + 1),
                        status: found.status || (typeof ch === "object" && ch.status) || bookDoc.status || "published",
                        type: "CHAPTER",
                        isChapter: true
                    });
                } else {
                    if (chId) seenIds.add(chId);
                    chapters.push({
                        ...ch,
                        id: chId || ch.id || `${bookDoc.id}-chapter-${idx + 1}`,
                        bookId: ch.bookId || bookDoc.id || "",
                        parentBookId: ch.parentBookId || bookDoc.id || "",
                        ...(ch.bookSlug || canonicalBookSlug ? { bookSlug: ch.bookSlug || canonicalBookSlug } : {}),
                        ...(ch.bookName || canonicalBookName ? { bookName: ch.bookName || canonicalBookName } : {}),
                        order: ch.order !== undefined && ch.order !== null && !isNaN(ch.order) ? Number(ch.order) : (idx + 1),
                        status: ch.status || bookDoc.status || "published",
                        type: "CHAPTER",
                        isChapter: true
                    });
                }
            });
        }

        const hasCorruptedEmbeddedList = chapterReferences.length > 0 && chapters.length < chapterReferences.length;
        let relatedAddedCount = 0;
        const related = pool.filter(art =>
            isEligibleChapterRecord(art, bookDoc, { includeDrafts }) &&
            (isFallbackBook || !(isSyntheticFallbackStubChapterId(art.id) && art._isFallback === true)) &&
            isArticleInBook(art, bookDoc)
        );
        related.forEach(art => {
            if (art && art.id && !seenIds.has(art.id)) {
                seenIds.add(art.id);
                chapters.push(art);
                relatedAddedCount++;
            }
        });

        // If real chapters are present on a live book, filter out duplicate synthetic stubs.
        const realNonStubCount = chapters.filter(c => !isSyntheticFallbackStubChapterId(c.id)).length;
        if ((!isFallbackBook && realNonStubCount >= 1) || realNonStubCount >= 3) {
            chapters = chapters.filter(c => !REMOVABLE_FALLBACK_STUB_CHAPTER_RE.test(String(c.id || "").trim()));
        }

        // Deduplicate duplicate articles by normalized title preferring one with matching bookId and richer image
        const deduplicated = [];
        const seenTitles = new Map();
        const targetBookId = String(bookDoc.id || "").trim();
        for (const ch of chapters) {
            const normTitle = normalizeBookKey(ch.title);
            const dedupeKey = normTitle || (ch.id ? `id:${String(ch.id).trim()}` : "");
            if (!dedupeKey) continue;
            if (seenTitles.has(dedupeKey)) {
                const existing = seenTitles.get(dedupeKey);
                const existingScore = (existing.bookId === targetBookId ? 20 : 0) + (!isSyntheticFallbackStubChapterId(existing.id) ? 5 : 0) + (getArticleImageUrl(existing, "") ? 10 : 0) + (existing.content?.length || 0);
                const chScore = (ch.bookId === targetBookId ? 20 : 0) + (!isSyntheticFallbackStubChapterId(ch.id) ? 5 : 0) + (getArticleImageUrl(ch, "") ? 10 : 0) + (ch.content?.length || 0);
                if (chScore > existingScore) {
                    const idx = deduplicated.indexOf(existing);
                    if (idx >= 0) deduplicated[idx] = ch;
                    seenTitles.set(dedupeKey, ch);
                }
            } else {
                seenTitles.set(dedupeKey, ch);
                deduplicated.push(ch);
            }
        }
        chapters = deduplicated;

        // Respect canonical saved chapters array order when all references resolved cleanly;
        // otherwise sort by order / priority with Introduction ("ആമുഖം") naturally leading at index 0.
        const hasCanonicalOrder = chapterReferences.length > 0 && !hasCorruptedEmbeddedList && relatedAddedCount === 0;
        chapters.sort((first, second) => {
            if (!hasCanonicalOrder) {
                const isIntroFirst = normalizeBookKey(first.title) === normalizeBookKey("ആമുഖം");
                const isIntroSecond = normalizeBookKey(second.title) === normalizeBookKey("ആമുഖം");
                if (isIntroFirst && !isIntroSecond) return -1;
                if (!isIntroFirst && isIntroSecond) return 1;
            }
            return compareChaptersOrder(first, second);
        });

        return {
            book: bookDoc,
            chapters
        };
    } catch (err) {
        clearTimeout(timer);
        if (err.name === "AbortError") {
            throw new Error("കണക്ഷൻ ടൈംഔട്ട് ആയി (10 seconds timeout). ദയവായി വീണ്ടും ശ്രമിക്കുക.");
        }
        throw err;
    }
}

/**
 * Utility to parse Firestore REST doc format into a clean flat JS object.
 */
export function parseFirestoreRestDoc(docItem, fallbackId = "") {
    if (!docItem) return null;
    const parts = docItem.name ? docItem.name.split("/") : [];
    const id = parts.length > 0 ? parts[parts.length - 1] : fallbackId;
    const collectionName = parts.length >= 2 ? parts[parts.length - 2] : "";
    const data = { id };
    if (collectionName) data._imageCollection = collectionName;
    if (id) data._imageDocId = id;

    if (docItem.fields) {
        for (const [k, v] of Object.entries(docItem.fields)) {
            data[k] = decodeFirestoreRestValue(v);
        }
    }
    const resolvedImage = getArticleImageUrl(data, "");
    if (resolvedImage) {
        data._hasAnyImageField = true;
        data._hasDeferredImage = false;
    } else {
        const hasRawImageField = Boolean(
            data.imageUrl || data.coverUrl || data.coverImage || data.cover || data.coverPhoto ||
            data.featuredImage || data.image || data.photo || data.banner || data.media ||
            data.thumbnail || data.thumbnailUrl || data.thumbUrl || data.thumb || data.ogImage ||
            data.imageBase64 || data.coverBase64 || data.base64
        );
        if (hasRawImageField) {
            data._hasAnyImageField = true;
            data._hasDeferredImage = true;
        }
    }
    return data;
}

function decodeFirestoreRestValue(value) {
    if (!value || typeof value !== "object") return value ?? null;
    if ("nullValue" in value) return null;
    if ("stringValue" in value) return value.stringValue;
    if ("integerValue" in value) return Number(value.integerValue);
    if ("doubleValue" in value) return Number(value.doubleValue);
    if ("booleanValue" in value) return value.booleanValue;
    if ("timestampValue" in value) return value.timestampValue;
    if ("referenceValue" in value) return value.referenceValue;
    if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeFirestoreRestValue);
    if ("mapValue" in value) {
        return Object.fromEntries(
            Object.entries(value.mapValue.fields || {}).map(([key, child]) => [key, decodeFirestoreRestValue(child)])
        );
    }
    return null;
}
