import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
    ARTICLE_CONTENT_FIELDS,
    extractArticleContent,
    normalizeArticleDoc,
    validateAndSanitizeArticleForSave
} from "../schema-validator.js";
import {
    buildArticleUpdatePayload,
    buildUpdatedArticleLocalRecord,
    fetchFullArticleForEdit,
    hydrateArticleContentTextarea,
    resolveEditableArticleRecord
} from "../js/admin-article-editor.js";

async function runTests() {
    console.log("==================================================");
    console.log("RUNNING ADMIN EDIT ARTICLE BODY HYDRATION TESTS");
    console.log("==================================================");

    // 1. Alias resolution across content, body, articleContent, text, html
    {
        assert.deepEqual(ARTICLE_CONTENT_FIELDS, ["content", "body", "articleContent", "text", "html"]);

        const aliasSamples = [
            { field: "content", value: "Primary content field Malayalam ഉള്ളടക്കം." },
            { field: "body", value: "Legacy body field ഉള്ളടക്കം." },
            { field: "articleContent", value: "CamelCase articleContent ഉള്ളടക്കം." },
            { field: "text", value: "Plain text field ഉള്ളടക്കം." },
            { field: "html", value: "<p>Rich HTML fallback body ഉള്ളടക്കം.</p>" }
        ];

        for (const { field, value } of aliasSamples) {
            // Simulate cached/partial doc where `content` is empty "" while another alias holds the body
            const raw = {
                title: "Test Article",
                author: "NUQTHA",
                category: "history",
                content: field === "content" ? value : "",
                [field]: value
            };
            assert.equal(extractArticleContent(raw), value, `extractArticleContent must resolve '${field}'`);

            const normalized = normalizeArticleDoc(raw, `id-${field}`);
            assert.equal(normalized.content, value, `normalizeArticleDoc must hydrate content from '${field}'`);

            const sanitized = validateAndSanitizeArticleForSave(raw);
            assert.equal(sanitized.content, value, `validateAndSanitizeArticleForSave must accept '${field}'`);
        }

        console.log("  [OK] 1. All content field aliases (content, body, articleContent, text, html) resolve cleanly.");
    }

    // 2. fetchFullArticleForEdit inspects Firestore doc even when list cache stripped body
    {
        const strippedCachedRecord = {
            id: "art-123",
            title: "ചരിത്ര ലേഖനം",
            slug: "charithra-lekhanam",
            category: "history",
            author: "NUQTHA",
            imageUrl: "https://cdn.example.com/cover.jpg",
            content: "" // stripped by lightweight cache
        };

        const fullFirestoreData = {
            title: "ചരിത്ര ലേഖനം",
            slug: "charithra-lekhanam",
            category: "history",
            author: "NUQTHA",
            imageUrl: "https://cdn.example.com/cover.jpg",
            body: "## തലക്കെട്ട്\n\nഇതാണ് ഫയർസ്റ്റോറിൽ നിന്നുള്ള പൂർണ്ണ ലേഖന ഉള്ളടക്കം.",
            audioUrl: "https://cdn.example.com/audio.mp3",
            createdAt: { seconds: 1730000000 },
            views: 412,
            viewCount: 412,
            uniqueViewers: 300,
            likes: 18,
            commentsCount: 5
        };

        const fetchedPaths = [];
        const docFn = (_db, colName, docId) => ({ colName, docId });
        const getDocFn = async ref => {
            fetchedPaths.push(`${ref.colName}/${ref.docId}`);
            if (ref.colName === "articles" && ref.docId === "art-123") {
                return { exists: () => true, id: "art-123", data: () => fullFirestoreData };
            }
            return { exists: () => false, data: () => ({}) };
        };

        const hydrated = await fetchFullArticleForEdit({
            id: "art-123",
            fallbackRecord: strippedCachedRecord,
            db: { __fake: true },
            docFn,
            getDocFn
        });

        assert.deepEqual(fetchedPaths, ["articles/art-123"]);
        assert.equal(hydrated.content, fullFirestoreData.body);
        assert.equal(hydrated.audioUrl, fullFirestoreData.audioUrl);
        assert.equal(hydrated.views, 412);
        assert.equal(hydrated.likes, 18);
        assert.deepEqual(hydrated.createdAt, { seconds: 1730000000 });

        // Offline / Firestore failure falls back gracefully to in-memory fallbackRecord without wiping body
        const fallbackWithHtml = {
            id: "art-offline",
            title: "Offline Fallback",
            html: "<p>Preserved offline body</p>"
        };
        const offlineHydrated = await fetchFullArticleForEdit({
            id: "art-offline",
            fallbackRecord: fallbackWithHtml,
            db: { __fake: true },
            docFn,
            getDocFn: async () => {
                throw new Error("Client is offline");
            }
        });
        assert.equal(offlineHydrated.content, "<p>Preserved offline body</p>");

        // Missing in Firestore + stripped fallback merges cleanly via resolveEditableArticleRecord
        const resolvedFromFallback = resolveEditableArticleRecord(null, fallbackWithHtml, "art-offline");
        assert.equal(resolvedFromFallback.content, "<p>Preserved offline body</p>");

        // Primary doc in articles has empty content but books doc has content
        const crossCollectionHydrated = await fetchFullArticleForEdit({
            id: "art-cross",
            fallbackRecord: { id: "art-cross", content: "" },
            db: { __fake: true },
            docFn,
            getDocFn: async ref => {
                if (ref.colName === "articles" && ref.docId === "art-cross") {
                    return { exists: () => true, id: "art-cross", data: () => ({ title: "Cross Title", content: "" }) };
                }
                if (ref.colName === "books" && ref.docId === "art-cross") {
                    return { exists: () => true, id: "art-cross", data: () => ({ body: "Cross-collection body content" }) };
                }
                return { exists: () => false, data: () => ({}) };
            }
        });
        assert.equal(crossCollectionHydrated.content, "Cross-collection body content", "Must inspect other collection if primary collection has empty body");

        console.log("  [OK] 2. fetchFullArticleForEdit hydrates full Firestore body over stripped cache & falls back safely.");
    }

    // 3. hydrateArticleContentTextarea prevents blank overwrite, async race clobbering, and dispatches input event
    {
        let eventFired = false;
        const textarea = {
            value: "",
            dispatchEvent(ev) {
                if (ev && ev.type === "input") eventFired = true;
            }
        };

        hydrateArticleContentTextarea(textarea, "Loaded body text", {
            editingId: "art-1",
            activeEditingId: "art-1",
            force: true
        });
        assert.equal(textarea.value, "Loaded body text");
        assert.equal(eventFired, true, "Must dispatch input event on textarea hydration");

        // Non-forced empty update must not erase non-empty editor content
        hydrateArticleContentTextarea(textarea, "", {
            editingId: "art-1",
            activeEditingId: "art-1",
            force: false
        });
        assert.equal(textarea.value, "Loaded body text", "Blank state must not overwrite existing editor body");

        // Stale async load for art-1 while activeEditingId moved to art-2 must be ignored
        hydrateArticleContentTextarea(textarea, "Stale art-1 body", {
            editingId: "art-1",
            activeEditingId: "art-2",
            force: true
        });
        assert.equal(textarea.value, "Loaded body text", "Stale async fetch for wrong articleId must not clobber editor");

        console.log("  [OK] 3. hydrateArticleContentTextarea guards against blank overwrites and async ID races.");
    }

    // 4. buildArticleUpdatePayload & buildUpdatedArticleLocalRecord preserve content, audioUrl, createdAt & counters
    {
        const existingRawDoc = {
            id: "art-edit-99",
            title: "Original Title",
            articleContent: "Original articleContent from Firestore",
            audioUrl: "https://cdn.example.com/original-audio.mp3",
            createdAt: "2026-01-10T08:00:00.000Z",
            views: 980,
            viewCount: 980,
            uniqueViewers: 650,
            viewCountUnique: 650,
            readCount: 720,
            likes: 45,
            commentsCount: 12,
            categorySlug: "history"
        };

        const sanitizedEdited = validateAndSanitizeArticleForSave({
            title: "Updated Title",
            slug: "story/updated-title",
            category: "history",
            categoryId: "history",
            author: "NUQTHA",
            content: "Updated full body text in Malayalam പുതിയ ഉള്ളടക്കം.",
            audioUrl: existingRawDoc.audioUrl,
            status: "published"
        });

        const serverTimestampSentinel = { __serverTimestamp: true };
        const updatePayload = buildArticleUpdatePayload({
            sanitized: sanitizedEdited,
            existingArticle: existingRawDoc,
            existingRawDoc,
            typedExcerpt: "",
            selectedCategory: { slug: "history", name: "History" },
            existingCategory: { id: "history", label: "History" },
            imageFields: { imageUrl: "https://cdn.example.com/cover.jpg" },
            contentStatus: "published",
            serverTimestampVal: serverTimestampSentinel
        });

        assert.equal(updatePayload.content, "Updated full body text in Malayalam പുതിയ ഉള്ളടക്കം.");
        assert.equal(updatePayload.audioUrl, "https://cdn.example.com/original-audio.mp3");
        assert.equal("createdAt" in updatePayload, false, "updatePayload must not overwrite createdAt");
        for (const counter of ["views", "viewCount", "uniqueViewers", "viewCountUnique", "readCount", "likes", "commentsCount"]) {
            assert.equal(counter in updatePayload, false, `updatePayload must not overwrite '${counter}'`);
        }

        // Draft fallback keeps existing article body if sanitized content is blank
        const draftPayload = buildArticleUpdatePayload({
            sanitized: { title: "Draft Title", content: "", status: "draft", audioUrl: existingRawDoc.audioUrl },
            existingArticle: existingRawDoc,
            existingRawDoc,
            contentStatus: "draft",
            serverTimestampVal: serverTimestampSentinel
        });
        assert.equal(draftPayload.content, "Original articleContent from Firestore");

        const localRecord = buildUpdatedArticleLocalRecord({
            previousRecord: existingRawDoc,
            existingRawDoc,
            updatePayload,
            editingArticleId: "art-edit-99"
        });
        assert.equal(localRecord.id, "art-edit-99");
        assert.equal(localRecord.createdAt, "2026-01-10T08:00:00.000Z");
        assert.equal(localRecord.views, 980);
        assert.equal(localRecord.likes, 45);
        assert.equal(localRecord.commentsCount, 12);
        assert.equal(localRecord.content, "Updated full body text in Malayalam പുതിയ ഉള്ളടക്കം.");

        console.log("  [OK] 4. Update payload & local record preserve content, audioUrl, createdAt, and engagement counters.");
    }

    // 5. Verify admin.js wiring invariants
    {
        const adminJs = fs.readFileSync(path.resolve("admin.js"), "utf8");

        assert.ok(adminJs.includes("window.startEditArticle = async function (id)"), "startEditArticle must be async to await full Firestore doc");
        assert.ok(adminJs.includes("await fetchFullArticleForEdit("), "startEditArticle and startEditChapter must fetch full Firestore document");
        assert.ok(adminJs.includes("activeEditingContentDraft = resolvedBody;"), "startEditArticle must store resolvedBody in activeEditingContentDraft");
        assert.ok(adminJs.includes("hydrateArticleContentTextarea(contentInput, resolvedBody"), "startEditArticle must hydrate #art-content safely");
        assert.ok(adminJs.includes('if (tabName === "create" && editingArticleId)'), "switchAdminTab must preserve/re-sync #art-content when returning to create tab");
        assert.ok(adminJs.includes('artContentInput.dataset.draftSyncBound = "true"'), "initArticleForm must keep activeEditingContentDraft synced on input");
        assert.ok(adminJs.includes('contentTextarea.dispatchEvent(new Event("input", { bubbles: true }));'), "Rich text toolbar must dispatch input event on programmatic edits");
        assert.ok(adminJs.includes("const updatePayload = buildArticleUpdatePayload("), "Edit save must build updatePayload preserving createdAt/counters/content");
        assert.ok(adminJs.includes('const articleRef = doc(db, "articles", editingArticleId);'), "Edit save must write back to articles/{editingArticleId}");

        console.log("  [OK] 5. admin.js edit hydration, tab-switch sync, toolbar events, and updateDoc wiring verified.");
    }

    console.log("==================================================");
    console.log("PASS: ALL ADMIN EDIT ARTICLE BODY TESTS PASSED!");
    console.log("==================================================");
}

runTests().catch(err => {
    console.error("Test failure:", err);
    process.exit(1);
});
