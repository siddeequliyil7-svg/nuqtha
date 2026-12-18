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

const { normalizeArticleDoc } = await import("../schema-validator.js");
const { getBookChapters: getSyncBookChapters } = await import("../book-data.js");
const {
    countBookChapters,
    filterAndSortChapters,
    getBookChapters,
    isArticleInBook
} = await import("../js/book-data.js");

function loadAdminDeletionHelpers() {
    const adminSrc = fs.readFileSync(path.resolve("admin.js"), "utf8");
    const windowAssignments = [];
    const ctx = {
        window: new Proxy({}, {
            set(target, prop, value) {
                target[prop] = value;
                windowAssignments.push(prop);
                return true;
            }
        })
    };

    const normalizeMatch = adminSrc.match(/function normalizeStringClean\([^)]*\)\s*\{[\s\S]*?\n\}/);
    const chapterHelperMatch = adminSrc.match(/function isExplicitChapterRecord\(art\)\s*\{[\s\S]*?\n\}/);
    const validTitleMatch = adminSrc.match(/function getValidBookTitle\(art\)\s*\{[\s\S]*?\n\}/);
    const mainBookMatch = adminSrc.match(/export function isMainBook\(art\)\s*\{[\s\S]*?\n\}/);
    const catalogMatch = adminSrc.match(/function isBookCatalogRecord\(art\)\s*\{[\s\S]*?\n\}/);
    const extractRefMatch = adminSrc.match(/function extractChapterRefId\(ch\)\s*\{[\s\S]*?\n\}/);
    const deletionHelpersMatch = adminSrc.match(
        /function normalizeBookCleanupSlug\(value\)[\s\S]*?linkedChapters\s*\};\s*\}/
    );

    assert.ok(normalizeMatch, "Must locate normalizeStringClean in admin.js");
    assert.ok(chapterHelperMatch, "Must locate isExplicitChapterRecord in admin.js");
    assert.ok(validTitleMatch, "Must locate getValidBookTitle in admin.js");
    assert.ok(mainBookMatch, "Must locate isMainBook in admin.js");
    assert.ok(catalogMatch, "Must locate isBookCatalogRecord in admin.js");
    assert.ok(extractRefMatch, "Must locate extractChapterRefId in admin.js");
    assert.ok(deletionHelpersMatch, "Must locate book deletion helpers in admin.js");

    const code = [
        normalizeMatch[0],
        chapterHelperMatch[0],
        validTitleMatch[0],
        mainBookMatch[0].replace(/^export\s+/, ""),
        catalogMatch[0],
        extractRefMatch[0],
        deletionHelpersMatch[0],
        "globalThis.__helpers = { normalizeBookCleanupSlug, getChapterBookLinkInfo, buildDetachedChapterPayload, collectBookDeletionTargets };"
    ].join("\n\n");

    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    return ctx.__helpers;
}

async function runTests() {
    console.log("==================================================");
    console.log("RUNNING BOOK DELETE & RE-CREATE REGRESSION TESTS");
    console.log("==================================================");

    const {
        buildDetachedChapterPayload,
        collectBookDeletionTargets
    } = loadAdminDeletionHelpers();

    // Scenario: "ഖിലാഫത്ത് പ്രസ്ഥാനം" exists across merged books + duplicate catalog doc,
    // with chapters linked via bookId, parentBookId, bookName, bookTitle, bookSlug, playlistName, and book ref.
    const primaryBook = {
        id: "book_khilafat_books",
        _mergedBookIds: ["book_khilafat_books", "book_khilafat_articles"],
        __adminCollection: "books",
        type: "BOOK",
        isBook: true,
        title: "ഖിലാഫത്ത് പ്രസ്ഥാനം",
        bookName: "ഖിലാഫത്ത് പ്രസ്ഥാനം",
        slug: "khilaaphathth-prasthaanam",
        bookSlug: "khilaaphathth-prasthaanam",
        status: "published",
        chapters: ["ch_by_id", "ch_by_title", "ch_other_book"],
        articleIds: ["ch_by_id", "ch_by_article_ids"]
    };

    const duplicateBookCopy = {
        id: "book_khilafat_dup",
        __adminCollection: "articles",
        type: "BOOK",
        isBook: true,
        title: "ഖിലാഫത്ത് പ്രസ്ഥാനം",
        bookName: "ഖിലാഫത്ത് പ്രസ്ഥാനം",
        slug: "khilaaphathth-prasthaanam-legacy",
        status: "published",
        chapters: ["ch_by_legacy_book_field"]
    };

    const otherLiveBook = normalizeArticleDoc({
        id: "book_abbasid",
        title: "അബ്ബാസിയ്യ ഖിലാഫത്ത്",
        bookName: "അബ്ബാസിയ്യ ഖിലാഫത്ത്",
        slug: "abbaasiyya-khilaaphathth",
        type: "BOOK",
        isBook: true,
        status: "published",
        chapters: ["ch_other_book"]
    }, "book_abbasid");

    const chById = normalizeArticleDoc({
        id: "ch_by_id",
        title: "അധ്യായം 1",
        slug: "story/khilaaphathth-prasthaanam/ch-1",
        bookId: "book_khilafat_books",
        parentBookId: "book_khilafat_books",
        bookName: "ഖിലാഫത്ത് പ്രസ്ഥാനം",
        bookSlug: "khilaaphathth-prasthaanam",
        category: "Chapter",
        type: "CHAPTER",
        isChapter: true,
        chapterIndex: 1,
        status: "published",
        content: "<p>Chapter 1</p>"
    }, "ch_by_id");

    const chByTitle = {
        ...normalizeArticleDoc({
            id: "ch_by_title",
            title: "അധ്യായം 2",
            slug: "story/khilaaphathth-prasthaanam/ch-2",
            bookId: "book_khilafat_articles",
            category: "Chapter",
            type: "CHAPTER",
            isChapter: true,
            status: "published",
            content: "<p>Chapter 2</p>"
        }, "ch_by_title"),
        bookTitle: "ഖിലാഫത്ത് പ്രസ്ഥാനം",
        bookSlug: "khilaaphathth-prasthaanam",
        playlistName: "ഖിലാഫത്ത് പ്രസ്ഥാനം"
    };

    const chByLegacyBook = {
        ...normalizeArticleDoc({
            id: "ch_by_legacy_book_field",
            title: "അധ്യായം 3",
            slug: "story/khilaaphathth-prasthaanam/ch-3",
            category: "History",
            type: "ARTICLE",
            isChapter: true,
            status: "published",
            content: "<p>Chapter 3</p>"
        }, "ch_by_legacy_book_field"),
        book: {
            id: "book_khilafat_dup",
            title: "ഖിലാഫത്ത് പ്രസ്ഥാനം",
            slug: "khilaaphathth-prasthaanam"
        }
    };

    const chByArticleIds = normalizeArticleDoc({
        id: "ch_by_article_ids",
        title: "അധ്യായം 4",
        category: "Study",
        status: "published",
        content: "<p>Chapter 4</p>"
    }, "ch_by_article_ids");

    const chOtherBook = normalizeArticleDoc({
        id: "ch_other_book",
        title: "അബ്ബാസി ഖിലാഫത്ത് ആമുഖം",
        bookId: "book_abbasid",
        bookName: "അബ്ബാസിയ്യ ഖിലാഫത്ത്",
        bookSlug: "abbaasiyya-khilaaphathth",
        category: "Chapter",
        type: "CHAPTER",
        isChapter: true,
        status: "published",
        content: "<p>Other book chapter</p>"
    }, "ch_other_book");

    const standaloneArticle = normalizeArticleDoc({
        id: "art_standalone",
        title: "ചരിത്ര പഠനം",
        category: "History",
        type: "ARTICLE",
        status: "published",
        content: "<p>Independent article</p>"
    }, "art_standalone");

    const records = [
        primaryBook,
        duplicateBookCopy,
        otherLiveBook,
        chById,
        chByTitle,
        chByLegacyBook,
        chByArticleIds,
        chOtherBook,
        standaloneArticle
    ];

    // 1. Collect all duplicate/merged book IDs and linked chapters without touching other books or standalone articles
    const targets = collectBookDeletionTargets("book_khilafat_books", "ഖിലാഫത്ത് പ്രസ്ഥാനം", records, primaryBook);

    assert.deepStrictEqual(
        new Set(targets.bookIdsToDelete),
        new Set(["book_khilafat_books", "book_khilafat_articles", "book_khilafat_dup"]),
        "Must collect primary, merged, and duplicate book doc IDs for deletion across both collections"
    );

    const linkedIds = new Set(targets.linkedChapters.map(ch => ch.id));
    assert.deepStrictEqual(
        linkedIds,
        new Set(["ch_by_id", "ch_by_title", "ch_by_legacy_book_field", "ch_by_article_ids"]),
        "Must match chapters linked via id, merged id, bookTitle, bookSlug, playlistName, book object, and articleIds"
    );
    assert.ok(!linkedIds.has("ch_other_book"), "Must NOT detach chapters belonging to a different live book");
    assert.ok(!linkedIds.has("art_standalone"), "Must NOT touch unrelated standalone articles");
    console.log("  [OK] 1. collectBookDeletionTargets identifies all duplicate copies & chapter links safely.");

    // 2. Detaching all linked chapters + removing deleted book copies leaves re-added book with 0 chapters
    for (const ch of targets.linkedChapters) {
        Object.assign(ch, buildDetachedChapterPayload(ch));
    }
    const deletedIdSet = new Set(targets.bookIdsToDelete);
    const afterDeletePool = records.filter(r => !deletedIdSet.has(r.id));

    // Re-add "ഖിലാഫത്ത് പ്രസ്ഥാനം" with fresh ID, same title & same slug, empty chapters/articleIds
    const recreatedBook = normalizeArticleDoc({
        id: "book_khilafat_new",
        title: "ഖിലാഫത്ത് പ്രസ്ഥാനം",
        bookName: "ഖിലാഫത്ത് പ്രസ്ഥാനം",
        slug: "khilaaphathth-prasthaanam",
        bookSlug: "khilaaphathth-prasthaanam",
        type: "BOOK",
        isBook: true,
        status: "published",
        chapters: [],
        articleIds: []
    }, "book_khilafat_new");
    recreatedBook._hasExplicitChaptersField = true;

    const recreatedPool = [recreatedBook, ...afterDeletePool];

    assert.equal(countBookChapters(recreatedBook, recreatedPool), 0, "Re-created book card count must be 0");
    assert.deepStrictEqual(
        filterAndSortChapters(recreatedBook, recreatedPool, { includeDrafts: true }),
        [],
        "Re-created book must have 0 chapters in Admin & Reader pools (never re-attach old chapters)"
    );
    assert.equal(getSyncBookChapters(recreatedBook, recreatedPool).length, 0, "Sync book chapter list must be empty");

    for (const oldCh of targets.linkedChapters) {
        assert.equal(isArticleInBook(oldCh, recreatedBook), false, `Old chapter ${oldCh.id} must NOT match recreated book`);
    }

    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ documents: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
    });
    try {
        const readerRes = await getBookChapters(recreatedBook.id, {
            articlesPool: recreatedPool,
            skipBookFetch: true,
            includeFallback: false,
            timeoutMs: 3000
        });
        assert.equal(readerRes.chapters.length, 0, "Public getBookChapters must return 0 chapters for recreated book");
    } finally {
        globalThis.fetch = origFetch;
    }

    // Other live book and standalone article remain untouched
    assert.equal(countBookChapters(otherLiveBook, recreatedPool), 1, "Other live book retains its chapter cleanly");
    assert.equal(standaloneArticle.category, "HISTORY", "Standalone article remains untouched");
    assert.equal(standaloneArticle.isChapter, false);
    console.log("  [OK] 2. Re-added book with same title/slug starts clean with 0 chapters; other book & articles untouched.");

    // 3. Structural guarantees in admin.js for Step 1, Reset, Detach, and deleteBookById
    {
        const adminSrc = fs.readFileSync(path.resolve("admin.js"), "utf8");
        assert.ok(adminSrc.includes("const activeBookInList = (activeBookCoverDoc && activeBookCoverDoc.id)"), "handleSaveBookStep1 must verify activeBookCoverDoc is still in currentArticlesList");
        assert.ok(adminSrc.includes("if (activeBookCoverDoc && !activeBookInList)"), "handleSaveBookStep1 must clear deleted activeBookCoverDoc before saving");
        assert.ok(adminSrc.includes("invalidateAdminArticleCache();") && adminSrc.includes('action: "delete-book"'), "deleteBookById must invalidate caches and bump settings/meta");
        assert.ok(adminSrc.includes("renderBookChaptersReorderList([]);"), "resetBookManagerForm must clear Step 3 chapter list DOM");
        assert.ok(adminSrc.includes('bookTitle: "",') && adminSrc.includes('book: "",'), "Both deleteBookById and detach must clear bookTitle and book fields");
        console.log("  [OK] 3. admin.js Step 1 activeBookCoverDoc guard, cache invalidation, and DOM reset verified.");
    }

    console.log("==================================================");
    console.log("PASS: ALL BOOK DELETE & RE-CREATE TESTS PASSED!");
    console.log("==================================================");
}

runTests().catch(err => {
    console.error("Test failure:", err);
    process.exit(1);
});
