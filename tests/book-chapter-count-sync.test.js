import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { registerHooks } from "node:module";

function createMemoryStorage() {
    const map = new Map();
    return {
        get length() { return map.size; },
        key(index) { return Array.from(map.keys())[index] ?? null; },
        getItem(k) { return map.has(k) ? map.get(k) : null; },
        setItem(k, v) { map.set(String(k), String(v)); },
        removeItem(k) { map.delete(String(k)); },
        clear() { map.clear(); }
    };
}

globalThis.sessionStorage = createMemoryStorage();
globalThis.localStorage = createMemoryStorage();
globalThis.window = {
    location: { origin: "https://nuqtha.in", pathname: "/", search: "" },
    addEventListener: () => {}
};

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier.startsWith("https://www.gstatic.com/firebasejs/")) {
            return { url: `stub:${specifier}`, shortCircuit: true };
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url.startsWith("stub:https://www.gstatic.com/firebasejs/")) {
            return {
                format: "module",
                shortCircuit: true,
                source: `
                    export function initializeApp() { return {}; }
                    export function initializeFirestore() { return {}; }
                    export function getFirestore() { return {}; }
                    export function setLogLevel() {}
                    export function persistentLocalCache() { return {}; }
                    export function memoryLocalCache() { return {}; }
                    export function persistentMultipleTabManager() { return {}; }
                    export function writeBatch() { return { set() {}, update() {}, delete() {}, async commit() {} }; }
                    export function collection() { return {}; }
                    export function doc() { return {}; }
                    export async function getDoc() { return { exists: () => false, data: () => ({}) }; }
                    export async function getDocs() { return { empty: true, forEach: () => {}, docs: [] }; }
                    export async function getDocsFromCache() { return { empty: true, forEach: () => {}, docs: [] }; }
                    export async function addDoc() { return { id: "" }; }
                    export async function setDoc() {}
                    export async function updateDoc() {}
                    export async function deleteDoc() {}
                    export function increment(n) { return n; }
                    export function query() { return {}; }
                    export function where() { return {}; }
                    export function orderBy() { return {}; }
                    export function limit() { return {}; }
                    export function startAfter() { return {}; }
                    export function onSnapshot() { return () => {}; }
                    export function serverTimestamp() { return "SERVER_TS"; }
                    export function getAuth() { return {}; }
                    export function onAuthStateChanged() { return () => {}; }
                    export function getStorage() { return {}; }
                    export function ref() { return {}; }
                    export function uploadBytes() { return {}; }
                    export function uploadBytesResumable() { return {}; }
                    export function uploadString() { return {}; }
                    export function getDownloadURL() { return ""; }
                `
            };
        }
        return nextLoad(url, context);
    }
});

const { normalizeArticleDoc, getArticleImageUrl, parseTimestampMillis } = await import("../schema-validator.js");
const { getBookChapters: getSyncBookChapters, mergeBookRecords } = await import("../book-data.js");
const {
    countBookChapters,
    filterAndSortChapters,
    getBookChapters,
    isSyntheticFallbackStubChapterId
} = await import("../js/book-data.js");
const { FALLBACK_BOOKS } = await import("../fallback-data.js");

async function runTests() {
    console.log("==================================================");
    console.log("RUNNING BOOK CHAPTER COUNT SYNC REGRESSION TESTS");
    console.log("==================================================");

    const liveChapter1 = normalizeArticleDoc({
        id: "8VdIEwU884tvxRito6XF",
        title: "അബൂബക്ർ (റ) വിൻ്റെ മാതാപിതാക്കൾ",
        slug: "abubakr-parents",
        bookId: "VASLmPAbVSr1pNndrUKP",
        bookName: "ഖിലാഫതുർറാശിദ",
        type: "CHAPTER",
        isChapter: true,
        order: 1,
        priority: 1,
        status: "published",
        visible: true,
        content: "<p>Real chapter content</p>"
    }, "8VdIEwU884tvxRito6XF");

    // 1. Live ഖിലാഫതുർറാശിദ with 1 real chapter must report 1 everywhere (Home card count == Book page chapters)
    {
        const shapes = [
            {
                name: "explicit 1-chapter array",
                book: normalizeArticleDoc({
                    id: "VASLmPAbVSr1pNndrUKP",
                    title: "ഖിലാഫതുർറാശിദ",
                    slug: "khilaaphathurraashida",
                    type: "BOOK",
                    isBook: true,
                    status: "published",
                    chapters: ["8VdIEwU884tvxRito6XF"]
                }, "VASLmPAbVSr1pNndrUKP")
            },
            {
                name: "explicit empty array with bookId-linked chapter",
                book: normalizeArticleDoc({
                    id: "VASLmPAbVSr1pNndrUKP",
                    title: "ഖിലാഫതുർറാശിദ",
                    slug: "khilaaphathurraashida",
                    type: "BOOK",
                    isBook: true,
                    status: "published",
                    chapters: []
                }, "VASLmPAbVSr1pNndrUKP")
            },
            {
                name: "stale embedded fallback stubs alongside 1 live chapter",
                book: normalizeArticleDoc({
                    id: "VASLmPAbVSr1pNndrUKP",
                    title: "ഖിലാഫതുർറാശിദ",
                    slug: "khilaaphathurraashida",
                    type: "BOOK",
                    isBook: true,
                    status: "published",
                    chapters: [
                        "8VdIEwU884tvxRito6XF",
                        { id: "rashida-abubakr", title: "ഹസ്രത്ത് അബൂബക്കർ സിദ്ദീഖ് (റ)", order: 2 },
                        { id: "rashida-umar", title: "ഹസ്രത്ത് ഉമർ ഫാറൂഖ് (റ)", order: 3 }
                    ]
                }, "VASLmPAbVSr1pNndrUKP")
            }
        ];

        const origFetch = globalThis.fetch;
        globalThis.fetch = async () => new Response(JSON.stringify({ documents: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
        });
        try {
            for (const { name, book } of shapes) {
                const pool = [book, liveChapter1];
                const cardCount = countBookChapters(book, pool);
                const pageRes = await getBookChapters(book.id, {
                    articlesPool: pool,
                    skipBookFetch: true,
                    includeFallback: false,
                    timeoutMs: 3000
                });
                const syncChapters = getSyncBookChapters(book, pool);
                assert.equal(cardCount, 1, `Home/Admin countBookChapters must be 1 for ${name}`);
                assert.equal(pageRes.chapters.length, 1, `Book page getBookChapters must be 1 for ${name}`);
                assert.equal(pageRes.chapters[0].id, "8VdIEwU884tvxRito6XF");
                assert.equal(syncChapters.length, 1, `book-data getBookChapters must be 1 for ${name}`);
            }
        } finally {
            globalThis.fetch = origFetch;
        }
        console.log("  [OK] 1. Khilafathurrashida with 1 real chapter reports 1 across all shapes (never 3).");
    }

    // 2. Draft, hidden, and deleted chapters are excluded from public counts while drafts stay visible to Admin
    {
        const draftCh = normalizeArticleDoc({
            id: "ch-draft",
            title: "Draft Chapter",
            bookId: "book-mixed",
            status: "draft",
            order: 2,
            content: "<p>Draft</p>"
        }, "ch-draft");
        const hiddenCh = normalizeArticleDoc({
            id: "ch-hidden",
            title: "Hidden Chapter",
            bookId: "book-mixed",
            status: "published",
            visible: false,
            order: 3,
            content: "<p>Hidden</p>"
        }, "ch-hidden");
        const pubCh = normalizeArticleDoc({
            id: "ch-pub",
            title: "Published Chapter",
            bookId: "book-mixed",
            status: "published",
            visible: true,
            order: 1,
            content: "<p>Published</p>"
        }, "ch-pub");
        const book = normalizeArticleDoc({
            id: "book-mixed",
            title: "Mixed Book",
            type: "BOOK",
            isBook: true,
            status: "published",
            chapters: [
                "ch-pub",
                "ch-draft",
                "ch-hidden",
                "ch-deleted-missing-id",
                { id: "ch-stale-stub-no-content", title: "Stale Stub" }
            ]
        }, "book-mixed");
        const pool = [book, pubCh, draftCh, hiddenCh];

        assert.equal(countBookChapters(book, pool), 1, "Public card count must only include published visible chapters");
        assert.deepStrictEqual(
            filterAndSortChapters(book, pool).map(c => c.id),
            ["ch-pub"],
            "Public filterAndSortChapters must exclude drafts, visible:false, and deleted/stub entries"
        );
        assert.deepStrictEqual(
            filterAndSortChapters(book, pool, { includeDrafts: true }).map(c => c.id),
            ["ch-pub", "ch-draft", "ch-hidden"],
            "Admin includeDrafts:true must include real draft/hidden chapters without deleted or stub entries"
        );
        assert.equal(getSyncBookChapters(book, pool).length, 1, "Sync getBookChapters must filter unpublished chapters");
        console.log("  [OK] 2. Draft, hidden, deleted, and unbacked stub chapters excluded publicly.");
    }

    // 3. Duplicate books vs articles copies preserve explicit empty chapters and never fall back to fallback chapter count
    {
        const staleArticlesCopy = normalizeArticleDoc({
            id: "VASLmPAbVSr1pNndrUKP",
            title: "ഖിലാഫതുർറാശിദ",
            type: "BOOK",
            isBook: true,
            status: "published",
            updatedAt: "2026-01-01T00:00:00Z",
            chapters: [
                "8VdIEwU884tvxRito6XF",
                { id: "rashida-abubakr", title: "Stub 2" },
                { id: "rashida-umar", title: "Stub 3" }
            ]
        }, "VASLmPAbVSr1pNndrUKP");
        const cleanBooksCopy = normalizeArticleDoc({
            id: "VASLmPAbVSr1pNndrUKP",
            title: "ഖിലാഫതുർറാശിദ",
            type: "BOOK",
            isBook: true,
            status: "published",
            updatedAt: "2026-02-01T00:00:00Z",
            chapters: []
        }, "VASLmPAbVSr1pNndrUKP");
        cleanBooksCopy._sourceCollection = "books";
        cleanBooksCopy._imageCollection = "books";

        assert.equal(cleanBooksCopy._hasExplicitChaptersField, true, "normalizeArticleDoc must mark _hasExplicitChaptersField");
        const merged = mergeBookRecords([staleArticlesCopy], [cleanBooksCopy]);
        assert.equal(merged.length, 1);
        assert.deepStrictEqual(merged[0].chapters, [], "Newer books copy with explicit chapters: [] must override stale articles copy");
        console.log("  [OK] 3. book-data.js mergeBookRecords preserves explicit empty chapters without chapter-count inflation.");
    }

    // 4. Verify app.js & admin.js helpers cleanly strip/ignore fallback chapters on live books
    {
        const appSrc = fs.readFileSync(path.resolve("app.js"), "utf8");
        const restoreMatch = appSrc.match(
            /function restoreFallbackFields[\s\S]*?\n\}\n\nfunction sanitizeCachedBookChapterRefs[\s\S]*?\n\}/
        );
        assert.ok(restoreMatch, "Must locate restoreFallbackFields and sanitizeCachedBookChapterRefs in app.js");

        const scoreMergeMatch = appSrc.match(
            /const scoreBookRecord = \(record\) => [\s\S]*?return merged;\s*\};/
        );
        assert.ok(scoreMergeMatch, "Must locate scoreBookRecord and mergeRichBookRecord in app.js");

        const appCtx = {
            isBookEntity: doc => Boolean(doc && ((doc.type || "").toUpperCase() === "BOOK" || doc.isBook === true)),
            getArticleImageUrl,
            parseTimestampMillis,
            normalizeArticleDoc,
            isSyntheticFallbackStubChapterId
        };
        vm.createContext(appCtx);
        vm.runInContext(`${restoreMatch[0]}\n${scoreMergeMatch[0]}\nglobalThis.__appHelpers = { restoreFallbackFields, sanitizeCachedBookChapterRefs, scoreBookRecord, mergeRichBookRecord };`, appCtx);

        const fbBook = FALLBACK_BOOKS.find(b => b.id === "VASLmPAbVSr1pNndrUKP") || {
            id: "VASLmPAbVSr1pNndrUKP",
            title: "ഖിലാഫതുർറാശിദ",
            slug: "khilaaphathurraashida",
            bookSlug: "khilaaphathurraashida",
            type: "BOOK",
            isBook: true,
            status: "published",
            _isFallback: true,
            chapters: [
                { id: "8VdIEwU884tvxRito6XF", title: "Chapter 1", order: 1 },
                { id: "rashida-abubakr", title: "Stub 2", order: 2 },
                { id: "rashida-umar", title: "Stub 3", order: 3 }
            ]
        };
        assert.ok(fbBook && Array.isArray(fbBook.chapters) && fbBook.chapters.length === 3, "Fallback book fixture exists with 3 entries");
        const fallbacksById = new Map([[fbBook.id, fbBook], [fbBook.slug, fbBook]]);

        const liveBookNoChapters = normalizeArticleDoc({
            id: "VASLmPAbVSr1pNndrUKP",
            title: "ഖിലാഫതുർറാശിദ",
            slug: "khilaaphathurraashida",
            type: "BOOK",
            isBook: true,
            chapters: []
        }, "VASLmPAbVSr1pNndrUKP");

        const restoredLive = appCtx.__appHelpers.restoreFallbackFields(liveBookNoChapters, fallbacksById, { id: "VASLmPAbVSr1pNndrUKP", chapters: [] });
        assert.deepStrictEqual(Array.from(restoredLive.chapters), [], "Live book with chapters: [] must NOT inherit 3 fallback chapters");

        const restoredFallback = appCtx.__appHelpers.restoreFallbackFields({ ...liveBookNoChapters, _isFallback: true }, fallbacksById, { _isFallback: true });
        assert.equal(restoredFallback.chapters.length, 3, "Offline fallback book still keeps fallback chapters");

        const sanitizedWarm = appCtx.__appHelpers.sanitizeCachedBookChapterRefs([
            {
                id: "VASLmPAbVSr1pNndrUKP",
                type: "BOOK",
                isBook: true,
                chapters: [
                    "8VdIEwU884tvxRito6XF",
                    { id: "rashida-abubakr", title: "Stub 2" },
                    { id: "rashida-umar", title: "Stub 3" }
                ]
            },
            liveChapter1
        ]);
        assert.deepStrictEqual(Array.from(sanitizedWarm[0].chapters), ["8VdIEwU884tvxRito6XF"], "Warm cache restoration must strip synthetic stubs");

        const mergedLiveVsFallback = appCtx.__appHelpers.mergeRichBookRecord(
            { ...fbBook, _isFallback: true, chapters: fbBook.chapters },
            { ...liveBookNoChapters, _isFallback: false, _sourceCollection: "books", _imageCollection: "books" }
        );
        assert.equal(mergedLiveVsFallback._isFallback, false);
        assert.deepStrictEqual(Array.from(mergedLiveVsFallback.chapters), [], "Live book merged with fallback book must never retain fallback chapters");

        // Verify admin.js helper scoring
        const adminSrc = fs.readFileSync(path.resolve("admin.js"), "utf8");
        const adminMergeMatch = adminSrc.match(
            /function scoreAdminBookRecord\(record\)[\s\S]*?isBook: isExplicitChapterRecord\(primary\) \? primary\.isBook === true : true\s*\};\s*\}/
        );
        assert.ok(adminMergeMatch, "Must locate scoreAdminBookRecord and mergeAdminBookPair in admin.js");
        const adminCtx = {
            getArticleImageUrl,
            parseTimestampMillis,
            getAdminImageFields: () => ({}),
            isExplicitChapterRecord: rec => Boolean(rec && rec.isChapter === true)
        };
        vm.createContext(adminCtx);
        vm.runInContext(`${adminMergeMatch[0]}\nglobalThis.__adminHelpers = { scoreAdminBookRecord, mergeAdminBookPair };`, adminCtx);

        const staleArticlesCopy = normalizeArticleDoc({
            id: "VASLmPAbVSr1pNndrUKP",
            title: "ഖിലാഫതുർറാശിദ",
            type: "BOOK",
            isBook: true,
            updatedAt: "2026-01-01T00:00:00Z",
            chapters: ["8VdIEwU884tvxRito6XF", { id: "rashida-abubakr" }, { id: "rashida-umar" }]
        }, "VASLmPAbVSr1pNndrUKP");
        staleArticlesCopy.__adminCollection = "articles";
        const newerBooksCopy = normalizeArticleDoc({
            id: "VASLmPAbVSr1pNndrUKP",
            title: "ഖിലാഫതുർറാശിദ",
            type: "BOOK",
            isBook: true,
            updatedAt: "2026-02-01T00:00:00Z",
            chapters: ["8VdIEwU884tvxRito6XF"]
        }, "VASLmPAbVSr1pNndrUKP");
        newerBooksCopy.__adminCollection = "books";
        const mergedAdmin = adminCtx.__adminHelpers.mergeAdminBookPair(staleArticlesCopy, newerBooksCopy);
        assert.deepStrictEqual(Array.from(mergedAdmin.chapters), ["8VdIEwU884tvxRito6XF"], "Admin merge prefers newer books copy without chapter-count inflation");
        console.log("  [OK] 4. app.js and admin.js helpers never inflate scores or resurrect fallback chapters.");
    }

    // 5. Structural guarantees in admin.js and article.html
    {
        const adminSrc = fs.readFileSync(path.resolve("admin.js"), "utf8");
        assert.ok(adminSrc.includes('action: "detach-chapter"'), "Detach handler must bump settings/meta");
        assert.ok(adminSrc.includes('action: "reorder-chapters"'), "saveAndApplyChapterOrder must bump settings/meta");
        assert.ok(adminSrc.includes('action: "attach-chapters"'), "executeAttach must bump settings/meta");
        assert.ok(adminSrc.includes("filterAndSortChapters(bookTarget, currentArticlesList, { includeDrafts: true })"), "Step 3 loader must include real draft chapters");
        assert.ok(adminSrc.includes("includeDrafts: true") && adminSrc.includes("includeFallback: false"), "Step 3 async loader passes includeDrafts:true and includeFallback:false");
        assert.ok(adminSrc.includes("draftChapterCount"), "Admin book card shows draft count separately when present");
        assert.ok(adminSrc.includes("sanitizedExistingChapters"), "Step 1 save strips unbacked synthetic stub chapter refs");

        const articleHtmlSrc = fs.readFileSync(path.resolve("article.html"), "utf8");
        assert.ok(articleHtmlSrc.includes("resolvedFromLiveChapters"), "article.html must reconcile live chapters downward too");
        assert.ok(articleHtmlSrc.includes("includeFallback: currentDoc._isFallback === true"), "Early book chapter fetch must not inject fallback on live books");
        assert.ok(articleHtmlSrc.includes("if (!currentDoc._isFallback || bookChapters.length > 0)"), "article.html must update book light/chapter caches even when 0 chapters remain");
        console.log("  [OK] 5. Admin cache invalidation/UI refresh and article.html downward reconciliation verified.");
    }

    // 6. Partial book.chapters subset unions linked chapters, excludes conflicting bookSlug, and deduplicates Malayalam chillu variants
    {
        const subsetBook = normalizeArticleDoc({
            id: "VASLmPAbVSr1pNndrUKP",
            title: "ഖിലാഫതുർറാശിദ",
            slug: "khilaaphathurraashida",
            type: "BOOK",
            isBook: true,
            status: "published",
            chapters: ["8VdIEwU884tvxRito6XF"]
        }, "VASLmPAbVSr1pNndrUKP");

        const chapter2LinkedByBookId = normalizeArticleDoc({
            id: "second-chapter-linked",
            title: "അബൂബക്കർ (റ) വിന്റെ കുടുംബം",
            slug: "abubakr-family",
            bookId: "VASLmPAbVSr1pNndrUKP",
            bookSlug: "khilaaphathurraashida",
            bookName: "ഖിലാഫതുർറാശിദ",
            type: "CHAPTER",
            isChapter: true,
            order: 2,
            priority: 2,
            status: "published",
            visible: true,
            content: "<p>Chapter 2 content</p>"
        }, "second-chapter-linked");

        const conflictingBookSlugChapter = normalizeArticleDoc({
            id: "other-book-chapter",
            title: "Umayyad Chapter",
            bookId: "VASLmPAbVSr1pNndrUKP",
            bookSlug: "umaviyya-khilaaphathth",
            bookName: "ഉമവിയ്യ ഖിലാഫത്ത്",
            type: "CHAPTER",
            isChapter: true,
            order: 3,
            status: "published",
            visible: true,
            content: "<p>Other book chapter</p>"
        }, "other-book-chapter");

        const chilluVariant1 = normalizeArticleDoc({
            id: "chillu-1",
            title: "ഈ സ്ത്രീയി\u0D32\u0D4D\u200D രാജാവ് പിറക്കും",
            bookId: "VASLmPAbVSr1pNndrUKP",
            bookSlug: "khilaaphathurraashida",
            type: "CHAPTER",
            isChapter: true,
            order: 3,
            status: "published",
            visible: true,
            content: "<p>Variant 1</p>"
        }, "chillu-1");
        const chilluVariant2 = normalizeArticleDoc({
            id: "chillu-2",
            title: "ഈ സ്ത്രീയിൽ രാജാവ് പിറക്കും",
            bookId: "VASLmPAbVSr1pNndrUKP",
            bookSlug: "khilaaphathurraashida",
            type: "CHAPTER",
            isChapter: true,
            order: 3,
            status: "published",
            visible: true,
            content: "<p>Variant 2 longer content here</p>"
        }, "chillu-2");

        const subsetPool = [subsetBook, liveChapter1, chapter2LinkedByBookId, conflictingBookSlugChapter];
        const origFetch = globalThis.fetch;
        globalThis.fetch = async () => new Response(JSON.stringify({ documents: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
        });
        try {
            assert.equal(countBookChapters(subsetBook, subsetPool), 2, "Partial book.chapters must still union all bookId-linked published chapters");
            assert.deepStrictEqual(
                filterAndSortChapters(subsetBook, subsetPool).map(c => c.id),
                ["8VdIEwU884tvxRito6XF", "second-chapter-linked"],
                "Cross-book conflicting bookSlug must be excluded"
            );
            const asyncRes = await getBookChapters(subsetBook.id, {
                articlesPool: subsetPool,
                skipBookFetch: true,
                includeFallback: false,
                timeoutMs: 3000
            });
            assert.equal(asyncRes.chapters.length, 2, "Async getBookChapters must also union linked chapters when book.chapters is a subset");
            assert.equal(getSyncBookChapters(subsetBook, subsetPool).length, 2, "Sync getBookChapters must match count 2");

            const chilluPool = [subsetBook, chilluVariant1, chilluVariant2];
            assert.equal(countBookChapters(subsetBook, chilluPool), 1, "Malayalam ZWJ vs atomic chillu titles must deduplicate in js/book-data.js");
            assert.equal(getSyncBookChapters(subsetBook, chilluPool).length, 1, "Malayalam ZWJ vs atomic chillu titles must deduplicate in book-data.js");
        } finally {
            globalThis.fetch = origFetch;
        }
        console.log("  [OK] 6. Subset book.chapters unioning, cross-book conflict guard, and Malayalam chillu dedup verified.");
    }

    // 7. Stray untitled book (B82Bw3OHhsMnWmEB8nPV) is excluded across public-status, api/home-feed, app.js, library.js, and admin.js
    {
        const { filterPublicCollections } = await import("../js/public-status.js");
        const strayBook = {
            id: "B82Bw3OHhsMnWmEB8nPV",
            title: "",
            author: "Nuqtha Press",
            color: "#7b2d26",
            contents: [],
            order: 1,
            visible: true,
            status: "published",
            _imageCollection: "books"
        };
        const realBook = {
            id: "dHZYGX0Ca7afRrmrbGzD",
            title: "ഖിലാഫതുർറാശിദ",
            author: "സുലൈമാൻ ഫൈസി കിഴിശ്ശേരി",
            slug: "khilaaphathurraashida",
            type: "BOOK",
            isBook: true,
            visible: true,
            status: "published",
            _imageCollection: "books"
        };
        const filtered = filterPublicCollections([], [strayBook, realBook]);
        assert.deepStrictEqual(filtered.books.map(b => b.id), ["dHZYGX0Ca7afRrmrbGzD"], "filterPublicCollections must exclude B82Bw3OHhsMnWmEB8nPV and keep real books");

        const apiSrc = fs.readFileSync(path.resolve("api/home-feed.js"), "utf8");
        assert.ok(apiSrc.includes("isExcludedPublicRecord(item)"), "api/home-feed.js must filter out excluded records");
        assert.ok(apiSrc.includes('collectionName === "books" && !String(item.title'), "api/home-feed.js must drop blank-title books");

        const appSrc = fs.readFileSync(path.resolve("app.js"), "utf8");
        assert.ok(appSrc.includes("B82Bw3OHhsMnWmEB8nPV"), "app.js must explicitly exclude B82Bw3OHhsMnWmEB8nPV");
        assert.ok(appSrc.includes("premium-books-grid--cols-"), "app.js must apply responsive column count class on #shelf-books-grid");

        const adminLibSrc = fs.readFileSync(path.resolve("admin-library.js"), "utf8");
        assert.ok(adminLibSrc.includes("Please enter a valid book title before saving."), "admin-library.js must block blank-title book submissions");

        const stylesSrc = fs.readFileSync(path.resolve("styles.css"), "utf8");
        assert.ok(stylesSrc.includes(".premium-books-grid--cols-3") && stylesSrc.includes("max-width: 58.5rem"), "styles.css must configure compact balanced 3-col desktop grid");
        console.log("  [OK] 7. Untitled book exclusion, admin guard, and desktop book grid responsiveness verified.");
    }

    console.log("==================================================");
    console.log("PASS: ALL BOOK CHAPTER COUNT SYNC TESTS PASSED!");
    console.log("==================================================");
}

runTests().catch(err => {
    console.error("Test failure:", err);
    process.exit(1);
});
