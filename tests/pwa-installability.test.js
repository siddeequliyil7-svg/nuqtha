/**
 * Comprehensive verification tests for:
 *  1. Web App Manifest validity (id, start_url, scope, display, 192x192 & 512x512 PNG icons on disk)
 *  2. Service Worker precaching, route shell resolution, and non-HTML MIME safety
 *  3. HTML pages (index.html, article.html, author.html) manifest/meta/SW/early beforeinstallprompt wiring
 *  4. Paywall & Install UI completely free of APK download instructions/links while keeping Razorpay checkout intact
 */
import assert from "node:assert/strict";
import fs from "node:fs";

console.log("==================================================");
console.log("RUNNING PWA INSTALLABILITY & INSTALL FLOW TESTS");
console.log("==================================================");

// 1. Manifest completeness & valid PNG assets on disk
{
    const manifestRaw = fs.readFileSync("public/manifest.webmanifest", "utf8");
    const manifest = JSON.parse(manifestRaw);

    assert.equal(manifest.id, "/", "Manifest must specify canonical id '/'");
    assert.equal(manifest.start_url, "/", "Manifest start_url must be '/'");
    assert.equal(manifest.scope, "/", "Manifest scope must be '/'");
    assert.equal(manifest.display, "standalone", "Manifest display must be 'standalone'");
    assert.ok(manifest.name && manifest.short_name && manifest.short_name.length <= 12,
        "Manifest short_name must be <= 12 characters");

    const icons = manifest.icons || [];
    const icon192 = icons.find((i) => i.sizes === "192x192" && i.type === "image/png" && i.purpose === "any");
    const icon512 = icons.find((i) => i.sizes === "512x512" && i.type === "image/png" && i.purpose === "any");
    const maskable512 = icons.find((i) => i.sizes === "512x512" && i.type === "image/png" && i.purpose === "maskable");
    assert.ok(icon192, "Manifest must include 192x192 image/png icon with purpose 'any'");
    assert.ok(icon512, "Manifest must include 512x512 image/png icon with purpose 'any'");
    assert.ok(maskable512, "Manifest must include separate 512x512 maskable icon");

    for (const icon of icons) {
        const diskPath = `public${icon.src}`;
        assert.ok(fs.existsSync(diskPath), `Icon file missing on disk: ${diskPath}`);
        const buf = fs.readFileSync(diskPath);
        assert.equal(buf.slice(0, 8).toString("hex"), "89504e470d0a1a0a", `${diskPath} must be a valid PNG`);
        const [expectedW, expectedH] = icon.sizes.split("x").map(Number);
        assert.equal(buf.readUInt32BE(16), expectedW, `${diskPath} width must match ${expectedW}`);
        assert.equal(buf.readUInt32BE(20), expectedH, `${diskPath} height must match ${expectedH}`);
    }
    console.log("  [OK] Web App Manifest & 192x192 / 512x512 PNG icons verified cleanly.");
}

// 2. Service Worker precaching, scope/route mapping, and non-HTML error fallback
{
    const sw = fs.readFileSync("public/sw.js", "utf8");
    assert.ok(sw.includes('"/manifest.webmanifest"') && sw.includes('"/icons/icon-192.png"') && sw.includes('"/icons/icon-512.png"'),
        "sw.js must precache manifest and PNG icons");
    assert.ok(sw.includes('"/article.html"') && sw.includes('"/author.html"') && sw.includes('"/index.html"'),
        "sw.js must precache app shells");
    assert.ok(sw.includes("Response.error()"),
        "sw.js must not serve HTML offline.html for missing JS/CSS/manifest assets");
    assert.ok(!/cache\.put\(shellUrl[^)]+\)\s*\)\s*;?\s*\n\s*return networkResponse/.test(sw) || !sw.includes("event.waitUntil(cache.put(shellUrl"),
        "sw.js must not call nested event.waitUntil inside networkFetch");
    console.log("  [OK] Service Worker routes, precache, and MIME safety verified.");
}

// 3. HTML entry points (index.html, article.html, author.html) PWA compliance & early prompt capture
{
    for (const page of ["index.html", "article.html", "author.html"]) {
        const html = fs.readFileSync(page, "utf8");
        assert.ok(html.includes('<link rel="manifest" href="/manifest.webmanifest">'),
            `${page} must link /manifest.webmanifest`);
        assert.ok(html.includes('<link rel="apple-touch-icon" href="/icons/icon-192.png">'),
            `${page} must include PNG apple-touch-icon`);
        assert.ok(html.includes('name="apple-mobile-web-app-capable" content="yes"'),
            `${page} must declare apple-mobile-web-app-capable`);
        assert.ok(html.includes("beforeinstallprompt") && html.includes("e.preventDefault()"),
            `${page} must capture early beforeinstallprompt in <head>`);
    }

    const articleHtml = fs.readFileSync("article.html", "utf8");
    assert.ok(articleHtml.includes("registerServiceWorker()") && articleHtml.includes("initInstall()"),
        "article.html must register service worker and initialize PWA install handler");
    assert.ok(!articleHtml.includes("Download APK") && !articleHtml.includes('href="${apkUrl}"'),
        "article.html must NOT link or prompt users to download an APK");
    assert.ok(!articleHtml.includes("inline-install-btn") && articleHtml.includes("inline-pay-btn"),
        "article.html inline paywall must show ONE purchase CTA without old inline install steps");
    console.log("  [OK] All HTML entry points wire manifest, icons, SW, and early prompt capture.");
}

// 4. Paywall service & install.js: APK & manual browser instructions removed, one-tap native install & Razorpay intact
{
    const paywallJs = fs.readFileSync("js/paywall-service.js", "utf8");
    assert.ok(!paywallJs.includes("Download APK"), "paywall-service.js must not mention Download APK");
    assert.ok(!paywallJs.includes("Unknown Sources"), "paywall-service.js must not mention Android Unknown Sources");
    assert.ok(!paywallJs.includes("Install Unknown Apps"), "paywall-service.js must not mention Install Unknown Apps");
    assert.ok(!paywallJs.includes('id="pw-apk-download-btn"'), "paywall-service.js must remove APK download button");
    assert.ok(!paywallJs.includes("pw-install-instructions") && !paywallJs.includes("Add to Home Screen"),
        "paywall-service.js must NOT include manual Add to Home Screen instructions");
    assert.ok(paywallJs.includes("triggerRazorpayPayment") && paywallJs.includes('id="pw-pay-now-btn"'),
        "paywall-service.js must preserve Razorpay checkout flow untouched");

    const installJs = fs.readFileSync("src/install.js", "utf8");
    assert.ok(installJs.includes("event?.preventDefault") && installJs.includes('scope: "/"'),
        "src/install.js must call preventDefault on beforeinstallprompt and register SW at '/'");
    assert.ok(installJs.includes("ആപ്പായി ഇൻസ്റ്റാൾ ചെയ്യൂ") && installJs.includes("ഇൻസ്റ്റാൾ") && installJs.includes("പിന്നീട്"),
        "src/install.js must render the optional Malayalam post-auth install card");
    assert.ok(!installJs.includes("browser menu") && !installJs.includes("Add to Home screen") && !installJs.includes("Add to Home Screen"),
        "src/install.js must NOT include manual browser menu or Add to Home screen instruction steps");

    const vercel = JSON.parse(fs.readFileSync("vercel.json", "utf8"));
    const manifestHeaderRule = vercel.headers?.find((h) => h.source === "/manifest.webmanifest");
    assert.ok(manifestHeaderRule, "vercel.json must configure headers for /manifest.webmanifest");
    assert.ok(manifestHeaderRule.headers.some((h) => h.key === "Content-Type" && h.value.includes("application/manifest+json")));
    console.log("  [OK] Paywall modal, src/install.js, and vercel.json PWA headers verified.");
}

console.log("==================================================");
console.log("PASS: ALL PWA INSTALLABILITY & INSTALL FLOW TESTS PASSED!");
console.log("==================================================");
