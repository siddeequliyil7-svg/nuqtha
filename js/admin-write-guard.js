import {
    addDoc as firestoreAddDoc,
    setDoc as firestoreSetDoc,
    updateDoc as firestoreUpdateDoc,
    deleteDoc as firestoreDeleteDoc,
    uploadFile as firebaseUploadFile
} from "../firebase-config.js";
import { assertApprovedAdmin, runAction } from "./admin-actions.js";
import {
    VERCEL_BLOB_ALLOWED_IMAGE_TYPES,
    VERCEL_BLOB_MAX_IMAGE_BYTES,
    dataUrlToBlob,
    normalizeUploadedMimeType,
    uploadAudioViaVercelBlob,
    uploadImageViaServerApi
} from "./admin-storage-images.js";

async function requireFirebaseAdminAuth() {
    const user = await assertApprovedAdmin();
    const idToken = await user.getIdToken();
    return { user, idToken };
}

function isAudioUploadRequest(file, options = {}) {
    const mime = normalizeUploadedMimeType(options.contentType || file?.type || "");
    if (mime && mime.startsWith("audio/")) {
        return true;
    }
    if (
        Array.isArray(options.allowedTypes) &&
        options.allowedTypes.length > 0 &&
        options.allowedTypes.every(type => normalizeUploadedMimeType(type).startsWith("audio/"))
    ) {
        return true;
    }
    return false;
}

function isNonImageUploadRequest(file, options = {}) {
    const mime = normalizeUploadedMimeType(options.contentType || file?.type || "");
    if (mime && !mime.startsWith("image/")) {
        return true;
    }
    if (
        Array.isArray(options.allowedTypes) &&
        options.allowedTypes.length > 0 &&
        !options.allowedTypes.some(type => normalizeUploadedMimeType(type).startsWith("image/"))
    ) {
        return true;
    }
    return false;
}

function runAdminWrite(writeOperation, args, options = {}) {
    return runAction(null, async ({ reportProgress }) => {
        const authContext = await requireFirebaseAdminAuth();
        const writeArgs = [...args];
        if (options.progressArgumentIndex !== undefined) {
            const index = options.progressArgumentIndex;
            const existingProgress = writeArgs[index]?.onProgress;
            writeArgs[index] = {
                ...(writeArgs[index] || {}),
                onProgress(progress) {
                    reportProgress(progress);
                    existingProgress?.(progress);
                }
            };
        }
        if (options.passAuthContext) {
            return writeOperation(authContext, ...writeArgs);
        }
        return writeOperation(...writeArgs);
    }, {
        loadingText: options.loadingText || "Saving...",
        successMsg: options.successMsg || "Saved successfully.",
        nested: true,
        logError: options.logError,
        showErrorToast: options.showErrorToast,
        rethrow: true
    }).then(result => {
        if (result?.skipped) throw new Error("Another admin action is in progress. Please retry.");
        return result && result.ok ? result.value : result;
    });
}

export function getAdminWriteErrorMessage(error, action) {
    const message = String(error?.message || error || "");
    if (error?.code === "admin/not-authenticated") {
        return "Please sign in as admin.";
    }
    if (error?.code === "admin/permission-denied") {
        return `${action} was blocked. Sign in with an approved, verified admin email.`;
    }
    if (error?.code === "blob/audio-payload-too-large") {
        return `${action} failed: Audio file exceeds the 25 MB upload limit. Please choose a smaller audio file.`;
    }
    if (error?.code === "blob/payload-too-large") {
        return `${action} failed: Image exceeds the 4 MB serverless limit. Please choose a smaller image.`;
    }
    if (error?.code === "blob/unsupported-type") {
        return `${action} failed: ${message || "Unsupported file type."}`;
    }
    if (error?.code === "blob/not-configured") {
        return `${action} failed: Server Blob storage is not configured (missing BLOB_READ_WRITE_TOKEN).`;
    }
    if (error?.code === "blob/upload-timeout") {
        return `${action} failed: Upload timed out. Please check your connection and try again.`;
    }
    if (error?.code === "permission-denied" || /missing or insufficient permissions/i.test(message)) {
        return `${action} was denied by Firebase security rules (${error?.code || "permission-denied"}): ${message}`;
    }
    return `${action} failed: ${message || "Unknown error."}`;
}

export function addDoc(...args) {
    return runAdminWrite(firestoreAddDoc, args, { successMsg: "Saved successfully." });
}

export function setDoc(...args) {
    return runAdminWrite(firestoreSetDoc, args, { successMsg: "Saved successfully." });
}

export function updateDoc(...args) {
    return runAdminWrite(firestoreUpdateDoc, args, { successMsg: "Changes saved successfully." });
}

export function deleteDoc(...args) {
    return runAdminWrite(firestoreDeleteDoc, args, { loadingText: "Deleting...", successMsg: "Deleted successfully." });
}

export function uploadImageDataUrl(image, path, options = {}) {
    return runAdminWrite(async ({ idToken }, imageInput, uploadPath, uploadOptions = {}) => {
        if (typeof imageInput !== "string" || !imageInput.trim()) return "";
        const cleanUrl = imageInput.trim();
        if (/^(blob:|file:)/i.test(cleanUrl)) {
            throw new Error("Temporary blob and local file URLs cannot be saved as cover images.");
        }
        if (!cleanUrl.startsWith("data:")) {
            if (/^https?:\/\//i.test(cleanUrl) || cleanUrl.startsWith("/")) return cleanUrl;
            throw new Error("Cover image must be an uploaded image, HTTPS URL, or site-relative asset.");
        }
        const blob = dataUrlToBlob(cleanUrl);
        return uploadImageViaServerApi({
            file: blob,
            path: uploadPath,
            idToken,
            ...uploadOptions,
            maxBytes: uploadOptions.maxBytes || VERCEL_BLOB_MAX_IMAGE_BYTES,
            allowedTypes: uploadOptions.allowedTypes || VERCEL_BLOB_ALLOWED_IMAGE_TYPES,
            contentType: normalizeUploadedMimeType(blob.type || "image/jpeg") || "image/jpeg"
        });
    }, [image, path, options], {
        loadingText: "Uploading...",
        successMsg: "Upload complete.",
        progressArgumentIndex: 2,
        passAuthContext: true,
        logError: false,
        showErrorToast: options.showErrorToast
    });
}

export function uploadFile(file, path, options = {}) {
    return runAdminWrite(async ({ idToken }, fileInput, uploadPath, uploadOptions = {}) => {
        if (isAudioUploadRequest(fileInput, uploadOptions)) {
            return uploadAudioViaVercelBlob({
                file: fileInput,
                path: uploadPath,
                idToken,
                ...uploadOptions
            });
        }
        if (isNonImageUploadRequest(fileInput, uploadOptions)) {
            return firebaseUploadFile(fileInput, uploadPath, uploadOptions);
        }
        return uploadImageViaServerApi({
            file: fileInput,
            path: uploadPath,
            idToken,
            ...uploadOptions
        });
    }, [file, path, options], {
        loadingText: "Uploading...",
        successMsg: "Upload complete.",
        progressArgumentIndex: 2,
        passAuthContext: true,
        logError: false,
        showErrorToast: options.showErrorToast
    });
}
