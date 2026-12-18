/**
 * NUQTHA — Authenticated Admin Audio Upload Handler
 *
 * Shared handler invoked by /api/upload-image?kind=audio (and /api/upload-audio rewrite)
 * to keep Vercel Hobby serverless function count <= 12.
 * Verifies the caller's Firebase ID token and approved admin email, enforces
 * audio MIME and size limits (up to 25 MB), and issues short-lived scoped
 * Vercel Blob client tokens or handles direct <= 4 MB binary audio uploads.
 */

import { put } from "@vercel/blob";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";
import {
    applyApiSecurityHeaders,
    isApprovedServerAdmin,
    parseJsonRequestBody,
    readCleanEnv,
    verifyFirebaseIdToken
} from "./server-firebase.js";

export const MAX_BLOB_AUDIO_BYTES = 25 * 1024 * 1024;
export const MAX_SERVER_PROXY_AUDIO_BYTES = 4 * 1024 * 1024;
export const ALLOWED_BLOB_AUDIO_MIMES = new Set([
    "audio/mpeg",
    "audio/wav",
    "audio/mp4",
    "audio/aac",
    "audio/ogg",
    "audio/webm"
]);

const AUDIO_MIME_TO_EXTENSION = {
    "audio/mpeg": ".mp3",
    "audio/wav": ".wav",
    "audio/mp4": ".m4a",
    "audio/aac": ".aac",
    "audio/ogg": ".ogg",
    "audio/webm": ".webm"
};

export function normalizeAudioMimeType(rawContentType = "") {
    const base = String(rawContentType || "").split(";")[0].trim().toLowerCase();
    if (!base) return "";
    if (base === "audio/mp3") return "audio/mpeg";
    if (base === "audio/x-wav" || base === "audio/wave") return "audio/wav";
    if (base === "audio/x-m4a" || base === "audio/m4a") return "audio/mp4";
    return base;
}

export function sanitizeAudioBlobPath(rawPath = "", contentType = "audio/mpeg") {
    const ext = AUDIO_MIME_TO_EXTENSION[normalizeAudioMimeType(contentType)] || ".mp3";
    const cleaned = String(rawPath || "")
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "")
        .replace(/\/{2,}/g, "/");

    if (!cleaned) {
        return `articles/audio/audio-${Date.now()}${ext}`;
    }
    if (cleaned.includes("..") || /[\x00-\x1f\x7f?#]/.test(cleaned)) {
        const err = new Error("Invalid audio upload path.");
        err.status = 400;
        throw err;
    }

    const safeSegments = cleaned
        .split("/")
        .map((seg) => seg.trim().replace(/[^a-zA-Z0-9._-]/g, "-"))
        .filter((seg) => seg && seg !== "." && seg !== "..");

    if (safeSegments.length === 0) {
        return `articles/audio/audio-${Date.now()}${ext}`;
    }

    let joined = safeSegments.join("/");
    if (!/\.(?:mp3|wav|m4a|aac|ogg|webm)$/i.test(joined)) {
        joined = `${joined}${ext}`;
    }
    return joined;
}

function getQueryParam(req, name) {
    if (req?.query && typeof req.query[name] === "string") {
        return req.query[name];
    }
    if (typeof req?.url === "string" && req.url.includes("?")) {
        try {
            const parsed = new URL(req.url, "https://nuqtha.vercel.app");
            return parsed.searchParams.get(name) || "";
        } catch (_) {}
    }
    return "";
}

async function readBinaryAudioWithLimit(req, maxBytes = MAX_SERVER_PROXY_AUDIO_BYTES) {
    if (Buffer.isBuffer(req?.body)) {
        if (req.body.length > maxBytes) {
            const err = new Error("Audio payload exceeds the 4 MB serverless proxy limit.");
            err.status = 413;
            throw err;
        }
        return req.body;
    }
    if (req?.body instanceof Uint8Array || req?.body instanceof ArrayBuffer) {
        const buf = Buffer.from(req.body);
        if (buf.length > maxBytes) {
            const err = new Error("Audio payload exceeds the 4 MB serverless proxy limit.");
            err.status = 413;
            throw err;
        }
        return buf;
    }
    if (req && typeof req[Symbol.asyncIterator] === "function") {
        const chunks = [];
        let totalBytes = 0;
        for await (const chunk of req) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > maxBytes) {
                const err = new Error("Audio payload exceeds the 4 MB serverless proxy limit.");
                err.status = 413;
                throw err;
            }
            chunks.push(buf);
        }
        return Buffer.concat(chunks);
    }
    return Buffer.alloc(0);
}

export function createUploadAudioHandler({
    verifyTokenFn = verifyFirebaseIdToken,
    isApprovedAdminFn = isApprovedServerAdmin,
    readEnvFn = readCleanEnv,
    generateClientTokenFn = generateClientTokenFromReadWriteToken,
    putFn = put
} = {}) {
    return async function handler(req, res) {
        applyApiSecurityHeaders(res, "POST, OPTIONS");

        if (req.method === "OPTIONS") {
            if (typeof res.end === "function" && typeof res.status === "function") {
                return res.status(204).end();
            }
            return res.status(204).json({});
        }

        if (req.method !== "POST") {
            return res.status(405).json({ error: "Method Not Allowed" });
        }

        let isAdminCaller = false;
        try {
            const authUser = await verifyTokenFn(req);
            if (!isApprovedAdminFn(authUser)) {
                return res.status(403).json({
                    error: "Forbidden: Approved verified admin account is required for audio uploads."
                });
            }
            isAdminCaller = true;

            const blobToken = readEnvFn(["BLOB_READ_WRITE_TOKEN"]);
            if (!blobToken) {
                return res.status(503).json({
                    error: "Vercel Blob storage is not configured on the server (missing BLOB_READ_WRITE_TOKEN)."
                });
            }

            const rawContentTypeHeader = String(req?.headers?.["content-type"] || "");
            const headerContentType = normalizeAudioMimeType(rawContentTypeHeader);
            const isJsonRequest =
                headerContentType === "application/json" ||
                (req?.body && typeof req.body === "object" && !Buffer.isBuffer(req.body) && !(req.body instanceof Uint8Array));

            if (isJsonRequest) {
                const body = await parseJsonRequestBody(req);
                const rawPath = String(body.path || getQueryParam(req, "path") || "").trim();
                const contentType = normalizeAudioMimeType(body.contentType || getQueryParam(req, "contentType") || "audio/mpeg");
                const size = Number(body.size || 0);

                if (!ALLOWED_BLOB_AUDIO_MIMES.has(contentType)) {
                    return res.status(415).json({
                        error: `Unsupported audio type: ${contentType || "unknown"}. Allowed types: MP3, WAV, M4A, AAC, OGG, WebM.`
                    });
                }
                if (Number.isFinite(size) && size > MAX_BLOB_AUDIO_BYTES) {
                    return res.status(413).json({
                        error: "Audio file exceeds the 25 MB upload limit."
                    });
                }

                const blobPath = sanitizeAudioBlobPath(rawPath, contentType);
                const clientToken = await generateClientTokenFn({
                    token: blobToken,
                    pathname: blobPath,
                    allowedContentTypes: Array.from(ALLOWED_BLOB_AUDIO_MIMES),
                    maximumSizeInBytes: MAX_BLOB_AUDIO_BYTES,
                    addRandomSuffix: true,
                    cacheControlMaxAge: 31536000,
                    validUntil: Date.now() + 10 * 60 * 1000
                });

                const tokenParts = String(clientToken || "").split("_");
                const storeId = tokenParts[3] || "";
                const uploadUrl = `https://vercel.com/api/blob/?pathname=${encodeURIComponent(blobPath)}`;

                return res.status(200).json({
                    success: true,
                    clientToken,
                    pathname: blobPath,
                    storeId,
                    contentType,
                    apiVersion: "13",
                    uploadUrl
                });
            }

            // Direct binary proxy fallback for smaller audio files (<= 4 MB)
            const contentLengthHeader = Number(req?.headers?.["content-length"]);
            if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_SERVER_PROXY_AUDIO_BYTES) {
                return res.status(413).json({
                    error: "Audio payload exceeds the 4 MB serverless proxy limit. Request a client upload token instead."
                });
            }

            const declaredType =
                (headerContentType && headerContentType !== "application/octet-stream" ? headerContentType : "") ||
                normalizeAudioMimeType(getQueryParam(req, "contentType"));

            if (!declaredType || !ALLOWED_BLOB_AUDIO_MIMES.has(declaredType)) {
                return res.status(415).json({
                    error: `Unsupported audio content type: ${declaredType || "unknown"}.`
                });
            }

            const buffer = await readBinaryAudioWithLimit(req, MAX_SERVER_PROXY_AUDIO_BYTES);
            if (!buffer || buffer.length === 0) {
                return res.status(400).json({ error: "Uploaded audio file is empty." });
            }

            const rawPath = getQueryParam(req, "path");
            const blobPath = sanitizeAudioBlobPath(rawPath, declaredType);
            const blobResult = await putFn(blobPath, buffer, {
                access: "public",
                contentType: declaredType,
                addRandomSuffix: true,
                cacheControlMaxAge: 31536000,
                token: blobToken
            });

            const publicUrl = String(blobResult?.url || "").trim();
            if (!/^https:\/\//i.test(publicUrl)) {
                throw new Error("Vercel Blob upload did not return a public HTTPS URL.");
            }

            return res.status(200).json({
                success: true,
                url: publicUrl,
                pathname: blobResult?.pathname || blobPath,
                contentType: declaredType,
                size: buffer.length
            });
        } catch (err) {
            const status = Number(err?.status) || 500;
            if (status >= 500) {
                console.error("[UploadAudio] Server upload error:", err?.message || err);
                return res.status(status).json({
                    error: isAdminCaller
                        ? (err?.message || "Audio upload failed on server.")
                        : "Audio upload service error."
                });
            }
            return res.status(status).json({ error: err?.message || "Audio upload rejected." });
        }
    };
}
