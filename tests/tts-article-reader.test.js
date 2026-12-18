/**
 * Regression tests for Direct Audio Upload (Vercel Blob) & HTML5 Audio Player feature
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateAndSanitizeArticleForSave, normalizeArticleDoc } from "../schema-validator.js";
import { createUploadAudioHandler, sanitizeAudioBlobPath, normalizeAudioMimeType } from "../js/upload-audio-handler.js";
import { createUploadImageHandler } from "../api/upload-image.js";
import { uploadAudioViaVercelBlob, VERCEL_BLOB_AUDIO_UPLOAD_ENDPOINT } from "../js/admin-storage-images.js";

function createMockRes() {
    const state = { statusCode: 200, headers: {}, body: null };
    const res = {
        setHeader(k, v) { state.headers[String(k).toLowerCase()] = v; },
        status(code) { state.statusCode = code; return res; },
        json(payload) { state.body = payload; return res; },
        end(payload) { if (payload !== undefined) state.body = payload; return res; }
    };
    return { res, state };
}

console.log("==================================================");
console.log("RUNNING ARTICLE HTML5 AUDIO PLAYER & VERCEL BLOB TESTS");
console.log("==================================================");

const articleHtml = fs.readFileSync("article.html", "utf8");
const adminHtml = fs.readFileSync("admin.html", "utf8");
const adminJs = fs.readFileSync("admin.js", "utf8");
const guardJs = fs.readFileSync("js/admin-write-guard.js", "utf8");

assert.ok(!articleHtml.includes('id="tts-player-widget"'), "article.html must remove automatic #tts-player-widget");
assert.ok(!articleHtml.includes("speechSynthesis"), "article.html must not use automatic SpeechSynthesis TTS");
assert.ok(articleHtml.includes('id="article-audio-player-container"'), "article.html must contain #article-audio-player-container");
assert.ok(articleHtml.includes('id="article-html5-audio"'), "article.html must contain HTML5 <audio id=\"article-html5-audio\">");
assert.ok(articleHtml.includes("renderArticleAudioPlayer"), "article.html must define renderArticleAudioPlayer");
assert.match(articleHtml, /import\s*\{[^}]*\bsanitizeUrl\b[^}]*\}\s*from\s*["']\/schema-validator\.js["']/, "article.html must import sanitizeUrl from /schema-validator.js");

assert.ok(adminHtml.includes('id="art-audio-input"'), "admin.html must contain #art-audio-input");
assert.ok(adminHtml.includes('id="art-audio-preview"'), "admin.html must contain #art-audio-preview");
assert.ok(adminHtml.includes('id="remove-art-audio-btn"'), "admin.html must contain #remove-art-audio-btn");
assert.ok(adminJs.includes("initAudioUpload"), "admin.js must initialize initAudioUpload");
assert.ok(adminJs.includes("audioUrl: resolvedAudioUrl"), "admin.js must pass resolved audioUrl when saving article");
assert.ok(guardJs.includes("isAudioUploadRequest") && guardJs.includes("uploadAudioViaVercelBlob"), "admin-write-guard.js must route audio uploads to Vercel Blob");

// Schema validator tests for audioUrl
{
    const saved = validateAndSanitizeArticleForSave({
        title: "Audio Test Article",
        category: "history",
        content: "Some article body content here.",
        audioUrl: "https://store-abc.public.blob.vercel-storage.com/articles/a1/audio.mp3"
    });
    assert.equal(saved.audioUrl, "https://store-abc.public.blob.vercel-storage.com/articles/a1/audio.mp3");

    const savedCleared = validateAndSanitizeArticleForSave({
        title: "No Audio Article",
        category: "history",
        content: "Some article body content here.",
        audioUrl: ""
    });
    assert.equal(savedCleared.audioUrl, "");

    const normalized = normalizeArticleDoc({
        title: "Audio Normalized",
        audioUrl: "https://cdn.example.com/clip.mp3"
    }, "art-audio-1");
    assert.equal(normalized.audioUrl, "https://cdn.example.com/clip.mp3");
}

// Vercel Hobby plan guard: never exceed 12 serverless functions in /api/
{
    const apiFiles = fs.readdirSync("api").filter((name) => name.endsWith(".js"));
    assert.ok(apiFiles.length <= 12, `Expected <= 12 serverless functions in /api/, found ${apiFiles.length}: ${apiFiles.join(", ")}`);
    const vercelConfig = JSON.parse(fs.readFileSync("vercel.json", "utf8"));
    assert.ok(
        Array.isArray(vercelConfig.rewrites) &&
        vercelConfig.rewrites.some((r) => r.source === "/api/upload-audio" && r.destination === "/api/upload-image?kind=audio"),
        "vercel.json must rewrite /api/upload-audio to /api/upload-image?kind=audio"
    );
}

// /api/upload-image?kind=audio endpoint auth, validation, token issuance & binary fallback tests
{
    assert.equal(VERCEL_BLOB_AUDIO_UPLOAD_ENDPOINT, "/api/upload-image?kind=audio");
    assert.equal(normalizeAudioMimeType("audio/mp3; charset=utf-8"), "audio/mpeg");
    assert.equal(sanitizeAudioBlobPath("articles/art-1/audio", "audio/mpeg"), "articles/art-1/audio.mp3");

    const sharedOpts = {
        verifyTokenFn: async (req) => {
            if (!req.headers?.authorization) {
                const err = new Error("Authentication required.");
                err.status = 401;
                throw err;
            }
            return { uid: "u1", email: "sayyidsalman314@gmail.com", emailVerified: true };
        },
        isApprovedAdminFn: (u) => Boolean(u?.emailVerified && u?.email === "sayyidsalman314@gmail.com"),
        readEnvFn: () => "vercel_blob_rw_store123_secret",
        generateClientTokenFn: async ({ pathname, maximumSizeInBytes }) => {
            assert.equal(pathname, "articles/art-1/audio.mp3");
            assert.equal(maximumSizeInBytes, 25 * 1024 * 1024);
            return "vercel_blob_client_store123_signedpayload";
        },
        putFn: async (blobPath) => ({
            url: `https://store123.public.blob.vercel-storage.com/${blobPath}`,
            pathname: blobPath
        })
    };

    const audioHandler = createUploadAudioHandler(sharedOpts);
    const unifiedImageHandler = createUploadImageHandler(sharedOpts);

    // Unauthorized request -> 401 (both direct handler & unified /api/upload-image?kind=audio)
    {
        const { res, state } = createMockRes();
        await audioHandler({ method: "POST", headers: { "content-type": "application/json" }, body: {} }, res);
        assert.equal(state.statusCode, 401);

        const { res: uRes, state: uState } = createMockRes();
        await unifiedImageHandler({ method: "POST", url: "/api/upload-image?kind=audio", headers: { "content-type": "application/json" }, body: {} }, uRes);
        assert.equal(uState.statusCode, 401);
    }

    // Valid client token issuance -> 200 via unified /api/upload-image?kind=audio
    {
        const { res, state } = createMockRes();
        await unifiedImageHandler({
            method: "POST",
            url: "/api/upload-image?kind=audio",
            headers: { authorization: "Bearer valid-admin", "content-type": "application/json" },
            body: { action: "token", path: "articles/art-1/audio", contentType: "audio/mp3", size: 8 * 1024 * 1024 }
        }, res);
        assert.equal(state.statusCode, 200);
        assert.equal(state.body.clientToken, "vercel_blob_client_store123_signedpayload");
        assert.equal(state.body.storeId, "store123");
        assert.match(state.body.uploadUrl, /^https:\/\/vercel\.com\/api\/blob\/\?pathname=/);
    }

    // Binary audio proxy upload via unified /api/upload-image?kind=audio -> 200
    {
        const { res, state } = createMockRes();
        await unifiedImageHandler({
            method: "POST",
            url: "/api/upload-image?kind=audio&path=articles/art-1/audio&contentType=audio%2Fmpeg",
            headers: { authorization: "Bearer valid-admin", "content-type": "audio/mpeg" },
            body: Buffer.from("ID3binary-mp3-data")
        }, res);
        assert.equal(state.statusCode, 200);
        assert.equal(state.body.url, "https://store123.public.blob.vercel-storage.com/articles/art-1/audio.mp3");
    }

    // Oversize > 25MB -> 413
    {
        const { res, state } = createMockRes();
        await unifiedImageHandler({
            method: "POST",
            url: "/api/upload-image?kind=audio",
            headers: { authorization: "Bearer valid-admin", "content-type": "application/json" },
            body: { action: "token", path: "articles/art-1/audio", contentType: "audio/mpeg", size: 30 * 1024 * 1024 }
        }, res);
        assert.equal(state.statusCode, 413);
    }

    // Client helper uploadAudioViaVercelBlob flow
    {
        const requests = [];
        const fakeMp3 = new Blob(["ID3fake-mp3-data"], { type: "audio/mpeg" });
        const uploadedUrl = await uploadAudioViaVercelBlob({
            file: fakeMp3,
            path: "articles/art-1/audio",
            idToken: "firebase-admin-token",
            fetchFn: async (url, init) => {
                requests.push({ url, method: init.method, headers: init.headers });
                if (url === "/api/upload-image?kind=audio") {
                    return new Response(JSON.stringify({
                        success: true,
                        clientToken: "vercel_blob_client_store123_abc",
                        storeId: "store123",
                        apiVersion: "13",
                        uploadUrl: "https://vercel.com/api/blob/?pathname=articles%2Fart-1%2Faudio.mp3"
                    }), { status: 200 });
                }
                return new Response(JSON.stringify({
                    url: "https://store123.public.blob.vercel-storage.com/articles/art-1/audio-xyz.mp3"
                }), { status: 200 });
            }
        });
        assert.equal(uploadedUrl, "https://store123.public.blob.vercel-storage.com/articles/art-1/audio-xyz.mp3");
        assert.equal(requests[0].url, "/api/upload-image?kind=audio");
        assert.equal(requests[0].method, "POST");
        assert.equal(requests[1].method, "PUT");
        assert.equal(requests[1].headers.Authorization, "Bearer vercel_blob_client_store123_abc");
        assert.equal(requests[1].headers["x-vercel-blob-access"], "public");
        assert.equal(requests[1].headers["x-content-type"], "audio/mpeg");
    }
}

console.log("  [OK] Direct audio upload (Vercel Blob), schema audioUrl persistence, and HTML5 audio reader verified.");
console.log("==================================================");
console.log("PASS: ALL ARTICLE AUDIO & VERCEL BLOB TESTS PASSED!");
console.log("==================================================");
