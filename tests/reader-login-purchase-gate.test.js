/**
 * Comprehensive integration & regression tests for NUQTHA Reader Login, Verification,
 * Book Purchase Gate, "എന്റെ പുസ്തകങ്ങൾ" Profile List, Server Verification Enforcement,
 * Firestore Rules, and One-Tap Native PWA Install.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";
import resolveLoginHandler, { __resetResolveLoginRateLimits } from "../api/resolve-login.js";
import createOrderHandler from "../api/create-order.js";
import verifyPaymentHandler from "../api/verify-payment.js";
import getChapterHandler from "../api/get-chapter.js";
import { initInstall, installNow, offerPostAuthInstall, showInstallItem } from "../src/install.js";

async function loadClientModulesWithMockedFirebase() {
    const firebaseStub = `
        export const app = { name: "[DEFAULT]" };
        export const db = { __mockDb: true };
        export const doc = (...segs) => ({ path: segs.slice(1).join("/"), id: segs[segs.length - 1] });
        export const collection = (_db, name) => ({ path: name });
        export const query = (...args) => ({ args });
        export const where = (...args) => ({ args });
        export const limit = (n) => ({ n });
        export const orderBy = (...args) => ({ args });
        export const startAfter = (...args) => ({ args });
        export const increment = (n) => ({ __increment: n });
        export const addDoc = async () => ({ id: "mock_doc" });
        export const updateDoc = async () => {};
        export const deleteDoc = async () => {};
        export const writeBatch = () => ({ set: () => {}, update: () => {}, delete: () => {}, commit: async () => {} });
        export const getDocsFromCache = async () => ({ empty: true, docs: [] });
        export const serverTimestamp = () => ({ __serverTimestamp: true });
        export const onSnapshot = () => () => {};
        export const uploadImageDataUrl = async () => "";
        export const getDoc = async (ref) => {
            if (globalThis.__MOCK_FIRESTORE_GET_DOC__) {
                return await globalThis.__MOCK_FIRESTORE_GET_DOC__(ref);
            }
            return { exists: () => false, data: () => null };
        };
        export const getDocs = async (q) => {
            if (globalThis.__MOCK_FIRESTORE_GET_DOCS__) {
                return await globalThis.__MOCK_FIRESTORE_GET_DOCS__(q);
            }
            return { empty: true, docs: [] };
        };
        export const setDoc = async (ref, data) => {
            if (globalThis.__MOCK_FIRESTORE_SET_DOC__) {
                return await globalThis.__MOCK_FIRESTORE_SET_DOC__(ref, data);
            }
        };
    `;
    const authCdnStub = `
        export const getAuth = () => (globalThis.__MOCK_FIREBASE_AUTH__ || { currentUser: null, languageCode: "en" });
        export const setPersistence = async () => {};
        export const browserLocalPersistence = {};
        export const GoogleAuthProvider = function() {};
        export const signInWithPopup = async () => ({ user: null });
        export const signInWithRedirect = async () => {};
        export const getRedirectResult = async () => null;
        export const onAuthStateChanged = (_a, cb) => { cb(globalThis.__MOCK_FIREBASE_AUTH__?.currentUser || null); return () => {}; };
        export const signInWithEmailAndPassword = async (_a, email, pass) => globalThis.__MOCK_AUTH_ACTIONS__.signInWithEmailAndPassword(email, pass);
        export const createUserWithEmailAndPassword = async (_a, email, pass) => globalThis.__MOCK_AUTH_ACTIONS__.createUserWithEmailAndPassword(email, pass);
        export const signInWithCustomToken = async (_a, tok) => globalThis.__MOCK_AUTH_ACTIONS__.signInWithCustomToken(tok);
        export const sendEmailVerification = async (u) => globalThis.__MOCK_AUTH_ACTIONS__.sendEmailVerification(u);
        export const sendPasswordResetEmail = async (_a, email) => globalThis.__MOCK_AUTH_ACTIONS__.sendPasswordResetEmail(email);
        export const reload = async (u) => globalThis.__MOCK_AUTH_ACTIONS__.reload(u);
        export const updateProfile = async (u, upd) => Object.assign(u, upd);
        export const signOut = async () => {};
        export const deleteUser = async (u) => globalThis.__MOCK_AUTH_ACTIONS__.deleteUser(u);
    `;
    const firestoreCdnStub = `
        export const doc = (_db, col, id) => ({ path: col + "/" + id, col, id });
        export const serverTimestamp = () => ({ __serverTimestamp: true });
        export const runTransaction = async (_db, fn) => {
            const store = globalThis.__MOCK_TX_STORE__;
            const tx = {
                get: async (ref) => {
                    const has = store.has(ref.path);
                    return { exists: () => has, data: () => (has ? store.get(ref.path) : undefined) };
                },
                set: (ref, data) => {
                    store.set(ref.path, data);
                }
            };
            return await fn(tx);
        };
    `;

    const result = await esbuild.build({
        stdin: {
            contents: `
                export * as authSystem from "./js/auth-system.js";
                export * as authUi from "./js/auth-ui.js";
                export * as paywallService from "./js/paywall-service.js";
            `,
            resolveDir: process.cwd(),
            loader: "js"
        },
        bundle: true,
        write: false,
        format: "esm",
        plugins: [
            {
                name: "mock-firebase",
                setup(build) {
                    build.onResolve({ filter: /firebase-config\.js$/ }, () => ({
                        path: "firebase-config-stub",
                        namespace: "mock"
                    }));
                    build.onResolve({ filter: /^https:\/\/www\.gstatic\.com\/firebasejs\/.*firebase-auth\.js$/ }, () => ({
                        path: "firebase-auth-cdn-stub",
                        namespace: "mock"
                    }));
                    build.onResolve({ filter: /^https:\/\/www\.gstatic\.com\/firebasejs\/.*firebase-firestore\.js$/ }, () => ({
                        path: "firebase-firestore-cdn-stub",
                        namespace: "mock"
                    }));
                    build.onLoad({ filter: /.*/, namespace: "mock" }, (args) => {
                        if (args.path === "firebase-config-stub") return { contents: firebaseStub, loader: "js" };
                        if (args.path === "firebase-auth-cdn-stub") return { contents: authCdnStub, loader: "js" };
                        if (args.path === "firebase-firestore-cdn-stub") return { contents: firestoreCdnStub, loader: "js" };
                    });
                }
            }
        ]
    });

    const code = result.outputFiles[0].text;
    const modUrl = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
    return await import(modUrl);
}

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

function createMemoryStorage() {
    const map = new Map();
    return {
        getItem(k) { return map.has(k) ? map.get(k) : null; },
        setItem(k, v) { map.set(String(k), String(v)); },
        removeItem(k) { map.delete(String(k)); },
        clear() { map.clear(); }
    };
}

function createMiniDomEnv({ standalone = false, hasPrompt = true } = {}) {
    const listeners = new Map();
    const elements = [];

    const makeEl = (tag) => {
        const classes = new Set();
        const attrs = {};
        const el = {
            tagName: tag.toUpperCase(),
            get className() { return [...classes].join(" "); },
            set className(val) {
                classes.clear();
                String(val || "").split(/\s+/).filter(Boolean).forEach((n) => classes.add(n));
            },
            textContent: "",
            dataset: {},
            disabled: false,
            children: [],
            style: {},
            isConnected: false,
            classList: {
                add: (...c) => { c.forEach((n) => classes.add(n)); },
                remove: (...c) => { c.forEach((n) => classes.delete(n)); },
                toggle: (c, force) => {
                    const add = force === undefined ? !classes.has(c) : Boolean(force);
                    if (add) classes.add(c); else classes.delete(c);
                    return add;
                },
                contains: (c) => classes.has(c)
            },
            setAttribute: (k, v) => { attrs[k] = String(v); },
            getAttribute: (k) => attrs[k] ?? null,
            append: (...kids) => { kids.forEach((k) => { el.children.push(k); k.isConnected = true; }); },
            remove: () => {
                el.isConnected = false;
                const idx = elements.indexOf(el);
                if (idx >= 0) elements.splice(idx, 1);
            },
            closest: () => null,
            click: () => el.onclick?.()
        };
        return el;
    };

    const docMock = {
        readyState: "complete",
        visibilityState: "visible",
        body: {
            append: (el) => {
                el.isConnected = true;
                elements.push(el);
            }
        },
        createElement: makeEl,
        querySelectorAll: (selector) => {
            if (selector === ".pwa-card") {
                return elements.filter((e) => e.className.split(/\s+/).includes("pwa-card"));
            }
            if (selector === "[data-install]") {
                return elements.filter((e) => Object.prototype.hasOwnProperty.call(e.dataset, "install"));
            }
            return [];
        },
        addEventListener: (type, fn) => {
            if (!listeners.has(`doc:${type}`)) listeners.set(`doc:${type}`, []);
            listeners.get(`doc:${type}`).push(fn);
        },
        getElementById: () => null
    };

    const winMock = {
        location: { search: "", href: "https://nuqtha.vercel.app/" },
        matchMedia: (q) => ({ matches: standalone && q === "(display-mode: standalone)" }),
        addEventListener: (type, fn) => {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        dispatchEvent: (evt) => {
            for (const fn of listeners.get(evt.type) || []) {
                fn(evt);
            }
            return true;
        },
        setTimeout,
        clearTimeout
    };

    return {
        winMock,
        docMock,
        navMock: { userAgent: hasPrompt ? "Mozilla/5.0 (Linux; Android 14)" : "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", standalone },
        localStorage: createMemoryStorage(),
        makeButton: () => {
            const btn = makeEl("button");
            btn.dataset.install = "";
            elements.push(btn);
            return btn;
        },
        fireClickOnButton: async (btn) => {
            for (const fn of listeners.get("doc:click") || []) {
                await fn({
                    target: { closest: (sel) => (sel === "[data-install]" ? btn : null) },
                    preventDefault: () => {}
                });
            }
        },
        getCards: () => elements.filter((e) => e.className.split(/\s+/).includes("pwa-card"))
    };
}

async function runTests() {
    console.log("==================================================");
    console.log("RUNNING READER LOGIN, GATE & ONE-TAP INSTALL TESTS");
    console.log("==================================================");

    const { authSystem, authUi, paywallService } = await loadClientModulesWithMockedFirebase();

    // 1. Username rules, password validation, English Auth UI & atomic transaction signup
    {
        assert.equal(authSystem.normalizeUsername("  Salman_123.Nuq  "), "salman_123.nuq");
        assert.ok(authSystem.USERNAME_PATTERN.test("reader_01.ml"));
        assert.equal(authSystem.validateUsernameFormat("ab").valid, false);
        assert.equal(authSystem.validateUsernameFormat("bad space!").valid, false);
        assert.equal(authSystem.validateUsernameFormat("valid_user.99").valid, true);

        const weak = authSystem.evaluatePasswordStrength("1234567");
        assert.equal(weak.valid, false);
        assert.equal(weak.tone, "weak");

        const strong = authSystem.evaluatePasswordStrength("Nuqtha@2026");
        assert.equal(strong.valid, true);
        assert.ok(strong.score >= 2);

        assert.equal(authSystem.getFriendlyMalayalamAuthError({ code: "auth/wrong-password" }), authSystem.GENERIC_CREDENTIAL_ERROR);
        assert.equal(authSystem.getFriendlyMalayalamAuthError({ code: "auth/user-not-found" }), authSystem.GENERIC_CREDENTIAL_ERROR);
        assert.ok(authSystem.getFriendlyMalayalamAuthError({ code: "auth/email-already-in-use" }).includes("already exists"));
        assert.ok(authSystem.getFriendlyMalayalamAuthError({ code: "auth/network-request-failed" }).includes("Network connection"));

        const authCardMarkup = authUi.buildReaderAuthMarkup("test-card");
        assert.equal(/[\u0D00-\u0D7F]/.test(authCardMarkup), false, "Auth card UI must be 100% English with zero Malayalam");
        assert.ok(
            authCardMarkup.indexOf("New Account") > -1 &&
            authCardMarkup.indexOf("Login") > authCardMarkup.indexOf("New Account"),
            "New Account tab must appear before Login tab"
        );
        assert.ok(
            authCardMarkup.includes('aria-selected="true" class="auth-tab-btn') &&
            authCardMarkup.includes('data-auth-tab="signup"') &&
            authCardMarkup.includes('id="test-card-signup-form" class="auth-pane space-y-3.5"') &&
            authCardMarkup.includes('id="test-card-login-form" class="auth-pane hidden space-y-4"'),
            "New Account view must be the default active view"
        );
        assert.ok(
            authCardMarkup.includes("Username / Email") &&
            authCardMarkup.includes("Forgot password?") &&
            authCardMarkup.includes("Create Account") &&
            authCardMarkup.includes("Secure Sign In") &&
            authCardMarkup.includes("NUQTHA © 2026"),
            "Official card layout must include required English labels, CTAs, and footer"
        );

        // Assertions for Midnight Indigo & Champagne Gold visual redesign specifications
        assert.ok(authCardMarkup.includes('src="/icons/icon-192.png"'), "Header logo tile must load /icons/icon-192.png");
        assert.ok(authCardMarkup.includes("auth-fallback-icon"), "Header logo tile must include book SVG fallback container");
        assert.ok(authCardMarkup.includes("auth-header-logo-tile"), "Header logo tile class present");
        assert.ok(authCardMarkup.includes("var(--auth-gold)"), "Subtitle must use --auth-gold color");
        assert.ok(authCardMarkup.includes('role="tablist"'), "Tabs must have role='tablist'");
        assert.ok(authCardMarkup.includes('class="auth-tabs-pill"'), "Tabs must include sliding pill element");
        assert.ok(authCardMarkup.includes('class="auth-strength-meter'), "4-segment password strength meter present");
        assert.ok(authCardMarkup.includes('auth-strength-seg'), "Strength bar segments present");
        assert.ok(authCardMarkup.includes('auth-primary-btn'), "Primary buttons must use .auth-primary-btn class");
        assert.ok(authCardMarkup.includes('auth-btn-spinner'), "Primary buttons must include loading spinner");
        assert.ok(authCardMarkup.includes('autocomplete="new-password"'), "Signup password autocomplete='new-password'");
        assert.ok(authCardMarkup.includes('autocomplete="current-password"'), "Login password autocomplete='current-password'");
        assert.ok(authCardMarkup.includes('inputmode="email"'), "Signup email inputmode='email'");

        // Exercise registerReaderAccount with atomic runTransaction
        const origWindow = global.window;
        const origLocal = global.localStorage;
        global.window = { location: { pathname: "/book/test", search: "" } };
        global.localStorage = createMemoryStorage();
        globalThis.__MOCK_TX_STORE__ = new Map();
        const mockAuth = { currentUser: null, languageCode: "en" };
        globalThis.__MOCK_FIREBASE_AUTH__ = mockAuth;
        let verificationSentCount = 0;
        let rollbackDeleted = 0;
        let nextUid = 1;
        globalThis.__MOCK_AUTH_ACTIONS__ = {
            createUserWithEmailAndPassword: async (email) => {
                const user = { uid: `uid_reg_${nextUid++}`, email, emailVerified: false, displayName: "" };
                mockAuth.currentUser = user;
                return { user };
            },
            sendEmailVerification: async () => { verificationSentCount += 1; },
            deleteUser: async () => { rollbackDeleted += 1; mockAuth.currentUser = null; },
            signInWithEmailAndPassword: async () => ({ user: mockAuth.currentUser }),
            signInWithCustomToken: async () => ({ user: mockAuth.currentUser }),
            sendPasswordResetEmail: async () => {},
            reload: async (u) => u
        };

        try {
            const regRes = await authSystem.registerReaderAccount({
                name: "സൽമാൻ",
                username: "Reader_One",
                email: "reader1@example.com",
                password: "StrongPassword@1"
            });
            assert.equal(mockAuth.languageCode, "ml");
            assert.equal(verificationSentCount, 1);
            assert.equal(regRes.verificationSent, true);
            assert.equal(regRes.profile.username, "reader_one");
            assert.equal(regRes.profile.emailVerified, false);
            assert.equal(globalThis.__MOCK_TX_STORE__.get("usernames/reader_one")?.uid, regRes.profile.uid);

            // Duplicate username must fail atomically with USERNAME_TAKEN & delete orphan Auth user
            await assert.rejects(
                () => authSystem.registerReaderAccount({
                    name: "രണ്ടാമൻ",
                    username: "reader_one",
                    email: "reader2@example.com",
                    password: "StrongPassword@1"
                }),
                (err) => err.code === "USERNAME_TAKEN" && err.message.includes("not available")
            );
            assert.equal(rollbackDeleted, 1);
        } finally {
            global.window = origWindow;
            global.localStorage = origLocal;
        }

        const firestoreRules = fs.readFileSync("firestore.rules", "utf8");
        assert.ok(firestoreRules.includes("match /usernames/{username}"), "firestore.rules must protect usernames collection");
        assert.ok(firestoreRules.includes("allow update, delete: if false;"), "usernames docs must never be overwritten or deleted by clients");
        assert.ok(firestoreRules.includes("matches('^[a-z0-9_.]{3,20}$')"), "firestore.rules must enforce username format");
        console.log("  [OK] Username rules, atomic transaction signup/rollback, Malayalam verification, and strict Firestore rules verified.");
    }

    // 2. Server-side email_verified !== true rejection across create-order, verify-payment, and get-chapter
    {
        const origFetch = global.fetch;
        process.env.RAZORPAY_KEY_ID = "rzp_test_nuqtha_key";
        process.env.RAZORPAY_KEY_SECRET = "secret_test_nuqtha_123";

        try {
            global.fetch = async (url) => {
                const u = String(url);
                if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                    return new Response(JSON.stringify({
                        users: [{ localId: "uid_unverified", email: "newreader@example.com", emailVerified: false }]
                    }), { status: 200, headers: { "Content-Type": "application/json" } });
                }
                if (u.includes("firestore.googleapis.com") || u.includes("razorpay.com")) {
                    throw new Error("Should have rejected unverified user BEFORE book lookup or Razorpay call");
                }
                throw new Error(`Unexpected URL: ${u}`);
            };

            const rOrder = createMockRes();
            await createOrderHandler({
                method: "POST",
                headers: { authorization: "Bearer token_unverified" },
                body: { bookId: "2RfPIDoGeKrEjk14hRBL" }
            }, rOrder);
            assert.equal(rOrder.statusCode, 403);
            assert.equal(rOrder.body.code, "EMAIL_NOT_VERIFIED");

            const rVerify = createMockRes();
            await verifyPaymentHandler({
                method: "POST",
                headers: { authorization: "Bearer token_unverified" },
                body: { paymentId: "pay_1", orderId: "ord_1", signature: "sig_1", bookId: "2RfPIDoGeKrEjk14hRBL" }
            }, rVerify);
            assert.equal(rVerify.statusCode, 403);
            assert.equal(rVerify.body.code, "EMAIL_NOT_VERIFIED");

            const rChap = createMockRes();
            await getChapterHandler({
                method: "POST",
                headers: { authorization: "Bearer token_unverified" },
                body: { chapterId: "chap_1", bookId: "2RfPIDoGeKrEjk14hRBL" }
            }, rChap);
            assert.equal(rChap.statusCode, 403);
            assert.equal(rChap.body.code, "EMAIL_NOT_VERIFIED");

            // Verified user completes Razorpay TEST order & signature check
            global.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                    return new Response(JSON.stringify({
                        users: [{ localId: "uid_verified", email: "newreader@example.com", emailVerified: true }]
                    }), { status: 200, headers: { "Content-Type": "application/json" } });
                }
                if (u.includes("/documents/books/2RfPIDoGeKrEjk14hRBL")) {
                    return new Response(JSON.stringify({
                        name: "projects/nuqtha-c0900/databases/(default)/documents/books/2RfPIDoGeKrEjk14hRBL",
                        fields: { title: { stringValue: "ഉമവിയ്യ ഖിലാഫത്ത്" }, price: { integerValue: "200" }, isPremium: { booleanValue: true } }
                    }), { status: 200, headers: { "Content-Type": "application/json" } });
                }
                if (u === "https://api.razorpay.com/v1/orders") {
                    const p = JSON.parse(opts.body);
                    return new Response(JSON.stringify({ id: "order_TestVerified", amount: p.amount, currency: "INR" }), { status: 200 });
                }
                if (u.includes("/documents/purchases/")) {
                    return new Response(JSON.stringify({ name: "ok" }), { status: 200 });
                }
                throw new Error(`Unexpected URL: ${u}`);
            };

            const rOrderVerified = createMockRes();
            await createOrderHandler({
                method: "POST",
                headers: { authorization: "Bearer token_verified" },
                body: {
                    bookId: "2RfPIDoGeKrEjk14hRBL",
                    buyerDetails: { name: "Salman Reader", mobile: "9876543210", place: "Tirur", district: "മലപ്പുറം" }
                }
            }, rOrderVerified);
            assert.equal(rOrderVerified.statusCode, 200);
            assert.equal(rOrderVerified.body.keyId, "rzp_test_nuqtha_key");
            assert.equal(rOrderVerified.body.amount, 200);

            const sig = crypto.createHmac("sha256", "secret_test_nuqtha_123")
                .update("order_TestVerified|pay_Test1")
                .digest("hex");
            const rVerifyOk = createMockRes();
            await verifyPaymentHandler({
                method: "POST",
                headers: { authorization: "Bearer token_verified" },
                body: {
                    paymentId: "pay_Test1",
                    orderId: "order_TestVerified",
                    signature: sig,
                    bookId: "2RfPIDoGeKrEjk14hRBL"
                }
            }, rVerifyOk);
            assert.equal(rVerifyOk.statusCode, 200);
            assert.equal(rVerifyOk.body.verified, true);
            console.log("  [OK] Unverified users blocked (403); verified users complete Razorpay TEST order & signature check.");
        } finally {
            global.fetch = origFetch;
            delete process.env.RAZORPAY_KEY_ID;
            delete process.env.RAZORPAY_KEY_SECRET;
        }
    }

    // 3. Server-side /api/resolve-login (username -> customToken without exposing email, generic error, rate limit)
    {
        const origFetch = global.fetch;
        const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
        const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
        process.env.FIREBASE_CLIENT_EMAIL = "firebase-adminsdk-test@nuqtha-c0900.iam.gserviceaccount.com";
        process.env.FIREBASE_PRIVATE_KEY = privatePem;
        __resetResolveLoginRateLimits();

        try {
            global.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes("oauth2.googleapis.com/token")) {
                    return new Response(JSON.stringify({ access_token: "sa_mock_token", expires_in: 3600 }), { status: 200 });
                }
                if (u.includes("/documents/usernames/salman_reader")) {
                    return new Response(JSON.stringify({
                        name: "projects/nuqtha-c0900/databases/(default)/documents/usernames/salman_reader",
                        fields: { uid: { stringValue: "uid_salman_1" } }
                    }), { status: 200 });
                }
                if (u.includes("/documents/usernames/ghost_user")) {
                    return new Response(JSON.stringify({ error: { status: "NOT_FOUND" } }), { status: 404 });
                }
                if (u.includes("accounts:lookup")) {
                    return new Response(JSON.stringify({
                        users: [{ localId: "uid_salman_1", email: "hidden.reader@example.com" }]
                    }), { status: 200 });
                }
                if (u.includes("accounts:signInWithPassword")) {
                    const body = JSON.parse(opts.body);
                    if (body.email === "hidden.reader@example.com" && body.password === "CorrectPass123") {
                        return new Response(JSON.stringify({ localId: "uid_salman_1", idToken: "id_tok" }), { status: 200 });
                    }
                    return new Response(JSON.stringify({ error: { message: "INVALID_PASSWORD" } }), { status: 400 });
                }
                if (u.includes("/documents/login_rate_limits/")) {
                    return new Response(JSON.stringify({ error: { status: "NOT_FOUND" } }), { status: 404 });
                }
                throw new Error(`Unexpected URL in resolve-login test: ${u}`);
            };

            // Valid username login -> customToken returned, NO email leaked
            const resOk = createMockRes();
            await resolveLoginHandler({
                method: "POST",
                headers: { "x-forwarded-for": "203.0.113.10" },
                body: { action: "login", identifier: "Salman_Reader", password: "CorrectPass123" }
            }, resOk);
            assert.equal(resOk.statusCode, 200);
            assert.equal(resOk.body.mode, "customToken");
            assert.ok(typeof resOk.body.customToken === "string" && resOk.body.customToken.split(".").length === 3);
            assert.equal(resOk.body.email, undefined);
            assert.ok(!JSON.stringify(resOk.body).includes("hidden.reader@example.com"));

            // Wrong password -> generic credential error
            const resBadPass = createMockRes();
            await resolveLoginHandler({
                method: "POST",
                headers: { "x-forwarded-for": "203.0.113.10" },
                body: { action: "login", identifier: "salman_reader", password: "WrongPassword" }
            }, resBadPass);
            assert.equal(resBadPass.statusCode, 401);
            assert.equal(resBadPass.body.code, "INVALID_CREDENTIALS");

            // Unknown username -> same generic credential error (no enumeration)
            const resNoUser = createMockRes();
            await resolveLoginHandler({
                method: "POST",
                headers: { "x-forwarded-for": "203.0.113.10" },
                body: { action: "login", identifier: "ghost_user", password: "WrongPassword" }
            }, resNoUser);
            assert.equal(resNoUser.statusCode, 401);
            assert.equal(resNoUser.body.code, "INVALID_CREDENTIALS");
            assert.equal(resNoUser.body.error, resBadPass.body.error);

            // Rate limit after 10 attempts per 15 min
            __resetResolveLoginRateLimits();
            for (let i = 0; i < 10; i++) {
                const rAttempt = createMockRes();
                await resolveLoginHandler({
                    method: "POST",
                    headers: { "x-forwarded-for": "203.0.113.77" },
                    body: { action: "login", identifier: "ghost_user", password: "Bad" }
                }, rAttempt);
                assert.equal(rAttempt.statusCode, 401);
            }
            const rRateLimited = createMockRes();
            await resolveLoginHandler({
                method: "POST",
                headers: { "x-forwarded-for": "203.0.113.77" },
                body: { action: "login", identifier: "ghost_user", password: "Bad" }
            }, rRateLimited);
            assert.equal(rRateLimited.statusCode, 429);
            assert.ok(Number(rRateLimited.headers["retry-after"]) > 0);
            console.log("  [OK] /api/resolve-login custom token minting, email hiding, generic error, and 10/15min rate limit verified.");
        } finally {
            __resetResolveLoginRateLimits();
            global.fetch = origFetch;
            delete process.env.FIREBASE_CLIENT_EMAIL;
            delete process.env.FIREBASE_PRIVATE_KEY;
        }
    }

    // 4. Cross-device UID-bound purchase check (Device A purchase -> Device B fresh cache) + Admin bypass
    {
        const origWindow = global.window;
        const origLocal = global.localStorage;
        const origSession = global.sessionStorage;
        try {
            global.window = { location: { pathname: "/book/test", search: "" } };
            global.localStorage = createMemoryStorage();
            global.sessionStorage = createMemoryStorage();
            globalThis.__MOCK_FIRESTORE_GET_DOC__ = async (ref) => {
                if (ref.path === "purchases/uid_device_a__2RfPIDoGeKrEjk14hRBL") {
                    return {
                        exists: () => true,
                        data: () => ({ userId: "uid_device_a", bookId: "2RfPIDoGeKrEjk14hRBL", status: "completed", verified: true })
                    };
                }
                return { exists: () => false, data: () => null };
            };
            globalThis.__MOCK_FIRESTORE_GET_DOCS__ = async () => ({ empty: true, docs: [] });

            // Admin bypass works without purchase or emailVerified block
            const adminUser = { uid: "admin_uid", email: "sayyidsalman314@gmail.com", role: "admin" };
            assert.equal(paywallService.isUserAdmin(adminUser), true);
            global.localStorage.setItem("nuqtha_auth_user", JSON.stringify(adminUser));
            assert.equal(await paywallService.isUserUnlockedForBook({ id: "2RfPIDoGeKrEjk14hRBL", isPremium: true, price: 200 }), true);

            // Unverified reader locked out even if purchase existed
            global.localStorage.setItem("nuqtha_auth_user", JSON.stringify({ uid: "uid_device_a", emailVerified: false }));
            assert.equal(await paywallService.isUserUnlockedForBook({ id: "2RfPIDoGeKrEjk14hRBL", isPremium: true, price: 200 }), false);

            // Device B: fresh localStorage, same UID + emailVerified: true -> unlocked via Firestore UID doc
            global.localStorage = createMemoryStorage();
            global.localStorage.setItem("nuqtha_auth_user", JSON.stringify({ uid: "uid_device_a", emailVerified: true }));
            assert.equal(await paywallService.isUserUnlockedForBook({ id: "2RfPIDoGeKrEjk14hRBL", isPremium: true, price: 200 }), true);

            // Different UID on same browser -> locked
            global.localStorage.setItem("nuqtha_auth_user", JSON.stringify({ uid: "uid_other_user", emailVerified: true }));
            assert.equal(await paywallService.isUserUnlockedForBook({ id: "2RfPIDoGeKrEjk14hRBL", isPremium: true, price: 200 }), false);

            const adminHtml = fs.readFileSync("admin.html", "utf8");
            const adminJs = fs.readFileSync("admin.js", "utf8");
            const authSysSource = fs.readFileSync("js/auth-system.js", "utf8");
            assert.ok(
                adminJs.includes("signInWithEmailPassword") &&
                authSysSource.includes("export async function signInWithEmailPassword") &&
                authSysSource.includes("export async function signInWithGoogle") &&
                adminHtml.length > 1000,
                "Admin login must remain untouched"
            );

            const profileJs = fs.readFileSync("js/profile-dashboard.js", "utf8");
            assert.ok(profileJs.includes('id="profile-my-books-section"') && profileJs.includes("എന്റെ പുസ്തകങ്ങൾ"),
                "Profile dashboard must display എന്റെ പുസ്തകങ്ങൾ section");
            assert.ok(profileJs.includes('where("userId", "==", cleanUid)'),
                "Profile dashboard must query purchases by UID so unlocks sync across devices");
            console.log("  [OK] Admin bypass/login untouched, unverified client blocked, Device B UID-bound purchase unlock verified.");
        } finally {
            global.window = origWindow;
            global.localStorage = origLocal;
            global.sessionStorage = origSession;
        }
    }

    // 5. One-Tap Native PWA Install behavior
    {
        const origWin = global.window;
        const origDoc = global.document;
        const origNavDesc = Object.getOwnPropertyDescriptor(global, "navigator");
        const origLocal = global.localStorage;
        const setNav = (val) => Object.defineProperty(global, "navigator", { configurable: true, writable: true, value: val });

        try {
            const dom = createMiniDomEnv({ standalone: false, hasPrompt: true });
            global.window = dom.winMock;
            global.document = dom.docMock;
            setNav(dom.navMock);
            global.localStorage = dom.localStorage;

            const navInstallBtn = dom.makeButton();
            let promptCount = 0;
            const promptEvt = {
                type: "beforeinstallprompt",
                preventDefaultCalled: false,
                preventDefault() { this.preventDefaultCalled = true; },
                prompt() { promptCount += 1; return Promise.resolve(); },
                userChoice: Promise.resolve({ outcome: "dismissed" })
            };

            initInstall();
            assert.equal(showInstallItem(), false);
            assert.equal(navInstallBtn.classList.contains("hidden"), true);
            assert.equal(offerPostAuthInstall(), false);

            dom.winMock.dispatchEvent(promptEvt);
            assert.equal(promptEvt.preventDefaultCalled, true);
            assert.equal(showInstallItem(), true);
            assert.equal(navInstallBtn.classList.contains("hidden"), false);

            assert.equal(offerPostAuthInstall(), true);
            const cards = dom.getCards();
            assert.equal(cards.length, 1);
            assert.equal(cards[0].getAttribute("aria-label"), "ആപ്പായി ഇൻസ്റ്റാൾ ചെയ്യൂ");

            const buttons = cards[0].children[1].children;
            assert.equal(buttons[0].textContent, "പിന്നീട്");
            assert.equal(buttons[1].textContent, "ഇൻസ്റ്റാൾ");
            buttons[0].click();
            assert.ok(Number(dom.localStorage.getItem("nuqtha:install-dismissed")) > 0);
            assert.equal(offerPostAuthInstall(), false);

            await dom.fireClickOnButton(navInstallBtn);
            assert.equal(promptCount, 1);

            dom.winMock.dispatchEvent({ type: "appinstalled" });
            assert.equal(dom.localStorage.getItem("nuqtha_app_installed"), "true");
            assert.equal(showInstallItem(), false);
            assert.equal(navInstallBtn.classList.contains("hidden"), true);

            const iosDom = createMiniDomEnv({ standalone: false, hasPrompt: false });
            global.window = iosDom.winMock;
            global.document = iosDom.docMock;
            setNav(iosDom.navMock);
            global.localStorage = iosDom.localStorage;
            const iosBtn = iosDom.makeButton();
            initInstall();
            assert.equal(showInstallItem(), false);
            assert.equal(iosBtn.classList.contains("hidden"), true);
            assert.equal(await installNow(), false);
            assert.equal(iosDom.getCards().length, 0);

            const standaloneDom = createMiniDomEnv({ standalone: true, hasPrompt: false });
            global.window = standaloneDom.winMock;
            global.document = standaloneDom.docMock;
            setNav(standaloneDom.navMock);
            global.localStorage = standaloneDom.localStorage;
            assert.equal(showInstallItem(), false);

            console.log("  [OK] One-tap PWA install prompt, 14-day snooze, standalone & iOS hide rules verified.");
        } finally {
            global.window = origWin;
            global.document = origDoc;
            if (origNavDesc) Object.defineProperty(global, "navigator", origNavDesc);
            global.localStorage = origLocal;
        }
    }

    // 6. Test Admin Multi-Device Exemption & Standard User Silent Auto-Logout
    {
        const adminEmail1 = "sayyidsalman314@gmail.com";
        const adminEmail2 = "AboobakerSiddeeqUliyil@Gmail.com"; // Mixed case test

        assert.equal(authSystem.isExemptAdminUser(adminEmail1), true, "sayyidsalman314@gmail.com must be exempt admin");
        assert.equal(authSystem.isExemptAdminUser(adminEmail2), true, "aboobakersiddeequliyil@gmail.com case-insensitive must be exempt admin");
        assert.equal(authSystem.isExemptAdminUser("reader@example.com"), false, "Standard user must not be exempt admin");

        // Evaluate device session match for exempt admin across different device IDs / session tokens
        const adminRemoteProfile = { email: adminEmail1, activeDeviceId: "dev_device_A", activeSessionToken: "sess_token_A" };
        const matchAdmin = authSystem.evaluateDeviceSessionMatch(adminRemoteProfile, { deviceId: "dev_device_B", sessionToken: "sess_token_B" });
        assert.equal(matchAdmin.valid, true, "Exempt admins must be valid across multiple different devices/browsers");
        assert.equal(matchAdmin.exemptAdmin, true, "Must flag exemptAdmin true");

        // Standard user session mismatch should return valid: false
        const standardRemoteProfile = { email: "reader@example.com", activeDeviceId: "dev_device_X", activeSessionToken: "sess_token_X" };
        const matchStandard = authSystem.evaluateDeviceSessionMatch(standardRemoteProfile, { deviceId: "dev_device_Y", sessionToken: "sess_token_Y" });
        assert.equal(matchStandard.valid, false, "Standard users on different device must fail session match");

        console.log("  [OK] Admin multi-device exemption and standard user session lock enforced correctly.");
    }

    console.log("==================================================");
    console.log("PASS: ALL READER LOGIN, GATE & ONE-TAP INSTALL TESTS PASSED!");
    console.log("==================================================");
}

runTests().catch((err) => {
    console.error("TEST FAILED:", err);
    process.exit(1);
});
