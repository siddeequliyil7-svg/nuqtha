/**
 * Verification tests for Razorpay server endpoint configuration checks,
 * cross-deployment env var resolution, and admin-only error detail gating.
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import createOrderHandler from "../api/create-order.js";
import verifyPaymentHandler from "../api/verify-payment.js";
import webhookHandler from "../api/razorpay-webhook.js";
import {
    getRazorpayServerConfig,
    isApprovedServerAdmin,
    readCleanEnv,
    readCleanEnvDetailed
} from "../js/server-firebase.js";

function createMockRes() {
    return {
        statusCode: 200,
        headers: {},
        body: null,
        ended: false,
        setHeader(name, value) {
            this.headers[String(name).toLowerCase()] = value;
            return this;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
        end(payload) {
            this.ended = true;
            if (payload !== undefined) this.body = payload;
            return this;
        }
    };
}

const ALL_RAZORPAY_ENV_KEYS = [
    "RAZORPAY_KEY_ID",
    "razorpay_key_id",
    "NEXT_PUBLIC_RAZORPAY_KEY_ID",
    "VITE_RAZORPAY_KEY_ID",
    "RAZORPAY_KEY",
    "NEXT_PUBLIC_RAZORPAY_KEY",
    "VITE_RAZORPAY_KEY",
    "RAZORPAY_ID",
    "NEXT_PUBLIC_RAZORPAY_ID",
    "VITE_RAZORPAY_ID",
    "RAZORPAY_API_KEY",
    "RAZORPAY_API_KEY_ID",
    "RAZORPAY_PUBLIC_KEY",
    "NEXT_PUBLIC_RAZORPAY_PUBLIC_KEY",
    "VITE_RAZORPAY_PUBLIC_KEY",
    "RAZORPAY_LIVE_KEY_ID",
    "RAZORPAY_TEST_KEY_ID",
    "RZP_KEY_ID",
    "RZP_KEY",
    "RAZORPAY_KEY_SECRET",
    "RAZORPAY_SECRET_KEY",
    "RAZORPAY_SECRET",
    "RAZORPAY_API_SECRET",
    "RAZORPAY_API_KEY_SECRET",
    "RAZORPAY_PRIVATE_KEY",
    "RAZORPAY_CLIENT_SECRET",
    "RAZORPAY_LIVE_KEY_SECRET",
    "RAZORPAY_LIVE_SECRET",
    "RAZORPAY_TEST_KEY_SECRET",
    "RAZORPAY_TEST_SECRET",
    "RZP_KEY_SECRET",
    "RZP_SECRET_KEY",
    "RZP_SECRET",
    "NEXT_PUBLIC_RAZORPAY_KEY_SECRET",
    "NEXT_PUBLIC_RAZORPAY_SECRET",
    "VITE_RAZORPAY_KEY_SECRET",
    "VITE_RAZORPAY_SECRET",
    "RAZORPAY_WEBHOOK_SECRET",
    "RAZORPAY_WEBHOOK_KEY_SECRET",
    "RAZORPAY_WEBHOOK",
    "RZP_WEBHOOK_SECRET",
    "RAZORPAY_WH_SECRET",
    "ADMIN_EMAILS",
    "NUQTHA_ADMIN_EMAILS"
];

function snapshotEnv() {
    const snap = {};
    for (const key of ALL_RAZORPAY_ENV_KEYS) {
        snap[key] = process.env[key];
    }
    return snap;
}

function restoreEnv(snap) {
    for (const key of ALL_RAZORPAY_ENV_KEYS) {
        if (snap[key] === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = snap[key];
        }
    }
}

function clearRazorpayEnv() {
    for (const key of ALL_RAZORPAY_ENV_KEYS) {
        delete process.env[key];
    }
}

async function runTests() {
    console.log("==================================================");
    console.log("RUNNING RAZORPAY SERVER CONFIG & ADMIN ERROR TESTS");
    console.log("==================================================");

    const origEnv = snapshotEnv();
    const origFetch = global.fetch;

    try {
        // 1. Clean env reading: strips quotes/whitespace, ignores .env.example placeholders, resolves aliases
        clearRazorpayEnv();
        process.env.RAZORPAY_KEY_ID = "MY_RAZORPAY_KEY_ID";
        process.env.RAZORPAY_KEY_SECRET = "YOUR_SECRET_HERE";
        process.env.RAZORPAY_WEBHOOK_SECRET = "  ";
        let cfg = getRazorpayServerConfig();
        assert.equal(cfg.hasCheckoutConfig, false, "Placeholder values must be treated as unconfigured");
        assert.equal(cfg.keyId, "");
        assert.equal(cfg.keySecret, "");
        assert.deepEqual(cfg.missingCheckoutVars, ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"]);
        assert.deepEqual(cfg.diagnostics.placeholderVars, ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"]);

        clearRazorpayEnv();
        process.env.VITE_RAZORPAY_KEY_ID = '  "rzp_live_alias_123" \n';
        process.env.RAZORPAY_SECRET = " 'rzp_sec_alias_456' ";
        cfg = getRazorpayServerConfig();
        assert.equal(cfg.keyId, "rzp_live_alias_123");
        assert.equal(cfg.keySecret, "rzp_sec_alias_456");
        assert.equal(cfg.webhookSecret, "rzp_sec_alias_456");
        assert.equal(cfg.hasCheckoutConfig, true);
        assert.equal(readCleanEnv(["VITE_RAZORPAY_KEY_ID"]), "rzp_live_alias_123");

        // 1b. Additional aliases, case-insensitive lookup, escaped quotes & KEY=value paste unwrapping
        clearRazorpayEnv();
        process.env.RAZORPAY_KEY = '\\"rzp_live_keyalias\\"';
        process.env.RAZORPAY_SECRET_KEY = "RAZORPAY_KEY_SECRET=rzp_sec_pasted_789";
        cfg = getRazorpayServerConfig();
        assert.equal(cfg.keyId, "rzp_live_keyalias");
        assert.equal(cfg.keySecret, "rzp_sec_pasted_789");
        assert.equal(cfg.diagnostics.matchedKeyIdVar, "RAZORPAY_KEY");
        assert.equal(cfg.diagnostics.matchedKeySecretVar, "RAZORPAY_SECRET_KEY");

        clearRazorpayEnv();
        process.env.VITE_RAZORPAY_KEY = "rzp_live_vitekey";
        process.env.VITE_RAZORPAY_KEY_SECRET = "rzp_sec_vitesecret";
        cfg = getRazorpayServerConfig();
        assert.equal(cfg.keyId, "rzp_live_vitekey");
        assert.equal(cfg.keySecret, "rzp_sec_vitesecret");

        clearRazorpayEnv();
        process.env.razorpay_key_id = "rzp_live_lowercase";
        process.env.RAZORPAY_LIVE_KEY_SECRET = "export RAZORPAY_KEY_SECRET='rzp_sec_live_only'";
        cfg = getRazorpayServerConfig();
        assert.equal(cfg.keyId, "rzp_live_lowercase");
        assert.equal(cfg.keySecret, "rzp_sec_live_only");
        assert.equal(cfg.hasCheckoutConfig, true);
        const detailedSecret = readCleanEnvDetailed(["RAZORPAY_KEY_SECRET", "RAZORPAY_LIVE_KEY_SECRET"]);
        assert.equal(detailedSecret.value, "rzp_sec_live_only");
        assert.equal(detailedSecret.matchedName, "RAZORPAY_LIVE_KEY_SECRET");
        console.log("  [OK] Env reader resolves all deployment aliases, lowercase keys, escaped quotes, and KEY=value pastes.");

        // 2. CORS OPTIONS preflight & no-store headers on payment routes
        clearRazorpayEnv();
        {
            const optOrderRes = createMockRes();
            await createOrderHandler({ method: "OPTIONS", headers: {} }, optOrderRes);
            assert.equal(optOrderRes.statusCode, 204);
            assert.equal(optOrderRes.headers["access-control-allow-origin"], "*");
            assert.match(optOrderRes.headers["access-control-allow-headers"], /Authorization/);
            assert.equal(optOrderRes.headers["cache-control"], "no-store, max-age=0");

            const optVerifyRes = createMockRes();
            await verifyPaymentHandler({ method: "OPTIONS", headers: {} }, optVerifyRes);
            assert.equal(optVerifyRes.statusCode, 204);
            assert.equal(optVerifyRes.headers["access-control-allow-origin"], "*");
            assert.equal(optVerifyRes.headers["cache-control"], "no-store, max-age=0");
            console.log("  [OK] OPTIONS CORS preflight and Cache-Control: no-store headers configured cleanly.");
        }

        // 3. Unauthenticated & non-admin callers NEVER receive internal env var names on 503
        clearRazorpayEnv();
        {
            const unauthOrderRes = createMockRes();
            await createOrderHandler(
                { method: "POST", headers: {}, body: { bookId: "2RfPIDoGeKrEjk14hRBL" } },
                unauthOrderRes
            );
            assert.equal(unauthOrderRes.statusCode, 503);
            assert.ok(unauthOrderRes.body?.error);
            assert.equal(unauthOrderRes.body?.code, "PAYMENT_GATEWAY_UNCONFIGURED");
            assert.equal(unauthOrderRes.body?.diagnostics?.gatewayConfigured, false);
            assert.ok(!/RAZORPAY_KEY_ID|RAZORPAY_KEY_SECRET|missing /i.test(JSON.stringify(unauthOrderRes.body)));

            const unauthVerifyRes = createMockRes();
            await verifyPaymentHandler({ method: "POST", headers: {}, body: {} }, unauthVerifyRes);
            assert.equal(unauthVerifyRes.statusCode, 503);
            assert.ok(!/RAZORPAY_KEY_SECRET|secret is not configured/i.test(unauthVerifyRes.body.error));

            const unauthWebhookRes = createMockRes();
            await webhookHandler({ method: "POST", headers: {}, body: "{}" }, unauthWebhookRes);
            assert.equal(unauthWebhookRes.statusCode, 503);
            assert.ok(!/RAZORPAY_WEBHOOK_SECRET|RAZORPAY_KEY_SECRET/i.test(unauthWebhookRes.body.error));
            console.log("  [OK] Unauthenticated 503 responses withhold internal env variable names across all 3 endpoints.");
        }

        // 4. Authenticated non-admin and unverified admin callers do NOT get internal env details
        {
            global.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                    const body = JSON.parse(opts.body || "{}");
                    if (body.idToken === "reader_token") {
                        return new Response(
                            JSON.stringify({
                                users: [{ localId: "u_reader", email: "reader@example.com", emailVerified: true }]
                            }),
                            { status: 200, headers: { "Content-Type": "application/json" } }
                        );
                    }
                    if (body.idToken === "unverified_admin_token") {
                        return new Response(
                            JSON.stringify({
                                users: [{ localId: "u_admin", email: "sayyidsalman314@gmail.com", emailVerified: false }]
                            }),
                            { status: 200, headers: { "Content-Type": "application/json" } }
                        );
                    }
                    if (body.idToken === "verified_admin_token") {
                        return new Response(
                            JSON.stringify({
                                users: [{ localId: "u_admin", email: "sayyidsalman314@gmail.com", emailVerified: true }]
                            }),
                            { status: 200, headers: { "Content-Type": "application/json" } }
                        );
                    }
                    return new Response(JSON.stringify({ error: { message: "INVALID_ID_TOKEN" } }), { status: 400 });
                }
                throw new Error(`Simulated upstream outage at ${u}`);
            };

            const readerOrderRes = createMockRes();
            await createOrderHandler(
                { method: "POST", headers: { authorization: "Bearer reader_token" }, body: { bookId: "book1" } },
                readerOrderRes
            );
            assert.equal(readerOrderRes.statusCode, 503);
            assert.ok(!/RAZORPAY_KEY_ID|RAZORPAY_KEY_SECRET/i.test(readerOrderRes.body.error));

            const unverifiedAdminRes = createMockRes();
            await createOrderHandler(
                {
                    method: "POST",
                    headers: { authorization: "Bearer unverified_admin_token" },
                    body: { bookId: "book1" }
                },
                unverifiedAdminRes
            );
            assert.equal(unverifiedAdminRes.statusCode, 503);
            assert.ok(!/RAZORPAY_KEY_ID|RAZORPAY_KEY_SECRET/i.test(unverifiedAdminRes.body.error));

            // Verified admin receives actionable env configuration diagnostic
            const adminOrderRes = createMockRes();
            await createOrderHandler(
                {
                    method: "POST",
                    headers: { authorization: "Bearer verified_admin_token" },
                    body: { bookId: "book1" }
                },
                adminOrderRes
            );
            assert.equal(adminOrderRes.statusCode, 503);
            assert.match(adminOrderRes.body.error, /RAZORPAY_KEY_ID/);
            assert.match(adminOrderRes.body.error, /RAZORPAY_KEY_SECRET/);

            const adminVerifyRes = createMockRes();
            await verifyPaymentHandler(
                { method: "POST", headers: { authorization: "Bearer verified_admin_token" }, body: {} },
                adminVerifyRes
            );
            assert.equal(adminVerifyRes.statusCode, 503);
            assert.match(adminVerifyRes.body.error, /RAZORPAY_KEY_SECRET/);

            // Single missing key reports only the missing variable to admin
            process.env.RAZORPAY_KEY_ID = "rzp_live_only_id";
            const adminMissingSecretRes = createMockRes();
            await createOrderHandler(
                {
                    method: "POST",
                    headers: { authorization: "Bearer verified_admin_token" },
                    body: { bookId: "book1" }
                },
                adminMissingSecretRes
            );
            assert.equal(adminMissingSecretRes.statusCode, 503);
            assert.ok(!adminMissingSecretRes.body.error.includes("RAZORPAY_KEY_ID"));
            assert.match(adminMissingSecretRes.body.error, /RAZORPAY_KEY_SECRET/);

            assert.equal(isApprovedServerAdmin({ email: "aboobakersiddeequliyil@gmail.com", emailVerified: true }), true);
            assert.equal(isApprovedServerAdmin({ email: "reader@example.com", emailVerified: true }), false);
            console.log("  [OK] Admin-only diagnostic details preserved while non-admin & unverified callers remain protected.");

            // 5. With valid keys configured: malformed JSON returns 400 cleanly (not 500),
            //    and unexpected 500s are sanitized for non-admins but detailed for admins
            process.env.RAZORPAY_KEY_ID = "rzp_live_configured";
            process.env.RAZORPAY_KEY_SECRET = "rzp_sec_configured";

            const badJsonOrderRes = createMockRes();
            await createOrderHandler(
                {
                    method: "POST",
                    headers: { authorization: "Bearer reader_token" },
                    body: "{broken-json"
                },
                badJsonOrderRes
            );
            assert.equal(badJsonOrderRes.statusCode, 400);
            assert.match(badJsonOrderRes.body.error, /Invalid JSON/i);

            const badJsonVerifyRes = createMockRes();
            await verifyPaymentHandler(
                {
                    method: "POST",
                    headers: { authorization: "Bearer reader_token" },
                    body: "{broken-json"
                },
                badJsonVerifyRes
            );
            assert.equal(badJsonVerifyRes.statusCode, 400);
            assert.match(badJsonVerifyRes.body.error, /Invalid JSON/i);

            // Simulate Razorpay /v1/orders upstream failure with non-JSON response -> 502 (clean JSON)
            global.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                    const body = JSON.parse(opts.body || "{}");
                    const isReader = body.idToken === "reader_token";
                    return new Response(
                        JSON.stringify({
                            users: [
                                {
                                    localId: isReader ? "u_reader" : "u_admin",
                                    email: isReader ? "reader@example.com" : "sayyidsalman314@gmail.com",
                                    emailVerified: true
                                }
                            ]
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                if (u.includes("firestore.googleapis.com")) {
                    return new Response(
                        JSON.stringify({
                            name: "projects/nuqtha/databases/(default)/documents/books/book1",
                            fields: {
                                title: { stringValue: "ഉമവിയ്യ ഖിലാഫത്ത്" },
                                price: { integerValue: "200" },
                                isPremium: { booleanValue: true }
                            }
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                if (u.includes("api.razorpay.com/v1/orders")) {
                    return new Response("<html>Bad Gateway</html>", {
                        status: 502,
                        headers: { "Content-Type": "text/html" }
                    });
                }
                throw new Error(`Unexpected fetch URL: ${u}`);
            };

            const rzpHtmlFailureRes = createMockRes();
            await createOrderHandler(
                {
                    method: "POST",
                    headers: { authorization: "Bearer reader_token" },
                    body: {
                        bookId: "book1",
                        buyerDetails: { name: "Reader One", mobile: "9876543210", place: "Tirur", district: "മലപ്പുറം" }
                    }
                },
                rzpHtmlFailureRes
            );
            assert.equal(rzpHtmlFailureRes.statusCode, 502);
            assert.equal(rzpHtmlFailureRes.body.error, "Unable to create payment order with Razorpay.");

            // Simulate unexpected network crash calling Razorpay -> non-admin gets sanitized 500, admin gets raw error
            global.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                    const body = JSON.parse(opts.body || "{}");
                    const isReader = body.idToken === "reader_token";
                    return new Response(
                        JSON.stringify({
                            users: [
                                {
                                    localId: isReader ? "u_reader" : "u_admin",
                                    email: isReader ? "reader@example.com" : "sayyidsalman314@gmail.com",
                                    emailVerified: true
                                }
                            ]
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                if (u.includes("firestore.googleapis.com")) {
                    return new Response(
                        JSON.stringify({
                            name: "projects/nuqtha/databases/(default)/documents/books/book1",
                            fields: {
                                title: { stringValue: "ഉമവിയ്യ ഖിലാഫത്ത്" },
                                price: { integerValue: "200" },
                                isPremium: { booleanValue: true }
                            }
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                if (u.includes("api.razorpay.com/v1/orders")) {
                    throw new Error("Razorpay upstream socket hang up");
                }
                throw new Error(`Unexpected fetch URL: ${u}`);
            };

            const reader500Res = createMockRes();
            await createOrderHandler(
                {
                    method: "POST",
                    headers: { authorization: "Bearer reader_token" },
                    body: {
                        bookId: "book1",
                        buyerDetails: { name: "Reader One", mobile: "9876543210", place: "Tirur" }
                    }
                },
                reader500Res
            );
            assert.equal(reader500Res.statusCode, 500);
            assert.ok(!/socket hang up/i.test(reader500Res.body.error));
            assert.match(reader500Res.body.error, /temporarily unavailable/i);

            const admin500Res = createMockRes();
            await createOrderHandler(
                {
                    method: "POST",
                    headers: { authorization: "Bearer verified_admin_token" },
                    body: {
                        bookId: "book1",
                        buyerDetails: { name: "Admin Reader", mobile: "9876543210", place: "Tirur" }
                    }
                },
                admin500Res
            );
            assert.equal(admin500Res.statusCode, 500);
            assert.match(admin500Res.body.error, /socket hang up/i);

            // 5b. Merged book ID / bookSlug / alternateBookIds resolves authoritative ₹200 price and returns 200
            let capturedRzpAuthHeader = "";
            let capturedRzpBody = null;
            global.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                    return new Response(
                        JSON.stringify({
                            users: [{ localId: "u_reader", email: "reader@example.com", emailVerified: true, displayName: "Reader" }]
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                if (u.includes("/documents/books/2RfPIDoGeKrEjk14hRBL")) {
                    return new Response(
                        JSON.stringify({
                            name: "projects/nuqtha/databases/(default)/documents/books/2RfPIDoGeKrEjk14hRBL",
                            fields: {
                                title: { stringValue: "ഉമവിയ്യ ഖിലാഫത്ത്" },
                                price: { integerValue: "200" },
                                isPremium: { booleanValue: true }
                            }
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                if (u.includes("firestore.googleapis.com")) {
                    return new Response(JSON.stringify({ error: { status: "NOT_FOUND" } }), {
                        status: 404,
                        headers: { "Content-Type": "application/json" }
                    });
                }
                if (u === "https://api.razorpay.com/v1/orders") {
                    capturedRzpAuthHeader = opts.headers?.Authorization || "";
                    capturedRzpBody = JSON.parse(opts.body || "{}");
                    return new Response(
                        JSON.stringify({
                            id: "order_merged_200",
                            amount: capturedRzpBody.amount,
                            currency: "INR"
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                throw new Error(`Unexpected fetch URL: ${u}`);
            };

            const mergedBookRes = createMockRes();
            await createOrderHandler(
                {
                    method: "POST",
                    headers: { authorization: "Bearer reader_token" },
                    body: {
                        bookId: "legacy_article_book_id",
                        bookSlug: "umaviyya-khilaaphathth",
                        alternateBookIds: ["legacy_article_book_id", "2RfPIDoGeKrEjk14hRBL"],
                        buyerDetails: { name: "Reader One", mobile: "+91 9876543210", place: "Kozhikode" }
                    }
                },
                mergedBookRes
            );
            assert.equal(mergedBookRes.statusCode, 200);
            assert.equal(mergedBookRes.body.orderId, "order_merged_200");
            assert.equal(mergedBookRes.body.amount, 200);
            assert.equal(mergedBookRes.body.amountPaise, 20000);
            assert.equal(mergedBookRes.body.keyId, "rzp_live_configured");
            assert.equal(
                capturedRzpAuthHeader,
                `Basic ${Buffer.from("rzp_live_configured:rzp_sec_configured").toString("base64")}`
            );
            assert.equal(capturedRzpBody.amount, 20000);
            console.log("  [OK] Merged bookId/bookSlug/alternateBookIds resolves ₹200 authoritatively and returns 200 order payload.");

            // 5c. Whitespace/newline trimming, mode pairing, Key-ID-in-secret detection, and Razorpay 401 non-secret error handling
            clearRazorpayEnv();
            process.env.RAZORPAY_TEST_KEY_ID = "  rzp_test_mode123\r\n ";
            process.env.RAZORPAY_LIVE_KEY_SECRET = "live_secret_ignored_for_test_key";
            process.env.RAZORPAY_TEST_KEY_SECRET = "test_secret_paired_456\n";
            cfg = getRazorpayServerConfig();
            assert.equal(cfg.keyId, "rzp_test_mode123");
            assert.equal(cfg.keySecret, "test_secret_paired_456");
            assert.equal(cfg.diagnostics.keyIdMode, "test");
            assert.equal(cfg.diagnostics.hasValidCredentialPair, true);

            // Detect when RAZORPAY_KEY_SECRET accidentally contains the Key ID (rzp_live_...)
            clearRazorpayEnv();
            process.env.VITE_RAZORPAY_KEY_ID = "rzp_live_duplicateKeyId";
            process.env.RAZORPAY_KEY_SECRET = "rzp_live_duplicateKeyId";
            cfg = getRazorpayServerConfig();
            assert.equal(cfg.diagnostics.secretMatchesKeyId, true);
            assert.equal(cfg.diagnostics.secretLooksLikeKeyId, true);
            assert.equal(cfg.diagnostics.hasValidCredentialPair, false);

            const rzp401Logs = [];
            const origConsoleError = console.error;
            console.error = (...args) => rzp401Logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
            try {
                global.fetch = async (url, opts = {}) => {
                    const u = String(url);
                    if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                        const body = JSON.parse(opts.body || "{}");
                        const isReader = body.idToken === "reader_token";
                        return new Response(
                            JSON.stringify({
                                users: [{
                                    localId: isReader ? "u_reader" : "u_admin",
                                    email: isReader ? "reader@example.com" : "sayyidsalman314@gmail.com",
                                    emailVerified: true
                                }]
                            }),
                            { status: 200, headers: { "Content-Type": "application/json" } }
                        );
                    }
                    if (u.includes("firestore.googleapis.com")) {
                        return new Response(
                            JSON.stringify({
                                name: "projects/nuqtha/databases/(default)/documents/books/book1",
                                fields: { title: { stringValue: "ഉമവിയ്യ ഖിലാഫത്ത്" }, price: { integerValue: "200" }, isPremium: { booleanValue: true } }
                            }),
                            { status: 200, headers: { "Content-Type": "application/json" } }
                        );
                    }
                    if (u === "https://api.razorpay.com/v1/orders") {
                        return new Response(
                            JSON.stringify({ error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed", reason: "authentication_failed" } }),
                            { status: 401, headers: { "Content-Type": "application/json" } }
                        );
                    }
                    throw new Error(`Unexpected fetch URL: ${u}`);
                };

                const dupReaderRes = createMockRes();
                await createOrderHandler(
                    { method: "POST", headers: { authorization: "Bearer reader_token" }, body: { bookId: "book1" } },
                    dupReaderRes
                );
                assert.equal(dupReaderRes.statusCode, 503);
                assert.equal(dupReaderRes.body.code, "RAZORPAY_AUTH_MISCONFIGURED");
                assert.ok(!/RAZORPAY_KEY_SECRET|rzp_live_duplicateKeyId/.test(JSON.stringify(dupReaderRes.body)));

                const dupAdminRes = createMockRes();
                await createOrderHandler(
                    { method: "POST", headers: { authorization: "Bearer verified_admin_token" }, body: { bookId: "book1" } },
                    dupAdminRes
                );
                assert.equal(dupAdminRes.statusCode, 503);
                assert.equal(dupAdminRes.body.code, "RAZORPAY_INVALID_CREDENTIAL_PAIR");
                assert.match(dupAdminRes.body.error, /RAZORPAY_KEY_SECRET contains a Key ID/);

                // Razorpay upstream 401 logs non-secret diagnostics (never keySecret) and returns clear 502 RAZORPAY_AUTH_FAILED
                clearRazorpayEnv();
                process.env.RAZORPAY_KEY_ID = "rzp_live_realKeyPrefix";
                process.env.RAZORPAY_KEY_SECRET = "wrong_secret_value_never_logged";
                rzp401Logs.length = 0;

                const reader401Res = createMockRes();
                await createOrderHandler(
                    {
                        method: "POST",
                        headers: { authorization: "Bearer reader_token" },
                        body: {
                            bookId: "book1",
                            buyerDetails: { name: "Reader One", mobile: "9876543210", place: "Tirur" }
                        }
                    },
                    reader401Res
                );
                assert.equal(reader401Res.statusCode, 502);
                assert.equal(reader401Res.body.code, "RAZORPAY_AUTH_FAILED");
                assert.ok(!/wrong_secret_value_never_logged|rzp_live_realKeyPrefix/.test(JSON.stringify(reader401Res.body)));

                const admin401Res = createMockRes();
                await createOrderHandler(
                    {
                        method: "POST",
                        headers: { authorization: "Bearer verified_admin_token" },
                        body: {
                            bookId: "book1",
                            buyerDetails: { name: "Admin Reader", mobile: "9876543210", place: "Tirur" }
                        }
                    },
                    admin401Res
                );
                assert.equal(admin401Res.statusCode, 502);
                assert.equal(admin401Res.body.code, "RAZORPAY_AUTH_FAILED");
                assert.match(admin401Res.body.error, /HTTP 401/);
                assert.ok(!JSON.stringify(admin401Res.body).includes("wrong_secret_value_never_logged"));

                assert.ok(rzp401Logs.length >= 1);
                assert.match(rzp401Logs[0], /"status":401/);
                assert.match(rzp401Logs[0], /"keyIdPrefix":"rzp_live_rea"/);
                assert.match(rzp401Logs[0], /"keySecretLength":31/);
                assert.ok(!rzp401Logs[0].includes("wrong_secret_value_never_logged"), "Logs must NEVER include keySecret");
            } finally {
                console.error = origConsoleError;
            }
            console.log("  [OK] Credential trimming, mode pairing, Key-ID-in-secret check, and non-secret 401 diagnostics verified.");

            console.log("  [OK] Malformed JSON (400), Razorpay non-JSON response (502), and sanitized vs admin 500 errors verified.");
        }

        // 6. Client paywall-service non-JSON & cache: "no-store" contract check
        {
            const paywallSrc = fs.readFileSync(path.resolve("js/paywall-service.js"), "utf8");
            assert.match(paywallSrc, /fetch\(["']\/api\/create-order["'],\s*\{[\s\S]*cache:\s*["']no-store["']/);
            assert.match(paywallSrc, /orderRes\.text\(\)/);
            assert.match(paywallSrc, /\/api\/create-order failed[\s\S]*JSON\.stringify\(/);
            assert.match(paywallSrc, /fetch\(["']\/api\/verify-payment["'],\s*\{[\s\S]*cache:\s*["']no-store["']/);
            assert.match(paywallSrc, /verifyRes\.text\(\)/);
            console.log("  [OK] Client paywall-service safely parses .text() responses, enforces cache: 'no-store', and logs readable diagnostics.");
        }
    } finally {
        global.fetch = origFetch;
        restoreEnv(origEnv);
    }

    console.log("==================================================");
    console.log("PASS: ALL RAZORPAY SERVER CONFIG TESTS PASSED!");
    console.log("==================================================");
}

runTests().catch((err) => {
    console.error("TEST FAILED:", err);
    process.exit(1);
});
