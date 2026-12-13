/**
 * Regression tests for NUQTHA home-page performance, LCP preload, zero-base64 home feed, and CLS prevention.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import homeFeedHandler from "../api/home-feed.js";

console.log("==================================================");
console.log("RUNNING PERFORMANCE, LCP PRELOAD & CLS TESTS");
console.log("==================================================");

// 1. /api/home-feed strips base64 & article content, preserves HTTPS URLs, and rewrites legacy base64 docs to /api/image?col=...
{
  const origFetch = globalThis.fetch;
  const legacyBase64 = "data:image/jpeg;base64," + "A".repeat(4096);
  const storageThumb = "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2Fst-1%2Fthumb?alt=media&token=abc";
  const storageFull = "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/articles%2Fst-1%2Ffull?alt=media&token=def";

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const body = typeof init?.body === "string" ? init.body : "";
    if (u.includes(":runQuery") && body.includes('"collectionId":"articles"')) {
      return new Response(JSON.stringify([
        {
          document: {
            name: "projects/nuqtha-c0900/databases/(default)/documents/articles/art-storage",
            fields: {
              title: { stringValue: "Storage Cover Article" },
              category: { stringValue: "history" },
              status: { stringValue: "published" },
              thumbUrl: { stringValue: storageThumb },
              imageUrl: { stringValue: storageFull },
              excerpt: { stringValue: "Fast card excerpt" },
              updatedAt: { timestampValue: "2026-12-05T10:00:00.000Z" }
            }
          }
        },
        {
          document: {
            name: "projects/nuqtha-c0900/databases/(default)/documents/articles/art-legacy-b64",
            fields: {
              title: { stringValue: "Legacy Base64 Article" },
              category: { stringValue: "study" },
              status: { stringValue: "published" },
              imageUrl: { stringValue: legacyBase64 },
              thumbnailUrl: { stringValue: legacyBase64 },
              updatedAt: { timestampValue: "2026-12-04T12:00:00.000Z" }
            }
          }
        }
      ]), { status: 200 });
    }
    if (u.includes(":runQuery") && body.includes('"collectionId":"books"')) {
      return new Response(JSON.stringify([
        {
          document: {
            name: "projects/nuqtha-c0900/databases/(default)/documents/books/book-1",
            fields: {
              title: { stringValue: "Test Book" },
              type: { stringValue: "BOOK" },
              isBook: { booleanValue: true },
              status: { stringValue: "published" },
              imageUrl: { stringValue: legacyBase64 },
              updatedAt: { timestampValue: "2026-12-01T00:00:00.000Z" }
            }
          }
        }
      ]), { status: 200 });
    }
    if (u.includes("/settings/meta")) {
      return new Response(JSON.stringify({
        fields: {
          articlesVersion: { integerValue: "7" },
          versionTs: { integerValue: "1796500000000" },
          updatedAt: { timestampValue: "2026-12-05T10:00:00.000Z" }
        }
      }), { status: 200 });
    }
    if (u.includes("/categories")) {
      return new Response(JSON.stringify({
        documents: [{
          name: "projects/nuqtha-c0900/databases/(default)/documents/categories/history",
          fields: { name: { stringValue: "History" }, slug: { stringValue: "history" }, order: { integerValue: "1" }, visible: { booleanValue: true } }
        }]
      }), { status: 200 });
    }
    if (u.includes("/authors")) {
      return new Response(JSON.stringify({
        documents: [{
          name: "projects/nuqtha-c0900/databases/(default)/documents/authors/author-1",
          fields: { name: { stringValue: "Author One" }, photoUrl: { stringValue: legacyBase64 } }
        }]
      }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };

  try {
    let statusCode = 0;
    let bodyStr = "";
    const headers = {};
    await homeFeedHandler(
      { query: {}, url: "/api/home-feed" },
      {
        setHeader: (k, v) => { headers[k] = v; },
        status: (code) => {
          statusCode = code;
          return { send: (text) => { bodyStr = text; } };
        }
      }
    );

    assert.equal(statusCode, 200);
    assert.ok(headers["Content-Type"].includes("application/json"));
    assert.ok(headers["Cache-Control"].includes("s-maxage="));
    assert.equal(bodyStr.includes("data:image/"), false, "/api/home-feed must never return base64 data:image URIs");

    const payload = JSON.parse(bodyStr);
    assert.equal(payload.metaVersion, 7);

    const storageArt = payload.articles.find(a => a.id === "art-storage");
    assert.equal(storageArt.thumbUrl, storageThumb);
    assert.equal(storageArt.imageUrl, storageFull);

    const legacyArt = payload.articles.find(a => a.id === "art-legacy-b64");
    assert.ok(legacyArt.thumbUrl.startsWith("/api/image?col=articles&id=art-legacy-b64&v="),
      `Legacy base64 article should point to edge /api/image proxy, got ${legacyArt.thumbUrl}`);
    assert.equal(legacyArt._hasDeferredImage, false, "Edge proxy URL should load directly without deferred Firestore fetch");

    const bookItem = payload.books.find(b => b.id === "book-1");
    assert.ok(bookItem.imageUrl.startsWith("/api/image?col=books&id=book-1&v="),
      `Book cover should point to /api/image?col=books..., got ${bookItem.imageUrl}`);
    assert.equal(payload.authors[0].photoUrl, "", "Base64 author photos must be stripped");
    console.log("  [OK] 1. /api/home-feed strips base64, keeps Storage URLs, and rewrites legacy covers cleanly.");
  } finally {
    globalThis.fetch = origFetch;
  }
}

// 2. Verify app.js LCP preload, skeleton <= 2.5s, lazy loading, avatar sizes, deferred non-critical boot
{
  const appJs = fs.readFileSync("app.js", "utf8");
  const coldSafetyMatch = appJs.match(/COLD_SKELETON_SAFETY_MS\s*=\s*(\d+)/);
  assert.ok(coldSafetyMatch && Number(coldSafetyMatch[1]) <= 2500,
    `COLD_SKELETON_SAFETY_MS must be <= 2500ms, got ${coldSafetyMatch?.[1]}`);

  const imgWaitMatch = appJs.match(/SKELETON_IMAGE_WAIT_MS\s*=\s*(\d+)/);
  assert.ok(imgWaitMatch && Number(imgWaitMatch[1]) <= 1200,
    `SKELETON_IMAGE_WAIT_MS must be <= 1200ms, got ${imgWaitMatch?.[1]}`);

  assert.ok(appJs.includes("preloadLcpImage("), "app.js must inject LCP image preload link");
  assert.ok(appJs.includes('loading="eager" fetchpriority="high"') && appJs.includes('loading="lazy" fetchpriority="low"'),
    "app.js must give fetchpriority=high to LCP image and loading=lazy fetchpriority=low to offscreen images");
  assert.ok(!appJs.includes("idx < 4, \"/cover-placeholder.svg\""),
    "Below-the-fold book showcase covers must be lazy loaded");
  assert.ok(appJs.includes('width="32" height="32"') && appJs.includes('width="20" height="20"'),
    "Author avatar img tags must carry explicit width and height attributes to prevent CLS");
  assert.ok(appJs.includes(".slice(0, 12)"),
    "Home category section lists must cap initial payloads (~12 per section)");
  assert.ok(appJs.includes('import("./js/auth-ui.js")') && appJs.includes('import("./src/install.js")'),
    "Non-critical auth-ui and install modules must be deferred past initial boot render");
  console.log("  [OK] 2. app.js LCP preload, <=2.5s skeleton, lazy loading, and deferred boot verified.");
}

// 3. Verify index.html, styles.css, src/install.js, favicon, and vercel.json optimizations
{
  const indexHtml = fs.readFileSync("index.html", "utf8");
  const stylesCss = fs.readFileSync("styles.css", "utf8");
  const installJs = fs.readFileSync("src/install.js", "utf8");
  const installCss = fs.readFileSync("src/install.css", "utf8");
  const vercelJson = fs.readFileSync("vercel.json", "utf8");

  assert.ok(!stylesCss.slice(0, 300).includes("fonts.googleapis.com"),
    "styles.css must not render-block on duplicate @import Google Fonts");
  assert.ok(!stylesCss.includes("img {\n        max-width: 100%;\n        height: auto;\n    }"),
    "Mobile styles.css must not force height:auto over fixed-aspect-ratio card images");
  assert.ok(stylesCss.includes(".nuqtha-img-slot > img") && stylesCss.includes("object-fit: cover;"),
    "Slotted images must enforce full container fit with object-fit: cover");

  assert.ok(!indexHtml.includes("Noto+Sans+Malayalam:wght@300"),
    "index.html must drop heavy Noto Sans Malayalam multi-weight CSS from critical font request");
  assert.ok(indexHtml.includes("display=swap") && indexHtml.includes('href="./hero.css" media="print"'),
    "index.html must load trimmed fonts with display=swap and defer non-critical CSS");
  assert.ok(installCss.includes("position: fixed;"),
    "PWA install banner must use position: fixed so it never shifts document flow");
  assert.ok(installJs.includes('addEventListener("load", scheduleToast') && installJs.includes("5000"),
    "PWA install toast must wait for window load plus delay before appearing");

  const faviconSize = fs.statSync("public/favicon.ico").size;
  assert.ok(faviconSize < 5000, `public/favicon.ico must be compact (<5KB), got ${faviconSize} bytes`);
  assert.ok(vercelJson.includes('"/assets/(.*)"') && vercelJson.includes("immutable"),
    "vercel.json must configure immutable caching on /assets/");
  console.log(`  [OK] 3. HTML/CSS font deferrals, mobile CLS fix, fixed PWA toast, compact favicon (${faviconSize}B), and immutable cache verified.`);
}

console.log("==================================================");
console.log("PASS: ALL PERFORMANCE, LCP PRELOAD & CLS TESTS PASSED!");
console.log("==================================================");
