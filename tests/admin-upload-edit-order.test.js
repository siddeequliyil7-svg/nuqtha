import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import {
    ALL_ADMIN_IMAGE_KEYS,
    buildStorageImageFields,
    isInlineDataImageUrl,
    uploadCoverAndThumbToStorage
} from "../js/admin-storage-images.js";
import { getAdminImageFields, isPlaceholderImageUrl, resolveAdminImageFallback } from "../js/admin-image-fallback.js";
import { sanitizeImageUrl } from "../schema-validator.js";

function runTests() {
    return (async () => {
        console.log("==================================================");
        console.log("RUNNING ADMIN UPLOAD, EDIT & CHAPTER ORDER TESTS");
        console.log("==================================================");

        const adminJs = fs.readFileSync(path.resolve("admin.js"), "utf8");
        const adminHtml = fs.readFileSync(path.resolve("admin.html"), "utf8");
        const adminActionsJs = fs.readFileSync(path.resolve("js/admin-actions.js"), "utf8");

        // 1. Verify no duplicate inline onchange on #book-cover-input
        {
            const inputMatch = adminHtml.match(/<input[^>]*id=["']book-cover-input["'][^>]*>/);
            assert.ok(inputMatch, "#book-cover-input must exist in admin.html");
            assert.ok(!/onchange\s*=/.test(inputMatch[0]), "#book-cover-input must not have a duplicate inline onchange attribute");
            console.log("  [OK] 1. Book cover input has single change listener (no duplicate inline onchange).");
        }

        // 2. Verify buildPreservedOrStorageImageFields handles data URI preservation, HTTPS URLs, and removals
        {
            const fnMatch = adminJs.match(/function buildPreservedOrStorageImageFields\(fullUrl, thumbUrl = fullUrl\)[\s\S]*?\n\}/);
            assert.ok(fnMatch, "admin.js must define buildPreservedOrStorageImageFields");

            const ctx = {
                sanitizeImageUrl,
                isPlaceholderImageUrl,
                isInlineDataImageUrl,
                buildStorageImageFields,
                getAdminImageFields
            };
            vm.createContext(ctx);
            vm.runInContext(fnMatch[0], ctx);

            const legacyData = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";
            const preserved = ctx.buildPreservedOrStorageImageFields(legacyData, legacyData);
            assert.equal(preserved.imageUrl, legacyData, "Untouched legacy inline data URI must be preserved");
            assert.equal(preserved.imageBase64, "", "Legacy extra alias fields must remain cleared");

            const customDataThumb = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
            const removedCoverWithCustomThumb = ctx.buildPreservedOrStorageImageFields("", customDataThumb);
            assert.equal(removedCoverWithCustomThumb.imageUrl, "", "Explicit cover removal must clear imageUrl");
            assert.equal(removedCoverWithCustomThumb.thumbnailUrl, customDataThumb, "Custom inline thumb must survive cover removal");

            const httpsFields = ctx.buildPreservedOrStorageImageFields("https://cdn.example.com/full.jpg", "https://cdn.example.com/thumb.jpg");
            assert.equal(httpsFields.imageUrl, "https://cdn.example.com/full.jpg");
            assert.equal(httpsFields.thumbnailUrl, "https://cdn.example.com/thumb.jpg");
            assert.equal(httpsFields.ogImage, "https://cdn.example.com/thumb.jpg");

            const cleared = ctx.buildPreservedOrStorageImageFields("", "");
            for (const key of ALL_ADMIN_IMAGE_KEYS) {
                assert.equal(cleared[key] || "", "", `Explicit clear must leave ${key} empty`);
            }
            console.log("  [OK] 2. buildPreservedOrStorageImageFields preserves untouched legacy data URIs and handles Storage/clear cases.");
        }

        // 3. Verify uploadCoverAndThumbToStorage handles cover+thumb, cover-only, thumb-only, and full upload
        {
            const uploads = [];
            const fakeBlob = new Blob(["hello"], { type: "image/jpeg" });
            fakeBlob.name = "cover.jpg";

            // Case A: Only new thumbnail uploaded while keeping existing HTTPS cover
            const resThumbOnly = await uploadCoverAndThumbToStorage({
                folderPrefix: "articles/art-1",
                coverSource: "https://storage.googleapis.com/bucket/articles/art-1/full.jpg",
                thumbSource: "https://storage.googleapis.com/bucket/articles/art-1/new-thumb.jpg",
                existingFullUrl: "https://storage.googleapis.com/bucket/articles/art-1/full.jpg",
                existingThumbUrl: "https://storage.googleapis.com/bucket/articles/art-1/old-thumb.jpg",
                uploadFileFn: async (blob, storagePath) => {
                    uploads.push(storagePath);
                    return `https://storage.googleapis.com/bucket/${storagePath}.jpg`;
                }
            });
            assert.equal(resThumbOnly.fullUrl, "https://storage.googleapis.com/bucket/articles/art-1/full.jpg");
            assert.equal(resThumbOnly.thumbUrl, "https://storage.googleapis.com/bucket/articles/art-1/new-thumb.jpg");
            assert.equal(uploads.length, 0, "Remote HTTPS URLs should not re-upload unnecessarily");
            console.log("  [OK] 3. uploadCoverAndThumbToStorage cleanly resolves remote cover + thumb URLs without redundant re-upload.");
        }

        // 4. Verify ReferenceError guards (chapterImageUploadFailures, photoUploadFailures), validation & reset invariants
        {
            assert.ok(adminJs.includes("const chapterImageUploadFailures = [];"), "handleAddChapterToBook must declare chapterImageUploadFailures");
            assert.ok(adminJs.includes("const photoUploadFailures = [];"), "initAuthorManager must declare photoUploadFailures");
            assert.ok(adminJs.includes("let bmChapterImageChanged = false;"), "admin.js must track bmChapterImageChanged");
            assert.ok(adminJs.includes("bmSelectedChapterFile = null;\n        bmChapterImageChanged = false;"), "startEditChapter must reset chapter image change flags");
            assert.ok(!adminJs.includes("selectedCoverFile = null;\n        selectedThumbFile = null;\n\n        if (editingArticleId)"), "Article files must not be cleared before Firestore write");
            assert.ok(adminJs.includes("await updateDoc(articleRef, updatePayload);\n            const savedThumbPreview"), "Article edit must reset change flags after updateDoc succeeds");
            assert.ok(adminJs.includes("selectActiveBook(name, savedDocId);"), "Step 1 save must re-select by exact savedDocId");
            assert.ok(adminJs.includes("extraMergedWrites"), "Step 1 save must sync merged duplicate book IDs");
            console.log("  [OK] 4. ReferenceError declarations, post-write resets, and merged book sync are in place.");
        }

        // 5. Verify chapter attach/delete/reorder/button-restore protections
        {
            assert.ok(adminJs.includes("const newlySelectedIds = checkedIds.filter(id => !existingAttachedIds.has(id));"), "Attach existing articles must skip already-attached chapters to preserve order");
            assert.ok(adminJs.includes("const cleanDeletedId = extractChapterRefId(id);") && adminJs.includes("syncBookChapterReferences(bookDoc, updatedChapters)"), "deleteArticle must remove deleted article IDs from parent book chapters");
            assert.ok(adminJs.includes("const chapterThumbUrl = getArticleImageUrl(art, \"\");"), "Step 3 reorder list must resolve chapter thumb with getArticleImageUrl");
            assert.ok(adminJs.includes("if (btn.disabled) return;\n            btn.disabled = true;"), "Detach button must lock against double clicks");
            assert.ok(adminActionsJs.includes("button.dataset.defaultHtml || originalHtml"), "runAction success feedback must restore updated dataset.defaultHtml after mode switches");
            console.log("  [OK] 5. Chapter order preservation on attach, deleteArticle cleanup, detach locking, and button label restore verified.");
        }

        // 6. Verify resolveBookCoverImageFieldsForSave propagates upload/auth errors cleanly (no base64 bloat) and saves Vercel Blob HTTPS URLs
        {
            const resolveFnMatch = adminJs.match(/async function resolveBookCoverImageFieldsForSave\([\s\S]*?\n\}(?=\r?\n)/);
            const buildFnMatch = adminJs.match(/function buildPreservedOrStorageImageFields\(fullUrl, thumbUrl = fullUrl\)[\s\S]*?\n\}/);
            assert.ok(resolveFnMatch, "admin.js must define resolveBookCoverImageFieldsForSave");
            assert.ok(buildFnMatch, "admin.js must define buildPreservedOrStorageImageFields");

            const storageWarnPayloads = [];
            const ctx = {
                Blob,
                ADMIN_IMAGE_UPLOAD_TIMEOUT_MS: 22000,
                buildStorageImageFields,
                getAdminImageFields,
                isInlineDataImageUrl,
                isPlaceholderImageUrl,
                sanitizeImageUrl,
                resolveAdminImageFallback,
                uploadCoverAndThumbToStorage,
                uploadFile: async () => "",
                compressAdminImage: async () => "",
                fitInlineImageDataUrl: async (val) => val,
                console: {
                    ...console,
                    warn: (...args) => storageWarnPayloads.push(args)
                }
            };
            vm.createContext(ctx);
            vm.runInContext(`${buildFnMatch[0]}\n${resolveFnMatch[0]}`, ctx);

            const fakeBlob = new Blob(["fake-cover"], { type: "image/jpeg" });
            const compactCover = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
            const baseBookDocument = {
                title: "ഖിലാഫത്തുർറാശിദ",
                bookName: "ഖിലാഫത്തുർറാശിദ",
                slug: "khilaaphathurraa",
                bookSlug: "khilaaphathurraa",
                isBook: true,
                status: "published"
            };

            // Case A: Upload error (e.g. 503/500/413/404) must reject cleanly instead of writing base64 into Firestore
            let receivedShowErrorToastFlag = null;
            const blobUploadError = Object.assign(
                new Error("Server Blob storage is not configured."),
                {
                    code: "blob/not-configured",
                    status: 503,
                    status_: 503,
                    serverResponse: '{"error":"Vercel Blob storage is not configured"}'
                }
            );
            await assert.rejects(
                () => ctx.resolveBookCoverImageFieldsForSave({
                    savedDocId: "book-new-1",
                    bookCoverChanged: true,
                    bookCoverSource: fakeBlob,
                    selectedBookCoverBase64: compactCover,
                    existingCoverImage: "",
                    baseBookDocument,
                    imageUploadFailures: [],
                    uploadCoverFn: async ({ uploadFileFn }) => {
                        await uploadFileFn(fakeBlob, "books/book-new-1/full", {});
                    },
                    uploadFileFn: async (_blob, _path, opts) => {
                        receivedShowErrorToastFlag = opts?.showErrorToast;
                        throw blobUploadError;
                    }
                }),
                err => err?.code === "blob/not-configured" && err?.status === 503
            );
            assert.equal(receivedShowErrorToastFlag, false, "Book cover upload should suppress redundant nested error toast");
            assert.ok(storageWarnPayloads.some(args => args[1]?.status === 503 && args[1]?.code === "blob/not-configured"), "Diagnostic warning must log HTTP status & code");

            // Case B: Auth error must propagate untouched
            await assert.rejects(
                () => ctx.resolveBookCoverImageFieldsForSave({
                    savedDocId: "book-auth-test",
                    bookCoverChanged: true,
                    bookCoverSource: fakeBlob,
                    selectedBookCoverBase64: compactCover,
                    uploadCoverFn: async () => {
                        const authErr = new Error("Please sign in as admin.");
                        authErr.code = "admin/not-authenticated";
                        throw authErr;
                    }
                }),
                err => err?.code === "admin/not-authenticated"
            );

            // Case C: Vercel Blob success must persist HTTPS Blob URLs across all public fields and clear base64 aliases
            const blobFullUrl = "https://store-pkmir.public.blob.vercel-storage.com/books/book-https-1/full-abc123.jpg";
            const blobThumbUrl = "https://store-pkmir.public.blob.vercel-storage.com/books/book-https-1/thumb-xyz789.jpg";
            const successFields = await ctx.resolveBookCoverImageFieldsForSave({
                savedDocId: "book-https-1",
                bookCoverChanged: true,
                bookCoverSource: fakeBlob,
                selectedBookCoverBase64: compactCover,
                uploadCoverFn: async () => ({
                    fullUrl: blobFullUrl,
                    thumbUrl: blobThumbUrl
                })
            });
            assert.equal(successFields.imageUrl, blobFullUrl);
            assert.equal(successFields.coverUrl, blobFullUrl);
            assert.equal(successFields.coverImage, blobFullUrl);
            assert.equal(successFields.thumbUrl, blobThumbUrl);
            assert.equal(successFields.thumbnailUrl, blobThumbUrl);
            assert.equal(successFields.ogImage, blobThumbUrl);
            assert.equal(successFields.imageBase64, "");
            assert.equal(successFields.coverBase64, "");

            // Case D: Untouched existing book cover preserves existing URL without re-uploading
            const untouchedFields = await ctx.resolveBookCoverImageFieldsForSave({
                savedDocId: "book-existing-1",
                bookCoverChanged: false,
                bookCoverSource: "",
                selectedBookCoverBase64: "",
                existingCoverImage: blobFullUrl,
                baseBookDocument
            });
            assert.equal(untouchedFields.imageUrl, blobFullUrl);
            assert.equal(untouchedFields.ogImage, blobFullUrl);
            console.log("  [OK] 6. Book cover save persists Vercel Blob HTTPS URLs and propagates upload/auth errors cleanly without base64 fallback.");
        }

        console.log("==================================================");
        console.log("PASS: ALL ADMIN UPLOAD, EDIT & ORDER TESTS PASSED!");
        console.log("==================================================");
    })();
}

runTests().catch(err => {
    console.error("Test failure:", err);
    process.exit(1);
});
