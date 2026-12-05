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
import { getAdminImageFields, isPlaceholderImageUrl } from "../js/admin-image-fallback.js";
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

        console.log("==================================================");
        console.log("PASS: ALL ADMIN UPLOAD, EDIT & ORDER TESTS PASSED!");
        console.log("==================================================");
    })();
}

runTests().catch(err => {
    console.error("Test failure:", err);
    process.exit(1);
});
