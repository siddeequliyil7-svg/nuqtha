/**
 * NUQTHA — Authenticated Admin Image Upload Endpoint (/api/upload-image)
 *
 * Verifies the caller's Firebase ID token and approved admin email, enforces
 * image MIME/magic-byte & size limits (< 4 MB under Vercel's 4.5 MB limit),
 * and uploads public assets to Vercel Blob via @vercel/blob.
 */

import { put } from "@vercel/blob";
import {
    applyApiSecurityHeaders,
    isApprovedServerAdmin,
    parseJsonRequestBody,
    readCleanEnv,
    verifyFirebaseIdToken
} from "../js/server-firebase.js";
import { createUploadAudioHandler } from "../js/upload-audio-handler.js";

export const MAX_BLOB_IMAGE_BYTES = 4 * 1024 * 1024;
export const ALLOWED_BLOB_IMAGE_MIMES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif"
]);

const MIME_TO_EXTENSION = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif"
};

export function normalizeImageMimeType(rawContentType = "") {
    const base = String(rawContentType || "").split(";")[0].trim().toLowerCase();
    if (!base) return "";
    if (base === "image/jpg" || base === "image/pjpeg") return "image/jpeg";
    return base;
}

export function detectImageMimeFromBuffer(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4) return "";
    // JPEG: FF D8 FF
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return "image/jpeg";
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
    ) {
        return "image/png";
    }
    // GIF: GIF87a or GIF89a
    if (buffer.length >= 6) {
        const header6 = buffer.subarray(0, 6).toString("ascii");
        if (header6 === "GIF87a" || header6 === "GIF89a") {
            return "image/gif";
        }
    }
    // WebP: RIFF....WEBP
    if (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
        buffer.subarray(8, 12).toString("ascii") === "WEBP"
    ) {
        return "image/webp";
    }
    return "";
}

export function sanitizeBlobUploadPath(rawPath = "", contentType = "image/jpeg") {
    const ext = MIME_TO_EXTENSION[normalizeImageMimeType(contentType)] || ".jpg";
    const cleaned = String(rawPath || "")
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "")
        .replace(/\/{2,}/g, "/");

    if (!cleaned) {
        return `uploads/image-${Date.now()}${ext}`;
    }
    if (cleaned.includes("..") || /[\x00-\x1f\x7f?#]/.test(cleaned)) {
        const err = new Error("Invalid upload path.");
        err.status = 400;
        throw err;
    }

    const safeSegments = cleaned
        .split("/")
        .map((seg) => seg.trim().replace(/[^a-zA-Z0-9._-]/g, "-"))
        .filter((seg) => seg && seg !== "." && seg !== "..");

    if (safeSegments.length === 0) {
        return `uploads/image-${Date.now()}${ext}`;
    }

    let joined = safeSegments.join("/");
    if (!/\.(?:jpe?g|png|webp|gif)$/i.test(joined)) {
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

async function readBinaryBodyWithLimit(req, maxBytes = MAX_BLOB_IMAGE_BYTES) {
    if (Buffer.isBuffer(req?.body)) {
        if (req.body.length > maxBytes) {
            const err = new Error("Image payload exceeds the 4 MB serverless upload limit.");
            err.status = 413;
            throw err;
        }
        return req.body;
    }
    if (req?.body instanceof Uint8Array || req?.body instanceof ArrayBuffer) {
        const buf = Buffer.from(req.body);
        if (buf.length > maxBytes) {
            const err = new Error("Image payload exceeds the 4 MB serverless upload limit.");
            err.status = 413;
            throw err;
        }
        return buf;
    }
    if (typeof req?.body === "string") {
        const buf = Buffer.from(req.body, "utf8");
        if (buf.length > maxBytes) {
            const err = new Error("Image payload exceeds the 4 MB serverless upload limit.");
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
                const err = new Error("Image payload exceeds the 4 MB serverless upload limit.");
                err.status = 413;
                throw err;
            }
            chunks.push(buf);
        }
        return Buffer.concat(chunks);
    }
    return Buffer.alloc(0);
}

async function extractUploadPayload(req, maxBytes = MAX_BLOB_IMAGE_BYTES) {
    const contentLengthHeader = Number(req?.headers?.["content-length"]);
    if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxBytes) {
        const err = new Error("Image payload exceeds the 4 MB serverless upload limit.");
        err.status = 413;
        throw err;
    }

    const rawContentTypeHeader = String(req?.headers?.["content-type"] || "");
    const headerContentType = normalizeImageMimeType(rawContentTypeHeader);

    if (headerContentType === "application/json" || (req?.body && typeof req.body === "object" && !Buffer.isBuffer(req.body) && !(req.body instanceof Uint8Array))) {
        const body = await parseJsonRequestBody(req);
        const rawImage = String(body.dataUrl || body.image || body.base64 || "").trim();
        const rawPath = String(body.path || getQueryParam(req, "path") || "").trim();
        let declaredType = normalizeImageMimeType(body.contentType || getQueryParam(req, "contentType") || "");

        if (!rawImage) {
            const err = new Error("Missing image payload.");
            err.status = 400;
            throw err;
        }

        let base64Part = rawImage;
        const dataUrlMatch = rawImage.match(/^data:([^;]+);base64,(.+)$/is);
        if (rawImage.startsWith("data:")) {
            if (!dataUrlMatch) {
                const err = new Error("Malformed image data URI.");
                err.status = 400;
                throw err;
            }
            declaredType = normalizeImageMimeType(dataUrlMatch[1]) || declaredType;
            base64Part = dataUrlMatch[2];
        }

        const cleanBase64 = base64Part.replace(/\s+/g, "");
        if (cleanBase64.length > Math.ceil((maxBytes * 4) / 3) + 16) {
            const err = new Error("Image payload exceeds the 4 MB serverless upload limit.");
            err.status = 413;
            throw err;
        }

        const buffer = Buffer.from(cleanBase64, "base64");
        if (buffer.length > maxBytes) {
            const err = new Error("Image payload exceeds the 4 MB serverless upload limit.");
            err.status = 413;
            throw err;
        }
        return { buffer, declaredType, rawPath };
    }

    const buffer = await readBinaryBodyWithLimit(req, maxBytes);
    const rawPath = getQueryParam(req, "path");
    const declaredType =
        (headerContentType && headerContentType !== "application/octet-stream" ? headerContentType : "") ||
        normalizeImageMimeType(getQueryParam(req, "contentType"));

    return { buffer, declaredType, rawPath };
}

function isAudioUploadRequestMeta(req) {
    const kind = getQueryParam(req, "kind").trim().toLowerCase();
    if (kind === "audio") return true;

    const headerMime = normalizeImageMimeType(req?.headers?.["content-type"] || "");
    if (headerMime.startsWith("audio/")) return true;

    const queryMime = normalizeImageMimeType(getQueryParam(req, "contentType") || "");
    if (queryMime.startsWith("audio/")) return true;

    if (req?.body && typeof req.body === "object" && !Buffer.isBuffer(req.body) && !(req.body instanceof Uint8Array)) {
        const action = String(req.body.action || "").trim().toLowerCase();
        const mediaType = String(req.body.mediaType || "").trim().toLowerCase();
        const bodyMime = String(req.body.contentType || "").trim().toLowerCase();
        if (action === "token" || mediaType === "audio" || bodyMime.startsWith("audio/")) {
            return true;
        }
    }
    return false;
}

export function createUploadImageHandler({
    verifyTokenFn = verifyFirebaseIdToken,
    isApprovedAdminFn = isApprovedServerAdmin,
    readEnvFn = readCleanEnv,
    generateClientTokenFn,
    putFn = put
} = {}) {
    const audioHandler = createUploadAudioHandler({
        verifyTokenFn,
        isApprovedAdminFn,
        readEnvFn,
        ...(generateClientTokenFn ? { generateClientTokenFn } : {}),
        putFn
    });

    return async function handler(req, res) {
        if (isAudioUploadRequestMeta(req)) {
            return audioHandler(req, res);
        }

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

        // If raw JSON stream arrived without ?kind=audio, peek parsed JSON safely so
        // body-driven audio token requests still route without consuming the stream twice.
        const rawContentTypeHeader = String(req?.headers?.["content-type"] || "");
        const headerContentType = normalizeImageMimeType(rawContentTypeHeader);
        if (
            headerContentType === "application/json" &&
            (req?.body === undefined || req?.body === null)
        ) {
            try {
                const parsedBody = await parseJsonRequestBody(req);
                const wrappedReq = { ...req, body: parsedBody };
                if (isAudioUploadRequestMeta(wrappedReq)) {
                    return audioHandler(wrappedReq, res);
                }
                req = wrappedReq;
            } catch (parseErr) {
                return res.status(Number(parseErr?.status) || 400).json({
                    error: parseErr?.message || "Invalid JSON request body."
                });
            }
        }

        let isAdminCaller = false;
        try {
            const authUser = await verifyTokenFn(req);
            if (!isApprovedAdminFn(authUser)) {
                return res.status(403).json({
                    error: "Forbidden: Approved verified admin account is required for image uploads."
                });
            }
            isAdminCaller = true;

            const blobToken = readEnvFn(["BLOB_READ_WRITE_TOKEN"]);
            if (!blobToken) {
                return res.status(503).json({
                    error: "Vercel Blob storage is not configured on the server (missing BLOB_READ_WRITE_TOKEN)."
                });
            }

            const { buffer, declaredType, rawPath } = await extractUploadPayload(req, MAX_BLOB_IMAGE_BYTES);
            if (!buffer || buffer.length === 0) {
                return res.status(400).json({ error: "Uploaded image file is empty." });
            }

            if (declaredType && !ALLOWED_BLOB_IMAGE_MIMES.has(declaredType)) {
                return res.status(415).json({
                    error: `Unsupported image content type: ${declaredType}. Allowed types: JPEG, PNG, WebP, GIF.`
                });
            }

            const detectedMime = detectImageMimeFromBuffer(buffer);
            if (!detectedMime || !ALLOWED_BLOB_IMAGE_MIMES.has(detectedMime)) {
                return res.status(415).json({
                    error: "Uploaded binary is not a valid JPEG, PNG, WebP, or GIF image."
                });
            }

            const finalContentType = detectedMime;
            const blobPath = sanitizeBlobUploadPath(rawPath, finalContentType);
            const blobResult = await putFn(blobPath, buffer, {
                access: "public",
                contentType: finalContentType,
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
                contentType: finalContentType,
                size: buffer.length
            });
        } catch (err) {
            const status = Number(err?.status) || 500;
            if (status >= 500) {
                console.error("[UploadImage] Server upload error:", err?.message || err);
                return res.status(status).json({
                    error: isAdminCaller
                        ? (err?.message || "Image upload failed on server.")
                        : "Image upload service error."
                });
            }
            return res.status(status).json({ error: err?.message || "Image upload rejected." });
        }
    };
}

export default createUploadImageHandler();
