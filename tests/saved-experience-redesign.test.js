/**
 * Test: NUQTHA Premium Library & Saved Experience Redesign
 */
import assert from "node:assert";
import fs from "node:fs";

// Mock browser storage for saved-items unit tests
const createMemoryStorage = () => {
    const store = new Map();
    return {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear()
    };
};

globalThis.localStorage = createMemoryStorage();
globalThis.sessionStorage = createMemoryStorage();

import {
    getLocalSavedIds,
    saveLocalItemSnapshot,
    removeLocalSavedItem,
    resolveSavedLibraryItems
} from "../js/saved-items.js";
import { formatCategoryDisplayName, mergeCategoryOptions } from "../js/category-store.js";

console.log("==================================================");
console.log("RUNNING LIBRARY & SAVED REDESIGN TESTS");
console.log("==================================================");

// ─── 1. Side Navigation & Header Saved Copy (Zero Malayalam in Library/Saved UI) ───
console.log("Test 1: Checking drawer & dropdown labels in index.html and author.html...");
const indexHtml = fs.readFileSync("index.html", "utf8");
const authorHtml = fs.readFileSync("author.html", "utf8");
const appJs = fs.readFileSync("app.js", "utf8");
const libJs = fs.readFileSync("library.js", "utf8");
const libCss = fs.readFileSync("library.css", "utf8");
const stylesCss = fs.readFileSync("styles.css", "utf8");
const firestoreRules = fs.readFileSync("firestore.rules", "utf8");

assert.ok(indexHtml.includes('id="drawer-saved-link"'), "index.html must include #drawer-saved-link");
assert.ok(indexHtml.includes('<span>Saved</span><span id="drawer-saved-count"'), "Drawer saved link must use clean 'Saved' label");
assert.ok(!indexHtml.includes("എന്റെ ലൈബ്രറി") && !indexHtml.includes("(My Library)"), "index.html must not contain Malayalam 'My Library' text");
assert.ok(indexHtml.includes('placeholder="Search articles and books"'), "Drawer and header search inputs must have English placeholder 'Search articles and books'");
assert.ok(!indexHtml.includes("ലേഖനങ്ങൾ തിരയുക"), "Drawer search label must not contain Malayalam text");
assert.ok(authorHtml.includes('<span>Saved</span>'), "author.html dropdown Saved item must read 'Saved'");
assert.ok(!authorHtml.includes("സേവ് ചെയ്തവ"), "author.html must not contain Malayalam Saved text");

// ─── 2. Royal Blue Drawer Accent & Clean Category Formatting ───
console.log("Test 2: Checking royal blue accents and Title Case category formatting...");
assert.ok(stylesCss.includes(".drawer-link[aria-current=\"page\"]") && stylesCss.includes("#1d4ed8"), "Drawer active item must highlight with royal blue accent");
assert.strictEqual(formatCategoryDisplayName("islamic-scholars", "ISLAMIC SCHOLARS"), "Islamic Scholars");
assert.strictEqual(formatCategoryDisplayName("kerala-islamic-scholars", "KERALA ISLAMIC SCHOLARS"), "Kerala Islamic Scholars");
const mergedCats = mergeCategoryOptions([], [{ category: "ISLAMIC SCHOLARS" }, { category: "KERALA ISLAMIC SCHOLARS" }]);
assert.deepStrictEqual(
    mergedCats.map(c => c.name),
    ["Islamic Scholars", "Kerala Islamic Scholars"],
    "Standard categories must render in clean Title Case"
);

// ─── 3. Library & Saved UI Structure, Copy, and Constraints ───
console.log("Test 3: Checking Library & Saved UI tabs, copy, and layout...");
assert.ok(libJs.includes('>Library</button>') && libJs.includes('>Saved</button>'), "Library tabs must be labeled 'Library' and 'Saved'");
assert.ok(!libJs.includes("3D ലൈബ്രറി") && !libJs.includes("എന്റെ ലൈബ്രറി") && !libJs.includes("ലേഖനങ്ങൾ കാണുക"), "library.js must have zero Malayalam UI labels");
assert.ok(libJs.includes("Your saved articles and stories, all in one place."), "Saved tab must display the required subtitle");
assert.ok(libJs.includes("No saved items yet"), "Saved empty state must display 'No saved items yet'");
assert.ok(libJs.includes("Save articles and stories to find them here whenever you need them."), "Saved empty state must include the required helper description");
assert.ok(libJs.includes("Browse Articles"), "Saved empty state must include 'Browse Articles' button");
assert.ok(libJs.includes("Remove from Saved"), "Saved cards must expose accessible 'Remove from Saved' button");
assert.ok(libJs.includes("md:grid-cols-2 lg:grid-cols-3"), "Saved view must use a responsive multi-column grid");
assert.ok(libCss.includes("overflow-x: clip;"), "#library must guard against horizontal overflow");
assert.ok(libCss.includes(".lib-tab-btn[aria-selected=\"true\"]") && libCss.includes("#1d4ed8"), "library.css must style active tab with royal blue accent");

// ─── 4. Drawer routing and view switching in app.js ───
console.log("Test 4: Checking drawer & URL routing in app.js...");
assert.ok(appJs.includes('link.id === "drawer-saved-link"'), "Drawer click handler must cleanly route Saved clicks");
assert.ok(appJs.includes('window.showNuqthaView("library", "saved")'), "Saved navigation entrypoints must open Library view on Saved tab");
assert.ok(!appJs.includes("സേവ് ചെയ്ത ലേഖനങ്ങൾ"), "Fallback saved feed in app.js must use English headings");

// ─── 5. Functional Saved Store Add / Resolve / Remove ───
console.log("Test 5: Verifying real Saved store add, metadata resolution, and remove...");
localStorage.clear();
localStorage.setItem("nuqtha_saved_articles", JSON.stringify(["art-legacy-1"]));
saveLocalItemSnapshot({
    id: "art-2",
    title: "Islamic History Note",
    author: "Dr. Ahmed",
    category: "history",
    coverThumbUrl: "https://example.com/cover.jpg"
});
assert.deepStrictEqual(getLocalSavedIds().sort(), ["art-2", "art-legacy-1"].sort());

const resolved = await resolveSavedLibraryItems({
    articles: [
        { id: "art-legacy-1", title: "Legacy Story Title", author: "Salman", category: "story", slug: "legacy-story" },
        { id: "art-2", title: "Islamic History Note", author: "Dr. Ahmed", category: "history", slug: "history-note", imageUrl: "https://example.com/cover.jpg" }
    ],
    books: []
});
assert.strictEqual(resolved.length, 2, "Must resolve both saved items");
assert.strictEqual(resolved.find(it => it.itemId === "art-legacy-1")?.title, "Legacy Story Title", "Legacy saved ID must resolve real article title");

removeLocalSavedItem("art-legacy-1");
assert.deepStrictEqual(getLocalSavedIds(), ["art-2"], "Removing item must clear it cleanly from local caches");

// ─── 6. Firestore rules for users/{userId}/saved/{savedId} ───
console.log("Test 6: Checking Firestore saved subcollection rules...");
assert.ok(
    firestoreRules.includes("allow read, delete: if request.auth != null && request.auth.uid == userId;"),
    "firestore.rules must permit owner read & delete on saved subcollection without evaluating request.resource"
);

console.log("==================================================");
console.log("PASS: ALL LIBRARY & SAVED REDESIGN TESTS PASSED!");
console.log("==================================================");
