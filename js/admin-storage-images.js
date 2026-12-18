import { extractImageCandidateStrings, sanitizeImageUrl } from "../schema-validator.js";
import { isPlaceholderImageUrl } from "./admin-image-fallback.js";

export const FULL_IMAGE_MAX_DIM = 1600;
export const FULL_IMAGE_QUALITY = 0.82;
export const THUMB_IMAGE_MAX_DIM = 480;
export const THUMB_IMAGE_QUALITY = 0.7;
export const AUTHOR_IMAGE_MAX_DIM = 480;
export const AUTHOR_IMAGE_QUALITY = 0.8;
export const VERCEL_BLOB_MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const VERCEL_BLOB_SAFE_JPEG_BYTES = 3500 * 1024;
export const VERCEL_BLOB_ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
export const VERCEL_BLOB_UPLOAD_ENDPOINT = "/api/upload-image";
export const VERCEL_BLOB_MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const VERCEL_BLOB_ALLOWED_AUDIO_TYPES = [
    "audio/mpeg",
    "audio/wav",
    "audio/mp4",
    "audio/aac",
    "audio/ogg",
    "audio/webm"
];
export const VERCEL_BLOB_AUDIO_UPLOAD_ENDPOINT = "/api/upload-image?kind=audio";
export const STORAGE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export const LEGACY_IMAGE_CLEAR_FIELDS = {
    imageBase64: "",
    coverBase64: "",
    base64: "",
    coverPhoto: "",
    featuredImage: ""
};

export const ALL_ADMIN_IMAGE_KEYS = [
    "imageUrl", "coverUrl", "coverImage", "cover", "coverPhoto",
    "featuredImage", "image", "photo", "banner", "media",
    "thumbnailUrl", "thumbnail", "thumbUrl", "thumb", "ogImage",
    "imageBase64", "coverBase64", "base64"
];

export function normalizeUploadedMimeType(mime = "") {
    const base = String(mime || "").split(";")[0].trim().toLowerCase();
    if (!base) return "";
    if (base === "image/jpg" || base === "image/pjpeg") return "image/jpeg";
    if (base === "audio/mp3") return "audio/mpeg";
    if (base === "audio/x-wav" || base === "audio/wave") return "audio/wav";
    if (base === "audio/x-m4a" || base === "audio/m4a") return "audio/mp4";
    return base;
}

export function isRemoteHttpsImageUrl(value) {
    const clean = sanitizeImageUrl(value);
    return Boolean(clean && /^https?:\/\//i.test(clean) && !isPlaceholderImageUrl(clean));
}

export function isInlineDataImageUrl(value) {
    return typeof value === "string" && /^data:image\/[a-z0-9.+-]+;base64,/i.test(value.trim());
}

export function dataUrlToBlob(dataUrl) {
    if (typeof dataUrl !== "string") {
        throw new Error("Invalid data URI input.");
    }
    const trimmed = dataUrl.trim();
    const commaIdx = trimmed.indexOf(",");
    if (commaIdx < 0 || !/^data:/i.test(trimmed)) {
        throw new Error("Malformed base64 data URI.");
    }
    const header = trimmed.slice(5, commaIdx);
    const mimeType = normalizeUploadedMimeType(header.split(";")[0] || "image/jpeg") || "image/jpeg";
    const base64Data = trimmed.slice(commaIdx + 1).replace(/\s+/g, "");
    const binary = atob(base64Data);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
}

function loadImageElement(source) {
    return new Promise((resolve, reject) => {
        if (typeof Image === "undefined") {
            reject(new Error("Browser Image decoder is unavailable."));
            return;
        }
        const img = new Image();
        let objectUrl = "";
        const cleanup = () => {
            if (objectUrl) {
                try { URL.revokeObjectURL(objectUrl); } catch (_) {}
                objectUrl = "";
            }
        };
        img.onload = () => {
            cleanup();
            if (!img.naturalWidth || !img.naturalHeight) {
                reject(new Error("Decoded image has empty dimensions."));
                return;
            }
            resolve(img);
        };
        img.onerror = () => {
            cleanup();
            reject(new Error("The selected image could not be decoded."));
        };

        if (typeof Blob !== "undefined" && source instanceof Blob) {
            objectUrl = URL.createObjectURL(source);
            img.src = objectUrl;
        } else if (typeof source === "string" && source.trim()) {
            img.src = source.trim();
        } else {
            reject(new Error("Unsupported image source."));
        }
    });
}

function canvasToJpegBlob(canvas, quality) {
    return new Promise((resolve, reject) => {
        if (typeof canvas.toBlob === "function") {
            canvas.toBlob(blob => {
                if (blob && blob.size > 0) {
                    resolve(blob);
                    return;
                }
                try {
                    resolve(dataUrlToBlob(canvas.toDataURL("image/jpeg", quality)));
                } catch (err) {
                    reject(err);
                }
            }, "image/jpeg", quality);
            return;
        }
        try {
            resolve(dataUrlToBlob(canvas.toDataURL("image/jpeg", quality)));
        } catch (err) {
            reject(err);
        }
    });
}

export async function resizeImageToJpegBlob(
    source,
    maxDimension = FULL_IMAGE_MAX_DIM,
    quality = FULL_IMAGE_QUALITY,
    maxBytes = VERCEL_BLOB_SAFE_JPEG_BYTES
) {
    const img = await loadImageElement(source);
    const width = img.naturalWidth || maxDimension;
    const height = img.naturalHeight || maxDimension;
    const scale = Math.min(1, maxDimension / Math.max(width, height, 1));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
        throw new Error("Canvas 2D context is unavailable for image resizing.");
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    let blob = await canvasToJpegBlob(canvas, quality);
    if (Number.isFinite(maxBytes) && maxBytes > 0 && blob.size > maxBytes) {
        const qualitySteps = [0.72, 0.62, 0.52, 0.42];
        for (const nextQuality of qualitySteps) {
            if (nextQuality >= quality) continue;
            const candidate = await canvasToJpegBlob(canvas, nextQuality);
            blob = candidate;
            if (blob.size <= maxBytes) break;
        }
    }
    return blob;
}

export async function prepareFullAndThumbJpegBlobs(coverSource, thumbSource = null, options = {}) {
    const fullMaxDim = Number(options.fullMaxDim) || FULL_IMAGE_MAX_DIM;
    const fullQuality = Number(options.fullQuality) || FULL_IMAGE_QUALITY;
    const thumbMaxDim = Number(options.thumbMaxDim) || THUMB_IMAGE_MAX_DIM;
    const thumbQuality = Number(options.thumbQuality) || THUMB_IMAGE_QUALITY;

    const fullBlob = await resizeImageToJpegBlob(coverSource, fullMaxDim, fullQuality);
    const resolvedThumbSource = thumbSource || coverSource;
    const thumbBlob = await resizeImageToJpegBlob(resolvedThumbSource, thumbMaxDim, thumbQuality);

    return {
        fullBlob,
        thumbBlob,
        fullBytes: fullBlob.size,
        thumbBytes: thumbBlob.size
    };
}

function createBlobUploadError(message, code, status = null, serverResponse = null) {
    const err = new Error(message);
    err.code = code;
    if (status !== null && status !== undefined) {
        err.status = status;
        err.status_ = status;
    }
    if (serverResponse !== null && serverResponse !== undefined) {
        err.serverResponse = serverResponse;
    }
    return err;
}

function mapHttpStatusToUploadCode(status) {
    if (status === 401) return "admin/not-authenticated";
    if (status === 403) return "admin/permission-denied";
    if (status === 413) return "blob/payload-too-large";
    if (status === 415) return "blob/unsupported-type";
    if (status === 404) return "blob/endpoint-not-found";
    if (status === 503) return "blob/not-configured";
    return "blob/upload-failed";
}

export async function uploadImageViaServerApi({
    file,
    path,
    idToken,
    endpoint = VERCEL_BLOB_UPLOAD_ENDPOINT,
    timeoutMs = 22000,
    maxBytes = VERCEL_BLOB_MAX_IMAGE_BYTES,
    allowedTypes = VERCEL_BLOB_ALLOWED_IMAGE_TYPES,
    contentType = "",
    onProgress,
    fetchFn = fetch
} = {}) {
    const cleanToken = String(idToken || "").trim();
    if (!cleanToken) {
        throw createBlobUploadError(
            "Please sign in as an approved admin before uploading images.",
            "admin/not-authenticated",
            401
        );
    }

    const cleanPath = String(path || "").trim().replace(/^\/+|\/+$/g, "");
    if (!cleanPath || cleanPath.includes("..")) {
        throw createBlobUploadError("A valid upload path is required.", "blob/invalid-path", 400);
    }

    if (!file || typeof file.size !== "number" || file.size <= 0) {
        throw createBlobUploadError("Choose a valid non-empty image file before uploading.", "blob/invalid-file", 400);
    }

    const effectiveMaxBytes = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
        ? Math.min(Number(maxBytes), VERCEL_BLOB_MAX_IMAGE_BYTES)
        : VERCEL_BLOB_MAX_IMAGE_BYTES;
    if (file.size > effectiveMaxBytes) {
        throw createBlobUploadError(
            "Image exceeds the 4 MB serverless upload limit. Please use a smaller image.",
            "blob/payload-too-large",
            413
        );
    }

    const mime = normalizeUploadedMimeType(contentType || file.type || "image/jpeg") || "image/jpeg";
    const allowedSet = new Set(
        (Array.isArray(allowedTypes) && allowedTypes.length > 0 ? allowedTypes : VERCEL_BLOB_ALLOWED_IMAGE_TYPES)
            .map(normalizeUploadedMimeType)
            .filter(Boolean)
    );
    if (!allowedSet.has(mime)) {
        throw createBlobUploadError(
            `Unsupported image type: ${mime || "unknown"}. Allowed types: JPEG, PNG, WebP, GIF.`,
            "blob/unsupported-type",
            415
        );
    }

    const requestUrl = `${endpoint}?path=${encodeURIComponent(cleanPath)}&contentType=${encodeURIComponent(mime)}`;
    if (typeof onProgress === "function") {
        onProgress({ percent: 20, message: "Uploading image..." });
    }

    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const requestedTimeout = Number(timeoutMs);
    const effectiveTimeout = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? requestedTimeout : 22000;
    const timer = controller ? setTimeout(() => controller.abort(), effectiveTimeout) : null;

    try {
        const response = await fetchFn(requestUrl, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${cleanToken}`,
                "Content-Type": mime
            },
            body: file,
            signal: controller ? controller.signal : undefined
        });

        const rawText = await response.text();
        let parsed = null;
        if (rawText) {
            try {
                parsed = JSON.parse(rawText);
            } catch (_) {
                parsed = null;
            }
        }

        if (!response.ok) {
            const errMessage = parsed?.error || parsed?.message || `Image upload failed (HTTP ${response.status}).`;
            throw createBlobUploadError(
                errMessage,
                mapHttpStatusToUploadCode(response.status),
                response.status,
                rawText || null
            );
        }

        const publicUrl = String(parsed?.url || "").trim();
        if (!/^https:\/\//i.test(publicUrl)) {
            throw createBlobUploadError(
                "Upload endpoint did not return a valid public HTTPS image URL.",
                "blob/invalid-response",
                502,
                rawText || null
            );
        }

        if (typeof onProgress === "function") {
            onProgress({ percent: 100, message: "Upload complete." });
        }
        return publicUrl;
    } catch (error) {
        if (error?.name === "AbortError") {
            throw createBlobUploadError(
                `Image upload timed out after ${Math.round(effectiveTimeout / 1000)} seconds.`,
                "blob/upload-timeout",
                408
            );
        }
        throw error;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function putBlobWithXhr({ uploadUrl, file, headers, timeoutMs, onProgress }) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", uploadUrl, true);
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
            xhr.timeout = timeoutMs;
        }
        Object.entries(headers || {}).forEach(([key, val]) => {
            if (val !== undefined && val !== null && val !== "") {
                xhr.setRequestHeader(key, String(val));
            }
        });

        xhr.upload.onprogress = (event) => {
            if (event.lengthComputable && event.total > 0 && typeof onProgress === "function") {
                const percent = Math.min(99, Math.max(5, Math.round((event.loaded / event.total) * 100)));
                onProgress({ percent, message: `Uploading audio (${percent}%)...` });
            }
        };

        xhr.onload = () => {
            const rawText = xhr.responseText || "";
            let parsed = null;
            try {
                parsed = rawText ? JSON.parse(rawText) : null;
            } catch (_) {
                parsed = null;
            }
            if (xhr.status >= 200 && xhr.status < 300) {
                resolve({ ok: true, status: xhr.status, parsed, rawText });
                return;
            }
            reject(createBlobUploadError(
                parsed?.error?.message || parsed?.error || parsed?.message || `Audio upload failed (HTTP ${xhr.status}).`,
                mapHttpStatusToUploadCode(xhr.status),
                xhr.status,
                rawText || null
            ));
        };

        xhr.onerror = () => {
            reject(createBlobUploadError("Network error while uploading audio to Vercel Blob.", "blob/network-error", 0));
        };

        xhr.ontimeout = () => {
            reject(createBlobUploadError(
                `Audio upload timed out after ${Math.round(timeoutMs / 1000)} seconds.`,
                "blob/upload-timeout",
                408
            ));
        };

        xhr.send(file);
    });
}

export async function uploadAudioViaVercelBlob({
    file,
    path,
    idToken,
    endpoint = VERCEL_BLOB_AUDIO_UPLOAD_ENDPOINT,
    timeoutMs = 90000,
    maxBytes = VERCEL_BLOB_MAX_AUDIO_BYTES,
    allowedTypes = VERCEL_BLOB_ALLOWED_AUDIO_TYPES,
    contentType = "",
    onProgress,
    fetchFn = fetch
} = {}) {
    const cleanToken = String(idToken || "").trim();
    if (!cleanToken) {
        throw createBlobUploadError(
            "Please sign in as an approved admin before uploading audio.",
            "admin/not-authenticated",
            401
        );
    }

    const cleanPath = String(path || "").trim().replace(/^\/+|\/+$/g, "");
    if (!cleanPath || cleanPath.includes("..")) {
        throw createBlobUploadError("A valid upload path is required.", "blob/invalid-path", 400);
    }

    if (!file || typeof file.size !== "number" || file.size <= 0) {
        throw createBlobUploadError("Choose a valid non-empty audio file before uploading.", "blob/invalid-file", 400);
    }

    const effectiveMaxBytes = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0
        ? Math.min(Number(maxBytes), VERCEL_BLOB_MAX_AUDIO_BYTES)
        : VERCEL_BLOB_MAX_AUDIO_BYTES;
    if (file.size > effectiveMaxBytes) {
        throw createBlobUploadError(
            "Audio file exceeds the 25 MB upload limit.",
            "blob/audio-payload-too-large",
            413
        );
    }

    const mime = normalizeUploadedMimeType(contentType || file.type || "audio/mpeg") || "audio/mpeg";
    const allowedSet = new Set(
        (Array.isArray(allowedTypes) && allowedTypes.length > 0 ? allowedTypes : VERCEL_BLOB_ALLOWED_AUDIO_TYPES)
            .map(normalizeUploadedMimeType)
            .filter(Boolean)
    );
    if (!allowedSet.has(mime)) {
        throw createBlobUploadError(
            `Unsupported audio type: ${mime || "unknown"}. Allowed types: MP3, WAV, M4A, AAC, OGG, WebM.`,
            "blob/unsupported-type",
            415
        );
    }

    if (typeof onProgress === "function") {
        onProgress({ percent: 5, message: "Preparing audio upload..." });
    }

    const tokenRes = await fetchFn(endpoint, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${cleanToken}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            action: "token",
            path: cleanPath,
            contentType: mime,
            size: file.size
        })
    });

    const tokenRawText = await tokenRes.text();
    let tokenPayload = null;
    try {
        tokenPayload = tokenRawText ? JSON.parse(tokenRawText) : null;
    } catch (_) {
        tokenPayload = null;
    }
    if (!tokenRes.ok) {
        const msg = tokenPayload?.error || tokenPayload?.message || `Audio upload token failed (HTTP ${tokenRes.status}).`;
        throw createBlobUploadError(msg, mapHttpStatusToUploadCode(tokenRes.status), tokenRes.status, tokenRawText || null);
    }

    const clientToken = String(tokenPayload?.clientToken || "").trim();
    const uploadUrl = String(tokenPayload?.uploadUrl || "").trim();
    const storeId = String(tokenPayload?.storeId || clientToken.split("_")[3] || "").trim();
    const apiVersion = String(tokenPayload?.apiVersion || "13").trim();
    if (!clientToken || !uploadUrl || !storeId) {
        throw createBlobUploadError("Audio upload token response was incomplete.", "blob/invalid-response", 502, tokenRawText || null);
    }

    const requestedTimeout = Number(timeoutMs);
    const effectiveTimeout = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? requestedTimeout : 90000;
    const putHeaders = {
        Authorization: `Bearer ${clientToken}`,
        "x-api-version": apiVersion,
        "x-vercel-blob-store-id": storeId,
        "x-vercel-blob-access": "public",
        "x-content-type": mime,
        "x-api-blob-request-id": `${storeId}:${Date.now()}:${Math.random().toString(16).slice(2)}`,
        "x-api-blob-request-attempt": "0"
    };

    try {
        let parsedResult = null;
        if (typeof XMLHttpRequest !== "undefined" && fetchFn === fetch) {
            const xhrResult = await putBlobWithXhr({
                uploadUrl,
                file,
                headers: putHeaders,
                timeoutMs: effectiveTimeout,
                onProgress
            });
            parsedResult = xhrResult.parsed;
        } else {
            const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
            const timer = controller ? setTimeout(() => controller.abort(), effectiveTimeout) : null;
            try {
                const putRes = await fetchFn(uploadUrl, {
                    method: "PUT",
                    headers: putHeaders,
                    body: file,
                    signal: controller ? controller.signal : undefined
                });
                const putRaw = await putRes.text();
                try {
                    parsedResult = putRaw ? JSON.parse(putRaw) : null;
                } catch (_) {
                    parsedResult = null;
                }
                if (!putRes.ok) {
                    throw createBlobUploadError(
                        parsedResult?.error?.message || parsedResult?.error || `Audio upload failed (HTTP ${putRes.status}).`,
                        mapHttpStatusToUploadCode(putRes.status),
                        putRes.status,
                        putRaw || null
                    );
                }
            } finally {
                if (timer) clearTimeout(timer);
            }
        }

        const publicUrl = String(parsedResult?.url || "").trim();
        if (!/^https:\/\//i.test(publicUrl)) {
            throw createBlobUploadError("Vercel Blob did not return a valid public HTTPS audio URL.", "blob/invalid-response", 502);
        }
        if (typeof onProgress === "function") {
            onProgress({ percent: 100, message: "Upload complete." });
        }
        return publicUrl;
    } catch (directError) {
        if (file.size <= 4 * 1024 * 1024 && directError?.code === "blob/network-error") {
            const separator = endpoint.includes("?") ? "&" : "?";
            const proxyUrl = `${endpoint}${separator}path=${encodeURIComponent(cleanPath)}&contentType=${encodeURIComponent(mime)}`;
            const proxyRes = await fetchFn(proxyUrl, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${cleanToken}`,
                    "Content-Type": mime
                },
                body: file
            });
            const proxyRaw = await proxyRes.text();
            let proxyParsed = null;
            try {
                proxyParsed = proxyRaw ? JSON.parse(proxyRaw) : null;
            } catch (_) {
                proxyParsed = null;
            }
            if (proxyRes.ok && /^https:\/\//i.test(String(proxyParsed?.url || ""))) {
                if (typeof onProgress === "function") {
                    onProgress({ percent: 100, message: "Upload complete." });
                }
                return String(proxyParsed.url).trim();
            }
        }
        throw directError;
    }
}

export function buildStorageImageFields(fullUrl, thumbUrl = fullUrl) {
    const cleanFull = sanitizeImageUrl(fullUrl);
    const safeFull = isPlaceholderImageUrl(cleanFull) || /^data:/i.test(cleanFull) ? "" : cleanFull;
    const rawThumb = sanitizeImageUrl(thumbUrl);
    const safeThumb = isPlaceholderImageUrl(rawThumb) || /^data:/i.test(rawThumb) ? safeFull : (rawThumb || safeFull);

    return {
        imageUrl: safeFull,
        coverUrl: safeFull,
        coverImage: safeFull,
        cover: safeFull,
        image: safeFull,
        thumbUrl: safeThumb,
        thumbnailUrl: safeThumb,
        thumbnail: safeThumb,
        thumb: safeThumb,
        ogImage: safeThumb,
        ...LEGACY_IMAGE_CLEAR_FIELDS
    };
}

function isBinaryOrDataSource(value) {
    return (typeof Blob !== "undefined" && value instanceof Blob) || isInlineDataImageUrl(value);
}

export async function uploadCoverAndThumbToStorage({
    folderPrefix,
    coverSource = null,
    thumbSource = null,
    existingFullUrl = "",
    existingThumbUrl = "",
    uploadFileFn,
    timeoutMs = 22000
} = {}) {
    if (typeof uploadFileFn !== "function") {
        throw new Error("uploadFileFn is required for image uploads.");
    }
    const prefix = String(folderPrefix || "").replace(/^\/+|\/+$/g, "");
    if (!prefix) {
        throw new Error("A valid upload folder prefix is required.");
    }

    const uploadOptions = {
        maxBytes: VERCEL_BLOB_MAX_IMAGE_BYTES,
        timeoutMs,
        contentType: "image/jpeg",
        cacheControl: STORAGE_CACHE_CONTROL,
        allowedTypes: VERCEL_BLOB_ALLOWED_IMAGE_TYPES
    };

    const existingSafeFull = isRemoteHttpsImageUrl(existingFullUrl) ? sanitizeImageUrl(existingFullUrl) : "";
    const existingSafeThumb = isRemoteHttpsImageUrl(existingThumbUrl) ? sanitizeImageUrl(existingThumbUrl) : "";

    let resolvedFullUrl = "";
    let resolvedThumbUrl = "";

    const coverIsUploadable = isBinaryOrDataSource(coverSource);
    const thumbIsUploadable = isBinaryOrDataSource(thumbSource);

    if (coverIsUploadable) {
        const thumbResizeInput = thumbIsUploadable ? thumbSource : coverSource;
        const { fullBlob, thumbBlob } = await prepareFullAndThumbJpegBlobs(coverSource, thumbResizeInput);

        resolvedFullUrl = await uploadFileFn(fullBlob, `${prefix}/full`, uploadOptions);
        if (!/^https?:\/\//i.test(String(resolvedFullUrl || ""))) {
            throw new Error("Image upload service did not return an HTTPS URL for the full cover image.");
        }

        resolvedThumbUrl = await uploadFileFn(thumbBlob, `${prefix}/thumb`, uploadOptions);
        if (!/^https?:\/\//i.test(String(resolvedThumbUrl || ""))) {
            throw new Error("Image upload service did not return an HTTPS URL for the thumbnail image.");
        }
        return { fullUrl: resolvedFullUrl, thumbUrl: resolvedThumbUrl };
    }

    const cleanCoverUrl = isPlaceholderImageUrl(coverSource) ? "" : sanitizeImageUrl(coverSource);
    resolvedFullUrl = isRemoteHttpsImageUrl(cleanCoverUrl) ? cleanCoverUrl : existingSafeFull;

    if (thumbIsUploadable) {
        const thumbBlob = await resizeImageToJpegBlob(thumbSource, THUMB_IMAGE_MAX_DIM, THUMB_IMAGE_QUALITY);
        resolvedThumbUrl = await uploadFileFn(thumbBlob, `${prefix}/thumb`, uploadOptions);
        if (!/^https?:\/\//i.test(String(resolvedThumbUrl || ""))) {
            throw new Error("Image upload service did not return an HTTPS URL for the thumbnail image.");
        }
    } else {
        const cleanThumbUrl = isPlaceholderImageUrl(thumbSource) ? "" : sanitizeImageUrl(thumbSource);
        resolvedThumbUrl = isRemoteHttpsImageUrl(cleanThumbUrl)
            ? cleanThumbUrl
            : (existingSafeThumb || resolvedFullUrl);
    }

    return {
        fullUrl: resolvedFullUrl,
        thumbUrl: resolvedThumbUrl
    };
}

export function inspectDocumentMigrationNeeds(rawDoc = {}) {
    const candidates = [];
    let hasAnyDataUri = false;

    for (const key of ALL_ADMIN_IMAGE_KEYS) {
        const extracted = extractImageCandidateStrings(rawDoc[key]);
        for (const entry of extracted) {
            const cleaned = sanitizeImageUrl(entry);
            if (!cleaned || isPlaceholderImageUrl(cleaned)) continue;
            if (isInlineDataImageUrl(cleaned)) {
                hasAnyDataUri = true;
                candidates.push({ key, value: cleaned, isData: true });
            } else if (/^https?:\/\//i.test(cleaned)) {
                candidates.push({ key, value: cleaned, isData: false });
            }
        }
    }

    const coverDataCandidate = candidates.find(item => item.isData)?.value || "";
    const thumbKeys = new Set(["thumbUrl", "thumbnailUrl", "thumbnail", "thumb", "ogImage"]);
    const thumbDataCandidate = candidates.find(item => item.isData && thumbKeys.has(item.key))?.value || "";

    const existingHttpsFull = isRemoteHttpsImageUrl(rawDoc.imageUrl)
        ? sanitizeImageUrl(rawDoc.imageUrl)
        : (candidates.find(item => !item.isData && !thumbKeys.has(item.key))?.value || "");
    const existingHttpsThumb = isRemoteHttpsImageUrl(rawDoc.thumbUrl)
        ? sanitizeImageUrl(rawDoc.thumbUrl)
        : (isRemoteHttpsImageUrl(rawDoc.thumbnailUrl)
            ? sanitizeImageUrl(rawDoc.thumbnailUrl)
            : (candidates.find(item => !item.isData && thumbKeys.has(item.key))?.value || ""));

    return {
        hasAnyImage: candidates.length > 0,
        hasAnyDataUri,
        needsMigration: hasAnyDataUri,
        coverDataCandidate,
        thumbDataCandidate: thumbDataCandidate && thumbDataCandidate !== coverDataCandidate ? thumbDataCandidate : "",
        existingHttpsFull,
        existingHttpsThumb
    };
}

export async function uploadInlineContentImagesToStorage({
    content = "",
    folderPrefix = "",
    uploadFileFn,
    timeoutMs = 22000
} = {}) {
    const sourceText = typeof content === "string" ? content : "";
    if (!sourceText) {
        return { content: sourceText, uploadedUrls: [], firstImageUrl: "" };
    }
    if (/\b(?:blob:|file:)/i.test(sourceText)) {
        throw new Error("Temporary blob/local file image URLs in content cannot be saved. Re-upload the image.");
    }
    const inlinePattern = /(data:image\/(?:jpeg|jpg|png|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+)/gi;
    const matches = sourceText.match(inlinePattern);
    if (!matches || matches.length === 0) {
        return { content: sourceText, uploadedUrls: [], firstImageUrl: "" };
    }
    if (typeof uploadFileFn !== "function") {
        throw new Error("uploadFileFn is required to upload inline article images.");
    }
    const prefix = String(folderPrefix || "").replace(/^\/+|\/+$/g, "");
    if (!prefix) {
        throw new Error("A valid upload folder prefix is required for inline image uploads.");
    }

    const uploadOptions = {
        maxBytes: VERCEL_BLOB_MAX_IMAGE_BYTES,
        timeoutMs,
        cacheControl: STORAGE_CACHE_CONTROL,
        allowedTypes: VERCEL_BLOB_ALLOWED_IMAGE_TYPES
    };

    const uniqueDataUris = Array.from(new Set(matches));
    const replacementMap = new Map();
    const uploadedUrls = [];

    for (let index = 0; index < uniqueDataUris.length; index += 1) {
        const dataUri = uniqueDataUris[index];
        let blob = dataUrlToBlob(dataUri);
        let contentType = normalizeUploadedMimeType(blob.type || "image/jpeg") || "image/jpeg";
        if ((!VERCEL_BLOB_ALLOWED_IMAGE_TYPES.includes(contentType) || blob.size > VERCEL_BLOB_SAFE_JPEG_BYTES) && typeof Image !== "undefined") {
            blob = await resizeImageToJpegBlob(blob, FULL_IMAGE_MAX_DIM, FULL_IMAGE_QUALITY, VERCEL_BLOB_SAFE_JPEG_BYTES);
            contentType = "image/jpeg";
        }
        const uploadUrl = await uploadFileFn(blob, `${prefix}/inline-${index + 1}`, {
            ...uploadOptions,
            contentType
        });
        if (!/^https?:\/\//i.test(String(uploadUrl || ""))) {
            throw new Error("Image upload service did not return an HTTPS URL for inline content image.");
        }
        replacementMap.set(dataUri, uploadUrl);
        uploadedUrls.push(uploadUrl);
    }

    const updatedContent = sourceText.replace(inlinePattern, matched => replacementMap.get(matched) || matched);
    return {
        content: updatedContent,
        uploadedUrls,
        firstImageUrl: uploadedUrls[0] || ""
    };
}
