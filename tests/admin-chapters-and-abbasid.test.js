import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

function createMemoryStorage() {
    const store = new Map();
    return {
        get length() { return store.size; },
        key(index) { return Array.from(store.keys())[index] ?? null; },
        getItem(k) { return store.has(k) ? store.get(k) : null; },
        setItem(k, v) { store.set(String(k), String(v)); },
        removeItem(k) { store.delete(k); },
        clear() { store.clear(); }
    };
}

globalThis.window = globalThis.window || {
    location: { origin: "https://nuqtha.in", pathname: "/", search: "" }
};
globalThis.localStorage = createMemoryStorage();
globalThis.sessionStorage = createMemoryStorage();

const { pathToFileURL } = await import("node:url");
const { getStoryUrl, slugifyText, slugifyMalayalamRaw, cleanUrlPart } = await import("../schema-validator.js");
const { indexArticleSlugs, lookupSlugMapping, saveCachedArticleDoc, getCachedArticleDoc } = await import("../js/firestore-cache.js");

async function loadBookDataWithMockFirebase() {
    const raw = fs.readFileSync(path.resolve("js/book-data.js"), "utf8");
    const mockFirebaseUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(`
        export const firebaseConfig = { projectId: "nuqtha-c0900", apiKey: "test-key" };
        export const getFirebaseApiKey = () => "test-key";
        export const fetchWithRetry = async (url, init) => globalThis.fetch(url, init);
    `)}`;
    const jsDir = path.resolve("js");
    const rewritten = raw
        .replace(/from\s+["']\.\.\/firebase-config\.js["']/g, `from ${JSON.stringify(mockFirebaseUrl)}`)
        .replace(/from\s+["'](\.[^"']+)["']/g, (_m, rel) => `from ${JSON.stringify(pathToFileURL(path.resolve(jsDir, rel)).href)}`);
    const modUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(rewritten)}`;
    return import(modUrl);
}

const { filterAndSortChapters, getBookChapters } = await loadBookDataWithMockFirebase();

async function runTests() {
    console.log("==================================================");
    console.log("RUNNING ADMIN CHAPTERS, SAVE ORDER & ABBASID TESTS");
    console.log("==================================================");

    // ─── ISSUE 1: Live book with empty chapters does NOT resurrect fallback stubs ───
    {
        const liveRashidaEmpty = {
            id: "VASLmPAbVSr1pNndrUKP",
            title: "ഖിലാഫത്തുർറാശിദ",
            slug: "khilaaphathurraashida",
            bookSlug: "khilaaphathurraashida",
            type: "BOOK",
            isBook: true,
            status: "published",
            chapters: []
        };
        const origFetch = globalThis.fetch;
        globalThis.fetch = async () => new Response(JSON.stringify({ documents: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
        });
        try {
            const adminRes = await getBookChapters("VASLmPAbVSr1pNndrUKP", {
                articlesPool: [liveRashidaEmpty],
                includeFallback: false,
                skipBookFetch: true,
                timeoutMs: 3000
            });
            assert.equal(adminRes.chapters.length, 0, "Admin view on empty Khilafathurrashida must stay 0 without rashida-abubakr stub");

            const publicLiveEmpty = await getBookChapters("VASLmPAbVSr1pNndrUKP", {
                articlesPool: [liveRashidaEmpty],
                skipBookFetch: true,
                timeoutMs: 3000
            });
            assert.equal(publicLiveEmpty.chapters.length, 0, "Live book with explicit chapters: [] must not resurrect fallback stubs");
        } finally {
            globalThis.fetch = origFetch;
        }
        console.log("  [OK] Issue 1: Empty Khilafathurrashida does not resurrect rashida-abubakr / rashida-umar fallback stubs.");
    }

    // ─── ISSUE 1 & 2: Admin JS not-found resilience, detach all down to [], Save Order serialization ───
    {
        const adminSrc = fs.readFileSync(path.resolve("admin.js"), "utf8");
        assert.ok(adminSrc.includes("function isFirestoreNotFoundError("), "admin.js must define isFirestoreNotFoundError");
        assert.ok(adminSrc.includes("function extractChapterRefId("), "admin.js must define extractChapterRefId");
        assert.ok(adminSrc.includes("async function safeUpdateArticleDocIfExists("), "admin.js must define safeUpdateArticleDocIfExists");
        assert.ok(adminSrc.includes("async function syncBookChapterReferences("), "admin.js must define syncBookChapterReferences");
        assert.ok(adminSrc.includes("let chapterOrderSaveQueue = Promise.resolve()"), "admin.js must serialize chapterOrderSaveQueue");
        assert.ok(adminSrc.includes("includeFallback: false"), "admin.js Step 3 loader must pass includeFallback: false");

        // Extract and execute exact helper functions from admin.js against a mock Firestore db
        const helperMatch = adminSrc.match(
            /function isFirestoreNotFoundError\(error\)[\s\S]*?return updateExistingBookCopies\(book, fields\);\s*\}/
        );
        assert.ok(helperMatch, "Must locate Firestore resilience helpers in admin.js");

        const existingArticles = new Map([
            ["8VdIEwU884tvxRito6XF", { id: "8VdIEwU884tvxRito6XF", title: "Ch1", priority: 1, order: 1, bookId: "VASLmPAbVSr1pNndrUKP" }]
        ]);
        const existingBooks = new Map([
            ["VASLmPAbVSr1pNndrUKP", {
                id: "VASLmPAbVSr1pNndrUKP",
                title: "ഖിലാഫത്തുർറാശിദ",
                chapters: [
                    "8VdIEwU884tvxRito6XF",
                    { id: "rashida-abubakr", title: "ഹസ്രത്ത് അബൂബക്കർ സിദ്ദീഖ് (റ)", order: 2 },
                    { id: "rashida-umar", title: "ഹസ്രത്ത് ഉമർ ഫാറൂഖ് (റ)", order: 3 }
                ],
                articleIds: ["8VdIEwU884tvxRito6XF", "rashida-abubakr", "rashida-umar"]
            }]
        ]);
        const articlesBookMirrors = new Map([
            ["VASLmPAbVSr1pNndrUKP", {
                id: "VASLmPAbVSr1pNndrUKP",
                type: "BOOK",
                chapters: existingBooks.get("VASLmPAbVSr1pNndrUKP").chapters,
                articleIds: ["8VdIEwU884tvxRito6XF", "rashida-abubakr", "rashida-umar"]
            }]
        ]);

        const mockCtx = {
            db: {},
            doc: (_db, col, id) => ({ col, id }),
            serverTimestamp: () => "SERVER_TS",
            updateDoc: async (ref, payload) => {
                if (ref.col === "articles") {
                    if (existingArticles.has(ref.id)) {
                        Object.assign(existingArticles.get(ref.id), payload);
                        return;
                    }
                    if (articlesBookMirrors.has(ref.id)) {
                        Object.assign(articlesBookMirrors.get(ref.id), payload);
                        return;
                    }
                    const err = new Error(`No document to update: projects/nuqtha-c0900/databases/(default)/documents/articles/${ref.id}`);
                    err.code = "not-found";
                    throw err;
                }
                if (ref.col === "books") {
                    if (existingBooks.has(ref.id)) {
                        Object.assign(existingBooks.get(ref.id), payload);
                        return;
                    }
                    const err = new Error(`No document to update: projects/nuqtha-c0900/databases/(default)/documents/books/${ref.id}`);
                    err.code = "not-found";
                    throw err;
                }
            }
        };
        vm.createContext(mockCtx);
        vm.runInContext(`${helperMatch[0]}`, mockCtx);

        // Detach rashida-abubakr (missing doc) -> must NOT throw not-found
        const resMissing = await mockCtx.safeUpdateArticleDocIfExists("rashida-abubakr", { bookId: "", isChapter: false });
        assert.equal(resMissing.notFound, true);
        assert.equal(resMissing.updated, false);

        // Detach existing doc -> must update cleanly
        const resReal = await mockCtx.safeUpdateArticleDocIfExists("8VdIEwU884tvxRito6XF", { bookId: "", isChapter: false });
        assert.equal(resReal.updated, true);
        assert.equal(existingArticles.get("8VdIEwU884tvxRito6XF").isChapter, false);

        // Detach all 3 chapters from book -> must persist empty arrays [] in both collections
        await mockCtx.syncBookChapterReferences(existingBooks.get("VASLmPAbVSr1pNndrUKP"), []);
        assert.deepEqual(Array.from(existingBooks.get("VASLmPAbVSr1pNndrUKP").chapters), []);
        assert.deepEqual(Array.from(existingBooks.get("VASLmPAbVSr1pNndrUKP").articleIds), []);
        assert.deepEqual(Array.from(articlesBookMirrors.get("VASLmPAbVSr1pNndrUKP").chapters), []);
        assert.deepEqual(Array.from(articlesBookMirrors.get("VASLmPAbVSr1pNndrUKP").articleIds), []);

        console.log("  [OK] Issue 1: safeUpdateArticleDocIfExists & syncBookChapterReferences handle missing rashida-abubakr and clear all chapters cleanly.");
    }

    // ─── ISSUE 2: Saved canonical chapter order persists across reload (including "ആമുഖം") ───
    {
        const book = {
            id: "book-order-test",
            title: "Test Book",
            type: "BOOK",
            isBook: true,
            chapters: ["ch-b", "ch-intro"]
        };
        const pool = [
            { id: "ch-intro", title: "ആമുഖം", bookId: "book-order-test", order: 2, priority: 2, status: "published" },
            { id: "ch-b", title: "Second First", bookId: "book-order-test", order: 1, priority: 1, status: "published" }
        ];
        const sorted = filterAndSortChapters(book, pool);
        assert.deepEqual(
            sorted.map(c => c.id),
            ["ch-b", "ch-intro"],
            "filterAndSortChapters must preserve canonical saved book.chapters order even when ആമുഖം is moved to #2"
        );
        console.log("  [OK] Issue 2: Canonical saved chapter order persists across reloads without ആമുഖം override.");
    }

    // ─── ISSUE 3: Abbasid Chapter 1 resolves cleanly across URL, cache, REST query candidates & article.html ───
    {
        const abbasidCh1 = {
            id: "W6G77a7uU9aEir5CZkpC",
            title: "നബി (സ്വ) യുടെ  ഇഷ്ട തോഴനായ ധനാഢ്യൻ",
            slug: "story/abbaasiyya-khilaaphathth/abbaas-bnu-abdul-muthvalib-ra-nabi-sva-yute-ishta-thozhanaaya-dhanaadhyan",
            bookSlug: "abbaasiyya-khilaaphathth",
            bookId: "57iJx0eBBXQKKF2MMRM6",
            parentBookId: "57iJx0eBBXQKKF2MMRM6",
            bookName: "അബ്ബാസിയ്യ ഖിലാഫത്ത്",
            type: "CHAPTER",
            isChapter: true,
            status: "published",
            content: "അബ്ബാസ് (റ) വിന്റെ ചരിത്രം..."
        };

        // 1. Canonical URL generation has no %2F or double prefix
        const canonical = getStoryUrl(abbasidCh1);
        assert.equal(
            canonical,
            "/story/abbaasiyya-khilaaphathth/abbaas-bnu-abdul-muthvalib-ra-nabi-sva-yute-ishta-thozhanaaya-dhanaadhyan"
        );

        // 2. firestore-cache indexing & lookup with/without bookSlug
        indexArticleSlugs([abbasidCh1]);
        saveCachedArticleDoc(abbasidCh1);
        assert.equal(
            lookupSlugMapping("abbaas-bnu-abdul-muthvalib-ra-nabi-sva-yute-ishta-thozhanaaya-dhanaadhyan", "abbaasiyya-khilaaphathth")?.id,
            "W6G77a7uU9aEir5CZkpC"
        );
        assert.equal(
            lookupSlugMapping("abbaas-bnu-abdul-muthvalib-ra-nabi-sva-yute-ishta-thozhanaaya-dhanaadhyan")?.id,
            "W6G77a7uU9aEir5CZkpC"
        );
        assert.equal(
            getCachedArticleDoc("abbaas-bnu-abdul-muthvalib-ra-nabi-sva-yute-ishta-thozhanaaya-dhanaadhyan", {
                bookSlug: "abbaasiyya-khilaaphathth"
            })?.id,
            "W6G77a7uU9aEir5CZkpC"
        );

        // 3. Extract & execute article.html route/slug matching helpers
        const articleHtml = fs.readFileSync(path.resolve("article.html"), "utf8");
        assert.ok(articleHtml.includes("!localIsFallback"), "fetchTargetBySlugOrId must not short-circuit on fallback book-blurb stubs");
        assert.ok(articleHtml.includes("!cachedBook._isFallback"), "hasFullCachedArticle must not short-circuit on fallback stubs");
        assert.ok(articleHtml.includes("story/${activeBookRouteSlug}/${leaf}"), "REST IN query must include story/<bookSlug>/<leaf> candidates");
        assert.ok(articleHtml.includes("hasExplicitEmptyLiveChapters"), "Live empty book must not resurrect FALLBACK_BOOKS chapters");

        const fnMatch = articleHtml.match(
            /function cleanRouteSlug\(str\)[\s\S]*?function matchesChapterSlugSegment\(article, chapterSlug, bookSlug = ""\)[\s\S]*?\n        \}/
        );
        assert.ok(fnMatch, "Must locate cleanRouteSlug, extractChapterRouteLeaf, and matchesChapterSlugSegment in article.html");

        const helperScope = {
            safeDecodeParam: (val) => {
                try { return decodeURIComponent(String(val || "")); } catch { return String(val || ""); }
            },
            slugifyText,
            slugifyMalayalamRaw,
            cleanUrlPart
        };
        vm.createContext(helperScope);
        vm.runInContext(fnMatch[0], helperScope);

        // Corrupted %2F light-cache slug resolves cleanly to leaf
        assert.equal(
            helperScope.extractChapterRouteLeaf("abbaasiyya-khilaaphathth/abbaas-bnu-abdul-muthvalib-ra-nabi-sva-yute-ishta-thozhanaaya-dhanaadhyan", "abbaasiyya-khilaaphathth"),
            "abbaas-bnu-abdul-muthvalib-ra-nabi-sva-yute-ishta-thozhanaaya-dhanaadhyan"
        );
        // Live chapter 1 matches leaf slug, full story/ path slug, fallback title slug, and Firestore doc ID
        assert.equal(
            helperScope.matchesChapterSlugSegment(abbasidCh1, "abbaas-bnu-abdul-muthvalib-ra-nabi-sva-yute-ishta-thozhanaaya-dhanaadhyan", "abbaasiyya-khilaaphathth"),
            true
        );
        assert.equal(
            helperScope.matchesChapterSlugSegment(abbasidCh1, "nabi-swa-yude-ishta-thozhanaaya-dhanaadhyan", "abbaasiyya-khilaaphathth"),
            true
        );
        assert.equal(
            helperScope.matchesChapterSlugSegment(abbasidCh1, "W6G77a7uU9aEir5CZkpC", "abbaasiyya-khilaaphathth"),
            true
        );

        console.log("  [OK] Issue 3: Abbasid Chapter 1 resolves by stored story/... slug, leaf slug, title slug, light-cache URL, and doc ID.");
    }

    console.log("==================================================");
    console.log("PASS: ALL ADMIN CHAPTERS, SAVE ORDER & ABBASID TESTS PASSED!");
    console.log("==================================================");
}

runTests().catch(err => {
    console.error("Test failure:", err);
    process.exit(1);
});
