import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";

if (typeof globalThis.window === "undefined") {
    globalThis.window = {
        location: { pathname: "/", protocol: "https:" },
        addEventListener: () => {}
    };
}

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
                    export function serverTimestamp() { return null; }
                    export function getStorage() { return {}; }
                    export function ref() { return {}; }
                    export function uploadBytesResumable() { return {}; }
                    export async function getDownloadURL() { return ""; }
                    export async function uploadString() { return {}; }
                `
            };
        }
        return nextLoad(url, context);
    }
});

const { isVerifiedApprovedAdmin } = await import("../js/auth-system.js");

console.log("==================================================");
console.log("RUNNING ADMIN PORTAL VISIBILITY & NO-DATES TESTS");
console.log("==================================================");

// 1. Strict verified approved admin check
assert.equal(isVerifiedApprovedAdmin(null), false, "Signed-out user must not see Admin Portal");
assert.equal(
    isVerifiedApprovedAdmin({ uid: "u1", email: "reader@example.com", emailVerified: true, role: "admin", isAdmin: true }),
    false,
    "Non-approved email must not see Admin Portal even if role/isAdmin flags are set"
);
assert.equal(
    isVerifiedApprovedAdmin({ uid: "u2", email: "sayyidsalman314@gmail.com", emailVerified: false }),
    false,
    "Unverified approved email must not see Admin Portal"
);
assert.equal(
    isVerifiedApprovedAdmin({ email: "sayyidsalman314@gmail.com", emailVerified: true }),
    false,
    "User without uid must not see Admin Portal"
);
assert.equal(
    isVerifiedApprovedAdmin({ uid: "admin1", email: "sayyidsalman314@gmail.com", emailVerified: true }),
    true,
    "Verified sayyidsalman314@gmail.com must pass"
);
assert.equal(
    isVerifiedApprovedAdmin({ uid: "admin2", email: "ABOOBakersiddeequliyil@gmail.com", emailVerified: true }),
    true,
    "Verified aboobakersiddeequliyil@gmail.com (case-insensitive) must pass"
);
console.log("  [OK] isVerifiedApprovedAdmin strictly gates Admin Portal access.");

// 2. HTML default hidden state & no conflicting flex class
const indexHtml = fs.readFileSync("index.html", "utf8");
const articleHtml = fs.readFileSync("article.html", "utf8");
const authorHtml = fs.readFileSync("author.html", "utf8");
const appJs = fs.readFileSync("app.js", "utf8");
const authUiJs = fs.readFileSync("js/auth-ui.js", "utf8");
const stylesCss = fs.readFileSync("styles.css", "utf8");

assert.ok(indexHtml.includes('id="footer-admin-link" class="hidden hover:text-white transition" hidden'), "Footer admin link must be hidden by default");
assert.ok(indexHtml.includes('id="more-dropdown-admin-link" class="hidden more-dropdown-item items-center'), "More dropdown admin link must be hidden by default without flex override");
assert.ok(indexHtml.includes('id="drawer-admin-group" class="drawer-group hidden" hidden'), "Drawer admin group must be hidden by default");
assert.ok(indexHtml.includes('id="dropdown-admin-link" href="admin.html" class="hidden items-center'), "Header dropdown admin link in index.html must be hidden without flex override");
assert.ok(articleHtml.includes('id="dropdown-admin-link" href="/admin.html" class="hidden items-center'), "Header dropdown admin link in article.html must be hidden without flex override");
assert.ok(authorHtml.includes('id="dropdown-admin-link" href="admin.html" class="hidden items-center'), "Header dropdown admin link in author.html must be hidden without flex override");

assert.ok(authUiJs.includes("isVerifiedApprovedAdmin(user)") && authUiJs.includes("syncAdminPortalVisibility(false"), "auth-ui.js must strictly gate and hide Admin Portal on both non-admin and signed-out states");
assert.ok(appJs.includes("isVerifiedApprovedAdmin(getCachedAuthUser())") && appJs.includes("isMoreMenuAdminItem"), "app.js renderDynamicMoreMenu must filter out Admin Portal for non-admin/signed-out users");
console.log("  [OK] Admin Portal links stay hidden across all public pages unless verified approved admin.");

// 3. No UI dates anywhere on cards, feed, books, articles, reader, or author page
assert.ok(!indexHtml.includes("<span>Date</span>"), "Fullscreen reader overlay must not contain Date placeholder");
assert.ok(!articleHtml.includes('id="art-date"'), "Article header bar must not contain #art-date");
assert.ok(!articleHtml.includes("<time>${date}</time>"), "Related articles must not render <time> date");
assert.ok(!articleHtml.includes("&bull; ${b.date || 'Recent'}"), "Related books must not render date");
assert.ok(!authorHtml.includes("formatDateSafe(art.createdAt"), "Author page cards must not render dates");
assert.ok(!appJs.includes("book.date || 'Recent Issue'"), "Books category feed must not render dates");
assert.ok(!appJs.includes('<p class="carousel-card-meta">\' + dateStr'), "First hero carousel cards must not render dates");
assert.ok(!appJs.includes("<span>•</span>\n                    <span>${dateStr}</span>"), "Playlist/series widget must not render dates");
assert.ok(appJs.includes("art.updatedAt || art.publishedAt || art.createdAt"), "Internal timestamp versioning for images/cache must remain untouched");
console.log("  [OK] Dates removed from all UI surfaces while preserving internal timestamps.");

// 4. First hero carousel card spacing closed up cleanly without shrinking overall cards/images
const bodyRuleMatch = stylesCss.match(/\.carousel-card-body\s*\{[^}]*\}/);
assert.ok(bodyRuleMatch && bodyRuleMatch[0].includes("justify-content: flex-start"), "carousel-card-body must use justify-content: flex-start to close removed date gap");
assert.ok(stylesCss.includes("height: 145px;") && stylesCss.includes("height: 165px !important;"), "Overall carousel card image heights must remain untouched");
console.log("  [OK] First carousel section closes date gap without resizing cards.");

console.log("==================================================");
console.log("PASS: ALL ADMIN VISIBILITY & NO-DATES TESTS PASSED!");
console.log("==================================================");
