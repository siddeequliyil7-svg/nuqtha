/**
 * Regression tests for PageSpeed Insights optimizations:
 * 1. No unauthenticated /documents/authors 403 REST call on initial load; deferred/one-time listeners.
 * 2. Razorpay Checkout is lazy-loaded on-demand, never preloaded on initial page load.
 * 3. Explicit dimensions / aspect-ratios & lazy-loading (hero/LCP eager only) for CLS < 0.1.
 * 4. WCAG AA contrast (>= 4.5:1) on category pills, article cards, and book badges/chips.
 */
import assert from "node:assert/strict";
import fs from "node:fs";

console.log("==================================================");
console.log("RUNNING PAGESPEED INSIGHTS OPTIMIZATION TESTS");
console.log("==================================================");

function hexToRgb(hex) {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map(c => c + c).join("") : clean;
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const light = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (light + 0.05) / (dark + 0.05);
}

// 1. Eliminate 403 on /documents/authors & defer/replace initial onSnapshot listeners
{
  const authorService = fs.readFileSync("js/author-service.js", "utf8");
  const publicLoader = fs.readFileSync("js/public-image-loader.js", "utf8");
  const authSystem = fs.readFileSync("js/auth-system.js", "utf8");
  const articleHtml = fs.readFileSync("article.html", "utf8");
  const appJs = fs.readFileSync("app.js", "utf8");

  assert.ok(!authorService.includes("firestore.googleapis.com/v1/projects/nuqtha-c0900/databases/(default)/documents/authors"),
    "author-service.js must not issue direct unauthenticated REST requests to /documents/authors");
  assert.ok(authorService.includes("export function seedAuthorsMap(") && authorService.includes("/api/home-feed"),
    "author-service.js must read edge-cached /api/home-feed and export seedAuthorsMap");
  assert.ok(publicLoader.includes("seedAuthorsMap("),
    "public-image-loader.js must seed author cache from edgeFeed.authors");
  assert.ok(appJs.includes("seedAuthorsMap("),
    "app.js must reuse edgeAuthors via seedAuthorsMap without unconditionally re-fetching /authors");

  assert.ok(authSystem.includes("deferredSessionWatchTimer") && authSystem.includes("4500"),
    "auth-system.js must defer non-home onSnapshot realtime session listener past initial page load");
  assert.ok(!articleHtml.includes("onSnapshot("),
    "article.html must not open realtime onSnapshot comments listeners on initial page load");
  assert.ok(articleHtml.includes("getDocs(q)") && articleHtml.includes("limit(50)"),
    "article.html comments loader must use scoped one-time getDocs query with limit(50)");
  console.log("  [OK] 1. No /documents/authors 403 fetch; initial-load onSnapshot removed/deferred.");
}

// 2. Lazy-load Razorpay on-demand only
{
  const paywallService = fs.readFileSync("js/paywall-service.js", "utf8");
  const articleHtml = fs.readFileSync("article.html", "utf8");
  const indexHtml = fs.readFileSync("index.html", "utf8");

  assert.ok(!articleHtml.includes("checkout.razorpay.com"),
    "article.html must not preconnect or eagerly load checkout.razorpay.com on initial load");
  assert.ok(!indexHtml.includes("checkout.razorpay.com"),
    "index.html must not reference checkout.razorpay.com");
  assert.ok(!paywallService.includes("loadRazorpaySDK().catch"),
    "js/paywall-service.js must not auto-preload Razorpay SDK at module import time");
  assert.ok(paywallService.includes("loadRazorpaySDK()") && paywallService.includes("triggerRazorpayPayment("),
    "js/paywall-service.js must still load Razorpay SDK on demand during checkout click");
  console.log("  [OK] 2. Razorpay Checkout script is strictly loaded on-demand when initiating payment.");
}

// 3. CLS & image/font loading optimizations
{
  const stylesCss = fs.readFileSync("styles.css", "utf8");
  const articleHtml = fs.readFileSync("article.html", "utf8");
  const authorHtml = fs.readFileSync("author.html", "utf8");
  const indexHtml = fs.readFileSync("index.html", "utf8");
  const appJs = fs.readFileSync("app.js", "utf8");

  assert.ok(stylesCss.includes(".compact-thumbnail-wrap") && stylesCss.includes("aspect-ratio: 1 / 1;"),
    "styles.css must define explicit 1/1 aspect-ratio for compact thumbnails");
  assert.ok(stylesCss.includes(".article-cover-image") && stylesCss.includes("aspect-ratio: 16 / 9;"),
    "styles.css must give article cover images explicit 16/9 aspect-ratio");
  assert.ok(articleHtml.includes('id="art-image"') && articleHtml.includes('fetchpriority="high"'),
    "article.html hero cover #art-image must retain eager + fetchpriority=high");
  assert.ok(articleHtml.includes('loading="lazy" decoding="async"'),
    "article.html offscreen/secondary images must use loading=lazy decoding=async");
  assert.ok(!articleHtml.includes('style="aspect-ratio:3/2;object-fit:contain;background:var(--surface)" loading="eager"'),
    "article.html inline body images must not compete with LCP via eager/high");
  assert.ok(articleHtml.includes('media="print" onload="this.media=\'all\'"'),
    "article.html Google Fonts must load non-blockingly");
  assert.ok(authorHtml.includes('media="print" onload="this.media=\'all\'"'),
    "author.html Google Fonts must load non-blockingly");
  assert.ok(authorHtml.includes('width="112" height="112"'),
    "author.html profile avatar must specify explicit width and height");
  assert.ok(indexHtml.includes('id="header-user-avatar-img" width="32" height="32"'),
    "index.html header avatar must specify explicit width and height");
  assert.ok(appJs.includes('width="1200" height="800"'),
    "app.js inline images must include explicit dimensions");
  assert.ok(articleHtml.includes(".article-share-button:not(#article-bookmark-btn)") && articleHtml.includes("#art-share-bar #article-bookmark-btn"),
    "article.html must exclude #article-bookmark-btn from square 36px width override so Save button text and bookmark icon never overflow");
  console.log("  [OK] 3. CLS explicit dimensions, aspect-ratios, lazy-loading, Save button layout, and non-blocking fonts verified.");
}

// 4. WCAG AA contrast (>= 4.5:1) across category pills, cards, and book chips
{
  const stylesCss = fs.readFileSync("styles.css", "utf8");
  const appJs = fs.readFileSync("app.js", "utf8");
  const categoryLinkJs = fs.readFileSync("js/category-link.js", "utf8");

  // Verify chosen palette pairs meet >= 4.5:1 WCAG AA
  assert.ok(contrastRatio("#923e1b", "#ffffff") >= 4.5, "#923e1b on #ffffff must meet 4.5:1");
  assert.ok(contrastRatio("#923e1b", "#fcfbf7") >= 4.5, "#923e1b on #fcfbf7 cream bg must meet 4.5:1");
  assert.ok(contrastRatio("#5E5648", "#fcfbf7") >= 4.5, "#5E5648 muted metadata on #fcfbf7 must meet 4.5:1");
  assert.ok(contrastRatio("#5E5648", "#ffffff") >= 4.5, "#5E5648 muted metadata on #ffffff must meet 4.5:1");
  assert.ok(contrastRatio("#047857", "#ffffff") >= 4.5, "#047857 FREE badge gradient dark end must meet 4.5:1 with white text");
  assert.ok(contrastRatio("#0f766e", "#ffffff") >= 4.5, "#0f766e FREE badge gradient teal end must meet 4.5:1 with white text");
  assert.ok(contrastRatio("#fca5a5", "#12141c") >= 4.5, "#fca5a5 dark mode accent on dark card must meet 4.5:1");

  assert.ok(stylesCss.includes(".category-badge-pill") && stylesCss.includes("var(--cat-accent-dark"),
    "styles.css must define high-contrast .category-badge-pill and dark mode --cat-accent-dark support");
  assert.ok(categoryLinkJs.includes("--cat-accent-dark:") && categoryLinkJs.includes("'#923e1b'"),
    "js/category-link.js must darken light accents to #923e1b and provide dark mode accent tokens");
  assert.ok(!appJs.includes("#8c7a6b"),
    "app.js must not retain low-contrast #8c7a6b text color");
  assert.ok(appJs.includes("#5E5648") && appJs.includes("bg-emerald-50/95 text-emerald-900") && appJs.includes("bg-amber-50/95 text-amber-950"),
    "app.js must apply WCAG AA compliant metadata text and book FREE/PREMIUM badge colors");
  console.log("  [OK] 4. WCAG AA (>= 4.5:1) contrast verified programmatically across badges, pills, and cards.");
}

console.log("==================================================");
console.log("PASS: ALL PAGESPEED OPTIMIZATION TESTS PASSED!");
console.log("==================================================");
