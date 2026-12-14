/**
 * Comprehensive verification tests for NUQTHA Buyer Details checkout step,
 * Pay Button restyling, Firestore billing rules, server validation/storage,
 * Razorpay TEST mode flow, and Admin-only visibility / CSV export.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";
import createOrderHandler from "../api/create-order.js";
import verifyPaymentHandler from "../api/verify-payment.js";
import { buildUsersCsv, filterSortPaginateUsers } from "../js/analytics-core.js";
import { normalizeIndianMobile, sanitizeBuyerText, validateBuyerDetails } from "../js/server-firebase.js";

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

function createMockDOM() {
    const elementsById = new Map();
    const listenersMap = new WeakMap();

    const getListeners = (el) => {
        if (!listenersMap.has(el)) listenersMap.set(el, new Map());
        return listenersMap.get(el);
    };

    const makeEl = (tag = "div") => {
        let html = "";
        const attrs = {};
        const el = {
            tagName: tag.toUpperCase(),
            id: "",
            value: "",
            disabled: false,
            className: "",
            isConnected: true,
            _hidden: false,
            classList: {
                toggle: (cls, force) => {
                    if (cls === "hidden") el._hidden = force === undefined ? !el._hidden : Boolean(force);
                },
                add: (cls) => { if (cls === "hidden") el._hidden = true; },
                remove: (cls) => { if (cls === "hidden") el._hidden = false; },
                contains: (cls) => cls === "hidden" ? el._hidden : false
            },
            setAttribute(k, v) {
                attrs[k] = String(v);
                if (k === "id") {
                    this.id = String(v);
                    elementsById.set(this.id, this);
                }
            },
            getAttribute(k) { return attrs[k] ?? null; },
            addEventListener(type, fn) {
                const map = getListeners(this);
                if (!map.has(type)) map.set(type, []);
                map.get(type).push(fn);
            },
            async dispatchEvent(evt) {
                const map = getListeners(this);
                for (const fn of map.get(evt.type) || []) {
                    await fn({ preventDefault() {}, target: this, ...evt });
                }
            },
            querySelector(sel) {
                if (sel.startsWith("#")) return elementsById.get(sel.slice(1)) || null;
                return null;
            },
            set innerHTML(val) {
                html = String(val || "");
                // Register all key interactive elements created inside the sheet
                const idMatches = [...html.matchAll(/id=["']([^"']+)["']/g)].map((m) => m[1]);
                for (const foundId of idMatches) {
                    const child = makeEl(foundId.includes("input") ? "input" : (foundId.includes("btn") ? "button" : "div"));
                    child.id = foundId;
                    const valMatch = html.match(new RegExp(`id=["']${foundId}["'][^>]*value=["']([^"']*)["']`));
                    if (valMatch) child.value = valMatch[1];
                    if (foundId === "buyer-district-select") {
                        const selMatch = html.match(/<option value="([^"]+)" selected>/);
                        child.value = selMatch ? selMatch[1] : "";
                    }
                    elementsById.set(foundId, child);
                }
            },
            get innerHTML() { return html; },
            remove() {
                this.isConnected = false;
                if (this.id) elementsById.delete(this.id);
                if (this.id === "nuqtha-paywall-modal") {
                    elementsById.delete("buyer-details-form");
                }
            }
        };
        return el;
    };

    const bodyChildren = [];
    const document = {
        head: { appendChild: () => {} },
        body: {
            appendChild: (el) => {
                el.isConnected = true;
                if (el.id) elementsById.set(el.id, el);
                bodyChildren.push(el);
            }
        },
        createElement: (tag) => makeEl(tag),
        getElementById: (id) => elementsById.get(id) || null,
        querySelector: () => null
    };
    return { document, elementsById };
}

async function loadClientModules() {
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
        export const onSnapshot = () => () => {};
        export const uploadImageDataUrl = async () => "";
        export const serverTimestamp = () => ({ __serverTimestamp: true });
        export const getDoc = async (ref) => {
            if (globalThis.__MOCK_GET_DOC__) return await globalThis.__MOCK_GET_DOC__(ref);
            return { exists: () => false, data: () => null };
        };
        export const setDoc = async (ref, data, opts) => {
            if (globalThis.__MOCK_SET_DOC__) return await globalThis.__MOCK_SET_DOC__(ref, data, opts);
        };
        export const getDocs = async () => ({ empty: true, docs: [] });
    `;
    const authCdnStub = `
        export const getAuth = () => (globalThis.__MOCK_AUTH__ || { currentUser: null, languageCode: "en" });
        export const setPersistence = async () => {};
        export const browserLocalPersistence = {};
        export const GoogleAuthProvider = function() {};
        export const signInWithPopup = async () => ({ user: null });
        export const signInWithRedirect = async () => {};
        export const getRedirectResult = async () => null;
        export const onAuthStateChanged = (_a, cb) => { cb(globalThis.__MOCK_AUTH__?.currentUser || null); return () => {}; };
        export const signInWithEmailAndPassword = async () => ({ user: null });
        export const createUserWithEmailAndPassword = async () => ({ user: null });
        export const signInWithCustomToken = async () => ({ user: null });
        export const sendEmailVerification = async () => {};
        export const sendPasswordResetEmail = async () => {};
        export const reload = async (u) => u;
        export const updateProfile = async () => {};
        export const signOut = async () => {};
        export const deleteUser = async () => {};
    `;
    const firestoreCdnStub = `
        export const doc = (_db, col, id) => ({ path: col + "/" + id });
        export const serverTimestamp = () => ({ __serverTimestamp: true });
        export const runTransaction = async () => {};
    `;

    const res = await esbuild.build({
        stdin: {
            contents: `
                export * as paywall from "./js/paywall-service.js";
                export * as authUi from "./js/auth-ui.js";
            `,
            resolveDir: process.cwd(),
            loader: "js"
        },
        bundle: true,
        write: false,
        format: "esm",
        plugins: [{
            name: "mock-deps",
            setup(build) {
                build.onResolve({ filter: /firebase-config\.js$/ }, () => ({ path: "fb", namespace: "m" }));
                build.onResolve({ filter: /^https:\/\/www\.gstatic\.com\/firebasejs\/.*firebase-auth\.js$/ }, () => ({ path: "fa", namespace: "m" }));
                build.onResolve({ filter: /^https:\/\/www\.gstatic\.com\/firebasejs\/.*firebase-firestore\.js$/ }, () => ({ path: "ff", namespace: "m" }));
                build.onLoad({ filter: /.*/, namespace: "m" }, (args) => {
                    if (args.path === "fb") return { contents: firebaseStub, loader: "js" };
                    if (args.path === "fa") return { contents: authCdnStub, loader: "js" };
                    if (args.path === "ff") return { contents: firestoreCdnStub, loader: "js" };
                });
            }
        }]
    });
    const url = `data:text/javascript;base64,${Buffer.from(res.outputFiles[0].text, "utf8").toString("base64")}`;
    return await import(url);
}

async function runTests() {
    console.log("==================================================");
    console.log("RUNNING BUYER DETAILS & PAY BUTTON TEST SUITE");
    console.log("==================================================");

    const { paywall, authUi } = await loadClientModules();

    // 1. Signup screen untouched & buyer details ONLY at purchase time (not for already-unlocked books)
    {
        const signupHtml = authUi.buildReaderAuthMarkup("signup-only");
        assert.ok(!signupHtml.includes("വാങ്ങുന്നതിന് മുമ്പ്"), "Buyer details must NEVER appear on signup UI");
        assert.ok(!signupHtml.includes("buyer-details-form"), "Buyer details form must NOT exist in auth-ui");

        const origLocal = global.localStorage;
        const origWin = global.window;
        try {
            global.window = { location: { pathname: "/book/paid", search: "" } };
            global.localStorage = createMemoryStorage();
            global.localStorage.setItem("nuqtha_auth_user", JSON.stringify({ uid: "uid_unlocked_1", emailVerified: true }));
            global.localStorage.setItem("nuqtha_purchased_uid_unlocked_1_book_paid", "true");

            const unlocked = await paywall.isUserUnlockedForBook({ id: "book_paid", isPremium: true, price: 149 });
            assert.equal(unlocked, true, "Already-unlocked books must open directly without any buyer details gate");
        } finally {
            global.localStorage = origLocal;
            global.window = origWin;
        }
        console.log("  [OK] Details step excluded from signup UI and already-unlocked books bypass gate completely.");
    }

    // 2. Client + Server validation (+91 normalization, invalid mobile rejection, HTML stripping)
    {
        // +91, 91, leading 0 accepted and normalized cleanly
        assert.deepEqual(normalizeIndianMobile("+91 98765-43210"), { valid: true, mobile: "9876543210" });
        assert.deepEqual(normalizeIndianMobile("919876543210"), { valid: true, mobile: "9876543210" });
        assert.deepEqual(normalizeIndianMobile("09876543210"), { valid: true, mobile: "9876543210" });
        assert.deepEqual(paywall.normalizeIndianMobile("+91 8123456789"), { valid: true, mobile: "8123456789" });

        // Invalid numbers rejected
        for (const badMob of ["", "12345", "5876543210", "0123456789", "+91 4987654321", "98765abcde"]) {
            assert.equal(paywall.validateBuyerDetailsClient({ name: "Salman", mobile: badMob, place: "Tirur" }).valid, false, `Client should reject ${badMob}`);
            assert.equal(validateBuyerDetails({ name: "Salman", mobile: badMob, place: "Tirur" }).valid, false, `Server should reject ${badMob}`);
        }

        // HTML stripping & length bounds
        assert.equal(sanitizeBuyerText("<b>Salman</b> <script>alert(1)</script>"), "Salman alert(1)");
        assert.equal(paywall.sanitizeBuyerInputText("<img src=x>Tirur"), "Tirur");
        assert.equal(paywall.validateBuyerDetailsClient({ name: "A", mobile: "9876543210", place: "Tirur" }).valid, false);
        assert.equal(paywall.validateBuyerDetailsClient({ name: "Salman", mobile: "9876543210", place: "T" }).valid, false);
        assert.equal(paywall.validateBuyerDetailsClient({ name: "Salman", mobile: "+91 9876543210", place: "Tirur", district: "" }).valid, true);
        console.log("  [OK] Client & server Indian mobile (+91), HTML stripping, and length bounds validated cleanly.");
    }

    // 3. Buyer details modal UI: disabled until valid, prefilled on second purchase, saves to users/{uid}/billing/default
    {
        const origDoc = global.document;
        const origWin = global.window;
        const origLocal = global.localStorage;
        const origSession = global.sessionStorage;
        const billingStore = new Map();

        try {
            const { document, elementsById } = createMockDOM();
            global.document = document;
            global.window = { location: { pathname: "/", search: "" }, dispatchEvent: () => {} };
            global.localStorage = createMemoryStorage();
            global.sessionStorage = createMemoryStorage();
            globalThis.__MOCK_GET_DOC__ = async (ref) => ({
                exists: () => billingStore.has(ref.path),
                data: () => billingStore.get(ref.path)
            });
            globalThis.__MOCK_SET_DOC__ = async (ref, data) => {
                billingStore.set(ref.path, data);
            };

            // First purchase: empty billing -> "തുടരുക" disabled until place & mobile are filled
            let proceededDetails = null;
            await paywall.showBuyerDetailsModal({
                book: { id: "bk1", title: "ഉമവിയ്യ", price: 200 },
                activeUser: { uid: "u_buyer_1", name: "Amina" },
                firebaseUser: { uid: "u_buyer_1", displayName: "Amina" },
                onProceed: (d) => { proceededDetails = d; }
            });

            const continueBtn1 = elementsById.get("buyer-continue-btn");
            assert.equal(continueBtn1.disabled, true, "Continue button must stay disabled while mobile/place missing");
            assert.equal(elementsById.get("buyer-prefill-banner"), undefined, "No prefill notice on first purchase");

            // Fill invalid mobile -> still disabled
            elementsById.get("buyer-mobile-input").value = "1234567890";
            elementsById.get("buyer-place-input").value = "മലപ്പുറം";
            await elementsById.get("buyer-mobile-input").dispatchEvent({ type: "input" });
            assert.equal(continueBtn1.disabled, true, "Continue button stays disabled for mobile starting < 6");

            // Fill valid +91 mobile + HTML in name -> enabled & submits sanitized values to billing
            elementsById.get("buyer-name-input").value = "<b>Amina</b> K";
            elementsById.get("buyer-mobile-input").value = "+91 98765 43210";
            await elementsById.get("buyer-mobile-input").dispatchEvent({ type: "input" });
            assert.equal(continueBtn1.disabled, false, "Continue button enables once valid");

            await elementsById.get("buyer-details-form").dispatchEvent({ type: "submit" });
            assert.deepEqual(proceededDetails, {
                name: "Amina K",
                mobile: "9876543210",
                place: "മലപ്പുറം",
                district: ""
            });
            assert.equal(billingStore.get("users/u_buyer_1/billing/default")?.mobile, "9876543210");

            // Second purchase (fresh localStorage, loading from Firestore users/{uid}/billing/default) -> prefilled!
            global.localStorage = createMemoryStorage();
            await paywall.showBuyerDetailsModal({
                book: { id: "bk2", title: "അബ്ബാസിയ്യ", price: 150 },
                activeUser: { uid: "u_buyer_1", name: "Amina" },
                firebaseUser: { uid: "u_buyer_1", displayName: "Amina" },
                onProceed: () => {}
            });
            assert.ok(elementsById.get("buyer-prefill-banner"), "Prefill prompt 'വിവരങ്ങൾ മാറ്റണോ?' shown on second purchase");
            assert.equal(elementsById.get("buyer-mobile-input").value, "9876543210");
            assert.equal(elementsById.get("buyer-place-input").value, "മലപ്പുറം");
            assert.equal(elementsById.get("buyer-continue-btn").disabled, false, "Continue button enabled immediately when valid details are prefilled");
            console.log("  [OK] Buyer details modal live validation, 'തുടരുക' disable guard, and second-purchase prefill verified.");
        } finally {
            global.document = origDoc;
            global.window = origWin;
            global.localStorage = origLocal;
            global.sessionStorage = origSession;
            delete globalThis.__MOCK_GET_DOC__;
            delete globalThis.__MOCK_SET_DOC__;
        }
    }

    // 4. End-to-end Razorpay TEST flow: invalid buyer rejected -> valid buyer forwarded to Razorpay notes, order record, & purchase record (amount tamper-proof, zero phone logs)
    {
        const origFetch = global.fetch;
        const origKey = process.env.RAZORPAY_KEY_ID;
        const origSec = process.env.RAZORPAY_KEY_SECRET;
        const origSa = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
        const origEmail = process.env.FIREBASE_CLIENT_EMAIL;
        const origPriv = process.env.FIREBASE_PRIVATE_KEY;

        const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
        process.env.RAZORPAY_KEY_ID = "rzp_test_nuqtha_livecheck";
        process.env.RAZORPAY_KEY_SECRET = "sec_check_1234567890abcdef";
        process.env.FIREBASE_CLIENT_EMAIL = "sa@nuqtha-c0900.iam.gserviceaccount.com";
        process.env.FIREBASE_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" });
        delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

        const capturedLogs = [];
        const origLog = console.log;
        const origWarn = console.warn;
        const origErr = console.error;
        console.log = (...a) => capturedLogs.push(a.join(" "));
        console.warn = (...a) => capturedLogs.push(a.join(" "));
        console.error = (...a) => capturedLogs.push(a.join(" "));

        try {
            let capturedRzpNotes = null;
            let capturedOrderDocFields = null;
            let capturedPurchaseDocFields = null;

            global.fetch = async (url, opts = {}) => {
                const u = String(url);
                if (u.includes("oauth2.googleapis.com/token")) {
                    return new Response(JSON.stringify({ access_token: "sa_tok_test", expires_in: 3600 }), { status: 200 });
                }
                if (u.includes("identitytoolkit.googleapis.com/v1/accounts:lookup")) {
                    return new Response(JSON.stringify({
                        users: [{ localId: "uid_test_buyer", email: "buyer@example.com", emailVerified: true, displayName: "Buyer Account" }]
                    }), { status: 200 });
                }
                if (u.includes("/documents/books/book_paid_200")) {
                    return new Response(JSON.stringify({
                        name: "projects/nuqtha-c0900/databases/(default)/documents/books/book_paid_200",
                        fields: { title: { stringValue: "ഉമവിയ്യ ഖിലാഫത്ത്" }, price: { integerValue: "200" }, isPremium: { booleanValue: true } }
                    }), { status: 200 });
                }
                if (u === "https://api.razorpay.com/v1/orders") {
                    const p = JSON.parse(opts.body);
                    capturedRzpNotes = p.notes;
                    return new Response(JSON.stringify({ id: "order_TestBuyer001", amount: p.amount, currency: "INR" }), { status: 200 });
                }
                if (u.includes("/documents/orders/order_TestBuyer001")) {
                    capturedOrderDocFields = JSON.parse(opts.body).fields;
                    return new Response(JSON.stringify({ name: "ok" }), { status: 200 });
                }
                if (u.includes("/documents/purchases/")) {
                    if (opts.method === "GET") return new Response(JSON.stringify({ error: { status: "NOT_FOUND" } }), { status: 404 });
                    capturedPurchaseDocFields = JSON.parse(opts.body).fields;
                    return new Response(JSON.stringify({ name: "ok" }), { status: 200 });
                }
                throw new Error(`Unexpected URL: ${u}`);
            };

            // 4a. Reject bad mobile server-side (400)
            const badMobRes = createMockRes();
            await createOrderHandler({
                method: "POST",
                headers: { authorization: "Bearer token_ok" },
                body: {
                    bookId: "book_paid_200",
                    buyerDetails: { name: "Test Buyer", mobile: "5551234567", place: "Tirur" }
                }
            }, badMobRes);
            assert.equal(badMobRes.statusCode, 400);
            assert.equal(badMobRes.body.code, "INVALID_BUYER_MOBILE");

            // 4b. Valid +91 buyer details + tampered price: 1 -> charges 20000 paise, stores in Razorpay notes & orders/purchases
            const okOrderRes = createMockRes();
            await createOrderHandler({
                method: "POST",
                headers: { authorization: "Bearer token_ok" },
                body: {
                    bookId: "book_paid_200",
                    price: 1,
                    amount: 1,
                    buyerDetails: { name: "<i>Zaid</i> Ali", mobile: "+91 98470 12345", place: "തിരൂർ", district: "മലപ്പുറം" }
                }
            }, okOrderRes);

            assert.equal(okOrderRes.statusCode, 200);
            assert.equal(okOrderRes.body.keyId, "rzp_test_nuqtha_livecheck");
            assert.equal(okOrderRes.body.amount, 200);
            assert.equal(okOrderRes.body.amountPaise, 20000);
            assert.equal(capturedRzpNotes.buyerName, "Zaid Ali");
            assert.equal(capturedRzpNotes.buyerMobile, "9847012345");
            assert.equal(capturedRzpNotes.buyerPlace, "തിരൂർ");
            assert.equal(capturedRzpNotes.buyerDistrict, "മലപ്പുറം");
            assert.equal(capturedOrderDocFields.buyerName.stringValue, "Zaid Ali");
            assert.equal(capturedOrderDocFields.buyerMobile.stringValue, "9847012345");
            assert.equal(capturedOrderDocFields.buyerPlace.stringValue, "തിരൂർ");
            assert.equal(capturedOrderDocFields.amount.doubleValue, 200);

            // 4c. Verify payment stores sanitized buyer details on purchases/{uid}__{bookId}
            const sig = crypto.createHmac("sha256", "sec_check_1234567890abcdef")
                .update("order_TestBuyer001|pay_TestBuyer001")
                .digest("hex");
            const verifyRes = createMockRes();
            await verifyPaymentHandler({
                method: "POST",
                headers: { authorization: "Bearer token_ok" },
                body: {
                    paymentId: "pay_TestBuyer001",
                    orderId: "order_TestBuyer001",
                    signature: sig,
                    bookId: "book_paid_200",
                    buyerDetails: { name: "<i>Zaid</i> Ali", mobile: "+91 98470 12345", place: "തിരൂർ", district: "മലപ്പുറം" }
                }
            }, verifyRes);
            assert.equal(verifyRes.statusCode, 200);
            assert.equal(verifyRes.body.verified, true);
            assert.equal(capturedPurchaseDocFields.buyerName.stringValue, "Zaid Ali");
            assert.equal(capturedPurchaseDocFields.buyerMobile.stringValue, "9847012345");
            assert.equal(capturedPurchaseDocFields.buyerPlace.stringValue, "തിരൂർ");
            assert.equal(capturedPurchaseDocFields.buyerDistrict.stringValue, "മലപ്പുറം");

            // Verify zero phone numbers logged anywhere in console output
            const joinedLogs = capturedLogs.join("\n");
            assert.ok(!joinedLogs.includes("9847012345") && !joinedLogs.includes("5551234567"), "Phone numbers must NEVER be logged");
            console.log("  [OK] End-to-end Razorpay TEST order + verify persists buyer details, prevents amount tampering, and avoids logging phones.");
        } finally {
            console.log = origLog;
            console.warn = origWarn;
            console.error = origErr;
            global.fetch = origFetch;
            if (origKey === undefined) delete process.env.RAZORPAY_KEY_ID; else process.env.RAZORPAY_KEY_ID = origKey;
            if (origSec === undefined) delete process.env.RAZORPAY_KEY_SECRET; else process.env.RAZORPAY_KEY_SECRET = origSec;
            if (origSa === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON; else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = origSa;
            if (origEmail === undefined) delete process.env.FIREBASE_CLIENT_EMAIL; else process.env.FIREBASE_CLIENT_EMAIL = origEmail;
            if (origPriv === undefined) delete process.env.FIREBASE_PRIVATE_KEY; else process.env.FIREBASE_PRIVATE_KEY = origPriv;
        }
    }

    // 5. Security rules, Pay button UI specs, privacy notice, and admin-only CSV/detail checks
    {
        const rules = fs.readFileSync("firestore.rules", "utf8");
        const billingBlock = rules.slice(rules.indexOf("match /billing/{billingId}"), rules.indexOf("match /usernames/{username}"));
        assert.match(billingBlock, /allow read:\s*if request\.auth != null && request\.auth\.uid == userId;/);
        assert.ok(!billingBlock.includes("allow read, write"), "Billing read rule must NOT reference request.resource");
        assert.match(billingBlock, /allow create, update:/);
        assert.match(billingBlock, /incoming\(\)\.mobile\.matches\('\^\[6-9\]\[0-9\]\{9\}\$'\)/);
        assert.match(rules, /match \/orders\/\{orderId\}[\s\S]*allow read:\s*if isApprovedAdmin\(\);[\s\S]*allow write:\s*if false;/);

        const paywallSrc = fs.readFileSync("js/paywall-service.js", "utf8");
        assert.ok(paywallSrc.includes("from-emerald-700 via-emerald-800 to-green-900"), "Pay button uses WCAG AA emerald gradient");
        assert.ok(paywallSrc.includes("min-h-[56px]"), "Pay button uses 56px min height");
        assert.ok(paywallSrc.includes("₹${price} നൽകി അൺലോക്ക് ചെയ്യൂ"), "Pay button shows requested Malayalam label");
        assert.ok(paywallSrc.includes("UPI / GPay / PhonePe / കാർഡ്"), "Pay button shows UPI subtext");
        assert.ok(paywallSrc.includes("പ്രോസസ്സ് ചെയ്യുന്നു..."), "Pay button shows loading text");
        assert.ok(paywallSrc.includes("ഈ വിവരങ്ങൾ വാങ്ങൽ രസീതിനും സപ്പോർട്ടിനും മാത്രം ഉപയോഗിക്കുന്നു."));

        const articleHtml = fs.readFileSync("article.html", "utf8");
        assert.ok(articleHtml.includes("നൽകി അൺലോക്ക് ചെയ്യൂ"));
        assert.ok(articleHtml.includes("UPI / GPay / PhonePe / കാർഡ്"));

        const contactHtml = fs.readFileSync("contact.html", "utf8");
        assert.ok(contactHtml.includes("Book Purchase &amp; Billing Details"));
        assert.ok(contactHtml.includes("ഈ വിവരങ്ങൾ വാങ്ങൽ രസീതിനും സപ്പോർട്ടിനും മാത്രം ഉപയോഗിക്കുന്നു"));

        // Ensure public pages never read billing or buyer details
        for (const pubFile of ["index.html", "app.js", "library.js", "author.html"]) {
            const txt = fs.readFileSync(pubFile, "utf8");
            assert.ok(!txt.includes("billing") && !txt.includes("buyerMobile"), `${pubFile} must never expose billing/mobile`);
        }

        // Admin CSV export includes Buyer Name, Buyer Mobile, Buyer Place
        const purchasesByUid = new Map([[
            "u_1",
            [{ bookId: "b1", buyerName: "Fathima", buyerMobile: "9876543210", buyerPlace: "Thiruvananthapuram", buyerDistrict: "തിരുവനന്തപുരം", createdAt: "2026-10-01T00:00:00Z" }]
        ]]);
        const usersList = [{ uid: "u_1", displayName: "Fathima", email: "f@example.com", role: "reader" }];
        const csv = buildUsersCsv(usersList, purchasesByUid);
        assert.ok(csv.includes("Buyer Name,Buyer Mobile,Buyer Place"));
        assert.ok(csv.includes("Fathima,9876543210"));
        assert.ok(csv.includes("Thiruvananthapuram"));

        const filtered = filterSortPaginateUsers(usersList, purchasesByUid, { search: "9876543210" });
        assert.equal(filtered.items.length, 1);
        console.log("  [OK] Firestore billing/orders rules, Pay button styling specs, privacy note, public isolation, and admin CSV verified.");
    }

    console.log("==================================================");
    console.log("PASS: ALL BUYER DETAILS & PAY BUTTON TESTS PASSED!");
    console.log("==================================================");
}

runTests().catch((err) => {
    console.error("TEST FAILED:", err);
    process.exit(1);
});
