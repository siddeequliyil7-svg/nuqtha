/**
 * Test: Navbar styling, profile icon state (no fallback 'U' letter), and category routing fixes.
 */
import assert from "node:assert";
import fs from "node:fs";

// Mock window.location before importing
global.window = {
    location: {
        pathname: '/',
        protocol: 'https:'
    }
};

import {
    normalizeCategoryName,
    categorySlug,
    categoryUrl
} from "../js/category-link.js";

console.log("==================================================");
console.log("RUNNING NAVBAR, PROFILE ICON & CATEGORY ROUTING TESTS");
console.log("==================================================");

// ─── Test 1: Category URL generation on home vs subpages ───
console.log("Test 1: Verifying categoryUrl on home page vs article pages...");

// On home page:
assert.strictEqual(categoryUrl("HISTORY"), "#history", "On home page, categoryUrl('HISTORY') must return '#history' without leading slash");
assert.strictEqual(categoryUrl("STUDY"), "#study", "On home page, categoryUrl('STUDY') must return '#study'");
assert.strictEqual(categoryUrl("STORY"), "#story", "On home page, categoryUrl('STORY') must return '#story'");
assert.strictEqual(categoryUrl("BOOKS"), "#books", "On home page, categoryUrl('BOOKS') must return '#books'");
assert.strictEqual(categoryUrl("ALL"), "#home", "On home page, categoryUrl('ALL') must return '#home'");

// On article page:
global.window.location.pathname = '/article.html';
assert.strictEqual(categoryUrl("HISTORY"), "/#history", "On article page, categoryUrl('HISTORY') must return '/#history'");
assert.strictEqual(categoryUrl("BOOKS"), "/#books", "On article page, categoryUrl('BOOKS') must return '/#books'");
assert.strictEqual(categoryUrl("ALL"), "/", "On article page, categoryUrl('ALL') must return '/'");

console.log("  [OK] Category URL generation correctly uses in-page hash on Home and absolute path on subpages.");

// ─── Test 2: Category feed filtering logic (no stripping of articles with playlist/book names) ───
console.log("Test 2: Verifying category feed does NOT strip articles that have playlist/book names...");

const sampleArticles = [
    { id: "1", title: "History Article 1", category: "HISTORY", playlistName: "Islamic History Series" },
    { id: "2", title: "History Article 2", category: "history", bookName: "History Volume 1" },
    { id: "3", title: "Study Article 1", category: "STUDY" },
    { id: "4", title: "Story Article 1", category: "STORY" },
    { id: "5", title: "Dedicated Book Cover", type: "BOOK", isBook: true, category: "BOOKS" },
    { id: "6", title: "Book Chapter 1", type: "CHAPTER", isChapter: true, category: "HISTORY", bookId: "5" }
];

const isChapterEntity = (a) => a.isChapter === true || a.type === "CHAPTER";
const isBookCover = (a) => ((a.type || "").toUpperCase() === "BOOK" || a.isBook === true) && !isChapterEntity(a);

const filterCategoryArticles = (articles, category) => {
    const targetNorm = normalizeCategoryName(category).toUpperCase();
    return articles.filter(a => {
        if (isBookCover(a)) return false;
        const catNorm = normalizeCategoryName(a.category).toUpperCase();
        return catNorm === targetNorm || 
               categorySlug(catNorm) === categorySlug(targetNorm) ||
               (targetNorm === "HISTORY" && (catNorm === "HISTORY" || catNorm === "ചരിത്രം")) ||
               (targetNorm === "STUDY" && (catNorm === "STUDY" || catNorm === "പഠനം")) ||
               (targetNorm === "STORY" && (catNorm === "STORY" || catNorm === "കഥ"));
    });
};

const historyResults = filterCategoryArticles(sampleArticles, "HISTORY");
assert.strictEqual(historyResults.length, 3, "All 3 history articles/chapters must be included (none stripped due to playlist/book name)");
assert.ok(historyResults.some(a => a.id === "1"), "Article with playlistName must be included in HISTORY feed");
assert.ok(historyResults.some(a => a.id === "2"), "Article with bookName & lowercase category must be included in HISTORY feed");
assert.ok(historyResults.some(a => a.id === "6"), "Chapter with bookId must be included in HISTORY feed");
assert.strictEqual(historyResults.some(a => a.id === "5"), false, "Dedicated book cover wrapper must be excluded from HISTORY feed");

console.log("  [OK] Category filtering keeps all relevant articles and chapters, excluding only book covers.");

// ─── Test 3: Top Navbar controls cleanup & Drawer Login/Logout ───
console.log("Test 3: Verifying Top Navbar cleanup (search + 3-lines menu only) and Drawer Login/Logout...");

const indexHtml = fs.readFileSync(fs.existsSync("nuqtha/index.html") ? "nuqtha/index.html" : "index.html", "utf8");
const articleHtml = fs.readFileSync(fs.existsSync("nuqtha/article.html") ? "nuqtha/article.html" : "article.html", "utf8");
const authUiJs = fs.readFileSync(fs.existsSync("nuqtha/js/auth-ui.js") ? "nuqtha/js/auth-ui.js" : "js/auth-ui.js", "utf8");

// Top Navbar: centered brand, search, hamburger, and profile auth controls
assert.ok(
    indexHtml.includes('id="header-search-btn"'),
    "index.html must have header-search-btn in top navbar"
);
assert.ok(
    indexHtml.includes('id="sidebar-toggle-btn"'),
    "index.html must have sidebar-toggle-btn in top navbar"
);
assert.strictEqual(
    indexHtml.includes('id="header-auth-container"'),
    true,
    "index.html top navbar must contain header-auth-container"
);
assert.ok(indexHtml.includes('id="header-signin-btn"') && indexHtml.includes('id="header-user-btn"'),
    "Header must expose sign-in and signed-in profile states");
assert.ok(indexHtml.includes('id="header-signin-btn"') &&
    indexHtml.includes('id="header-user-avatar-fallback"'),
    "Header must provide a visible profile glyph for guests and signed-in users without an avatar");
assert.ok(authUiJs.includes("userAvatarImg.hidden = false") &&
    authUiJs.includes("userAvatarImg.hidden = true"),
    "Signed-in profile avatars must clear image-loader hidden state and retain the profile glyph as a fallback");
assert.ok(indexHtml.includes('id="dropdown-signout-btn"'),
    "Signed-in profile menu must provide sign-out");
assert.strictEqual(indexHtml.includes('id="drawer-login-btn"'), false,
    "Sidebar must not contain a separate login button");
assert.strictEqual(indexHtml.includes('id="drawer-logout-btn"'), false,
    "Sidebar must not contain a separate logout button");
assert.strictEqual(indexHtml.includes('id="drawer-guest-info"'), false,
    "Sidebar must not contain a separate guest account card");
assert.strictEqual(indexHtml.includes('id="drawer-user-info"'), false,
    "Sidebar must not contain a separate signed-in account card");
assert.strictEqual(indexHtml.includes('id="drawer-auth-section"'), false,
    "Sidebar must not contain a separate auth section");
assert.ok(indexHtml.includes('w-72 max-w-[82vw]'),
    "Mobile sidebar must use a compact width");

// Verify that initial letter 'U' is completely removed
assert.strictEqual(
    indexHtml.includes('>U<'),
    false,
    "index.html must not contain hardcoded fallback initial 'U'!"
);
assert.strictEqual(
    articleHtml.includes('<span id="header-user-avatar-initial">U</span>'),
    false,
    "article.html must not contain hardcoded fallback initial 'U' in header-user-avatar-initial!"
);
assert.strictEqual(
    articleHtml.includes('<span id="dropdown-user-avatar-initial">U</span>'),
    false,
    "article.html must not contain hardcoded fallback initial 'U' in dropdown-user-avatar-initial!"
);

// Verify auth-ui.js does not fall back to "U" and wires header auth controls
assert.strictEqual(
    authUiJs.includes('|| "U"'),
    false,
    "auth-ui.js must not contain fallback letter 'U'!"
);
assert.ok(authUiJs.includes('header-signin-btn') && authUiJs.includes('header-user-btn'),
    "auth-ui.js must wire sign-in and signed-in profile controls");
assert.strictEqual(articleHtml.includes(">SHARE:</span>"), false,
    "Article share bar must not render a SHARE label");

console.log("  [OK] Header auth, compact navigation, and icon-only article share controls are configured.");

// ─── Test 4: Navbar layout & responsiveness ───
console.log("Test 4: Verifying navbar layout & desktop/mobile alignment classes...");

assert.ok(
    indexHtml.includes('absolute left-1/2 top-1/2') && indexHtml.includes('id="category-nav"'),
    "Brand must be centered independently of the navigation actions"
);

const stylesCss = fs.readFileSync(fs.existsSync("nuqtha/styles.css") ? "nuqtha/styles.css" : "styles.css", "utf8");
assert.ok(
    stylesCss.includes('.top-canopy-band') && stylesCss.includes('height: 16px;') && stylesCss.includes('height: 20px;'),
    "top-canopy-band must have compact height (16px mobile, 20px desktop)"
);
assert.ok(
    stylesCss.includes('.category-pill-link,') && stylesCss.includes('z-index: 2;'),
    "Category links and badges must have z-index: 2 to prevent card stretched-link interception"
);
assert.ok(
    stylesCss.includes('.header-profile-btn:not(.hidden)') &&
        stylesCss.includes('#header-signin-btn svg') &&
        stylesCss.includes('#header-user-btn svg'),
    "Visible profile controls and their icons must retain an explicit layout on mobile and desktop"
);

console.log("  [OK] Navbar layout, spacing, and z-index ordering correctly configured.");

console.log("==================================================");
console.log("PASS: ALL NAVBAR, PROFILE ICON & CATEGORY ROUTING TESTS PASSED!");
console.log("==================================================");
