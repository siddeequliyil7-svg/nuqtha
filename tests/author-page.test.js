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

const { normalizeArticleDoc, getArticleImageUrl, getHomeCardImageUrl } = await import("../schema-validator.js");

console.log("==================================================");
console.log("RUNNING AUTHOR PAGE AVATAR & THUMBNAIL TESTS");
console.log("==================================================");

const authorHtml = fs.readFileSync("author.html", "utf8");
const stylesCss = fs.readFileSync("styles.css", "utf8");
const loaderCode = fs.readFileSync("js/public-image-loader.js", "utf8");

// 1. Header user avatar button stays compact and constrained
assert.match(
  authorHtml,
  /<button[^>]*id="header-user-btn"[^>]*class="[^"]*\bmore-dots-btn\b[^"]*\bheader-profile-btn\b[^"]*\boverflow-hidden\b[^"]*"/,
  "author.html #header-user-btn must include more-dots-btn, header-profile-btn, and overflow-hidden"
);
assert.match(
  authorHtml,
  /<div[^>]*id="header-user-avatar"[^>]*class="[^"]*\bw-full\b[^"]*\bh-full\b[^"]*"/,
  "author.html #header-user-avatar must fill the compact header button cleanly (w-full h-full)"
);
assert.ok(
  stylesCss.includes("#header-user-btn.hidden"),
  "styles.css must guard #header-user-btn.hidden with display: none !important"
);
assert.match(
  stylesCss,
  /#header-user-btn\s*\{[^}]*width:\s*28px;[^}]*height:\s*28px;[^}]*overflow:\s*hidden;/s,
  "styles.css #header-user-btn must enforce compact 28px/32px bounds and overflow: hidden"
);
assert.match(
  stylesCss,
  /#header-user-avatar-img\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*object-fit:\s*cover;/s,
  "styles.css #header-user-avatar-img must bound and cover inside the avatar circle"
);
console.log("  [OK] Author page header user avatar button and img bounds are compact and constrained.");

// 2. Author page imports and runs lazy/deferred image pipeline + neutral skeleton slots
assert.ok(
  authorHtml.includes("installLazyFirestoreImages") &&
    authorHtml.includes("scanImages") &&
    authorHtml.includes("getDeferredImageAttributes"),
  "author.html must import and use installLazyFirestoreImages, scanImages, and getDeferredImageAttributes"
);
assert.ok(
  authorHtml.includes("getHomeCardImageUrl") && authorHtml.includes("getAuthorPhoto"),
  "author.html must import getHomeCardImageUrl and getAuthorPhoto"
);
assert.ok(
  authorHtml.includes("installLazyFirestoreImages();") && authorHtml.includes("scanImages(grid);"),
  "author.html must initialize installLazyFirestoreImages() and scanImages(grid) after rendering cards"
);
assert.ok(
  !authorHtml.includes("from-[#b8542c] to-[#803113]"),
  "author.html must not leave brown/orange placeholder background on article thumbnails"
);
assert.ok(
  authorHtml.includes("compact-thumbnail-wrap nuqtha-img-slot") &&
    authorHtml.includes("nuqtha-img-skeleton") &&
    authorHtml.includes("nuqtha-img-placeholder-neutral"),
  "author.html article thumbnails must use nuqtha-img-slot with skeleton and neutral placeholder"
);
assert.ok(
  loaderCode.includes("export function getDeferredImageAttributes") &&
    loaderCode.includes("export function scanImages") &&
    loaderCode.includes("export function installLazyFirestoreImages"),
  "js/public-image-loader.js must export deferred image helpers used by author.html"
);
console.log("  [OK] Author page integrates skeleton-first slots and deferred image scanning.");

// 3. Verify image resolution behavior for thumbUrl / imageUrl / image / coverImage / deferred covers
const cases = [
  { id: "a1", title: "Thumb", thumbUrl: "https://cdn.example.com/thumb.webp", status: "published" },
  { id: "a2", title: "ImageUrl", imageUrl: "https://cdn.example.com/imageUrl.jpg", status: "published" },
  { id: "a3", title: "Image", image: "https://cdn.example.com/image.png", status: "published" },
  { id: "a4", title: "CoverImage", coverImage: "https://cdn.example.com/cover.jpg", status: "published" }
];
for (const c of cases) {
  const norm = normalizeArticleDoc(c, c.id);
  const resolved = getHomeCardImageUrl(norm, "") || getArticleImageUrl(norm, "");
  assert.ok(resolved.startsWith("https://cdn.example.com/"), `Expected direct URL for ${c.id}, got ${resolved}`);
}

const deferredItem = {
  id: "deferred-1",
  title: "Deferred Cover",
  status: "published",
  _imageCollection: "articles",
  _imageDocId: "deferred-1",
  _hasAnyImageField: true,
  _hasDeferredImage: true
};
const normDeferred = normalizeArticleDoc(deferredItem, deferredItem.id);
assert.equal(getHomeCardImageUrl(normDeferred, ""), "", "normalizeArticleDoc placeholder must not pretend to be a real HTTPS image");
assert.equal(getArticleImageUrl(normDeferred, ""), "", "getArticleImageUrl with empty fallback must ignore /cover-placeholder.svg");
assert.ok(
  authorHtml.includes("_hasDeferredImage: Boolean(") &&
    authorHtml.includes("_imageCollection: col") &&
    authorHtml.includes("_imageDocId: docId"),
  "author.html normalizeAuthorArticle must preserve _imageCollection, _imageDocId, and _hasDeferredImage"
);
console.log("  [OK] Article thumbnail resolution supports all image fields and deferred Firestore covers.");

console.log("==================================================");
console.log("PASS: ALL AUTHOR PAGE TESTS PASSED!");
console.log("==================================================");
