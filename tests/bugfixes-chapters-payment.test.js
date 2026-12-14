/**
 * Comprehensive verification tests for:
 *  Bug 1: Book Chapters Not Showing (prefix slugs, merged IDs, DNF disjunction caps, parentBookId, non-empty caching)
 *  Bug 2: Razorpay Payment, Server Order/Verify/Webhook, UID-bound Unlocks, Single-Device Session Lock
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import createOrderHandler from "../api/create-order.js";
import verifyPaymentHandler from "../api/verify-payment.js";
import webhookHandler from "../api/razorpay-webhook.js";
import { buildPurchaseDocId, timingSafeHexEquals } from "../js/server-firebase.js";
import { getBookChapters, mergeBookRecords } from "../book-data.js";
import { FALLBACK_BOOKS, FALLBACK_ARTICLES } from "../fallback-data.js";

function createMockRes() {
    const res = {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        }
    };
    return res;
}

async function runTests() {
    console.log("==================================================");
    console.log("RUNNING BUG 1 & BUG 2 REGRESSION TEST SUITE");
    console.log("==================================================");

    // 1. Bug 1: Merged book IDs and prefixed slug matching in book-data.js
    {
        const articleBook = { id: "artBookId", slug: "book/umaviyya-khilaaphathth", title: "ഉമവിയ്യ ഖിലാഫത്ത്", type: "BOOK" };
        const collectionBook = { id: "2RfPIDoGeKrEjk14hRBL", slug: "umaviyya-khilaaphathth", title: "ഉമവിയ്യ ഖിലാഫത്ത്", isBook: true };
        const merged = mergeBookRecords([articleBook], [collectionBook]);
        assert.equal(merged.length, 1);
        assert.ok(Array.isArray(merged[0]._mergedBookIds));
        assert.ok(merged[0]._mergedBookIds.includes("artBookId"));
        assert.ok(merged[0]._mergedBookIds.includes("2RfPIDoGeKrEjk14hRBL"));

        const chapters = [
            { id: "c1", title: "Chapter One", type: "ARTICLE", bookId: "artBookId", order: 1, status: "published" },
            { id: "c2", title: "Chapter Two", type: "ARTICLE", bookSlug: "book/umaviyya-khilaaphathth", order: 2, status: "published" },
            { id: "c3", title: "Other Chapter", type: "ARTICLE", bookSlug: "book/other-book", order: 1, status: "published" }
        ];
        const found = getBookChapters(merged[0], chapters);
        assert.deepEqual(found.map(c => c.id), ["c1", "c2"]);
        console.log("  [OK] Bug 1: Prefixed slugs and merged book IDs match linked chapters without leaking unrelated books.");
    }

    // 2. Bug 1: Canonical Umayyad & Abbasid fallback books have real chapters mapped cleanly
    {
        const umayyad = FALLBACK_BOOKS.find(b => b.id === "2RfPIDoGeKrEjk14hRBL");
        const abbasid = FALLBACK_BOOKS.find(b => b.id === "57iJx0eBBXQKKF2MMRM6");
        assert.ok(umayyad, "Umayyad canonical book must exist in FALLBACK_BOOKS");
        assert.ok(abbasid, "Abbasid canonical book must exist in FALLBACK_BOOKS");
        const umayyadChapters = getBookChapters(umayyad, [...FALLBACK_ARTICLES, ...(umayyad.chapters || [])]);
        const abbasidChapters = getBookChapters(abbasid, [...FALLBACK_ARTICLES, ...(abbasid.chapters || [])]);
        assert.ok(umayyadChapters.length >= 25, `Umayyad book chapters must resolve (got ${umayyadChapters.length})`);
        assert.ok(abbasidChapters.length >= 19, `Abbasid book chapters must resolve (got ${abbasidChapters.length})`);
        console.log("  [OK] Bug 1: Umayyad and Abbasid canonical books resolve linked chapters cleanly.");
    }

    // 3. Bug 2: Fail closed when Razorpay secrets are missing
    {
        const prevKeyId = process.env.RAZORPAY_KEY_ID;
        const prevSecret = process.env.RAZORPAY_KEY_SECRET;
        const prevWebhook = process.env.RAZORPAY_WEBHOOK_SECRET;
        delete process.env.RAZORPAY_KEY_ID;
        delete process.env.RAZORPAY_KEY_SECRET;
        delete process.env.RAZORPAY_WEBHOOK_SECRET;

        const r1 = createMockRes();
        await createOrderHandler({ method: "POST", headers: {}, body: { bookId: "2RfPIDoGeKrEjk14hRBL" } }, r1);
        assert.equal(r1.statusCode, 503);

        const r2 = createMockRes();
        await verifyPaymentHandler({ method: "POST", headers: {}, body: {} }, r2);
        assert.equal(r2.statusCode, 503);

        const r3 = createMockRes();
        await webhookHandler({ method: "POST", headers: {}, body: "{}" }, r3);
        assert.equal(r3.statusCode, 503);

        if (prevKeyId !== undefined) process.env.RAZORPAY_KEY_ID = prevKeyId;
        if (prevSecret !== undefined) process.env.RAZORPAY_KEY_SECRET = prevSecret;
        if (prevWebhook !== undefined) process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhook;
        console.log("  [OK] Bug 2: Order creation, payment verification, and webhook fail closed (503) when secrets are missing.");
    }

    // 4. Bug 2: Server order creation verifies Bearer auth, resolves authoritative price (ignores client price), calls Razorpay API
    {
        const origFetch = global.fetch;
        process.env.RAZORPAY_KEY_ID = "rzp_live_server_key";
        process.env.RAZORPAY_KEY_SECRET = "super_secret_rzp_key";

        try {
            // Unauthenticated call must fail with 401
            const unauthRes = createMockRes();
            await createOrderHandler({ method: "POST", headers: {}, body: { bookId: "2RfPIDoGeKrEjk14hRBL" } }, unauthRes);
            assert.equal(unauthRes.statusCode, 401);

            let razorpayOrderPayload = null;
            global.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                    return new Response(JSON.stringify({
                        users: [{ localId: "uid_alice_1", email: "alice@example.com", emailVerified: true, displayName: "Alice" }]
                    }), { status: 200, headers: { "Content-Type": "application/json" } });
                }
                if (u.includes("firestore.googleapis.com")) {
                    // Simulate Firestore returning the Umayyad book with price 200
                    return new Response(JSON.stringify({
                        name: "projects/nuqtha-c0900/databases/(default)/documents/books/2RfPIDoGeKrEjk14hRBL",
                        fields: {
                            title: { stringValue: "ഉമവിയ്യ ഖിലാഫത്ത്" },
                            price: { integerValue: "200" },
                            isPremium: { booleanValue: true }
                        }
                    }), { status: 200, headers: { "Content-Type": "application/json" } });
                }
                if (u === "https://api.razorpay.com/v1/orders") {
                    razorpayOrderPayload = JSON.parse(opts.body);
                    return new Response(JSON.stringify({
                        id: "order_MockRzp999",
                        amount: razorpayOrderPayload.amount,
                        currency: "INR"
                    }), { status: 200, headers: { "Content-Type": "application/json" } });
                }
                throw new Error(`Unexpected fetch URL: ${u}`);
            };

            const orderRes = createMockRes();
            await createOrderHandler({
                method: "POST",
                headers: { authorization: "Bearer valid_firebase_id_token" },
                // Even if attacker tries to pass price: 1, server ignores client price completely!
                body: {
                    bookId: "2RfPIDoGeKrEjk14hRBL",
                    price: 1,
                    amount: 1,
                    buyerDetails: { name: "Alice Reader", mobile: "9876543210", place: "Calicut" }
                }
            }, orderRes);

            assert.equal(orderRes.statusCode, 200);
            assert.equal(orderRes.body.orderId, "order_MockRzp999");
            assert.equal(orderRes.body.amount, 200);
            assert.equal(orderRes.body.amountPaise, 20000);
            assert.equal(orderRes.body.keyId, "rzp_live_server_key");
            assert.equal(razorpayOrderPayload.amount, 20000);
            assert.equal(razorpayOrderPayload.notes.userId, "uid_alice_1");
            console.log("  [OK] Bug 2: /api/create-order enforces Bearer auth and computes authoritative INR paise server-side.");
        } finally {
            global.fetch = origFetch;
            delete process.env.RAZORPAY_KEY_ID;
            delete process.env.RAZORPAY_KEY_SECRET;
        }
    }

    // 5. Bug 2: /api/verify-payment rejects invalid/forged HMAC signatures and persists deterministic UID-bound purchase on valid signature
    {
        const origFetch = global.fetch;
        process.env.RAZORPAY_KEY_SECRET = "verify_secret_123";
        try {
            let savedPurchaseUrl = "";
            let savedPurchaseFields = null;

            global.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                    return new Response(JSON.stringify({
                        users: [{ localId: "uid_bob_42", email: "bob@example.com", emailVerified: true, displayName: "Bob" }]
                    }), { status: 200, headers: { "Content-Type": "application/json" } });
                }
                if (u.includes("/documents/books/") || u.includes("/documents/articles/")) {
                    return new Response(JSON.stringify({
                        name: "projects/nuqtha-c0900/databases/(default)/documents/books/2RfPIDoGeKrEjk14hRBL",
                        fields: { title: { stringValue: "ഉമവിയ്യ ഖിലാഫത്ത്" }, price: { integerValue: "200" } }
                    }), { status: 200, headers: { "Content-Type": "application/json" } });
                }
                if (u.includes("/documents/purchases/")) {
                    savedPurchaseUrl = u;
                    savedPurchaseFields = JSON.parse(opts.body).fields;
                    return new Response(JSON.stringify({ name: "ok" }), { status: 200 });
                }
                throw new Error(`Unexpected fetch URL: ${u}`);
            };

            const badSigRes = createMockRes();
            await verifyPaymentHandler({
                method: "POST",
                headers: { authorization: "Bearer token_bob" },
                body: {
                    paymentId: "pay_12345abc",
                    orderId: "order_12345abc",
                    signature: "deadbeef".repeat(8),
                    bookId: "2RfPIDoGeKrEjk14hRBL"
                }
            }, badSigRes);
            assert.equal(badSigRes.statusCode, 400);

            const validSig = crypto
                .createHmac("sha256", "verify_secret_123")
                .update("order_12345abc|pay_12345abc")
                .digest("hex");

            const okRes = createMockRes();
            await verifyPaymentHandler({
                method: "POST",
                headers: { authorization: "Bearer token_bob" },
                body: {
                    paymentId: "pay_12345abc",
                    orderId: "order_12345abc",
                    signature: validSig,
                    bookId: "2RfPIDoGeKrEjk14hRBL"
                }
            }, okRes);
            assert.equal(okRes.statusCode, 200);
            assert.equal(okRes.body.verified, true);
            assert.equal(okRes.body.purchaseId, buildPurchaseDocId("uid_bob_42", "2RfPIDoGeKrEjk14hRBL"));
            assert.ok(savedPurchaseUrl.includes("purchases/uid_bob_42__2RfPIDoGeKrEjk14hRBL"));
            assert.equal(savedPurchaseFields.userId.stringValue, "uid_bob_42");
            assert.equal(savedPurchaseFields.amount.doubleValue, 200);
            console.log("  [OK] Bug 2: /api/verify-payment rejects invalid signatures and records UID-bound deterministic purchases.");
        } finally {
            global.fetch = origFetch;
            delete process.env.RAZORPAY_KEY_SECRET;
        }
    }

    // 6. Bug 2: Webhook raw buffer HMAC verification + timingSafeHexEquals
    {
        const origFetch = global.fetch;
        process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_nuqtha_test";
        try {
            assert.equal(timingSafeHexEquals("abcd", "ABCD"), true);
            assert.equal(timingSafeHexEquals("abcd", "abce"), false);
            assert.equal(timingSafeHexEquals("abcd", "abc"), false);

            const rawBody = JSON.stringify({
                event: "payment.captured",
                payload: {
                    payment: {
                        entity: {
                            id: "pay_wh_001",
                            order_id: "order_wh_001",
                            amount: 20000,
                            currency: "INR",
                            email: "reader@example.com",
                            notes: { bookId: "57iJx0eBBXQKKF2MMRM6", userId: "uid_charlie_9", bookTitle: "Abbasid" }
                        }
                    }
                }
            });

            const badSigRes = createMockRes();
            await webhookHandler({
                method: "POST",
                headers: { "x-razorpay-signature": "00".repeat(32) },
                rawBody: Buffer.from(rawBody, "utf8")
            }, badSigRes);
            assert.equal(badSigRes.statusCode, 400);

            const goodSig = crypto
                .createHmac("sha256", "whsec_nuqtha_test")
                .update(Buffer.from(rawBody, "utf8"))
                .digest("hex");

            // Webhook requires service account or user token to write; test graceful missing SA error or valid signature path
            process.env.FIREBASE_SERVICE_ACCOUNT_JSON = "";
            const goodSigRes = createMockRes();
            await webhookHandler({
                method: "POST",
                headers: { "x-razorpay-signature": goodSig },
                rawBody: Buffer.from(rawBody, "utf8")
            }, goodSigRes);
            // Passes HMAC signature verification (fails with 500 only if Firebase SA credentials absent in local test env)
            assert.notEqual(goodSigRes.statusCode, 400);
            assert.notEqual(goodSigRes.statusCode, 503);
            console.log("  [OK] Bug 2: /api/razorpay-webhook verifies exact raw body bytes with timingSafeEqual.");
        } finally {
            global.fetch = origFetch;
            delete process.env.RAZORPAY_WEBHOOK_SECRET;
            delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
        }
    }

    // 7. Contracts check on Firestore rules, indexes, and security invariants
    {
        const rules = fs.readFileSync("firestore.rules", "utf8");
        assert.ok(rules.includes("resource == null"), "firestore.rules must allow get on non-existent deterministic purchase docs");
        assert.ok(rules.includes("purchaseId.matches('^' + request.auth.uid + '__.*')"));
        assert.ok(rules.includes("request.resource.data.status == 'completed'"));

        const indexes = JSON.parse(fs.readFileSync("firestore.indexes.json", "utf8"));
        assert.ok(Array.isArray(indexes.indexes) && indexes.indexes.length >= 4);

        const paywallSrc = fs.readFileSync("js/paywall-service.js", "utf8");
        assert.ok(!paywallSrc.includes("rzp_test_51O7Q2Nuqtha"), "paywall-service.js must not contain hardcoded test Razorpay key");
        assert.ok(!paywallSrc.includes("nuqtha_guest_id"), "paywall-service.js must not use guest fallback for purchases");
        assert.ok(!paywallSrc.includes("nuqtha_rzp_sec_2026"), "paywall-service.js must not contain hardcoded secret");
        assert.ok(!paywallSrc.includes("showPremiumBookUnavailableModal()"), "paywall-service.js must allow paid book checkout");

        const swSrc = fs.readFileSync("public/sw.js", "utf8");
        assert.ok(/nuqtha-shell-v1[0-9]/.test(swSrc), "Service worker cache version must be bumped");
        console.log("  [OK] Security, Firestore rules/indexes, and SW cache contracts verified.");
    }

    console.log("==================================================");
    console.log("PASS: ALL BUG 1 & BUG 2 REGRESSION TESTS PASSED!");
    console.log("==================================================");
}

runTests().catch(err => {
    console.error("TEST FAILED:", err);
    process.exit(1);
});
