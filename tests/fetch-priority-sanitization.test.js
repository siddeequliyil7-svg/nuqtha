import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

console.log("==================================================");
console.log("RUNNING FETCH PRIORITY SANITIZATION REGRESSION TESTS");
console.log("==================================================");

// 1. Import sanitization from js/firestore-cache.js
const {
  sanitizeRequestInit,
  queuedFirestoreFetch,
  PRIORITY_FOREGROUND,
  PRIORITY_NORMAL,
  PRIORITY_BACKGROUND
} = await import("../js/firestore-cache.js");

// 2. Load firebase-config.js with stubbed CDN imports for Node test runner
const fbRaw = fs.readFileSync(path.resolve("firebase-config.js"), "utf8");
const stubCdn = `data:text/javascript;charset=utf-8,${encodeURIComponent(`
  export const initializeApp = () => ({});
  export const getFirestore = () => ({});
  export const initializeFirestore = () => ({});
  export const persistentLocalCache = () => ({});
  export const memoryLocalCache = () => ({});
  export const persistentMultipleTabManager = () => ({});
  export const setLogLevel = () => {};
  export const collection = () => ({});
  export const getDocs = () => [];
  export const getDocsFromCache = () => [];
  export const getDoc = () => ({});
  export const addDoc = () => ({});
  export const setDoc = () => ({});
  export const doc = () => ({});
  export const updateDoc = () => ({});
  export const deleteDoc = () => ({});
  export const writeBatch = () => ({});
  export const serverTimestamp = () => ({});
  export const query = () => ({});
  export const where = () => ({});
  export const limit = () => ({});
  export const orderBy = () => ({});
  export const onSnapshot = () => () => {};
  export const increment = (n) => ({ __increment: n });
  export const getStorage = () => ({});
  export const ref = () => ({});
  export const uploadBytesResumable = () => ({});
  export const getDownloadURL = async () => "";
`)}`;

const fbRewritten = fbRaw
  .replace(/from\s+["']https:\/\/www\.gstatic\.com\/[^"']+["']/g, `from ${JSON.stringify(stubCdn)}`)
  .replace(/from\s+["'](\.[^"']+)["']/g, (_m, rel) => `from ${JSON.stringify(pathToFileURL(path.resolve(rel)).href)}`);

const fbMod = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(fbRewritten)}`);
const { sanitizeFetchOptions, fetchWithRetry } = fbMod;

// ─── TEST 1: sanitizeRequestInit unit test ───
{
  const sanitized0 = sanitizeRequestInit({
    priority: 0,
    retryOn429: true,
    dedupeKey: "bookDoc:123",
    bypassRateLimit: true,
    method: "GET",
    headers: { Authorization: "Bearer token" }
  });

  assert.equal(sanitized0.priority, "high", "Numeric 0 (PRIORITY_FOREGROUND) must be converted to 'high'");
  assert.equal(sanitized0.retryOn429, undefined, "retryOn429 must be stripped from RequestInit");
  assert.equal(sanitized0.dedupeKey, undefined, "dedupeKey must be stripped from RequestInit");
  assert.equal(sanitized0.bypassRateLimit, undefined, "bypassRateLimit must be stripped from RequestInit");
  assert.equal(sanitized0.method, "GET", "Standard RequestInit method must be preserved");
  assert.equal(sanitized0.headers?.Authorization, "Bearer token", "Headers must be preserved");

  const sanitizedBg = sanitizeRequestInit({ priority: 2 });
  assert.equal(sanitizedBg.priority, "low", "Numeric 2 (PRIORITY_BACKGROUND) must be converted to 'low'");

  const sanitizedNormal = sanitizeRequestInit({ priority: 1 });
  assert.equal(sanitizedNormal.priority, undefined, "Numeric 1 (PRIORITY_NORMAL) must be omitted from RequestInit");

  const sanitizedHigh = sanitizeRequestInit({ priority: "high" });
  assert.equal(sanitizedHigh.priority, "high", "'high' string must be preserved");

  const sanitizedAuto = sanitizeRequestInit({ priority: "auto" });
  assert.equal(sanitizedAuto.priority, "auto", "'auto' string must be preserved");

  const sanitizedInvalid = sanitizeRequestInit({ priority: "invalid-enum" });
  assert.equal(sanitizedInvalid.priority, undefined, "Invalid priority string must be stripped");

  console.log("  [OK] sanitizeRequestInit correctly converts numeric priorities and strips internal queue properties.");
}

// ─── TEST 2: Strict Web IDL FetchPriority Validator Simulation ───
{
  const origFetch = globalThis.fetch;
  let receivedInit = null;

  // Simulate strict Chromium/WebKit Web IDL RequestInit parser
  globalThis.fetch = async (url, init) => {
    receivedInit = init;
    if (init && "priority" in init) {
      const p = init.priority;
      if (p !== undefined && !["high", "low", "auto"].includes(p)) {
        throw new TypeError(`Failed to execute 'fetch' on 'Window': Failed to read the 'priority' property from 'RequestInit': The provided value '${p}' is not a valid enum value of type FetchPriority.`);
      }
    }
    return new Response(JSON.stringify({ ok: true, url: String(url) }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };

  try {
    // Calling fetchWithRetry with numeric priority 0
    const res1 = await fetchWithRetry(
      "https://firestore.googleapis.com/v1/test-direct",
      { priority: 0, retryOn429: true, dedupeKey: "doc:test-1" },
      1,
      100
    );
    assert.equal(res1.status, 200);
    assert.equal(receivedInit?.priority, "high");
    assert.equal(receivedInit?.retryOn429, undefined);
    assert.equal(receivedInit?.dedupeKey, undefined);

    // Calling queuedFirestoreFetch directly with numeric priority 0 in options
    const res2 = await queuedFirestoreFetch(
      "https://firestore.googleapis.com/v1/test-queue",
      { priority: 0 },
      { priority: PRIORITY_FOREGROUND }
    );
    assert.equal(res2.status, 200);
    assert.equal(receivedInit?.priority, "high");

    console.log("  [OK] fetchWithRetry and queuedFirestoreFetch pass strict Web IDL FetchPriority validation without throwing.");
  } finally {
    globalThis.fetch = origFetch;
  }
}

// ─── TEST 3: Static check on js/book-data.js ───
{
  const bookDataSrc = fs.readFileSync("js/book-data.js", "utf8");
  assert.ok(
    !bookDataSrc.includes("priority: PRIORITY_FOREGROUND"),
    "js/book-data.js must not pass priority: PRIORITY_FOREGROUND directly to fetchWithRetry"
  );
  assert.ok(
    bookDataSrc.includes('priority: "high"'),
    "js/book-data.js must use valid FetchPriority enum string 'high'"
  );
  console.log("  [OK] js/book-data.js verified to pass standard enum string 'high'.");
}

console.log("==================================================");
console.log("PASS: ALL FETCH PRIORITY SANITIZATION TESTS PASSED!");
console.log("==================================================");
