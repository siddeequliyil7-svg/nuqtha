/**
 * Regression tests for Firebase ID token handoff & server-side verification:
 * - Resiliency when VITE_FIREBASE_API_KEY / FIREBASE_API_KEY is typo'd (API_KEY_INVALID)
 *   or HTTP-referrer-blocked on server-side Identity Toolkit lookup.
 * - Non-secret structured diagnostic logging on verification failure.
 * - Genuine invalid/expired user ID tokens still fail cleanly with 401.
 * - Frontend paywall-service awaits firebaseUser.getIdToken(true) cleanly.
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import createOrderHandler from "../api/create-order.js";
import {
    DEFAULT_FIREBASE_WEB_API_KEY,
    getServerFirebaseApiKeyCandidates,
    verifyFirebaseIdToken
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

function createFakeJwt(payloadObj) {
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
    return `${header}.${payload}.fakesig123`;
}

async function runTests() {
    console.log("==================================================");
    console.log("RUNNING FIREBASE TOKEN HANDOFF & VERIFY TESTS");
    console.log("==================================================");

    const origEnv = {
        FIREBASE_API_KEY: process.env.FIREBASE_API_KEY,
        VITE_FIREBASE_API_KEY: process.env.VITE_FIREBASE_API_KEY,
        NEXT_PUBLIC_FIREBASE_API_KEY: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
        RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
        RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET
    };
    const origFetch = global.fetch;
    const origWarn = console.warn;
    const origError = console.error;
    const origInfo = console.info;

    const restoreAll = () => {
        global.fetch = origFetch;
        console.warn = origWarn;
        console.error = origError;
        console.info = origInfo;
        for (const [k, v] of Object.entries(origEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    };

    try {
        // 1. Typo'd VITE_FIREBASE_API_KEY (400 API_KEY_INVALID) falls back to verified key and creates order
        {
            delete process.env.FIREBASE_API_KEY;
            delete process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
            process.env.VITE_FIREBASE_API_KEY = "AIzaSyBTKOmKuzOtgv-BY5jlgs7dNl62S9e3HE";
            process.env.RAZORPAY_KEY_ID = "rzp_live_test";
            process.env.RAZORPAY_KEY_SECRET = "rzp_secret_test";

            const candidates = getServerFirebaseApiKeyCandidates();
            assert.equal(candidates.length, 2);
            assert.equal(candidates[0].source, "VITE_FIREBASE_API_KEY");
            assert.equal(candidates[1].key, DEFAULT_FIREBASE_WEB_API_KEY);

            const fakeToken = createFakeJwt({
                aud: "nuqtha-c0900",
                iss: "https://securetoken.google.com/nuqtha-c0900",
                exp: Math.floor(Date.now() / 1000) + 3600
            });

            const warnLogs = [];
            const infoLogs = [];
            console.warn = (...args) => warnLogs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
            console.info = (...args) => infoLogs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));

            const attemptedKeys = [];
            global.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                    const keyParam = new URL(u).searchParams.get("key");
                    attemptedKeys.push(keyParam);
                    if (keyParam === "AIzaSyBTKOmKuzOtgv-BY5jlgs7dNl62S9e3HE") {
                        return new Response(
                            JSON.stringify({
                                error: {
                                    code: 400,
                                    message: "API key not valid. Please pass a valid API key.",
                                    status: "INVALID_ARGUMENT",
                                    details: [{ reason: "API_KEY_INVALID" }]
                                }
                            }),
                            { status: 400, headers: { "Content-Type": "application/json" } }
                        );
                    }
                    if (keyParam === DEFAULT_FIREBASE_WEB_API_KEY) {
                        return new Response(
                            JSON.stringify({
                                users: [{ localId: "uid_buyer_1", email: "buyer@example.com", emailVerified: true, displayName: "Buyer" }]
                            }),
                            { status: 200, headers: { "Content-Type": "application/json" } }
                        );
                    }
                }
                if (u.includes("firestore.googleapis.com")) {
                    return new Response(
                        JSON.stringify({
                            name: "projects/nuqtha-c0900/databases/(default)/documents/books/2RfPIDoGeKrEjk14hRBL",
                            fields: {
                                title: { stringValue: "ഉമവിയ്യ ഖിലാഫത്ത്" },
                                price: { integerValue: "200" },
                                isPremium: { booleanValue: true }
                            }
                        }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                if (u === "https://api.razorpay.com/v1/orders") {
                    const payload = JSON.parse(opts.body || "{}");
                    return new Response(
                        JSON.stringify({ id: "order_fallback_ok", amount: payload.amount, currency: "INR" }),
                        { status: 200, headers: { "Content-Type": "application/json" } }
                    );
                }
                throw new Error(`Unexpected fetch URL: ${u}`);
            };

            const res = createMockRes();
            await createOrderHandler(
                {
                    method: "POST",
                    headers: { authorization: `Bearer ${fakeToken}` },
                    body: {
                        bookId: "2RfPIDoGeKrEjk14hRBL",
                        buyerDetails: { name: "Buyer One", mobile: "9876543210", place: "Malappuram" }
                    }
                },
                res
            );

            assert.equal(res.statusCode, 200);
            assert.equal(res.body.orderId, "order_fallback_ok");
            assert.equal(res.body.amount, 200);
            assert.deepEqual(attemptedKeys, [
                "AIzaSyBTKOmKuzOtgv-BY5jlgs7dNl62S9e3HE",
                DEFAULT_FIREBASE_WEB_API_KEY
            ]);
            assert.equal(warnLogs.length, 1);
            assert.match(warnLogs[0], /API_KEY_INVALID/);
            assert.ok(!warnLogs[0].includes(fakeToken), "Logs must never leak user ID tokens");
            assert.ok(!warnLogs[0].includes("AIzaSyBTKOmKuzOtgv-BY5jlgs7dNl62S9e3HE"), "Logs must mask API keys");
            assert.equal(infoLogs.length, 1);
            console.log("  [OK] Typo'd VITE_FIREBASE_API_KEY triggers fallback key and completes /api/create-order cleanly.");
        }

        // 2. HTTP-referer-blocked FIREBASE_API_KEY (403 PERMISSION_DENIED) falls back cleanly
        {
            process.env.FIREBASE_API_KEY = "AIzaSyReferrerRestrictedKeyForBrowserOnly";
            delete process.env.VITE_FIREBASE_API_KEY;
            console.warn = () => {};
            console.info = () => {};

            const validToken = createFakeJwt({
                aud: "nuqtha-c0900",
                iss: "https://securetoken.google.com/nuqtha-c0900",
                exp: Math.floor(Date.now() / 1000) + 3600
            });

            global.fetch = async (url) => {
                const keyParam = new URL(String(url)).searchParams.get("key");
                if (keyParam === "AIzaSyReferrerRestrictedKeyForBrowserOnly") {
                    return new Response(
                        JSON.stringify({
                            error: {
                                code: 403,
                                message: "Requests from referer <empty> are blocked.",
                                status: "PERMISSION_DENIED",
                                details: [{ reason: "API_KEY_HTTP_REFERRER_BLOCKED" }]
                            }
                        }),
                        { status: 403, headers: { "Content-Type": "application/json" } }
                    );
                }
                return new Response(
                    JSON.stringify({ users: [{ localId: "uid_ref_ok", email: "ok@example.com", emailVerified: true }] }),
                    { status: 200, headers: { "Content-Type": "application/json" } }
                );
            };

            const verified = await verifyFirebaseIdToken({
                headers: { authorization: `Bearer ${validToken}` }
            });
            assert.equal(verified.uid, "uid_ref_ok");
            console.log("  [OK] Referrer-restricted FIREBASE_API_KEY falls back to verified key seamlessly.");
        }

        // 3. Genuine expired/invalid user ID token logs non-secret diagnostics and returns 401 without looping
        {
            delete process.env.FIREBASE_API_KEY;
            delete process.env.VITE_FIREBASE_API_KEY;
            const errorLogs = [];
            console.error = (...args) => errorLogs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));

            const expiredToken = createFakeJwt({
                aud: "wrong-project-id",
                iss: "https://securetoken.google.com/wrong-project-id",
                exp: Math.floor(Date.now() / 1000) - 120
            });

            let fetchCalls = 0;
            global.fetch = async () => {
                fetchCalls++;
                return new Response(
                    JSON.stringify({ error: { code: 400, message: "TOKEN_EXPIRED" } }),
                    { status: 400, headers: { "Content-Type": "application/json" } }
                );
            };

            await assert.rejects(
                () => verifyFirebaseIdToken({ headers: { authorization: `Bearer ${expiredToken}` } }),
                (err) => {
                    assert.equal(err.status, 401);
                    assert.equal(err.message, "Invalid or expired Firebase session. Please sign in again.");
                    return true;
                }
            );
            assert.equal(fetchCalls, 1, "Must NOT retry fallback keys on user token errors");
            assert.equal(errorLogs.length, 1);
            assert.match(errorLogs[0], /TOKEN_EXPIRED/);
            assert.match(errorLogs[0], /"projectIdMismatch":true/);
            assert.match(errorLogs[0], /"tokenExpired":true/);
            assert.ok(!errorLogs[0].includes(expiredToken), "Diagnostic logs must NEVER include raw ID token");
            console.log("  [OK] Genuine invalid/expired user ID token returns 401 immediately and logs non-secret diagnostics.");
        }

        // 4. Undefined/null Bearer string rejected cleanly with 401, body.idToken accepted if header missing
        {
            delete process.env.FIREBASE_API_KEY;
            delete process.env.VITE_FIREBASE_API_KEY;
            console.error = () => {};

            await assert.rejects(
                () => verifyFirebaseIdToken({ headers: { authorization: "Bearer undefined" } }),
                (err) => err.status === 401
            );

            const bodyJwt = createFakeJwt({
                aud: "nuqtha-c0900",
                iss: "https://securetoken.google.com/nuqtha-c0900",
                exp: Math.floor(Date.now() / 1000) + 3600
            });
            global.fetch = async () =>
                new Response(
                    JSON.stringify({ users: [{ localId: "uid_body_ok", email: "b@example.com", emailVerified: true }] }),
                    { status: 200, headers: { "Content-Type": "application/json" } }
                );

            const verifiedBody = await verifyFirebaseIdToken({ headers: {}, body: { idToken: bodyJwt } });
            assert.equal(verifiedBody.uid, "uid_body_ok");
            console.log("  [OK] Malformed 'Bearer undefined' rejected cleanly and body.idToken fallback works.");
        }

        // 5. Client paywall-service awaits getIdToken(true) and guards empty/undefined tokens before /api/create-order
        {
            const paywallSrc = fs.readFileSync(path.resolve("js/paywall-service.js"), "utf8");
            assert.match(paywallSrc, /firebaseUser\.getIdToken\(true\)/);
            assert.match(paywallSrc, /!idToken \|\| idToken === ["']undefined["'] \|\| idToken === ["']null["']/);
            assert.match(paywallSrc, /Authorization:\s*`Bearer \$\{idToken\}`/);
            console.log("  [OK] Client js/paywall-service.js awaits getIdToken(true), validates token, and sends Bearer header cleanly.");
        }
    } finally {
        restoreAll();
    }

    console.log("==================================================");
    console.log("PASS: ALL FIREBASE TOKEN HANDOFF & VERIFY TESTS PASSED!");
    console.log("==================================================");
}

runTests().catch((err) => {
    console.error("TEST FAILED:", err);
    process.exit(1);
});
