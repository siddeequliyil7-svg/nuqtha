import { isExcludedPublicRecord, isPubliclyPublished } from "./js/public-status.js";

const SYNTHETIC_STUB_CHAPTER_ID_RE = /^(?:khilaafath-ch[1-9]|abbasiyya-genesis|golden-age-baghdad|baytul-hikmah|umaviyya-foundation|damascus-era|woman-king|rashida-abubakr|rashida-umar)$/i;
const REMOVABLE_STUB_CHAPTER_ID_RE = /^(?:abbasiyya-genesis|golden-age-baghdad|baytul-hikmah|umaviyya-foundation|damascus-era|woman-king|rashida-abubakr|rashida-umar)$/i;

function foldMalayalamChillus(text) {
    return String(text || "")
        .replace(/\u0D7A/g, "\u0D23\u0D4D")
        .replace(/\u0D7B/g, "\u0D28\u0D4D")
        .replace(/\u0D7C/g, "\u0D30\u0D4D")
        .replace(/\u0D7D/g, "\u0D32\u0D4D")
        .replace(/\u0D7E/g, "\u0D33\u0D4D")
        .replace(/\u0D7F/g, "\u0D15\u0D4D");
}

function normalizeBookName(value) {
    return foldMalayalamChillus(String(value || "").normalize("NFC"))
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");
}

function cleanBookSlug(value) {
    let text = String(value || "").trim();
    try { text = decodeURIComponent(text); } catch (_) {}
    return normalizeBookName(text)
        .replace(/^\/+|\/+$/g, "")
        .replace(/^(?:book|story)\//i, "")
        .replace(/^\/+|\/+$/g, "");
}

function chapterReferenceId(reference) {
    if (typeof reference === "string") return reference.split("/").pop();
    if (!reference || typeof reference !== "object") return "";
    return String(reference.articleId || reference.id || reference.docId || reference.reference || "").split("/").pop();
}

function scoreBookRichness(record) {
    if (!record || typeof record !== "object") return 0;
    let score = 0;
    if (record._isFallback !== true) score += 25;
    const cover = String(
        record.imageUrl || record.coverUrl || record.coverImage || record.cover ||
        record.thumbnailUrl || record.thumbnail || record.thumbUrl || record.thumb || ""
    ).trim();
    if (cover && !cover.includes("placeholder.svg")) score += 40;
    if (Array.isArray(record.chapters) && record.chapters.length > 0) score += 10;
    else if (Array.isArray(record.articleIds) && record.articleIds.length > 0) score += 8;
    if (String(record.content || record.introduction || record.intro || record.excerpt || "").trim().length > 20) score += 15;
    if (record.id === "CCReELqC4iHBquoiwEPf") score -= 100;
    return score;
}

function mergeSingleBook(existing, incoming) {
    const existingMs = timestampMillis(existing?.updatedAt || existing?.publishedAt || existing?.createdAt);
    const incomingMs = timestampMillis(incoming?.updatedAt || incoming?.publishedAt || incoming?.createdAt);
    let existingWins;
    if (existing?._isFallback === true && incoming?._isFallback !== true) {
        existingWins = false;
    } else if (incoming?._isFallback === true && existing?._isFallback !== true) {
        existingWins = true;
    } else if (incomingMs !== existingMs) {
        existingWins = existingMs > incomingMs;
    } else {
        existingWins = scoreBookRichness(existing) >= scoreBookRichness(incoming);
    }
    const primary = existingWins ? existing : incoming;
    const secondary = existingWins ? incoming : existing;
    const pick = (...vals) => vals.find(v => typeof v === "string" ? Boolean(v.trim()) && !v.includes("placeholder.svg") : Boolean(v));
    const mergedIds = Array.from(new Set([
        existing?.id,
        incoming?.id,
        ...(Array.isArray(existing?._mergedBookIds) ? existing._mergedBookIds : []),
        ...(Array.isArray(incoming?._mergedBookIds) ? incoming._mergedBookIds : [])
    ].filter(Boolean)));
    const primaryHasExplicitChapters = primary._hasExplicitChaptersField === true || Object.prototype.hasOwnProperty.call(primary, "chapters");
    const chapters = primary._isFallback !== true && primaryHasExplicitChapters
        ? (Array.isArray(primary.chapters) ? primary.chapters : [])
        : (Array.isArray(primary.chapters) && primary.chapters.length > 0
            ? primary.chapters
            : (Array.isArray(secondary.chapters) ? secondary.chapters : []));
    return {
        ...secondary,
        ...primary,
        ...(mergedIds.length > 1 ? { _mergedBookIds: mergedIds } : {}),
        imageUrl: pick(primary.imageUrl, primary.coverUrl, primary.coverImage, primary.cover, secondary.imageUrl, secondary.coverUrl, secondary.coverImage, secondary.cover) || "",
        coverUrl: pick(primary.coverUrl, primary.imageUrl, secondary.coverUrl, secondary.imageUrl) || "",
        coverImage: pick(primary.coverImage, primary.imageUrl, secondary.coverImage, secondary.imageUrl) || "",
        thumbnailUrl: pick(primary.thumbnailUrl, primary.thumbnail, secondary.thumbnailUrl, secondary.thumbnail, primary.imageUrl, secondary.imageUrl) || "",
        chapters,
        type: "BOOK",
        isBook: true
    };
}

export function mergeBookRecords(articleRecords, bookRecords) {
    const items = Array.isArray(articleRecords) ? [...articleRecords] : [];
    if (!Array.isArray(bookRecords)) return items;

    bookRecords.forEach(book => {
        if (!book) return;
        const normalizedBookName = normalizeBookName(book.title || book.bookName);
        const dupIndex = items.findIndex(item => {
            const type = String(item?.type || "").toUpperCase();
            const isBook = type === "BOOK" || type === "FREE" || type === "PREMIUM" || item?.isBook === true;
            if (!isBook) return false;
            return item.id === book.id ||
                (book.slug && item.slug && item.slug === book.slug) ||
                (normalizedBookName && normalizeBookName(item.title || item.bookName) === normalizedBookName);
        });
        if (dupIndex === -1) {
            items.push({
                ...book,
                type: "BOOK",
                isBook: true,
                _sourceCollection: "books"
            });
        } else {
            items[dupIndex] = mergeSingleBook(items[dupIndex], {
                ...book,
                type: "BOOK",
                isBook: true,
                _sourceCollection: "books"
            });
        }
    });

    return items;
}

export function getBookChapterIds(books) {
    const chapterIds = new Set();
    if (!Array.isArray(books)) return chapterIds;

    books.forEach(book => {
        if (!book) return;
        const type = String(book.type || "").toUpperCase();
        if (type !== "BOOK" && type !== "FREE" && type !== "PREMIUM" && book.isBook !== true) return;

        const references = [
            ...(Array.isArray(book.chapters) ? book.chapters : []),
            ...(Array.isArray(book.articleIds) ? book.articleIds : [])
        ];
        references.forEach(reference => {
            const id = chapterReferenceId(reference);
            if (id && id !== book.id) chapterIds.add(id);
        });
    });

    return chapterIds;
}

function timestampMillis(value) {
    if (!value) return 0;
    if (typeof value.toMillis === "function") return value.toMillis();
    if (typeof value.seconds === "number") return value.seconds * 1000;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function hasConflictingExplicitBook(article, book) {
    if (!article || !book) return false;
    const altIds = Array.isArray(book._mergedBookIds) ? book._mergedBookIds : [];
    const targetIds = new Set([book.id, book.bookId, book.docId, book.documentId, ...altIds].map(v => String(v || "").trim()).filter(Boolean));
    const targetNames = new Set([book.slug, book.bookSlug, book.title, book.bookName].flatMap(v => [normalizeBookName(v), cleanBookSlug(v)]).filter(Boolean));
    const explicitBookSlug = cleanBookSlug(article.bookSlug);
    const targetSlugs = [book.slug, book.bookSlug, book.id, ...altIds].flatMap(v => [normalizeBookName(v), cleanBookSlug(v)]).filter(Boolean);

    // If the article explicitly specifies a bookSlug, that takes precedence
    if (explicitBookSlug && targetSlugs.length > 0) {
        if (!targetSlugs.includes(explicitBookSlug)) {
            return true;
        }
        // Explicitly matches this target book by slug (e.g. Umayyad chapters cross-linked to Abbasid ID)
        return false;
    }

    const explicitIds = [article.bookId, article.parentBookId]
        .map(v => chapterReferenceId(v) || normalizeBookName(v))
        .filter(Boolean);
    if (explicitIds.length > 0 && !explicitIds.some(id => targetIds.has(id) || targetNames.has(normalizeBookName(id)) || targetNames.has(cleanBookSlug(id)))) {
        return true;
    }
    return false;
}

function isJunkChapterDoc(article) {
    if (!article || typeof article !== "object") return true;
    const hasTitleProp = Object.prototype.hasOwnProperty.call(article, "title") && article.title !== undefined && article.title !== null;
    if (hasTitleProp) {
        const title = String(article.title).trim();
        if (!title || /^[\s.\-–—_…•·]+$/.test(title)) return true;
        if (title.length < 2 && (!article.content || article.content.length < 20)) return true;
        return false;
    }
    return !article.id && !article.slug;
}

export function getBookChapters(book, articles = [], options = {}) {
    if (!book || !Array.isArray(articles)) return [];

    const includeDrafts = options?.includeDrafts === true;
    const isFallbackBook = book._isFallback === true;
    const altIds = Array.isArray(book._mergedBookIds) ? book._mergedBookIds : [];
    const targetIdSet = new Set([book.id, book.bookId, ...altIds].map(v => String(v || "").trim()).filter(Boolean));
    const bookId = String(book.id || book.bookId || "").trim();
    const names = [book.bookName, book.title].map(normalizeBookName).filter(Boolean);
    const chapterOrders = new Map();
    const references = [
        ...(Array.isArray(book.chapters) ? book.chapters : []),
        ...(Array.isArray(book.articleIds) ? book.articleIds : [])
    ];

    for (const [index, reference] of references.entries()) {
        const id = chapterReferenceId(reference);
        if (id) {
            const order = Number(reference && typeof reference === "object" ? reference.order : NaN);
            chapterOrders.set(id, Number.isFinite(order) ? order : index + 1);
        }
    }

    let chapters = articles.filter(article => {
        if (!article || !article.id || article.id === book.id || article.type === "BOOK" || isJunkChapterDoc(article)) return false;
        if (isExcludedPublicRecord(article)) return false;
        if (!includeDrafts && !isPubliclyPublished(article)) return false;
        if (includeDrafts && String(article.status || "").trim().toLowerCase() === "deleted") return false;
        if (!isFallbackBook && SYNTHETIC_STUB_CHAPTER_ID_RE.test(String(article.id).trim()) && article._isFallback === true) return false;
        if (hasConflictingExplicitBook(article, book)) return false;
        if (chapterOrders.has(article.id)) return true;

        const linkedBookId = String(article.bookId || article.parentBookId || "").trim();
        if (linkedBookId && targetIdSet.has(linkedBookId)) return true;

        const explicitBookSlug = cleanBookSlug(article.bookSlug);
        const targetSlugs = [book.slug, book.bookSlug].map(cleanBookSlug).filter(Boolean);
        if (explicitBookSlug && targetSlugs.includes(explicitBookSlug)) return true;

        const linkedNames = [article.bookName, article.playlistName].map(normalizeBookName).filter(Boolean);
        return names.some(bookName => linkedNames.some(linkedName => linkedName === bookName));
    });

    const realNonStubCount = chapters.filter(c => !SYNTHETIC_STUB_CHAPTER_ID_RE.test(String(c.id || "").trim())).length;
    if ((!isFallbackBook && realNonStubCount >= 1) || realNonStubCount >= 3) {
        chapters = chapters.filter(c => !REMOVABLE_STUB_CHAPTER_ID_RE.test(String(c.id || "").trim()));
    }

    // Deduplicate duplicate articles with same title/slug preferring explicit bookId or richer content/image
    const deduplicated = [];
    const seenTitles = new Map();
    for (const ch of chapters) {
        const normTitle = normalizeBookName(ch.title);
        const dedupeKey = normTitle || (ch.id ? `id:${String(ch.id).trim()}` : "");
        if (!dedupeKey) continue;
        if (seenTitles.has(dedupeKey)) {
            const existing = seenTitles.get(dedupeKey);
            const existingScore = (existing.bookId === bookId ? 20 : 0) + (!SYNTHETIC_STUB_CHAPTER_ID_RE.test(String(existing.id || "").trim()) ? 5 : 0) + (existing.imageUrl ? 10 : 0) + (existing.content?.length || 0);
            const chScore = (ch.bookId === bookId ? 20 : 0) + (!SYNTHETIC_STUB_CHAPTER_ID_RE.test(String(ch.id || "").trim()) ? 5 : 0) + (ch.imageUrl ? 10 : 0) + (ch.content?.length || 0);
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

    return deduplicated.sort((first, second) => {
        // Introduction ("ആമുഖം") naturally sorts first
        const isIntroFirst = normalizeBookName(first.title) === normalizeBookName("ആമുഖം");
        const isIntroSecond = normalizeBookName(second.title) === normalizeBookName("ആമുഖം");
        if (isIntroFirst && !isIntroSecond) return -1;
        if (!isIntroFirst && isIntroSecond) return 1;

        const firstOrder = Number(first.order ?? chapterOrders.get(first.id) ?? first.priority ?? Number.MAX_SAFE_INTEGER);
        const secondOrder = Number(second.order ?? chapterOrders.get(second.id) ?? second.priority ?? Number.MAX_SAFE_INTEGER);
        if (firstOrder !== secondOrder) return firstOrder - secondOrder;
        return timestampMillis(second.createdAt) - timestampMillis(first.createdAt);
    });
}

export function getBookArticleLinkFields(book, fallbackName, order) {
    const chapterOrder = Number(order) || 1;
    const fields = {
        bookName: String(book?.bookName || book?.title || fallbackName || "").trim(),
        priority: chapterOrder,
        order: chapterOrder
    };
    const bookId = String(book?.id || book?.bookId || "").trim();
    if (bookId) fields.bookId = bookId;
    return fields;
}

export function decodeFirestoreValue(value) {
    if (!value || typeof value !== "object") return value;
    if ("nullValue" in value) return null;
    if ("stringValue" in value) return value.stringValue;
    if ("integerValue" in value) return Number(value.integerValue);
    if ("doubleValue" in value) return Number(value.doubleValue);
    if ("booleanValue" in value) return value.booleanValue;
    if ("timestampValue" in value) return value.timestampValue;
    if ("referenceValue" in value) return value.referenceValue;
    if ("bytesValue" in value) return value.bytesValue;
    if ("geoPointValue" in value) return value.geoPointValue;
    if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeFirestoreValue);
    if ("mapValue" in value) {
        return Object.fromEntries(Object.entries(value.mapValue.fields || {}).map(([key, fieldValue]) => [key, decodeFirestoreValue(fieldValue)]));
    }
    return value;
}

export function decodeFirestoreFields(fields = {}) {
    return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeFirestoreValue(value)]));
}
