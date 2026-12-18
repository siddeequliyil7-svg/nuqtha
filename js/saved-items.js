// Shared Saved Items state & synchronization helpers for NUQTHA

export const SAVED_IDS_KEY = "nuqtha_saved_books";
export const LEGACY_SAVED_ARTICLES_KEY = "nuqtha_saved_articles";
export const SAVED_ITEMS_MAP_KEY = "nuqtha_saved_items_v1";

function safeReadJson(key, fallback) {
    for (const storeName of ["localStorage", "sessionStorage"]) {
        try {
            const store = typeof globalThis !== "undefined" ? globalThis[storeName] : null;
            if (!store) continue;
            const raw = store.getItem(key);
            if (!raw) continue;
            return JSON.parse(raw);
        } catch (_) {}
    }
    return fallback;
}

function safeWriteJson(key, value) {
    const serialized = JSON.stringify(value);
    try {
        if (typeof globalThis !== "undefined" && globalThis.localStorage) {
            globalThis.localStorage.setItem(key, serialized);
            return true;
        }
    } catch (_) {
        try {
            if (typeof globalThis !== "undefined" && typeof globalThis.clearVolatileStorage === "function") {
                globalThis.clearVolatileStorage(globalThis.localStorage);
                globalThis.localStorage.setItem(key, serialized);
                return true;
            }
        } catch (_) {}
    }
    try {
        if (typeof globalThis !== "undefined" && globalThis.sessionStorage) {
            globalThis.sessionStorage.setItem(key, serialized);
            return true;
        }
    } catch (_) {}
    return false;
}

export function getLocalSavedIds() {
    const primary = safeReadJson(SAVED_IDS_KEY, []);
    const legacy = safeReadJson(LEGACY_SAVED_ARTICLES_KEY, []);
    const merged = [
        ...(Array.isArray(primary) ? primary : []),
        ...(Array.isArray(legacy) ? legacy : [])
    ]
        .map(id => String(id || "").trim())
        .filter(Boolean);
    return [...new Set(merged)];
}

export function getLocalSavedItemsMap() {
    const raw = safeReadJson(SAVED_ITEMS_MAP_KEY, {});
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

export function inferSavedItemType(record) {
    if (!record || typeof record !== "object") return "article";
    if (String(record.itemType || "").trim().toLowerCase() === "book") return "book";
    if (record.isChapter === true || record.bookId || record.parentBookId) return "article";
    const type = String(record.type || "").trim().toUpperCase();
    if (record.isBook === true || ["BOOK", "FREE", "PREMIUM"].includes(type)) return "book";
    return "article";
}

function stripHtmlSummary(html) {
    return String(html || "")
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 180);
}

export function buildSavedItemRecord(rawItem, catalogMatch = null, getImageUrl = null) {
    const source = { ...(catalogMatch || {}), ...(rawItem || {}) };
    const itemId = String(rawItem?.itemId || catalogMatch?.id || rawItem?.id || "").trim();
    const itemType = rawItem?.itemType === "book" || catalogMatch?.itemType === "book"
        ? "book"
        : inferSavedItemType(catalogMatch || rawItem);

    const resolvedCover = (() => {
        const direct = String(
            catalogMatch?.coverThumbUrl ||
            catalogMatch?.imageUrl ||
            catalogMatch?.coverImage ||
            rawItem?.coverThumbUrl ||
            rawItem?.imageUrl ||
            rawItem?.coverImage ||
            ""
        ).trim();
        if (typeof getImageUrl === "function") {
            return String(getImageUrl(catalogMatch || rawItem, direct) || direct || "").trim();
        }
        return direct;
    })();

    const rawTitle = String(catalogMatch?.title || rawItem?.title || "").trim();
    const cleanTitle = rawTitle && rawTitle !== "Saved Item" ? rawTitle : (rawTitle || "Untitled");
    const rawAuthor = String(catalogMatch?.author || rawItem?.author || "").trim();
    const cleanAuthor = rawAuthor || "NUQTHA";
    const rawCategory = String(catalogMatch?.category || rawItem?.category || "").trim();
    const slug = String(catalogMatch?.slug || rawItem?.slug || itemId).trim();
    const excerpt = String(catalogMatch?.excerpt || catalogMatch?.description || rawItem?.excerpt || "").trim() ||
        stripHtmlSummary(catalogMatch?.content || "");

    const savedAtMs = (() => {
        if (typeof rawItem?.savedAtMs === "number" && Number.isFinite(rawItem.savedAtMs)) return rawItem.savedAtMs;
        if (rawItem?.savedAt?.toMillis) return rawItem.savedAt.toMillis();
        if (typeof rawItem?.savedAt === "number") return rawItem.savedAt;
        const parsed = Date.parse(rawItem?.savedAt || "");
        return Number.isFinite(parsed) ? parsed : 0;
    })();

    return {
        itemId,
        itemType,
        slug,
        bookSlug: String(catalogMatch?.bookSlug || rawItem?.bookSlug || "").trim(),
        isChapter: Boolean(catalogMatch?.isChapter ?? rawItem?.isChapter),
        isBook: itemType === "book",
        type: itemType === "book" ? (catalogMatch?.type || "BOOK") : (catalogMatch?.type || rawItem?.type || ""),
        title: cleanTitle,
        author: cleanAuthor,
        category: rawCategory,
        coverThumbUrl: resolvedCover,
        excerpt,
        savedAtMs,
        rawRecord: catalogMatch || null,
        docId: String(rawItem?.id || rawItem?.docId || `${itemType}_${itemId}`).trim()
    };
}

export function updateSavedCounters(explicitCount = null) {
    const count = typeof explicitCount === "number" ? explicitCount : getLocalSavedIds().length;
    if (typeof document === "undefined") return count;

    const dropdownCountEl = document.getElementById("dropdown-saved-count");
    if (dropdownCountEl) dropdownCountEl.textContent = String(count);

    const drawerCountEl = document.getElementById("drawer-saved-count");
    if (drawerCountEl) {
        drawerCountEl.textContent = String(count);
        drawerCountEl.classList.toggle("hidden", count <= 0);
    }

    const profileCountEl = document.getElementById("profile-saved-count-val");
    if (profileCountEl) profileCountEl.textContent = String(count);

    return count;
}

export function saveLocalItemSnapshot(rawItem, getImageUrl = null) {
    const record = buildSavedItemRecord(rawItem, null, getImageUrl);
    if (!record.itemId) return null;

    const ids = getLocalSavedIds();
    if (!ids.includes(record.itemId)) {
        ids.unshift(record.itemId);
    }
    safeWriteJson(SAVED_IDS_KEY, ids);

    const map = getLocalSavedItemsMap();
    map[record.itemId] = {
        itemId: record.itemId,
        itemType: record.itemType,
        slug: record.slug,
        bookSlug: record.bookSlug,
        isChapter: record.isChapter,
        title: record.title,
        author: record.author,
        category: record.category,
        coverThumbUrl: record.coverThumbUrl,
        excerpt: record.excerpt,
        savedAtMs: record.savedAtMs || Date.now()
    };
    safeWriteJson(SAVED_ITEMS_MAP_KEY, map);
    updateSavedCounters(ids.length);

    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("nuqtha:saved-updated", { detail: { count: ids.length, itemId: record.itemId, saved: true } }));
    }
    return record;
}

export function removeLocalSavedItem(itemId) {
    const cleanId = String(itemId || "").trim();
    if (!cleanId) return getLocalSavedIds();

    const ids = getLocalSavedIds().filter(id => id !== cleanId);
    safeWriteJson(SAVED_IDS_KEY, ids);

    try {
        const legacy = safeReadJson(LEGACY_SAVED_ARTICLES_KEY, []);
        if (Array.isArray(legacy) && legacy.length > 0) {
            safeWriteJson(LEGACY_SAVED_ARTICLES_KEY, legacy.filter(id => String(id || "").trim() !== cleanId));
        }
    } catch (_) {}

    const map = getLocalSavedItemsMap();
    if (map[cleanId]) {
        delete map[cleanId];
        safeWriteJson(SAVED_ITEMS_MAP_KEY, map);
    }

    updateSavedCounters(ids.length);
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("nuqtha:saved-updated", { detail: { count: ids.length, itemId: cleanId, saved: false } }));
    }
    return ids;
}

export function toFirestoreSavedPayload(record, serverTimestamp) {
    return {
        itemType: record.itemType === "book" ? "book" : "article",
        itemId: String(record.itemId || "").slice(0, 128),
        slug: String(record.slug || record.itemId || "").slice(0, 200),
        title: String(record.title || "Untitled").slice(0, 300),
        author: String(record.author || "NUQTHA").slice(0, 150),
        coverThumbUrl: String(record.coverThumbUrl || "").slice(0, 2000),
        category: String(record.category || "").slice(0, 100),
        savedAt: typeof serverTimestamp === "function" ? serverTimestamp() : new Date().toISOString()
    };
}

export async function syncSavedItemToFirestore({ db, doc, setDoc, serverTimestamp }, uid, rawItem, getImageUrl = null) {
    if (!uid || !db || !doc || !setDoc) return false;
    const record = buildSavedItemRecord(rawItem, null, getImageUrl);
    if (!record.itemId) return false;
    const docId = `${record.itemType}_${record.itemId}`;
    const ref = doc(db, "users", uid, "saved", docId);
    await setDoc(ref, toFirestoreSavedPayload(record, serverTimestamp), { merge: true });
    return true;
}

export async function removeSavedItemFromFirestore({ db, doc, deleteDoc }, uid, itemId, itemType = "") {
    if (!uid || !db || !doc || !deleteDoc || !itemId) return false;
    const cleanId = String(itemId).trim();
    const candidates = new Set([
        itemType ? `${itemType}_${cleanId}` : "",
        `article_${cleanId}`,
        `book_${cleanId}`,
        `item_${cleanId}`,
        cleanId
    ].filter(Boolean));
    await Promise.all(
        [...candidates].map(docId =>
            deleteDoc(doc(db, "users", uid, "saved", docId)).catch(() => {})
        )
    );
    return true;
}

export async function migrateLocalSavesToFirestore({
    db,
    doc,
    setDoc,
    serverTimestamp,
    uid,
    articles = [],
    books = [],
    getImageUrl = null
}) {
    if (!uid || !db || !doc || !setDoc) return;
    const localIds = getLocalSavedIds();
    const localMap = getLocalSavedItemsMap();
    const catalog = [...(Array.isArray(books) ? books : []), ...(Array.isArray(articles) ? articles : [])];

    for (const id of localIds) {
        const match = catalog.find(item => item && String(item.id || "").trim() === id) || null;
        const cached = localMap[id] || { id, itemId: id };
        const record = buildSavedItemRecord(cached, match, getImageUrl);
        if (!record.itemId) continue;
        const ref = doc(db, "users", uid, "saved", `${record.itemType}_${record.itemId}`);
        await setDoc(ref, toFirestoreSavedPayload(record, serverTimestamp), { merge: true }).catch(() => {});
    }

    try {
        if (typeof globalThis !== "undefined" && globalThis.localStorage) {
            globalThis.localStorage.removeItem(LEGACY_SAVED_ARTICLES_KEY);
        }
    } catch (_) {}
}

export async function resolveSavedLibraryItems({
    uid = "",
    db = null,
    collection = null,
    getDocs = null,
    articles = [],
    books = [],
    getImageUrl = null,
    isExcluded = null
}) {
    const catalog = [...(Array.isArray(books) ? books : []), ...(Array.isArray(articles) ? articles : [])];
    const catalogById = new Map();
    catalog.forEach(item => {
        const id = String(item?.id || "").trim();
        if (id && !catalogById.has(id)) catalogById.set(id, item);
    });

    const mergedById = new Map();
    const localIds = getLocalSavedIds();
    const localMap = getLocalSavedItemsMap();

    localIds.forEach((id, idx) => {
        const catalogMatch = catalogById.get(id) || null;
        if (catalogMatch && typeof isExcluded === "function" && isExcluded(catalogMatch)) return;
        const localEntry = localMap[id] || { itemId: id, savedAtMs: Date.now() - idx };
        const built = buildSavedItemRecord(localEntry, catalogMatch, getImageUrl);
        if (built.itemId) mergedById.set(built.itemId, built);
    });

    if (uid && db && collection && getDocs) {
        try {
            const snap = await getDocs(collection(db, "users", uid, "saved"));
            snap.forEach((d) => {
                const data = d.data() || {};
                const itemId = String(data.itemId || d.id.replace(/^(?:article|book|item)_/, "")).trim();
                if (!itemId) return;
                const catalogMatch = catalogById.get(itemId) || null;
                if (catalogMatch && typeof isExcluded === "function" && isExcluded(catalogMatch)) return;
                const built = buildSavedItemRecord({ id: d.id, itemId, ...data }, catalogMatch, getImageUrl);
                if (!built.itemId) return;
                const existing = mergedById.get(built.itemId);
                if (!existing || built.savedAtMs >= existing.savedAtMs) {
                    mergedById.set(built.itemId, built);
                }
            });
        } catch (err) {
            console.warn("[Saved] Could not read remote saved list; using local cache:", err);
        }
    }

    const items = [...mergedById.values()].sort((a, b) => (b.savedAtMs || 0) - (a.savedAtMs || 0));

    // Sync local ID cache & rich cache silently so counters and article bookmark buttons stay accurate
    if (items.length > 0) {
        const nextIds = items.map(it => it.itemId);
        safeWriteJson(SAVED_IDS_KEY, nextIds);
        const nextMap = { ...localMap };
        items.forEach(it => {
            nextMap[it.itemId] = {
                itemId: it.itemId,
                itemType: it.itemType,
                slug: it.slug,
                bookSlug: it.bookSlug,
                isChapter: it.isChapter,
                title: it.title,
                author: it.author,
                category: it.category,
                coverThumbUrl: it.coverThumbUrl,
                excerpt: it.excerpt,
                savedAtMs: it.savedAtMs || Date.now()
            };
        });
        safeWriteJson(SAVED_ITEMS_MAP_KEY, nextMap);
        updateSavedCounters(items.length);
    } else {
        updateSavedCounters(0);
    }

    return items;
}
