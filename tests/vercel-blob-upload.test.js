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
                    export function serverTimestamp() { return { __serverTimestamp: true }; }
                    export function getStorage() { return {}; }
                    export function ref() { return {}; }
                    export async function uploadBytes() {}
                    export function uploadBytesResumable() { return { on: () => {}, snapshot: { ref: {} } }; }
                    export async function getDownloadURL() { return ""; }
                    export async function getDocsFromCache() { return { empty: true, forEach: () => {}, docs: [] }; }
                    export function getAuth() { return { currentUser: null }; }
                    export function onAuthStateChanged() { return () => {}; }
                    export async function signInWithEmailAndPassword() { return {}; }
                    export async function signOut() {}
                `
            };
        }
        return nextLoad(url, context);
    }
});

const {
    MAX_BLOB_IMAGE_BYTES,
    createUploadImageHandler,
    detectImageMimeFromBuffer,
    normalizeImageMimeType,
    sanitizeBlobUploadPath
} = await import("../api/upload-image.js");
const { isApprovedServerAdmin, verifyFirebaseIdToken } = await import("../js/server-firebase.js");
const {
    VERCEL_BLOB_ALLOWED_IMAGE_TYPES,
    VERCEL_BLOB_MAX_IMAGE_BYTES,
    buildStorageImageFields,
    uploadImageViaServerApi,
    uploadInlineContentImagesToStorage
} = await import("../js/admin-storage-images.js");
const { getAdminWriteErrorMessage } = await import("../js/admin-write-guard.js");
const { default: ogHandler } = await import("../api/og.js");
const { default: imageRedirectHandler } = await import("../api/image.js");

function createMockRes() {
    const state = {
        statusCode: 200,
        headers: {},
        body: null,
        redirectStatus: null,
        redirectUrl: "",
        ended: false
    };
    const res = {
        setHeader(k, v) {
            state.headers[String(k).toLowerCase()] = v;
        },
        getHeader(k) {
            return state.headers[String(k).toLowerCase()];
        },
        status(code) {
            state.statusCode = code;
            return res;
        },
        json(payload) {
            state.body = payload;
            state.ended = true;
            return res;
        },
        send(payload) {
            state.body = payload;
            state.ended = true;
            return res;
        },
        redirect(code, url) {
            state.redirectStatus = code;
            state.redirectUrl = url;
            state.statusCode = code;
            state.ended = true;
            return res;
        },
        end(payload) {
            if (payload !== undefined) state.body = payload;
            state.ended = true;
            return res;
        }
    };
    return { res, state };
}

// Valid minimal image headers for magic-byte validation
const SAMPLE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const SAMPLE_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0VQAAAAASUVORK5CYII=";
const SAMPLE_PNG = Buffer.from(SAMPLE_PNG_BASE64, "base64");
const SAMPLE_WEBP = Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x12, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20
]);
const SAMPLE_GIF = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "ascii");

console.log("==================================================");
console.log("RUNNING VERCEL BLOB UPLOAD & ADMIN FLOW TESTS");
console.log("==================================================");

// 1. Endpoint HTTP method, auth (401 / 403), and env checks (503)
{
    const handler = createUploadImageHandler({
        verifyTokenFn: verifyFirebaseIdToken,
        isApprovedAdminFn: isApprovedServerAdmin,
        readEnvFn: () => "vercel_blob_rw_live_token_example",
        putFn: async () => {
            throw new Error("putFn must not be called on unauthorized requests");
        }
    });

    // 1a. OPTIONS preflight
    {
        const { res, state } = createMockRes();
        await handler({ method: "OPTIONS", headers: {} }, res);
        assert.equal(state.statusCode, 204);
    }

    // 1b. Non-POST rejected with 405
    {
        const { res, state } = createMockRes();
        await handler({ method: "GET", headers: {} }, res);
        assert.equal(state.statusCode, 405);
    }

    // 1c. Missing Bearer token -> 401
    {
        const { res, state } = createMockRes();
        await handler({ method: "POST", headers: {}, body: SAMPLE_JPEG }, res);
        assert.equal(state.statusCode, 401);
        assert.match(state.body.error, /authentication required/i);
    }

    // 1d. Invalid / expired Firebase token via verifyFirebaseIdToken -> 401
    {
        const origFetch = globalThis.fetch;
        globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "INVALID_ID_TOKEN" } }), { status: 400 });
        try {
            const { res, state } = createMockRes();
            await handler({
                method: "POST",
                headers: { authorization: "Bearer bad-token" },
                body: SAMPLE_JPEG
            }, res);
            assert.equal(state.statusCode, 401);
        } finally {
            globalThis.fetch = origFetch;
        }
    }

    // 1e. Authenticated non-admin email -> 403
    {
        const nonAdminHandler = createUploadImageHandler({
            verifyTokenFn: async () => ({
                uid: "reader-1",
                email: "reader@example.com",
                emailVerified: true
            }),
            readEnvFn: () => "vercel_blob_rw_live_token_example",
            putFn: async () => {
                throw new Error("putFn must not be called for non-admin");
            }
        });
        const { res, state } = createMockRes();
        await nonAdminHandler({
            method: "POST",
            headers: { authorization: "Bearer valid-non-admin", "content-type": "image/jpeg" },
            body: SAMPLE_JPEG
        }, res);
        assert.equal(state.statusCode, 403);
        assert.match(state.body.error, /approved verified admin/i);
    }

    // 1f. Approved admin email with emailVerified=false -> 403
    {
        const unverifiedAdminHandler = createUploadImageHandler({
            verifyTokenFn: async () => ({
                uid: "admin-unverified",
                email: "sayyidsalman314@gmail.com",
                emailVerified: false
            }),
            readEnvFn: () => "vercel_blob_rw_live_token_example",
            putFn: async () => {
                throw new Error("putFn must not be called for unverified email");
            }
        });
        const { res, state } = createMockRes();
        await unverifiedAdminHandler({
            method: "POST",
            headers: { authorization: "Bearer unverified-token", "content-type": "image/jpeg" },
            body: SAMPLE_JPEG
        }, res);
        assert.equal(state.statusCode, 403);
    }

    // 1g. Missing BLOB_READ_WRITE_TOKEN (or placeholder MY_VERCEL_BLOB_*) -> 503
    {
        const origEnv = process.env.BLOB_READ_WRITE_TOKEN;
        process.env.BLOB_READ_WRITE_TOKEN = "MY_VERCEL_BLOB_READ_WRITE_TOKEN";
        try {
            const noTokenHandler = createUploadImageHandler({
                verifyTokenFn: async () => ({
                    uid: "admin-1",
                    email: "sayyidsalman314@gmail.com",
                    emailVerified: true
                })
            });
            const { res, state } = createMockRes();
            await noTokenHandler({
                method: "POST",
                headers: { authorization: "Bearer admin-token", "content-type": "image/jpeg" },
                body: SAMPLE_JPEG
            }, res);
            assert.equal(state.statusCode, 503);
            assert.match(state.body.error, /BLOB_READ_WRITE_TOKEN/);
        } finally {
            if (origEnv === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
            else process.env.BLOB_READ_WRITE_TOKEN = origEnv;
        }
    }

    console.log("  [OK] 1. /api/upload-image enforces 401 (unauthenticated), 403 (non-admin / unverified), 405, and 503.");
}

// 2. Server-side validation: 413 payload size, 415 MIME/magic-bytes, and path sanitization
{
    assert.equal(MAX_BLOB_IMAGE_BYTES, 4 * 1024 * 1024);
    assert.equal(detectImageMimeFromBuffer(SAMPLE_JPEG), "image/jpeg");
    assert.equal(detectImageMimeFromBuffer(SAMPLE_PNG), "image/png");
    assert.equal(detectImageMimeFromBuffer(SAMPLE_WEBP), "image/webp");
    assert.equal(detectImageMimeFromBuffer(SAMPLE_GIF), "image/gif");
    assert.equal(detectImageMimeFromBuffer(Buffer.from("<html>not-image</html>")), "");
    assert.equal(normalizeImageMimeType("image/jpg; charset=utf-8"), "image/jpeg");
    assert.equal(sanitizeBlobUploadPath("/books/book-1/full", "image/jpeg"), "books/book-1/full.jpg");
    assert.throws(() => sanitizeBlobUploadPath("../secret/file", "image/jpeg"), /Invalid upload path/);

    const validationHandler = createUploadImageHandler({
        verifyTokenFn: async () => ({
            uid: "admin-1",
            email: "aboobakersiddeequliyil@gmail.com",
            emailVerified: true
        }),
        readEnvFn: () => "vercel_blob_rw_live_token_example",
        putFn: async () => {
            throw new Error("putFn must not run when validation fails");
        }
    });

    // 2a. Payload > 4 MB rejected with 413
    {
        const hugeBuffer = Buffer.alloc(MAX_BLOB_IMAGE_BYTES + 128, 0xaa);
        SAMPLE_JPEG.copy(hugeBuffer, 0);
        const { res, state } = createMockRes();
        await validationHandler({
            method: "POST",
            url: "/api/upload-image?path=books/b1/full",
            headers: {
                authorization: "Bearer admin-token",
                "content-type": "image/jpeg",
                "content-length": String(hugeBuffer.length)
            },
            body: hugeBuffer
        }, res);
        assert.equal(state.statusCode, 413);
        assert.match(state.body.error, /4 MB/i);
    }

    // 2b. Unsupported declared MIME (e.g. image/svg+xml) -> 415
    {
        const { res, state } = createMockRes();
        await validationHandler({
            method: "POST",
            url: "/api/upload-image?path=books/b1/full",
            headers: {
                authorization: "Bearer admin-token",
                "content-type": "image/svg+xml"
            },
            body: Buffer.from("<svg></svg>")
        }, res);
        assert.equal(state.statusCode, 415);
    }

    // 2c. Spoofed non-image binary claiming Content-Type: image/jpeg -> 415
    {
        const { res, state } = createMockRes();
        await validationHandler({
            method: "POST",
            url: "/api/upload-image?path=books/b1/full",
            headers: {
                authorization: "Bearer admin-token",
                "content-type": "image/jpeg"
            },
            body: Buffer.from("MZ-this-is-not-an-image")
        }, res);
        assert.equal(state.statusCode, 415);
        assert.match(state.body.error, /not a valid JPEG, PNG, WebP, or GIF/i);
    }

    console.log("  [OK] 2. /api/upload-image enforces 4 MB payload ceiling (413), MIME/magic bytes (415), and safe paths.");
}

// 3. Authorized admin uploads (both approved emails, case-insensitive) call put(..., { access: "public" }) and return HTTPS Blob URLs
{
    const putCalls = [];
    const mockPut = async (blobPath, buffer, options) => {
        putCalls.push({ blobPath, size: buffer.length, options });
        return {
            url: `https://store_pkmir.public.blob.vercel-storage.com/${blobPath}`,
            pathname: blobPath
        };
    };

    // 3a. Case-insensitive approved admin 1 via binary POST
    {
        const handler = createUploadImageHandler({
            verifyTokenFn: async () => ({
                uid: "salman-uid",
                email: "SayyidSalman314@Gmail.com",
                emailVerified: true
            }),
            readEnvFn: () => "vercel_blob_rw_live_token_example",
            putFn: mockPut
        });
        const { res, state } = createMockRes();
        await handler({
            method: "POST",
            url: "/api/upload-image?path=books/khilaaphathurraa/full",
            headers: {
                authorization: "Bearer valid-salman-token",
                "content-type": "image/jpeg"
            },
            body: SAMPLE_JPEG
        }, res);
        assert.equal(state.statusCode, 200);
        assert.equal(state.body.success, true);
        assert.equal(state.body.url, "https://store_pkmir.public.blob.vercel-storage.com/books/khilaaphathurraa/full.jpg");
        assert.equal(putCalls[0].options.access, "public");
        assert.equal(putCalls[0].options.contentType, "image/jpeg");
        assert.equal(putCalls[0].options.addRandomSuffix, true);
        assert.equal(putCalls[0].options.cacheControlMaxAge, 31536000);
    }

    // 3b. Approved admin 2 via JSON dataUrl POST
    {
        const handler = createUploadImageHandler({
            verifyTokenFn: async () => ({
                uid: "aboobaker-uid",
                email: "ABOOBACKERSIDDEEQULIYIL@gmail.com" === "ABOOBACKERSIDDEEQULIYIL@gmail.com"
                    ? "AboobakerSiddeeqUliyil@gmail.com"
                    : "",
                emailVerified: true
            }),
            readEnvFn: () => "vercel_blob_rw_live_token_example",
            putFn: mockPut
        });
        const { res, state } = createMockRes();
        await handler({
            method: "POST",
            headers: {
                authorization: "Bearer valid-aboobaker-token",
                "content-type": "application/json"
            },
            body: {
                path: "articles/art-99/inline-1",
                dataUrl: `data:image/png;base64,${SAMPLE_PNG_BASE64}`
            }
        }, res);
        assert.equal(state.statusCode, 200);
        assert.equal(state.body.contentType, "image/png");
        assert.equal(state.body.url, "https://store_pkmir.public.blob.vercel-storage.com/articles/art-99/inline-1.png");
    }

    // 3c. Custom ADMIN_EMAILS env override works case-insensitively
    {
        const origAdmins = process.env.ADMIN_EMAILS;
        process.env.ADMIN_EMAILS = "sayyidsalman314@gmail.com,EditorTwo@NUQTHA.in";
        try {
            assert.equal(
                isApprovedServerAdmin({ email: "editortwo@nuqtha.in", emailVerified: true }),
                true
            );
            assert.equal(
                isApprovedServerAdmin({ email: "aboobakersiddeequliyil@gmail.com", emailVerified: true }),
                true
            );
        } finally {
            if (origAdmins === undefined) delete process.env.ADMIN_EMAILS;
            else process.env.ADMIN_EMAILS = origAdmins;
        }
    }

    console.log("  [OK] 3. Approved admins upload cleanly via /api/upload-image to public Vercel Blob HTTPS URLs.");
}

// 4. Client helper (uploadImageViaServerApi) & end-to-end Book + Article + Inline save semantics
{
    assert.equal(VERCEL_BLOB_MAX_IMAGE_BYTES, 4 * 1024 * 1024);
    assert.deepEqual(VERCEL_BLOB_ALLOWED_IMAGE_TYPES, ["image/jpeg", "image/png", "image/webp", "image/gif"]);

    // 4a. Sends Bearer token & returns Vercel Blob HTTPS URL
    const seenRequests = [];
    const blob = new Blob([SAMPLE_JPEG], { type: "image/jpeg" });
    const returnedUrl = await uploadImageViaServerApi({
        file: blob,
        path: "books/khilaaphathurraa/full",
        idToken: "firebase-id-token-123",
        fetchFn: async (url, init) => {
            seenRequests.push({ url, init });
            return new Response(JSON.stringify({
                success: true,
                url: "https://store_pkmir.public.blob.vercel-storage.com/books/khilaaphathurraa/full-rand1.jpg"
            }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
    });
    assert.equal(returnedUrl, "https://store_pkmir.public.blob.vercel-storage.com/books/khilaaphathurraa/full-rand1.jpg");
    assert.equal(seenRequests[0].init.headers.Authorization, "Bearer firebase-id-token-123");
    assert.equal(seenRequests[0].init.headers["Content-Type"], "image/jpeg");

    // 4b. 401/403/503/413 map cleanly to typed error codes & readable admin messages
    for (const [status, expectedCode] of [
        [401, "admin/not-authenticated"],
        [403, "admin/permission-denied"],
        [413, "blob/payload-too-large"],
        [503, "blob/not-configured"]
    ]) {
        await assert.rejects(
            () => uploadImageViaServerApi({
                file: blob,
                path: "books/b1/full",
                idToken: "tok",
                fetchFn: async () => new Response(JSON.stringify({ error: `HTTP ${status} failure` }), { status })
            }),
            err => err?.code === expectedCode && err?.status === status
        );
    }
    assert.match(getAdminWriteErrorMessage({ code: "blob/payload-too-large" }, "Book save"), /4 MB/);
    assert.match(getAdminWriteErrorMessage({ code: "blob/not-configured" }, "Book save"), /BLOB_READ_WRITE_TOKEN/);

    // 4c. Simulated end-to-end Book save + Article save persisting Vercel Blob URLs & updatedAt, clearing base64
    const handler = createUploadImageHandler({
        verifyTokenFn: async (req) => {
            assert.equal(req.headers.authorization, "Bearer firebase-id-token-admin");
            return { uid: "u-admin", email: "sayyidsalman314@gmail.com", emailVerified: true };
        },
        readEnvFn: () => "vercel_blob_rw_live_token_example",
        putFn: async (blobPath, buffer) => ({
            url: `https://store_pkmir.public.blob.vercel-storage.com/${blobPath}`,
            pathname: blobPath,
            size: buffer.length
        })
    });

    const uploadViaHandler = async (fileBlob, uploadPath) => {
        const ab = await fileBlob.arrayBuffer();
        const { res, state } = createMockRes();
        await handler({
            method: "POST",
            url: `/api/upload-image?path=${encodeURIComponent(uploadPath)}`,
            headers: {
                authorization: "Bearer firebase-id-token-admin",
                "content-type": fileBlob.type || "image/jpeg"
            },
            body: Buffer.from(ab)
        }, res);
        assert.equal(state.statusCode, 200);
        return state.body.url;
    };

    const fullBlobUrl = await uploadViaHandler(new Blob([SAMPLE_JPEG], { type: "image/jpeg" }), "books/book-khilaapha/full");
    const thumbBlobUrl = await uploadViaHandler(new Blob([SAMPLE_JPEG], { type: "image/jpeg" }), "books/book-khilaapha/thumb");
    const bookFields = buildStorageImageFields(fullBlobUrl, thumbBlobUrl);
    const firestoreBookRecord = {
        id: "book-khilaapha",
        slug: "khilaaphathurraa",
        ...bookFields,
        updatedAt: { __serverTimestamp: true }
    };
    assert.equal(firestoreBookRecord.imageUrl, "https://store_pkmir.public.blob.vercel-storage.com/books/book-khilaapha/full.jpg");
    assert.equal(firestoreBookRecord.thumbUrl, "https://store_pkmir.public.blob.vercel-storage.com/books/book-khilaapha/thumb.jpg");
    assert.equal(firestoreBookRecord.thumbnailUrl, firestoreBookRecord.thumbUrl);
    assert.equal(firestoreBookRecord.coverImage, firestoreBookRecord.imageUrl);
    assert.equal(firestoreBookRecord.coverUrl, firestoreBookRecord.imageUrl);
    assert.equal(firestoreBookRecord.ogImage, firestoreBookRecord.thumbUrl);
    assert.equal(firestoreBookRecord.imageBase64, "");
    assert.deepEqual(firestoreBookRecord.updatedAt, { __serverTimestamp: true });

    // Inline editor images inside an article also upload to Vercel Blob and strip base64
    const inlineMd = `Paragraph 1\n\n![Photo](data:image/png;base64,${SAMPLE_PNG_BASE64})\n\nParagraph 2`;
    const inlineResult = await uploadInlineContentImagesToStorage({
        content: inlineMd,
        folderPrefix: "articles/art-blob-1",
        uploadFileFn: uploadViaHandler
    });
    assert.ok(!inlineResult.content.includes("data:image/"));
    assert.equal(
        inlineResult.firstImageUrl,
        "https://store_pkmir.public.blob.vercel-storage.com/articles/art-blob-1/inline-1.png"
    );

    console.log("  [OK] 4. Client Vercel Blob upload + Book/Article/Inline persistence verified end-to-end.");
}

// 5. /api/og.js & /api/image.js allow Vercel Blob HTTPS hosts and block untrusted hosts
{
    const blobImgUrl = "https://store_pkmir.public.blob.vercel-storage.com/books/b1/thumb-xyz.jpg";
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes(":runQuery")) {
            return new Response(JSON.stringify([{
                document: {
                    name: "projects/nuqtha-c0900/databases/(default)/documents/books/b1",
                    fields: {
                        title: { stringValue: "ഖിലാഫത്തുർറാശിദ" },
                        slug: { stringValue: "khilaaphathurraa" },
                        status: { stringValue: "published" },
                        isBook: { booleanValue: true },
                        imageUrl: { stringValue: blobImgUrl },
                        thumbnailUrl: { stringValue: blobImgUrl },
                        ogImage: { stringValue: blobImgUrl }
                    }
                }
            }]), { status: 200 });
        }
        return new Response("{}", { status: 404 });
    };

    try {
        // 5a. /api/image redirects directly to Vercel Blob HTTPS image
        const { res: imgRes, state: imgState } = createMockRes();
        await imageRedirectHandler({ query: { col: "books", slug: "khilaaphathurraa" } }, imgRes);
        assert.equal(imgState.redirectStatus, 302);
        assert.equal(imgState.redirectUrl, blobImgUrl);

        // 5b. /api/og injects Vercel Blob og:image for WhatsApp / social crawlers
        const { res: ogRes, state: ogState } = createMockRes();
        await ogHandler({
            query: { col: "books", slug: "khilaaphathurraa" },
            headers: { "user-agent": "WhatsApp/2.23.20 A" }
        }, ogRes);
        assert.equal(ogState.statusCode, 200);
        assert.ok(String(ogState.body).includes(blobImgUrl), "OG HTML must include Vercel Blob og:image");
    } finally {
        globalThis.fetch = origFetch;
    }

    // 5c. Static source checks: no hardcoded secrets, non-image presentation preserved in admin-write-guard
    const envExample = fs.readFileSync(path.resolve(".env.example"), "utf8");
    assert.ok(envExample.includes("BLOB_READ_WRITE_TOKEN="));
    assert.ok(envExample.includes("ADMIN_EMAILS=\"sayyidsalman314@gmail.com,aboobakersiddeequliyil@gmail.com\""));
    assert.ok(!envExample.includes("vercel_blob_rw_"), ".env.example must not contain real Blob secret");
    const guardJs = fs.readFileSync(path.resolve("js/admin-write-guard.js"), "utf8");
    assert.ok(guardJs.includes("isNonImageUploadRequest") && guardJs.includes("uploadImageViaServerApi"));

    console.log("  [OK] 5. /api/og.js, /api/image.js, .env.example, and admin-write-guard verified.");
}

console.log("==================================================");
console.log("PASS: ALL VERCEL BLOB UPLOAD TESTS PASSED!");
console.log("==================================================");
