import { extractImageCandidateStrings, sanitizeImageUrl } from "../schema-validator.js";
import { isPlaceholderImageUrl } from "./admin-image-fallback.js";

export const FULL_IMAGE_MAX_DIM = 1600;
export const FULL_IMAGE_QUALITY = 0.82;
export const THUMB_IMAGE_MAX_DIM = 480;
export const THUMB_IMAGE_QUALITY = 0.7;
export const AUTHOR_IMAGE_MAX_DIM = 480;
export const AUTHOR_IMAGE_QUALITY = 0.8;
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
    const mimeType = header.split(";")[0] || "image/jpeg";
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

export async function resizeImageToJpegBlob(source, maxDimension = FULL_IMAGE_MAX_DIM, quality = FULL_IMAGE_QUALITY) {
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

    return canvasToJpegBlob(canvas, quality);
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
        throw new Error("uploadFileFn is required for Firebase Storage uploads.");
    }
    const prefix = String(folderPrefix || "").replace(/^\/+|\/+$/g, "");
    if (!prefix) {
        throw new Error("A valid Storage folder prefix is required.");
    }

    const uploadOptions = {
        maxBytes: 12 * 1024 * 1024,
        timeoutMs,
        contentType: "image/jpeg",
        cacheControl: STORAGE_CACHE_CONTROL,
        allowedTypes: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]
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
            throw new Error("Firebase Storage did not return an HTTPS URL for the full cover image.");
        }

        resolvedThumbUrl = await uploadFileFn(thumbBlob, `${prefix}/thumb`, uploadOptions);
        if (!/^https?:\/\//i.test(String(resolvedThumbUrl || ""))) {
            throw new Error("Firebase Storage did not return an HTTPS URL for the thumbnail image.");
        }
        return { fullUrl: resolvedFullUrl, thumbUrl: resolvedThumbUrl };
    }

    const cleanCoverUrl = isPlaceholderImageUrl(coverSource) ? "" : sanitizeImageUrl(coverSource);
    resolvedFullUrl = isRemoteHttpsImageUrl(cleanCoverUrl) ? cleanCoverUrl : existingSafeFull;

    if (thumbIsUploadable) {
        const thumbBlob = await resizeImageToJpegBlob(thumbSource, THUMB_IMAGE_MAX_DIM, THUMB_IMAGE_QUALITY);
        resolvedThumbUrl = await uploadFileFn(thumbBlob, `${prefix}/thumb`, uploadOptions);
        if (!/^https?:\/\//i.test(String(resolvedThumbUrl || ""))) {
            throw new Error("Firebase Storage did not return an HTTPS URL for the thumbnail image.");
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
        throw new Error("A valid Storage folder prefix is required for inline image uploads.");
    }

    const uploadOptions = {
        maxBytes: 12 * 1024 * 1024,
        timeoutMs,
        cacheControl: STORAGE_CACHE_CONTROL,
        allowedTypes: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]
    };

    const uniqueDataUris = Array.from(new Set(matches));
    const replacementMap = new Map();
    const uploadedUrls = [];

    for (let index = 0; index < uniqueDataUris.length; index += 1) {
        const dataUri = uniqueDataUris[index];
        const blob = dataUrlToBlob(dataUri);
        const uploadUrl = await uploadFileFn(blob, `${prefix}/inline-${index + 1}`, {
            ...uploadOptions,
            contentType: blob.type || "image/jpeg"
        });
        if (!/^https?:\/\//i.test(String(uploadUrl || ""))) {
            throw new Error("Firebase Storage did not return an HTTPS URL for inline content image.");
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
