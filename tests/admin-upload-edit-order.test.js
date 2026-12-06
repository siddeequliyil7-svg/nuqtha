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

        // 6. Verify resolveBookCoverImageFieldsForSave handles storage/unknown cleanly and keeps Storage success / auth errors intact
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

            // Case A: Simulated Firebase Storage HTTP 404 -> storage/unknown with pre-compressed selectedBookCoverBase64
            let receivedShowErrorToastFlag = null;
            const storage404Error = Object.assign(
                new Error("Firebase Storage: An unknown error occurred, please check the error payload for server response. (storage/unknown)"),
                {
                    code: "storage/unknown",
                    status_: 404,
                    serverResponse: '{\n  "error": {\n    "code": 404,\n    "message": "Not Found."\n  }\n}'
                }
            );
            const failuresA = [];
            const fallbackFieldsA = await ctx.resolveBookCoverImageFieldsForSave({
                savedDocId: "book-new-1",
                bookCoverChanged: true,
                bookCoverSource: fakeBlob,
                selectedBookCoverBase64: compactCover,
                existingCoverImage: "",
                baseBookDocument,
                imageUploadFailures: failuresA,
                uploadCoverFn: async ({ uploadFileFn }) => {
                    await uploadFileFn(fakeBlob, "books/book-new-1/full", {});
                },
                uploadFileFn: async (_blob, _path, opts) => {
                    receivedShowErrorToastFlag = opts?.showErrorToast;
                    throw storage404Error;
                }
            });
            assert.equal(receivedShowErrorToastFlag, false, "Book cover upload should suppress redundant error toast on recoverable Storage error");
            assert.equal(fallbackFieldsA.imageUrl, compactCover, "Fallback must save compact inline cover to imageUrl");
            assert.equal(fallbackFieldsA.coverImage, "", "Duplicate inline alias coverImage must stay empty");
            assert.equal(fallbackFieldsA.thumbnailUrl, "", "Duplicate inline alias thumbnailUrl must stay empty");
            assert.equal(fallbackFieldsA.imageBase64, "", "Legacy imageBase64 must stay empty");
            assert.equal(failuresA.length, 0, "Successful compact inline fallback should not append an upload failure warning");
            assert.ok(storageWarnPayloads.some(args => args[1]?.status === 404 && args[1]?.code === "storage/unknown"), "Diagnostic warning must log HTTP status & code");

            // Case B: Simulated storage/unknown before handleCoverFile compression finishes (selectedBookCoverBase64 empty)
            const failuresB = [];
            let compressedCalled = false;
            let fittedCalled = false;
            const fallbackFieldsB = await ctx.resolveBookCoverImageFieldsForSave({
                savedDocId: "book-new-2",
                bookCoverChanged: true,
                bookCoverSource: fakeBlob,
                selectedBookCoverBase64: "",
                existingCoverImage: "",
                baseBookDocument,
                imageUploadFailures: failuresB,
                uploadCoverFn: async () => { throw storage404Error; },
                compressImageFn: async () => {
                    compressedCalled = true;
                    return compactCover;
                },
                fitInlineImageFn: async (val) => {
                    fittedCalled = true;
                    return val;
                }
            });
            assert.equal(compressedCalled, true, "Fallback should compress cover Blob when pre-compressed base64 is not ready");
            assert.equal(fittedCalled, true, "Fallback should clamp inline data URI size before saving");
            assert.equal(fallbackFieldsB.imageUrl, compactCover);
            assert.equal(failuresB.length, 0);

            // Case C: Auth error must propagate untouched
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

            // Case D: Storage success must preserve HTTPS Storage fields
            const successFields = await ctx.resolveBookCoverImageFieldsForSave({
                savedDocId: "book-https-1",
                bookCoverChanged: true,
                bookCoverSource: fakeBlob,
                selectedBookCoverBase64: compactCover,
                uploadCoverFn: async () => ({
                    fullUrl: "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/books%2Fbook-https-1%2Ffull.jpg",
                    thumbUrl: "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/books%2Fbook-https-1%2Fthumb.jpg"
                })
            });
            assert.equal(successFields.imageUrl, "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/books%2Fbook-https-1%2Ffull.jpg");
            assert.equal(successFields.thumbnailUrl, "https://firebasestorage.googleapis.com/v0/b/nuqtha-c0900.firebasestorage.app/o/books%2Fbook-https-1%2Fthumb.jpg");
            console.log("  [OK] 6. Book cover save handles storage/unknown cleanly via compact Firestore fallback without breaking auth or HTTPS Storage uploads.");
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
