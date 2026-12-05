import assert from "node:assert/strict";
import fs from "node:fs";

function createMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    }
  };
}

globalThis.sessionStorage = createMemoryStorage();
globalThis.localStorage = createMemoryStorage();
globalThis.window = {
  localStorage: globalThis.localStorage,
  sessionStorage: globalThis.sessionStorage,
  addEventListener: () => {}
};

const cacheMod = await import("../js/firestore-cache.js");
const uiSafeMod = await import("../js/ui-safe.js");

const {
  HOME_WARM_STORAGE_KEY,
  ARTICLES_LIST_CACHE_KEY,
  PUBLIC_COLLECTIONS_CACHE_KEY,
  compactListItemForCache,
  readArticlesListCache,
  writeArticlesListCache
} = cacheMod;
const { clearVolatileStorage } = uiSafeMod;

console.log("==================================================");
console.log("RUNNING HOME SKELETON & INSTANT RESTORE TESTS");
console.log("==================================================");

// 1. Verify no brown/orange category-name placeholders remain in home renderers or SVG
const appJs = fs.readFileSync("app.js", "utf8");
assert.ok(!appJs.includes("from-[#b8542c]"), "app.js must not use brown/orange gradient backgrounds for card placeholders");
assert.ok(!appJs.includes("#4a3328") && !appJs.includes("#2a201c"), "app.js carousel must not use hardcoded brown gradient placeholder box");
assert.ok(!appJs.includes("catLabel || 'ലേഖനം'"), "app.js carousel must not render category text inside loading placeholder");
assert.ok(!appJs.includes("${categoryMalayalam}</span>"), "app.js cards must not render category name text in image placeholder boxes");
assert.ok(appJs.includes("nuqtha-img-slot") && appJs.includes("data-nuqtha-image-skeleton"), "app.js cards must render neutral skeleton slots while images load");

const svgPlaceholder = fs.readFileSync("public/article-placeholder.svg", "utf8");
assert.ok(!svgPlaceholder.includes("#c45d33") && !svgPlaceholder.includes("#9f411d") && !svgPlaceholder.includes("#6e2911"),
  "article-placeholder.svg must use neutral palette, not bright brown/orange gradient");
console.log("  [OK] Zero brown/orange category-name placeholder boxes remain.");

// 2. Verify CSS skeleton-only rules
const stylesCss = fs.readFileSync("styles.css", "utf8");
assert.ok(stylesCss.includes(".nuqtha-img-slot:not(.is-image-empty) > [data-nuqtha-image-placeholder]"),
  "styles.css must suppress placeholders until image loading genuinely settles empty");
assert.ok(stylesCss.includes(".nuqtha-img-slot.is-image-loaded > [data-nuqtha-image-skeleton]"),
  "styles.css must hide skeleton overlay immediately once image loads");
console.log("  [OK] styles.css enforces skeleton-only loading before image load.");

// 3. Verify compactListItemForCache preserves HTTPS image URLs even under metadata-only compaction
const longCdnUrl = "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/covers%2Fbadr-study-cover-2026-very-long-token-string.jpg?alt=media&token=12345678-aaaa-bbbb-cccc-ddddeeeeffff";
const compactedHttps = compactListItemForCache({
  id: "art-https-1",
  title: "Sample",
  imageUrl: longCdnUrl,
  thumbnailUrl: longCdnUrl,
  status: "published"
}, 0);
assert.equal(compactedHttps.imageUrl, longCdnUrl, "compactListItemForCache must preserve real HTTPS image URLs");
assert.equal(compactedHttps.thumbnailUrl, longCdnUrl, "compactListItemForCache must preserve real HTTPS thumbnail URLs");

const giantDataUri = "data:image/png;base64," + "A".repeat(4096);
const compactedInline = compactListItemForCache({
  id: "art-inline-1",
  title: "Inline",
  imageUrl: giantDataUri,
  status: "published"
}, 0);
assert.equal(compactedInline.imageUrl, undefined, "compactListItemForCache should still strip huge inline base64 data URIs when compacting");
assert.equal(compactedInline._hasDeferredImage, true);
console.log("  [OK] compactListItemForCache preserves HTTPS URLs while compacting huge inline base64 strings.");

// 4. Verify writeArticlesListCache marks warm state & clearVolatileStorage protects home cache
globalThis.localStorage.clear();
globalThis.sessionStorage.clear();
writeArticlesListCache([
  {
    id: "real-art-1",
    slug: "real-art-1",
    title: "Real Article",
    category: "History",
    imageUrl: longCdnUrl,
    status: "published"
  }
]);
assert.equal(globalThis.localStorage.getItem(HOME_WARM_STORAGE_KEY), "1");
assert.equal(globalThis.sessionStorage.getItem("nuqtha_initial_loaded"), "1");

globalThis.localStorage.setItem(PUBLIC_COLLECTIONS_CACHE_KEY, JSON.stringify({ data: { articles: [{ id: "a1" }] }, savedAt: Date.now() }));
globalThis.localStorage.setItem("nuqtha_article_doc_temp_1", "evict-me");
clearVolatileStorage(globalThis.localStorage);
assert.ok(globalThis.localStorage.getItem(ARTICLES_LIST_CACHE_KEY), "clearVolatileStorage must preserve cached home articles");
assert.ok(globalThis.localStorage.getItem(PUBLIC_COLLECTIONS_CACHE_KEY), "clearVolatileStorage must preserve cached public collections");
assert.equal(globalThis.localStorage.getItem(HOME_WARM_STORAGE_KEY), "1", "clearVolatileStorage must preserve warm home flag");
assert.equal(globalThis.localStorage.getItem("nuqtha_article_doc_temp_1"), null, "clearVolatileStorage should remove unrelated volatile doc caches");
assert.equal(readArticlesListCache()?.data?.[0]?.imageUrl, longCdnUrl);
console.log("  [OK] Persisted home cache & HTTPS cover URLs survive quota cleanup and reloads.");

// 5. Verify pre-paint boot detection, Back/popstate preservation, render dedupe, and SW cache rules
const indexHtml = fs.readFileSync("index.html", "utf8");
assert.ok(indexHtml.includes("nuqtha_home_warm_v1") && indexHtml.includes("nuqtha_cached_articles_v16"),
  "index.html pre-paint check must detect persisted localStorage cache before first paint");
assert.ok(appJs.includes("COLD_SKELETON_SAFETY_MS") && appJs.includes("SKELETON_IMAGE_WAIT_MS"),
  "app.js cold-start loader must keep initial skeleton until live data and images settle");
assert.ok(appJs.includes("computeFeedRenderSignature") && appJs.includes("lastRenderedFeedSignature"),
  "app.js renderFeed must deduplicate identical background updates to prevent flicker");
assert.ok(appJs.includes("isBackForwardReturnNavigation") && appJs.includes("HOME_NAV_STATE_KEY") && appJs.includes("skipScroll"),
  "app.js must preserve & restore navigation state on Back navigation without smooth-scroll jump");

const swJs = fs.readFileSync("public/sw.js", "utf8");
assert.ok(swJs.includes("nuqtha-shell-v11"), "sw.js must keep expected cache name");
assert.ok(swJs.includes("isExternalImage") && swJs.includes("quickNetwork"),
  "sw.js must cache external images cache-first and avoid slow blocking on cached navigation shell");
console.log("  [OK] Pre-paint warm boot, cold-start skeleton hold, Back restore, and SW caching verified.");

console.log("==================================================");
console.log("PASS: ALL HOME SKELETON & RESTORE TESTS PASSED!");
console.log("==================================================");
