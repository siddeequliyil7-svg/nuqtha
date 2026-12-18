/**
 * NUQTHA — Admin Article Edit Hydration, Alias Resolution & Update Payload Helpers
 */

import { extractArticleContent, normalizeArticleDoc, sanitizeUrl } from "../schema-validator.js";

const COUNTER_FIELDS = [
    "views",
    "viewCount",
    "uniqueViewers",
    "viewCountUnique",
    "readCount",
    "likes",
    "commentsCount"
];

export function resolveEditableArticleRecord(rawFirestoreDoc = null, fallbackRecord = null, articleId = "") {
    const raw = rawFirestoreDoc && typeof rawFirestoreDoc === "object" ? rawFirestoreDoc : {};
    const fallback = fallbackRecord && typeof fallbackRecord === "object" ? fallbackRecord : {};
    const id = String(articleId || raw.id || fallback.id || "").trim();

    const resolvedContent = extractArticleContent(raw) || extractArticleContent(fallback) || "";
    const resolvedAudioUrl = sanitizeUrl(
        raw.audioUrl || raw.audio || fallback.audioUrl || fallback.audio || "",
        ""
    );

    const mergedRaw = {
        ...fallback,
        ...raw,
        id,
        ...(resolvedContent ? { content: resolvedContent } : {}),
        ...(resolvedAudioUrl ? { audioUrl: resolvedAudioUrl } : {})
    };

    const normalized = normalizeArticleDoc(mergedRaw, id);
    if (resolvedContent && !normalized.content) {
        normalized.content = resolvedContent;
    }
    if (resolvedAudioUrl && !normalized.audioUrl) {
        normalized.audioUrl = resolvedAudioUrl;
    }

    // Preserve counters and timestamps alongside normalized fields
    const preservedExtras = {};
    for (const field of COUNTER_FIELDS) {
        const val = raw[field] !== undefined ? raw[field] : fallback[field];
        if (val !== undefined && val !== null) {
            preservedExtras[field] = val;
        }
    }
    const createdAt = raw.createdAt ?? fallback.createdAt ?? normalized.createdAt ?? null;

    return {
        ...normalized,
        ...preservedExtras,
        createdAt,
        categorySlug: String(raw.categorySlug || fallback.categorySlug || normalized.categorySlug || ""),
        __adminCollection: raw.__adminCollection || fallback.__adminCollection || "articles",
        _rawContentSource: resolvedContent
    };
}

export async function fetchFullArticleForEdit({
    id,
    fallbackRecord = null,
    db,
    docFn,
    getDocFn
} = {}) {
    const cleanId = String(id || "").trim();
    if (!cleanId) return null;

    let rawFirestoreDoc = null;
    if (db && typeof docFn === "function" && typeof getDocFn === "function") {
        const preferredCollection = fallbackRecord?.__adminCollection === "books" ? "books" : "articles";
        const collectionsToTry = preferredCollection === "books" ? ["books", "articles"] : ["articles", "books"];
        for (const colName of collectionsToTry) {
            try {
                const snap = await getDocFn(docFn(db, colName, cleanId));
                if (snap && typeof snap.exists === "function" && snap.exists()) {
                    const data = snap.data() || {};
                    const candidate = {
                        ...data,
                        id: snap.id || cleanId,
                        __adminCollection: colName
                    };
                    if (!rawFirestoreDoc) {
                        rawFirestoreDoc = candidate;
                        if (extractArticleContent(rawFirestoreDoc)) {
                            break;
                        }
                    } else {
                        const extraContent = extractArticleContent(candidate);
                        const extraAudio = sanitizeUrl(candidate.audioUrl || candidate.audio || "", "");
                        rawFirestoreDoc = {
                            ...candidate,
                            ...rawFirestoreDoc,
                            ...(extraContent && !extractArticleContent(rawFirestoreDoc) ? { content: extraContent } : {}),
                            ...(extraAudio && !sanitizeUrl(rawFirestoreDoc.audioUrl || rawFirestoreDoc.audio || "", "")
                                ? { audioUrl: extraAudio }
                                : {}),
                            __adminCollection: rawFirestoreDoc.__adminCollection
                        };
                        if (extractArticleContent(rawFirestoreDoc)) {
                            break;
                        }
                    }
                }
            } catch (err) {
                console.warn(`[NUQTHA ADMIN] Full Firestore fetch for ${colName}/${cleanId} failed; using fallback if available.`, err?.code || "", err?.message || err);
            }
        }
    }

    if (!rawFirestoreDoc && !fallbackRecord) {
        return null;
    }

    return resolveEditableArticleRecord(rawFirestoreDoc, fallbackRecord, cleanId);
}

export function hydrateArticleContentTextarea(
    contentInput,
    nextContent,
    {
        editingId = "",
        activeEditingId = "",
        force = false
    } = {}
) {
    if (!contentInput) return "";
    if (editingId && activeEditingId && editingId !== activeEditingId) {
        return String(contentInput.value || "");
    }
    const resolved = typeof nextContent === "string" ? nextContent : "";
    const currentVal = String(contentInput.value || "");
    if (!force && !resolved && currentVal.trim().length > 0) {
        return currentVal;
    }
    contentInput.value = resolved;
    if (typeof contentInput.dispatchEvent === "function" && typeof Event === "function") {
        contentInput.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return resolved;
}

export function buildArticleUpdatePayload({
    sanitized,
    existingArticle = null,
    existingRawDoc = null,
    typedExcerpt = "",
    selectedCategory = null,
    existingCategory = { id: "", label: "" },
    imageFields = {},
    contentStatus = "published",
    serverTimestampVal
} = {}) {
    const baseDoc = existingRawDoc && typeof existingRawDoc === "object"
        ? existingRawDoc
        : (existingArticle && typeof existingArticle === "object" ? existingArticle : {});

    const payload = {
        ...sanitized,
        content: sanitized?.content || extractArticleContent(baseDoc) || "",
        category: selectedCategory?.slug || existingCategory?.label || sanitized?.category || "HISTORY",
        categoryId: selectedCategory?.slug ||
            baseDoc?.categoryId ||
            baseDoc?.categorySlug ||
            existingCategory?.id ||
            sanitized?.categoryId ||
            "",
        ...(selectedCategory
            ? { categorySlug: selectedCategory.slug }
            : baseDoc?.categorySlug
                ? { categorySlug: baseDoc.categorySlug }
                : existingCategory?.id
                    ? { categorySlug: existingCategory.id }
                    : {}),
        hasCustomExcerpt: Boolean(typedExcerpt),
        storedExcerpt: typedExcerpt,
        excerpt: typedExcerpt,
        ...imageFields,
        publishedAt: contentStatus === "published" ? serverTimestampVal : null,
        updatedAt: serverTimestampVal
    };

    // Never overwrite immutable createdAt or live engagement counters on update
    delete payload.createdAt;
    for (const field of COUNTER_FIELDS) {
        delete payload[field];
    }

    return payload;
}

export function buildUpdatedArticleLocalRecord({
    previousRecord = null,
    existingRawDoc = null,
    updatePayload = {},
    editingArticleId = ""
} = {}) {
    const prev = previousRecord && typeof previousRecord === "object" ? previousRecord : {};
    const raw = existingRawDoc && typeof existingRawDoc === "object" ? existingRawDoc : {};
    const preservedCreatedAt = raw.createdAt ?? prev.createdAt ?? null;
    const preservedCounters = {};
    for (const field of COUNTER_FIELDS) {
        const val = prev[field] !== undefined ? prev[field] : raw[field];
        if (val !== undefined && val !== null) {
            preservedCounters[field] = val;
        }
    }

    return {
        ...raw,
        ...prev,
        ...updatePayload,
        ...preservedCounters,
        ...(preservedCreatedAt !== null ? { createdAt: preservedCreatedAt } : {}),
        id: editingArticleId || prev.id || raw.id || "",
        __adminCollection: "articles",
        updatedAt: new Date()
    };
}
