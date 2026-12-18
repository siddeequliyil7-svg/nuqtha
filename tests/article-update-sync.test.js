import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";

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
globalThis.window = globalThis;
globalThis.addEventListener = () => {};

// Stub Firebase CDN imports so firebase-config.js and public-image-loader.js can run in Node tests
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("https://www.gstatic.com/firebasejs/")) {
      return {
        url: `stub:${specifier}`,
        shortCircuit: true
      };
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
          export async function setDoc() {}
          export async function updateDoc() {}
          export async function addDoc() { return { id: "stub" }; }
          export async function deleteDoc() {}
          export function increment(n) { return { __increment: n }; }
          export function query() { return {}; }
          export function orderBy() { return {}; }
          export function where() { return {}; }
          export function limit() { return {}; }
          export function startAfter() { return {}; }
          export function onSnapshot() { return () => {}; }
          export function serverTimestamp() { return new Date(); }
          export function getStorage() { return {}; }
          export function ref() { return {}; }
          export async function uploadBytes() {}
          export function uploadBytesResumable() { return { on: () => {}, snapshot: { ref: {} } }; }
          export async function getDownloadURL() { return ""; }
          export async function getDocsFromCache() { return { empty: true, forEach: () => {}, docs: [] }; }
        `
      };
    }
    return nextLoad(url, context);
  }
});

const { appendImageVersionParam, normalizeArticleDoc, getArticleImageUrl, getHomeCardImageUrl } = await import("../schema-validator.js");
const { buildStorageImageFields, uploadInlineContentImagesToStorage } = await import("../js/admin-storage-images.js");
const {
  PUBLIC_COLLECTIONS_CACHE_KEY,
  ARTICLES_LIST_CACHE_KEY,
  clearFirestoreRateLimit,
  getResolvedImageUrlCache,
  saveResolvedImageUrlCache,
  writeArticlesListCache,
  readArticlesListCache,
  writeTtlCache
} = await import("../js/firestore-cache.js");
const {
  fetchPublicCollections,
  getDeferredImageAttributes,
  invalidatePublicCollectionsCache
} = await import("../js/public-image-loader.js");

console.log("==================================================");
console.log("RUNNING ARTICLE UPDATE, IMAGE UPLOAD & SYNC TESTS");
console.log("==================================================");

// 1. normalizeArticleDoc preserves updatedAt and publishedAt
{
  const normalized = normalizeArticleDoc({
    title: "ചരിത്ര ലേഖനം",
    content: "പൂർണ്ണ ഉള്ളടക്കം ഇവിടെ",
    imageUrl: "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2Fabc%2Ffull?alt=media&token=t1",
    thumbUrl: "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2Fabc%2Fthumb?alt=media&token=t2",
    createdAt: "2026-10-30T09:48:07.953Z",
    updatedAt: "2026-12-05T10:15:00.000Z",
    publishedAt: "2026-12-05T10:15:00.000Z",
    status: "published"
  }, "abc");

  assert.equal(normalized.updatedAt, "2026-12-05T10:15:00.000Z", "normalizeArticleDoc must preserve updatedAt");
  assert.equal(normalized.publishedAt, "2026-12-05T10:15:00.000Z", "normalizeArticleDoc must preserve publishedAt");
  assert.equal(normalized.thumbUrl, "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2Fabc%2Fthumb?alt=media&token=t2");
  console.log("  [OK] 1. normalizeArticleDoc preserves updatedAt, publishedAt, and thumbUrl.");
}

// 2. appendImageVersionParam appends ?v=<epochMs> cleanly while preserving Storage tokens & hash fragments
{
  const storageUrl = "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2Fabc%2Fthumb?alt=media&token=abc-123#crop";
  const versioned = appendImageVersionParam(storageUrl, "2026-12-05T10:15:00.000Z");
  const expectedMs = new Date("2026-12-05T10:15:00.000Z").getTime();
  assert.equal(
    versioned,
    `https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2Fabc%2Fthumb?alt=media&token=abc-123&v=${expectedMs}#crop`
  );
  // Updating again replaces existing v param cleanly rather than duplicating
  const reVersioned = appendImageVersionParam(versioned, "2026-12-05T11:00:00.000Z");
  const newMs = new Date("2026-12-05T11:00:00.000Z").getTime();
  assert.equal(
    reVersioned,
    `https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2Fabc%2Fthumb?alt=media&token=abc-123&v=${newMs}#crop`
  );
  // Leave data:, blob:, empty, and local placeholders untouched
  assert.equal(appendImageVersionParam("data:image/jpeg;base64,/9j/", expectedMs), "data:image/jpeg;base64,/9j/");
  assert.equal(appendImageVersionParam("/cover-placeholder.svg", expectedMs), "/cover-placeholder.svg");
  assert.equal(appendImageVersionParam("", expectedMs), "");
  console.log("  [OK] 2. appendImageVersionParam versions HTTP/Storage URLs cleanly without breaking tokens or data URIs.");
}

// 3. uploadInlineContentImagesToStorage uploads inline data URIs and rejects blob: URLs
{
  const uploadedPaths = [];
  const sampleBase64 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0VQAAAAASUVORK5CYII=";
  const rawMd = `ആദ്യ ഖണ്ഡിക\n\n![ചിത്രം|full](${sampleBase64})\n\nരണ്ടാം ഖണ്ഡിക`;

  const result = await uploadInlineContentImagesToStorage({
    content: rawMd,
    folderPrefix: "articles/art-inline-test",
    uploadFileFn: async (_blob, storagePath) => {
      uploadedPaths.push(storagePath);
      return `https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/${encodeURIComponent(storagePath)}?alt=media&token=inline1`;
    }
  });
  assert.equal(uploadedPaths.length, 1);
  assert.equal(uploadedPaths[0], "articles/art-inline-test/inline-1");
  assert.ok(!result.content.includes("data:image/"), "Uploaded inline images must be replaced with HTTPS Storage URLs");
  assert.ok(result.content.includes("firebasestorage.googleapis.com"), "Uploaded content must contain HTTPS Storage URL");

  await assert.rejects(
    () => uploadInlineContentImagesToStorage({
      content: "![Broken](blob:https://nuqtha.vercel.app/12345)",
      folderPrefix: "articles/art-blob",
      uploadFileFn: async () => "https://example.com/a.jpg"
    }),
    /Temporary blob/
  );
  console.log("  [OK] 3. uploadInlineContentImagesToStorage uploads inline base64 images to Storage and blocks broken blob: URLs.");
}

// 4. Static invariants on admin.js, app.js, article.html, and public/sw.js
{
  const adminJs = fs.readFileSync(path.resolve("admin.js"), "utf8");
  const appJs = fs.readFileSync(path.resolve("app.js"), "utf8");
  const articleHtml = fs.readFileSync(path.resolve("article.html"), "utf8");
  const swJs = fs.readFileSync(path.resolve("public/sw.js"), "utf8");

  assert.ok(adminJs.includes("bumpContentMetaVersion"), "admin.js must bump settings/meta after writes");
  assert.ok(adminJs.includes('doc(db, "settings", "meta")'), "admin.js must write version counter to settings/meta");
  assert.ok(adminJs.includes("uploadInlineContentImagesToStorage"), "admin.js must upload inline content images to Storage");
  assert.ok(adminJs.includes("coverCompressionToken") && adminJs.includes("thumbCompressionToken"), "admin.js must guard async compression against removal races");
  assert.ok(appJs.includes("appendImageVersionParam("), "app.js must apply ?v=updatedAt to home card & banner images");
  assert.ok(articleHtml.includes("fetchContentMetaVersion") && articleHtml.includes("appendImageVersionParam("),
    "article.html must invalidate stale cache via settings/meta and version hero images");
  assert.ok(swJs.includes("nuqtha-shell-v12") && !swJs.includes("quickNetwork("),
    "public/sw.js must use network-first rather than quick-timeout stale HTML/image responses");

  const storageFields = buildStorageImageFields(
    "https://firebasestorage.googleapis.com/v0/b/b/o/full.jpg?alt=media",
    "https://firebasestorage.googleapis.com/v0/b/b/o/thumb.jpg?alt=media"
  );
  assert.equal(storageFields.imageUrl, "https://firebasestorage.googleapis.com/v0/b/b/o/full.jpg?alt=media");
  assert.equal(storageFields.thumbUrl, "https://firebasestorage.googleapis.com/v0/b/b/o/thumb.jpg?alt=media");
  console.log("  [OK] 4. Admin, Home, Article Reader, and Service Worker source invariants verified.");
}

// 5. END-TO-END PROOF: Warm cache before Admin edit -> Admin edit + photo upload -> Normal Home reload (no cache clear) sees new title & photo within 1 reload
{
  clearFirestoreRateLimit();
  invalidatePublicCollectionsCache();
  globalThis.localStorage.clear();
  globalThis.sessionStorage.clear();

  const articleId = "9oEi5Z69WzgVQ7yckCZH";
  const oldUpdatedAt = "2026-11-29T01:31:03.227Z";
  const newUpdatedAt = "2026-12-05T10:30:00.000Z";
  const oldCover = "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2Fold.jpg?alt=media&token=old1";
  const newFullUrl = "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2F9oEi5Z69WzgVQ7yckCZH%2Ffull?alt=media&token=newfull2";
  const newThumbUrl = "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2F9oEi5Z69WzgVQ7yckCZH%2Fthumb?alt=media&token=newthumb2";

  // Pre-seed warm Home visitor caches from BEFORE the Admin edit (normal returning user tab, cache NOT cleared)
  const stalePublicPayload = {
    articles: [
      {
        id: articleId,
        title: "Old Title Before Admin Edit",
        slug: "old-title",
        author: "NUQTHA",
        category: "history",
        categoryId: "history",
        imageUrl: oldCover,
        thumbUrl: oldCover,
        thumbnailUrl: oldCover,
        createdAt: "2026-10-30T09:48:07.953Z",
        updatedAt: oldUpdatedAt,
        status: "published"
      }
    ],
    books: [
      {
        id: "book-1",
        title: "Sample Book",
        slug: "sample-book",
        type: "BOOK",
        isBook: true,
        imageUrl: oldCover,
        thumbUrl: oldCover,
        thumbnailUrl: oldCover,
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
        status: "published"
      }
    ],
    articlesLive: true,
    booksLive: true,
    metaVersion: 4,
    versionTs: 1796000000000,
    metaUpdatedAtMs: 1796000000000,
    maxUpdatedAtMs: new Date(oldUpdatedAt).getTime()
  };
  writeTtlCache(PUBLIC_COLLECTIONS_CACHE_KEY, stalePublicPayload);
  writeArticlesListCache([...stalePublicPayload.articles, ...stalePublicPayload.books], {
    articlesVersion: 4,
    versionTs: 1796000000000,
    metaUpdatedAtMs: 1796000000000
  });
  saveResolvedImageUrlCache("articles", articleId, oldCover, oldUpdatedAt);

  // Admin performs edit + uploads new photo + updates article + bumps settings/meta (articlesVersion: 4 -> 5)
  const adminWrittenFirestoreDoc = {
    id: articleId,
    title: "New Edited Title With Uploaded Photo",
    slug: "old-title",
    author: "NUQTHA",
    category: "history",
    categoryId: "history",
    ...buildStorageImageFields(newFullUrl, newThumbUrl),
    excerpt: "Updated excerpt",
    content: "Updated content with image ![ചിത്രം|full](" + newFullUrl + ")",
    createdAt: "2026-10-30T09:48:07.953Z",
    publishedAt: newUpdatedAt,
    updatedAt: newUpdatedAt,
    status: "published"
  };
  const remoteSettingsMeta = {
    articlesVersion: 5,
    versionTs: 1796466600000,
    updatedAt: newUpdatedAt,
    lastArticleId: articleId,
    lastAction: "update"
  };

  // Mock live Firestore REST responses for the Visitor Home reload (cache NOT cleared!)
  const origFetch = globalThis.fetch;
  let metaFetchCount = 0;
  let articlesFetchCount = 0;
  globalThis.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    const bodyText = typeof init?.body === "string" ? init.body : "";
    if (urlStr.includes("/settings/meta")) {
      metaFetchCount += 1;
      return new Response(JSON.stringify({
        name: "projects/nuqtha-c0900/databases/(default)/documents/settings/meta",
        fields: {
          articlesVersion: { integerValue: String(remoteSettingsMeta.articlesVersion) },
          versionTs: { integerValue: String(remoteSettingsMeta.versionTs) },
          updatedAt: { timestampValue: remoteSettingsMeta.updatedAt },
          lastArticleId: { stringValue: remoteSettingsMeta.lastArticleId },
          lastAction: { stringValue: remoteSettingsMeta.lastAction }
        }
      }), { status: 200 });
    }
    const articleDoc = {
      name: `projects/nuqtha-c0900/databases/(default)/documents/articles/${articleId}`,
      fields: {
        title: { stringValue: adminWrittenFirestoreDoc.title },
        slug: { stringValue: adminWrittenFirestoreDoc.slug },
        author: { stringValue: adminWrittenFirestoreDoc.author },
        category: { stringValue: adminWrittenFirestoreDoc.category },
        categoryId: { stringValue: adminWrittenFirestoreDoc.categoryId },
        imageUrl: { stringValue: adminWrittenFirestoreDoc.imageUrl },
        thumbUrl: { stringValue: adminWrittenFirestoreDoc.thumbUrl },
        thumbnailUrl: { stringValue: adminWrittenFirestoreDoc.thumbnailUrl },
        excerpt: { stringValue: adminWrittenFirestoreDoc.excerpt },
        createdAt: { timestampValue: adminWrittenFirestoreDoc.createdAt },
        publishedAt: { timestampValue: adminWrittenFirestoreDoc.publishedAt },
        updatedAt: { timestampValue: adminWrittenFirestoreDoc.updatedAt },
        status: { stringValue: adminWrittenFirestoreDoc.status }
      }
    };
    const bookDoc = {
      name: "projects/nuqtha-c0900/databases/(default)/documents/books/book-1",
      fields: {
        title: { stringValue: "Sample Book" },
        slug: { stringValue: "sample-book" },
        type: { stringValue: "BOOK" },
        isBook: { booleanValue: true },
        imageUrl: { stringValue: oldCover },
        thumbUrl: { stringValue: oldCover },
        createdAt: { timestampValue: "2026-10-01T00:00:00.000Z" },
        updatedAt: { timestampValue: "2026-10-01T00:00:00.000Z" },
        status: { stringValue: "published" }
      }
    };
    if (urlStr.includes(":runQuery")) {
      if (bodyText.includes('"collectionId":"articles"')) {
        articlesFetchCount += 1;
        return new Response(JSON.stringify([{ document: articleDoc }]), { status: 200 });
      }
      if (bodyText.includes('"collectionId":"books"')) {
        return new Response(JSON.stringify([{ document: bookDoc }]), { status: 200 });
      }
    }
    if (urlStr.includes("/articles?")) {
      articlesFetchCount += 1;
      return new Response(JSON.stringify({ documents: [articleDoc] }), { status: 200 });
    }
    if (urlStr.includes("/books?")) {
      return new Response(JSON.stringify({ documents: [bookDoc] }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  try {
    // Before fetchPublicCollections: old resolved image cache entry (keyed by oldUpdatedAt) must NOT match newUpdatedAt
    assert.equal(getResolvedImageUrlCache("articles", articleId, oldUpdatedAt), oldCover);
    assert.equal(getResolvedImageUrlCache("articles", articleId, newUpdatedAt), "");

    // Normal Home reload (memory cleared by browser reload, localStorage STILL warm with stale v4 cache)
    const freshCollections = await fetchPublicCollections();
    assert.equal(metaFetchCount >= 1, true, "Home reload must check settings/meta version counter");
    assert.equal(articlesFetchCount, 1, "Home reload must invalidate stale v4 cache and refetch Firestore articles");
    assert.equal(freshCollections.metaVersion, 5);

    // After fetchPublicCollections: resolved-image cache now holds newFullUrl for newUpdatedAt (and rejects any newer timestamp)
    assert.equal(getResolvedImageUrlCache("articles", articleId, newUpdatedAt), newFullUrl);
    assert.equal(getResolvedImageUrlCache("articles", articleId, "2026-12-06T00:00:00.000Z"), "");

    const homeCardItem = freshCollections.articles.find(a => a.id === articleId);
    assert.ok(homeCardItem, "Edited article must exist in fresh Home collection");
    assert.equal(homeCardItem.title, "New Edited Title With Uploaded Photo");
    assert.equal(homeCardItem.updatedAt, newUpdatedAt);

    const compactCardSrc = appendImageVersionParam(
      getHomeCardImageUrl(homeCardItem, ""),
      homeCardItem.updatedAt || homeCardItem.publishedAt || homeCardItem.createdAt
    );
    const featuredCardSrc = appendImageVersionParam(
      getArticleImageUrl(homeCardItem, ""),
      homeCardItem.updatedAt || homeCardItem.publishedAt || homeCardItem.createdAt
    );
    const expectedV = `?alt=media&token=newthumb2&v=${new Date(newUpdatedAt).getTime()}`;
    const expectedFullV = `?alt=media&token=newfull2&v=${new Date(newUpdatedAt).getTime()}`;

    assert.ok(compactCardSrc.endsWith(expectedV), `Compact card src must use new thumbUrl + ?v=updatedAt, got: ${compactCardSrc}`);
    assert.ok(featuredCardSrc.endsWith(expectedFullV), `Featured card src must use new imageUrl + ?v=updatedAt, got: ${featuredCardSrc}`);

    // Persist updated list as app.js does and verify next read is also fresh
    writeArticlesListCache(freshCollections.articles, {
      articlesVersion: freshCollections.metaVersion,
      versionTs: freshCollections.versionTs,
      metaUpdatedAtMs: freshCollections.metaUpdatedAtMs,
      maxUpdatedAtMs: freshCollections.maxUpdatedAtMs
    });
    assert.equal(readArticlesListCache()?.data?.[0]?.title, "New Edited Title With Uploaded Photo");

    console.log("  [OK] 5. Warm-cache Home reload updates title & image within 1 reload (proof below):");
    console.log("  [Side-by-Side Proof]");
    console.log("  [Firestore Doc]    :", JSON.stringify({
      id: adminWrittenFirestoreDoc.id,
      title: adminWrittenFirestoreDoc.title,
      imageUrl: adminWrittenFirestoreDoc.imageUrl,
      thumbUrl: adminWrittenFirestoreDoc.thumbUrl,
      updatedAt: adminWrittenFirestoreDoc.updatedAt
    }));
    console.log("  [Home Card Object] :", JSON.stringify({
      id: homeCardItem.id,
      title: homeCardItem.title,
      imageUrl: homeCardItem.imageUrl,
      thumbUrl: homeCardItem.thumbUrl,
      updatedAt: homeCardItem.updatedAt,
      cardCompactImgSrc: compactCardSrc,
      cardFeaturedImgSrc: featuredCardSrc,
      deferredAttrs: getDeferredImageAttributes(homeCardItem)
    }));
  } finally {
    globalThis.fetch = origFetch;
  }
}

console.log("==================================================");
console.log("PASS: ALL ARTICLE UPDATE & SYNC TESTS PASSED!");
console.log("==================================================");
