/**
 * NUQTHA — Premium Book Paywall & Razorpay UPI Payment Service
 * 
 * Features:
 * 1. Seamless iOS Safari Razorpay integration (preloaded embedded modal, no popup blockers or redirect delays)
 * 2. Malayalam bottom-sheet reader login, email verification gate & optional one-tap PWA install offer
 * 3. Server-side payment verification integration (/api/verify-payment & /api/razorpay-webhook)
 * 4. Purchase verification & synchronization with Firestore `purchases` collection
 * 5. Dynamic book preview (introduction open, chapters locked until purchased)
 */

import {
    getCachedAuthUser,
    checkIsAdminUser,
    loadFirebaseAuth,
    ensureAuthInitialized,
    validateDeviceSession
} from "./auth-system.js";
import { buildReaderAuthMarkup, bindReaderAuthInteractions, openAuthModal } from "./auth-ui.js";
import { isPremiumBook } from "./book-notice.js";
import { getArticleImageUrl } from "../schema-validator.js";

// Default APK download URL if not specifically configured on the book doc
export const DEFAULT_APK_URL = "/nuqtha.apk";

/**
 * Check if the active user has admin privileges
 */
export function isUserAdmin(user = null) {
    const u = user || getCachedAuthUser();
    if (!u) return false;
    if (checkIsAdminUser(u)) return true;
    const email = (u.email || "").toLowerCase().trim();
    return email === "sayyidsalman314@gmail.com";
}

/**
 * Detect client platform via navigator.userAgent
 * Returns "android" | "ios" | "web"
 */
export function getDevicePlatform() {
    if (typeof window === "undefined" || !navigator) return "web";
    const ua = (navigator.userAgent || navigator.vendor || window.opera || "").toLowerCase();
    if (/android/i.test(ua)) return "android";
    if (/ipad|iphone|ipod/i.test(ua) && !window.MSStream) return "ios";
    return "web";
}

/**
 * Check if user has confirmed app install for free book reading
 */
export function isAppInstalledConfirmed() {
    try {
        return localStorage.getItem("nuqtha_app_installed") === "true";
    } catch (_) {
        return false;
    }
}

/**
 * Marks app installation as confirmed
 */
export function markAppInstalledConfirmed() {
    try {
        localStorage.setItem("nuqtha_app_installed", "true");
    } catch (_) {}
}

/**
 * Deterministic UID-bound purchase cache key so unlocks NEVER leak across accounts on the same browser.
 */
export function getPurchaseCacheKey(uid, bookId) {
    const cleanUid = String(uid || "").trim();
    const cleanBookId = String(bookId || "").trim();
    if (!cleanUid || !cleanBookId) return "";
    return `nuqtha_purchased_${cleanUid}_${cleanBookId}`;
}

export function buildDeterministicPurchaseDocId(uid, bookId) {
    const cleanUid = String(uid || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    const cleanBookId = String(bookId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    if (!cleanUid || !cleanBookId) return "";
    return `${cleanUid}__${cleanBookId}`;
}

function readUidScopedPurchaseCache(uid, candidateBookIds = []) {
    if (!uid || typeof localStorage === "undefined") return false;
    try {
        for (const id of candidateBookIds) {
            const key = getPurchaseCacheKey(uid, id);
            if (key && localStorage.getItem(key) === "true") {
                return true;
            }
        }
    } catch (_) {}
    return false;
}

function writeUidScopedPurchaseCache(uid, bookId) {
    if (!uid || !bookId || typeof localStorage === "undefined") return;
    try {
        const key = getPurchaseCacheKey(uid, bookId);
        if (key) localStorage.setItem(key, "true");
    } catch (_) {}
}

/**
 * Checks if a book is purchased by the current authenticated user (strictly UID-bound).
 * 1. Admin Paywall Bypass (sayyidsalman314@gmail.com / Admin role): Immediate Free Access
 * 2. Strict UID requirement + single-device session validation
 * 3. Fast UID-scoped localStorage check (0ms)
 * 4. Firestore deterministic doc `purchases/{uid}__{bookId}` + UID-scoped `purchases` query
 */
export async function isBookPurchased(bookId, user = null, options = {}) {
    if (!bookId) return false;
    const bId = String(bookId).trim();
    const candidateBookIds = Array.from(new Set([
        bId,
        ...(Array.isArray(options?.alternateBookIds) ? options.alternateBookIds.map(v => String(v || "").trim()) : [])
    ].filter(Boolean)));

    // 1. Admin Paywall Bypass: Free access to all books & chapters
    const activeUser = user || getCachedAuthUser();
    if (isUserAdmin(activeUser)) {
        return true;
    }

    // 2. Strict UID requirement — guests never unlock paid books
    const uid = String(activeUser?.uid || "").trim();
    if (!uid) {
        return false;
    }

    // 3. Enforce single-device session lock (gracefully allows offline reads)
    if (!options?.skipSessionCheck) {
        try {
            const sessionState = await validateDeviceSession(uid);
            if (sessionState && sessionState.valid === false) {
                return false;
            }
        } catch (_) {}
    }

    // 4. Fast UID-scoped localStorage check
    if (readUidScopedPurchaseCache(uid, candidateBookIds)) {
        return true;
    }

    // 5. Verify against Firestore `purchases` strictly bound to `uid`
    try {
        const { db, doc, getDoc, collection, query, where, getDocs, limit } = await import("../firebase-config.js");

        // A. Direct deterministic document read (`purchases/{uid}__{bookId}`)
        for (const id of candidateBookIds) {
            const docId = buildDeterministicPurchaseDocId(uid, id);
            if (!docId) continue;
            try {
                const snap = await getDoc(doc(db, "purchases", docId));
                if (snap.exists()) {
                    const data = snap.data();
                    if (data && (data.status === "completed" || data.verified === true)) {
                        writeUidScopedPurchaseCache(uid, id);
                        return true;
                    }
                }
            } catch (_) {}
        }

        // B. UID-scoped query (no unindexed email query, matches firestore.rules resource.data.userId == request.auth.uid)
        const qUid = query(
            collection(db, "purchases"),
            where("userId", "==", uid),
            limit(50)
        );
        const snap = await getDocs(qUid);
        if (!snap.empty) {
            const matchedDoc = snap.docs.find(d => {
                const data = d.data();
                if (!data) return false;
                const isDone = data.status === "completed" || data.verified === true;
                return isDone && candidateBookIds.includes(String(data.bookId || "").trim());
            });
            if (matchedDoc) {
                writeUidScopedPurchaseCache(uid, String(matchedDoc.data().bookId || bId));
                return true;
            }
        }
    } catch (err) {
        console.warn("[Paywall] Check purchase failed:", err?.message || err);
    }

    return false;
}

/**
 * Comprehensive check whether the current user can read the given book's chapters
 */
export async function isUserUnlockedForBook(book) {
    if (!book) return false;
    const activeUser = getCachedAuthUser();
    if (isUserAdmin(activeUser)) return true;

    const isPremium = isPremiumBook(book);
    const price = isPremium ? (Number(book.price) || 49) : 0;
    const isFree = !isPremium || price === 0;

    // Must be logged in with a verified email for both Free and Paid books
    if (!activeUser || !activeUser.uid || activeUser.emailVerified !== true) return false;

    try {
        const sessionState = await validateDeviceSession(activeUser.uid);
        if (sessionState && sessionState.valid === false) {
            return false;
        }
    } catch (_) {}

    if (isFree) {
        return true;
    } else {
        // Paid books require UID-bound purchase verification
        return await isBookPurchased(book.id, activeUser, {
            alternateBookIds: book._mergedBookIds,
            skipSessionCheck: true
        });
    }
}

/**
 * Records a verified purchase deterministically in Firestore `purchases/{uid}__{bookId}`
 */
export async function recordPurchase({ book, user, paymentId, orderId, amount, buyerDetails = {} }) {
    if (!book || !book.id) return false;
    const bId = String(book.id).trim();
    const activeUser = user || getCachedAuthUser();
    const uid = String(activeUser?.uid || "").trim();
    if (!uid) return false;

    const platform = getDevicePlatform();
    const docId = buildDeterministicPurchaseDocId(uid, bId);

    const cleanBuyerName = sanitizeBuyerInputText(buyerDetails.name || activeUser?.name || "", 60);
    const mobileRes = normalizeIndianMobile(buyerDetails.mobile || "");
    const cleanBuyerMobile = mobileRes.valid ? mobileRes.mobile : "";
    const cleanBuyerPlace = sanitizeBuyerInputText(buyerDetails.place || "", 80);
    const cleanBuyerDistrict = sanitizeBuyerInputText(buyerDetails.district || "", 50);

    const record = {
        bookId: bId,
        bookTitle: book.title || "Premium Book",
        userId: uid,
        userEmail: (activeUser?.email || "").toLowerCase(),
        userName: activeUser?.name || "വായനക്കാരൻ",
        buyerName: cleanBuyerName,
        buyerMobile: cleanBuyerMobile,
        buyerPlace: cleanBuyerPlace,
        buyerDistrict: cleanBuyerDistrict,
        amount: Number(amount) || Number(book.price) || 49,
        currency: "INR",
        paymentId: paymentId || "",
        orderId: orderId || "",
        status: "completed",
        verified: true,
        platform: platform,
        deviceInfo: typeof navigator !== "undefined" ? (navigator.userAgent || "") : "",
        createdAt: new Date().toISOString()
    };

    try {
        const { db, doc, setDoc, serverTimestamp } = await import("../firebase-config.js");
        await setDoc(doc(db, "purchases", docId), {
            ...record,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        }, { merge: true });
    } catch (e) {
        console.warn("[Paywall] Fallback client purchase sync skipped/deferred:", e?.message || e);
    }

    writeUidScopedPurchaseCache(uid, bId);
    return true;
}

/**
 * Loads Razorpay Standard Checkout SDK from CDN
 * Pre-warms cache and returns the Razorpay constructor
 */
export function loadRazorpaySDK() {
    return new Promise((resolve, reject) => {
        if (typeof window !== "undefined" && window.Razorpay) {
            return resolve(window.Razorpay);
        }
        if (typeof document === "undefined") {
            return reject(new Error("Document is undefined"));
        }
        const existing = document.querySelector('script[src*="checkout.razorpay.com"]');
        if (existing) {
            existing.addEventListener('load', () => resolve(window.Razorpay));
            existing.addEventListener('error', () => reject(new Error("Razorpay script load error")));
            if (window.Razorpay) return resolve(window.Razorpay);
            return;
        }
        const script = document.createElement("script");
        script.src = "https://checkout.razorpay.com/v1/checkout.js";
        script.async = true;
        script.onload = () => resolve(window.Razorpay);
        script.onerror = () => reject(new Error("Failed to load Razorpay script"));
        document.head.appendChild(script);
    });
}

// Background pre-load Razorpay SDK immediately to eliminate delays and Safari popup blocks
if (typeof window !== "undefined") {
    loadRazorpaySDK().catch(() => {});
}

function showPaywallToast(message, variant = "info") {
    if (typeof document === "undefined") return;
    const existing = document.getElementById("nuqtha-paywall-toast");
    if (existing) existing.remove();

    const bgClass = variant === "error"
        ? "bg-red-700 text-white"
        : (variant === "success" ? "bg-emerald-700 text-white" : "bg-[#1e1b18] text-white");
    const toast = document.createElement("div");
    toast.id = "nuqtha-paywall-toast";
    toast.className = `fixed bottom-5 left-1/2 -translate-x-1/2 z-[80] max-w-sm w-[92%] px-4 py-3 rounded-2xl shadow-2xl flex items-center justify-between gap-3 text-xs font-english ${bgClass}`;
    toast.setAttribute("role", "status");

    const textSpan = document.createElement("span");
    textSpan.textContent = String(message || "");
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "text-white/80 hover:text-white text-xs px-1 cursor-pointer";
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => toast.remove());

    toast.appendChild(textSpan);
    toast.appendChild(closeBtn);
    document.body.appendChild(toast);
    setTimeout(() => {
        if (toast.isConnected) toast.remove();
    }, 5500);
}

async function resolveAuthenticatedFirebaseUser() {
    try {
        const authMod = await loadFirebaseAuth();
        if (authMod.auth?.currentUser) {
            return authMod.auth.currentUser;
        }
        return await new Promise((resolve) => {
            let settled = false;
            const timer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    resolve(authMod.auth?.currentUser || null);
                }
            }, 3500);
            const unsubscribe = authMod.onAuthStateChanged(authMod.auth, (user) => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    try { unsubscribe(); } catch (_) {}
                    resolve(user || null);
                }
            });
        });
    } catch (_) {
        return null;
    }
}

/**
 * Initiates Razorpay Standard Checkout with server-side Order creation & HMAC verification.
 */
export async function triggerRazorpayPayment({ book, user, buyerDetails = {}, onSuccess, onFailure }) {
    if (!book) return;

    // 1. Admin Paywall Bypass
    const activeUser = user || getCachedAuthUser();
    if (isUserAdmin(activeUser)) {
        if (typeof onSuccess === "function") onSuccess();
        return;
    }

    // 2. Require signed-in, email-verified user before creating an order
    if (!activeUser || !activeUser.uid || activeUser.emailVerified !== true) {
        showPaywallModal({
            book,
            onUnlocked: () => {
                triggerRazorpayPayment({ book, user, buyerDetails, onSuccess, onFailure });
            }
        });
        return;
    }

    const firebaseUser = await resolveAuthenticatedFirebaseUser();
    if (!firebaseUser) {
        showPaywallModal({
            book,
            onUnlocked: () => {
                triggerRazorpayPayment({ book, user, buyerDetails, onSuccess, onFailure });
            }
        });
        return;
    }

    if (firebaseUser.emailVerified !== true) {
        try {
            if (typeof firebaseUser.reload === "function") {
                await firebaseUser.reload();
            }
        } catch (_) {}
        if (firebaseUser.emailVerified !== true) {
            showPaywallModal({
                book,
                onUnlocked: () => {
                    triggerRazorpayPayment({ book, user, buyerDetails, onSuccess, onFailure });
                }
            });
            return;
        }
    }

    // 3. Validate single-device session before payment
    const sessionCheck = await validateDeviceSession(firebaseUser.uid);
    if (sessionCheck && sessionCheck.valid === false) {
        if (typeof onFailure === "function") onFailure(new Error("session_conflict"));
        return;
    }

    // 4. Require valid buyer details before creating Razorpay order
    const buyerCheck = validateBuyerDetailsClient(buyerDetails);
    if (!buyerCheck.valid) {
        showBuyerDetailsModal({
            book,
            activeUser,
            firebaseUser,
            onProceed: (validDetails) => {
                triggerRazorpayPayment({
                    book,
                    user: activeUser,
                    buyerDetails: validDetails,
                    onSuccess,
                    onFailure
                });
            },
            onBack: () => {
                if (typeof onFailure === "function") onFailure("dismissed");
            }
        });
        return;
    }
    const cleanBuyer = buyerCheck.sanitized;

    const cleanTitle = (book.title || "Premium Book").replace(/[*_#~`]/g, "").trim();
    const bookId = String(book.id || book.bookId || "").trim();
    const bookSlug = String(book.slug || book.bookSlug || "").trim();
    const alternateBookIds = Array.isArray(book._mergedBookIds)
        ? book._mergedBookIds.map((v) => String(v || "").trim()).filter(Boolean)
        : [];

    try {
        showPaywallToast("സുരക്ഷിത പേയ്‌മെന്റ് സജ്ജമാക്കുന്നു...", "info");
        const [rawIdToken, RazorpayConstructor] = await Promise.all([
            firebaseUser.getIdToken(true),
            loadRazorpaySDK()
        ]);

        const idToken = typeof rawIdToken === "string" ? rawIdToken.trim() : "";
        if (!idToken || idToken === "undefined" || idToken === "null") {
            throw new Error("Invalid or expired Firebase session. Please sign in again.");
        }

        if (!RazorpayConstructor) {
            throw new Error("Razorpay payment script could not be initialized.");
        }

        const orderRes = await fetch("/api/create-order", {
            method: "POST",
            cache: "no-store",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${idToken}`
            },
            body: JSON.stringify({
                bookId,
                ...(bookSlug ? { bookSlug } : {}),
                ...(alternateBookIds.length ? { alternateBookIds } : {}),
                buyerDetails: cleanBuyer
            })
        });
        const orderRawText = await orderRes.text();
        let orderData = {};
        let orderJsonValid = false;
        try {
            orderData = orderRawText ? JSON.parse(orderRawText) : {};
            orderJsonValid = true;
        } catch (_) {
            orderData = {};
        }
        if (!orderRes.ok || !orderJsonValid || !orderData?.orderId || !orderData?.keyId) {
            if (!orderJsonValid || orderRes.status >= 500 || orderRes.status === 401) {
                const detailMsg = orderData?.error || (!orderJsonValid ? "Non-JSON response received" : "Missing orderId or keyId");
                console.error(
                    `[Paywall] /api/create-order failed (${orderRes.status}): ${detailMsg} | ` +
                    JSON.stringify({
                        status: orderRes.status,
                        code: orderData?.code || "",
                        contentType: orderRes.headers?.get?.("content-type") || "",
                        isJson: orderJsonValid,
                        diagnostics: orderData?.diagnostics || null
                    })
                );
            }
            const fallbackMsg = !orderJsonValid
                ? "Online payment service is temporarily unavailable. Please try again later or contact support."
                : "Unable to create Razorpay order.";
            throw new Error(orderData?.error || fallbackMsg);
        }

        document.getElementById("nuqtha-paywall-toast")?.remove();

        const options = {
            key: orderData.keyId,
            amount: orderData.amountPaise,
            currency: orderData.currency || "INR",
            order_id: orderData.orderId,
            name: "NUQTHA (നൂഖ്ത)",
            description: `Unlock: ${cleanTitle}`,
            image: getArticleImageUrl(book, "https://nuqtha.vercel.app/favicon.ico"),
            prefill: {
                name: cleanBuyer.name || activeUser?.name || firebaseUser.displayName || "",
                email: activeUser?.email || firebaseUser.email || "",
                contact: cleanBuyer.mobile ? `+91${cleanBuyer.mobile}` : (activeUser?.phoneNumber || firebaseUser.phoneNumber || "")
            },
            notes: {
                bookId: orderData.bookId || bookId,
                bookTitle: orderData.bookTitle || cleanTitle,
                userId: firebaseUser.uid,
                userName: cleanBuyer.name || activeUser?.name || firebaseUser.displayName || "വായനക്കാരൻ",
                buyerName: cleanBuyer.name,
                buyerMobile: cleanBuyer.mobile,
                buyerPlace: cleanBuyer.place,
                buyerDistrict: cleanBuyer.district
            },
            theme: {
                color: "#065f46",
                backdrop_color: "rgba(0, 0, 0, 0.65)"
            },
            modal: {
                backdropclose: false,
                escape: true,
                handleback: true,
                confirm_close: true,
                animation: true,
                ondismiss: function () {
                    if (typeof onFailure === "function") onFailure("dismissed");
                }
            },
            redirect: false,
            handler: async function (response) {
                try {
                    showPaywallToast("പേയ്‌മെന്റ് പരിശോധിക്കുന്നു...", "info");
                    const rawFreshToken = await firebaseUser.getIdToken(true);
                    const freshToken = typeof rawFreshToken === "string" ? rawFreshToken.trim() : "";
                    if (!freshToken || freshToken === "undefined" || freshToken === "null") {
                        throw new Error("Invalid or expired Firebase session. Please sign in again.");
                    }
                    const verifyRes = await fetch("/api/verify-payment", {
                        method: "POST",
                        cache: "no-store",
                        headers: {
                            "Content-Type": "application/json",
                            Authorization: `Bearer ${freshToken}`
                        },
                        body: JSON.stringify({
                            paymentId: response.razorpay_payment_id,
                            orderId: response.razorpay_order_id || orderData.orderId,
                            signature: response.razorpay_signature || "",
                            bookId: orderData.bookId || bookId,
                            bookTitle: orderData.bookTitle || cleanTitle,
                            buyerDetails: cleanBuyer
                        })
                    });
                    const verifyRawText = await verifyRes.text();
                    let verifyData = {};
                    let verifyJsonValid = false;
                    try {
                        verifyData = verifyRawText ? JSON.parse(verifyRawText) : {};
                        verifyJsonValid = true;
                    } catch (_) {
                        verifyData = {};
                    }
                    if (!verifyRes.ok || !verifyJsonValid || !verifyData?.verified) {
                        if (!verifyJsonValid || verifyRes.status >= 500) {
                            const detailMsg = verifyData?.error || (!verifyJsonValid ? "Non-JSON response received" : "Verification rejected");
                            console.error(
                                `[VerifyPayment] /api/verify-payment failed (${verifyRes.status}): ${detailMsg} | ` +
                                JSON.stringify({
                                    status: verifyRes.status,
                                    contentType: verifyRes.headers?.get?.("content-type") || "",
                                    isJson: verifyJsonValid
                                })
                            );
                        }
                        throw new Error(verifyData?.error || "Payment verification failed.");
                    }

                    writeUidScopedPurchaseCache(firebaseUser.uid, bookId);
                    if (orderData.bookId && orderData.bookId !== bookId) {
                        writeUidScopedPurchaseCache(firebaseUser.uid, orderData.bookId);
                    }
                    await recordPurchase({
                        book: { ...book, id: orderData.bookId || bookId },
                        user: { ...activeUser, uid: firebaseUser.uid },
                        paymentId: response.razorpay_payment_id,
                        orderId: response.razorpay_order_id || orderData.orderId,
                        amount: orderData.amount || Number(book.price) || 49,
                        buyerDetails: cleanBuyer
                    });

                    document.getElementById("nuqtha-paywall-toast")?.remove();
                    if (typeof window !== "undefined") {
                        window.dispatchEvent(new CustomEvent("nuqtha:book-unlocked", {
                            detail: { bookId: orderData.bookId || bookId, uid: firebaseUser.uid }
                        }));
                        window.NUQTHA_INSTALL?.offerPostAuthInstall?.();
                    }
                    if (typeof onSuccess === "function") {
                        onSuccess(response);
                    }
                } catch (verifyErr) {
                    console.error("[VerifyPayment] Verification failed:", verifyErr?.message || "verify_error");
                    showPaywallToast(
                        verifyErr?.message || "Payment could not be verified. Please retry or contact support.",
                        "error"
                    );
                    if (typeof onFailure === "function") onFailure(verifyErr);
                }
            }
        };

        const rzp = new RazorpayConstructor(options);
        if (typeof rzp.on === "function") {
            rzp.on("payment.failed", (failEvent) => {
                const desc = failEvent?.error?.description || "Payment was declined or cancelled.";
                showPaywallToast(desc, "error");
                if (typeof onFailure === "function") onFailure(new Error(desc));
            });
        }
        rzp.open();
    } catch (err) {
        console.error("[Paywall] Razorpay checkout error:", err?.message || "checkout_error");
        showPaywallToast(
            err?.message || "പെയ്‌മെന്റ് ആരംഭിക്കാൻ സാധിച്ചില്ല. ദയവായി വീണ്ടും ശ്രമിക്കുക.",
            "error"
        );
        if (typeof onFailure === "function") onFailure(err);
    }
}

export const KERALA_DISTRICTS = [
    "തിരുവനന്തപുരം", "കൊല്ലം", "പത്തനംതിട്ട", "ആലപ്പുഴ", "കോട്ടയം", "ഇടുക്കി",
    "എറണാകുളം", "തൃശ്ശൂർ", "പാലക്കാട്", "മലപ്പുറം", "കോഴിക്കോട്", "വയനാട്",
    "കണ്ണൂർ", "കാസർഗോഡ്", "മറ്റുള്ളത്"
];

export function sanitizeBuyerInputText(val, maxLen = 80) {
    if (typeof val !== "string") return "";
    return val
        .replace(/<[^>]*>/g, " ")
        .replace(/[<>]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

export function normalizeIndianMobile(raw) {
    let digits = String(raw || "").replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91")) {
        digits = digits.slice(2);
    } else if (digits.length === 11 && digits.startsWith("0")) {
        digits = digits.slice(1);
    }
    const valid = /^[6-9]\d{9}$/.test(digits);
    return { valid, mobile: digits.slice(0, 15) };
}

export function validateBuyerDetailsClient(input = {}) {
    const src = input && typeof input === "object" ? input : {};
    const name = sanitizeBuyerInputText(String(src.name || ""), 60);
    const mobileRes = normalizeIndianMobile(src.mobile || "");
    const place = sanitizeBuyerInputText(String(src.place || ""), 80);
    const district = sanitizeBuyerInputText(String(src.district || ""), 50);

    const errors = {
        name: name.length >= 2 ? "" : "ദയവായി നിങ്ങളുടെ പേര് നൽകുക (2-60 അക്ഷരങ്ങൾ).",
        mobile: mobileRes.valid ? "" : "ശരിയായ 10 അക്ക ഇന്ത്യൻ മൊബൈൽ നമ്പർ നൽകുക (+91 ഉണ്ടെങ്കിൽ ഒഴിവാക്കി 6-9 ൽ തുടങ്ങണം).",
        place: place.length >= 2 ? "" : "ദയവായി നിങ്ങളുടെ സ്ഥലം നൽകുക (2-80 അക്ഷരങ്ങൾ)."
    };

    return {
        valid: !errors.name && !errors.mobile && !errors.place,
        errors,
        sanitized: {
            name,
            mobile: mobileRes.mobile,
            place,
            district
        }
    };
}

const PREMIUM_PAY_BUTTON_CLASS =
    "w-full min-h-[56px] py-3 px-5 rounded-2xl bg-gradient-to-r from-emerald-700 via-emerald-800 to-green-900 hover:from-emerald-800 hover:via-emerald-900 hover:to-green-950 text-white border border-emerald-500/30 font-['Noto_Sans_Malayalam'] shadow-lg shadow-emerald-950/25 dark:shadow-emerald-950/60 active:scale-[0.985] active:brightness-95 disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 transition-all flex flex-col items-center justify-center gap-0.5 cursor-pointer touch-target-44";

const LOCK_SHIELD_SVG = `<svg class="w-4 h-4 shrink-0 text-emerald-100" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 2.75l7 3.1v5.4c0 4.65-2.98 8.9-7 10.25-4.02-1.35-7-5.6-7-10.25v-5.4l7-3.1z"/><path stroke-linecap="round" stroke-linejoin="round" d="M9.75 11.75V10.5a2.25 2.25 0 114.5 0v1.25m-5.25 0h6v3.75h-6v-3.75z"/></svg>`;
const SPINNER_SVG = `<svg class="w-4 h-4 animate-spin shrink-0 text-white" fill="none" viewBox="0 0 24 24" aria-hidden="true"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3"></circle><path class="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z"></path></svg>`;

function renderPremiumPayButtonMarkup({ label, subtext = "UPI / GPay / PhonePe / കാർഡ് &bull; ഉടൻ അൺലോക്ക്", loading = false }) {
    if (loading) {
        return `<span class="flex items-center justify-center gap-2 text-sm sm:text-base font-black leading-tight text-white">${SPINNER_SVG}<span>പ്രോസസ്സ് ചെയ്യുന്നു...</span></span>`;
    }
    return `
        <span class="flex items-center justify-center gap-2 text-sm sm:text-base font-black leading-tight text-white">${LOCK_SHIELD_SVG}<span>${escapePaywallHtml(label)}</span></span>
        <span class="text-[10px] sm:text-[11px] text-emerald-100/95 font-english font-medium tracking-tight leading-tight">${subtext}</span>
    `;
}

async function loadUserBillingDetails(uid) {
    if (!uid) return null;
    try {
        if (typeof localStorage !== "undefined") {
            const cached = localStorage.getItem(`nuqtha_billing_${uid}`);
            if (cached) {
                const parsed = JSON.parse(cached);
                if (parsed && (parsed.name || parsed.mobile || parsed.place)) return parsed;
            }
        }
        const { db, doc, getDoc } = await import("../firebase-config.js");
        const snap = await getDoc(doc(db, "users", uid, "billing", "default"));
        if (snap.exists()) {
            const data = snap.data();
            if (data && typeof localStorage !== "undefined") {
                localStorage.setItem(`nuqtha_billing_${uid}`, JSON.stringify({
                    name: sanitizeBuyerInputText(data.name || "", 60),
                    mobile: normalizeIndianMobile(data.mobile || "").mobile,
                    place: sanitizeBuyerInputText(data.place || "", 80),
                    district: sanitizeBuyerInputText(data.district || "", 50)
                }));
            }
            return data;
        }
    } catch (_) {}
    return null;
}

async function saveUserBillingDetails(uid, details) {
    if (!uid || !details) return;
    const clean = {
        name: sanitizeBuyerInputText(String(details.name || ""), 60),
        mobile: normalizeIndianMobile(details.mobile || "").mobile,
        place: sanitizeBuyerInputText(String(details.place || ""), 80),
        district: sanitizeBuyerInputText(String(details.district || ""), 50)
    };
    try {
        if (typeof localStorage !== "undefined") {
            localStorage.setItem(`nuqtha_billing_${uid}`, JSON.stringify(clean));
        }
        const { db, doc, setDoc, serverTimestamp } = await import("../firebase-config.js");
        await setDoc(doc(db, "users", uid, "billing", "default"), {
            name: clean.name,
            mobile: clean.mobile,
            place: clean.place,
            district: clean.district,
            updatedAt: serverTimestamp()
        }, { merge: true });
    } catch (err) {
        console.warn("[Paywall] Could not save billing details:", err?.message || "billing_save_deferred");
    }
}

export async function showBuyerDetailsModal({ book, activeUser, firebaseUser, onProceed, onBack }) {
    const uid = firebaseUser?.uid || activeUser?.uid;
    const existingBilling = await loadUserBillingDetails(uid);
    const hasPrefilledBilling = Boolean(
        existingBilling && (existingBilling.name || existingBilling.mobile || existingBilling.place)
    );

    const rawPrice = Number(book?.price);
    const price = !isNaN(rawPrice) && rawPrice > 0 ? rawPrice : 49;

    document.getElementById("nuqtha-paywall-modal")?.remove();
    const modal = document.createElement("div");
    modal.id = "nuqtha-paywall-modal";
    modal.className = "fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-sm";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "buyer-sheet-title");

    const defaultName = sanitizeBuyerInputText(existingBilling?.name || activeUser?.name || firebaseUser?.displayName || "", 60);
    const rawDefaultMobile = existingBilling?.mobile || firebaseUser?.phoneNumber || "";
    const parsedDefaultMobile = normalizeIndianMobile(rawDefaultMobile);
    const defaultMobile = parsedDefaultMobile.valid ? parsedDefaultMobile.mobile : sanitizeBuyerInputText(rawDefaultMobile, 16);
    const defaultPlace = sanitizeBuyerInputText(existingBilling?.place || "", 80);
    const defaultDistrict = sanitizeBuyerInputText(existingBilling?.district || "", 50);

    modal.innerHTML = `
        <div class="relative w-full sm:max-w-md max-h-[92dvh] overflow-y-auto overflow-x-hidden bg-[#fbf7ee] dark:bg-[#151722] text-slate-900 dark:text-white rounded-t-3xl sm:rounded-3xl border border-[#ebdccb] dark:border-white/10 shadow-2xl pb-[env(safe-area-inset-bottom,0px)]">
            <button type="button" id="pw-close-btn" class="absolute top-3.5 right-3.5 min-w-[44px] min-h-[44px] rounded-full bg-black/5 dark:bg-white/10 text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white flex items-center justify-center text-sm font-bold transition cursor-pointer z-10" aria-label="Close">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
            <div class="p-4 sm:p-6 space-y-4">
                <div class="text-center space-y-1.5 pt-1 pr-6 pl-6">
                    <div class="w-11 h-11 mx-auto rounded-2xl bg-gradient-to-br from-emerald-700 to-green-900 text-white flex items-center justify-center shadow-md shadow-emerald-950/20">
                        ${LOCK_SHIELD_SVG}
                    </div>
                    <h3 id="buyer-sheet-title" class="text-lg font-black text-[#1e1b18] dark:text-white font-['Anek_Malayalam']">
                        വാങ്ങുന്നതിന് മുമ്പ്
                    </h3>
                    <p class="text-xs text-[#6f5d53] dark:text-slate-400 font-['Noto_Sans_Malayalam']">
                        പേയ്‌മെന്റിനും രസീതിനും താഴെയുള്ള വിവരങ്ങൾ നൽകുക
                    </p>
                    ${hasPrefilledBilling ? `<p id="buyer-prefill-banner" class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/15 dark:bg-amber-400/15 text-[#92400e] dark:text-amber-300 text-[11px] font-bold font-['Noto_Sans_Malayalam'] mt-1">വിവരങ്ങൾ മാറ്റണോ? ആവശ്യാനുസരണം എഡിറ്റ് ചെയ്യാം.</p>` : ""}
                </div>

                <form id="buyer-details-form" class="space-y-3.5" novalidate>
                    <div class="space-y-1">
                        <label for="buyer-name-input" class="block text-xs font-bold text-[#4a3c33] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                            പേര് <span class="text-rose-600 dark:text-rose-400">*</span>
                        </label>
                        <input type="text" id="buyer-name-input" value="${escapePaywallHtml(defaultName)}" required minlength="2" maxlength="60" autocomplete="name" class="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1a1e2e] border border-[#ebdccb] dark:border-white/15 text-sm text-[#1e1b18] dark:text-white font-['Noto_Sans_Malayalam'] focus:outline-none focus:ring-2 focus:ring-emerald-700" placeholder="നിങ്ങളുടെ മുഴുവൻ പേര്">
                        <p id="buyer-name-error" class="text-[11px] text-rose-700 dark:text-rose-400 font-['Noto_Sans_Malayalam'] hidden"></p>
                    </div>

                    <div class="space-y-1">
                        <label for="buyer-mobile-input" class="block text-xs font-bold text-[#4a3c33] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                            മൊബൈൽ നമ്പർ <span class="text-rose-600 dark:text-rose-400">*</span>
                        </label>
                        <input type="tel" inputmode="tel" id="buyer-mobile-input" value="${escapePaywallHtml(defaultMobile)}" required maxlength="16" autocomplete="tel" class="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1a1e2e] border border-[#ebdccb] dark:border-white/15 text-sm text-[#1e1b18] dark:text-white font-english tracking-wide focus:outline-none focus:ring-2 focus:ring-emerald-700" placeholder="ഉദാ: 9876543210 അല്ലെങ്കിൽ +91 9876543210">
                        <p id="mobile-error-hint" class="text-[11px] text-rose-700 dark:text-rose-400 font-['Noto_Sans_Malayalam'] hidden">ശരിയായ 10 അക്ക ഇന്ത്യൻ മൊബൈൽ നമ്പർ നൽകുക (6-9 ൽ തുടങ്ങണം).</p>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div class="space-y-1">
                            <label for="buyer-place-input" class="block text-xs font-bold text-[#4a3c33] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                                സ്ഥലം <span class="text-rose-600 dark:text-rose-400">*</span>
                            </label>
                            <input type="text" id="buyer-place-input" value="${escapePaywallHtml(defaultPlace)}" required minlength="2" maxlength="80" autocomplete="address-level2" class="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#1a1e2e] border border-[#ebdccb] dark:border-white/15 text-sm text-[#1e1b18] dark:text-white font-['Noto_Sans_Malayalam'] focus:outline-none focus:ring-2 focus:ring-emerald-700" placeholder="ഉദാ: തിരൂർ">
                            <p id="buyer-place-error" class="text-[11px] text-rose-700 dark:text-rose-400 font-['Noto_Sans_Malayalam'] hidden"></p>
                        </div>

                        <div class="space-y-1">
                            <label for="buyer-district-select" class="block text-xs font-bold text-[#4a3c33] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                                ജില്ല <span class="font-normal text-[#8c7a6b] dark:text-slate-400">(ഐച്ഛികം)</span>
                            </label>
                            <select id="buyer-district-select" autocomplete="address-level1" class="w-full min-h-[44px] px-3 py-2.5 rounded-xl bg-white dark:bg-[#1a1e2e] border border-[#ebdccb] dark:border-white/15 text-sm text-[#1e1b18] dark:text-white font-['Noto_Sans_Malayalam'] focus:outline-none focus:ring-2 focus:ring-emerald-700">
                                <option value="" ${defaultDistrict === "" ? "selected" : ""}>തിരഞ്ഞെടുക്കുക (ഐച്ഛികം)</option>
                                ${KERALA_DISTRICTS.map((d) => `<option value="${escapePaywallHtml(d)}" ${defaultDistrict === d ? "selected" : ""}>${escapePaywallHtml(d)}</option>`).join("")}
                            </select>
                        </div>
                    </div>

                    <div class="pt-0.5">
                        <p class="text-[11px] text-[#6f5d53] dark:text-slate-400 font-['Noto_Sans_Malayalam'] leading-relaxed">
                            ഈ വിവരങ്ങൾ വാങ്ങൽ രസീതിനും സപ്പോർട്ടിനും മാത്രം ഉപയോഗിക്കുന്നു.
                        </p>
                    </div>

                    <div class="flex items-stretch gap-2.5 pt-1">
                        <button type="button" id="buyer-back-btn" class="shrink-0 min-h-[56px] px-4 py-3 rounded-2xl bg-white dark:bg-white/10 border border-[#ebdccb] dark:border-white/15 text-[#4a3c33] dark:text-white font-bold text-xs font-['Noto_Sans_Malayalam'] hover:bg-slate-50 dark:hover:bg-white/15 active:scale-[0.98] transition cursor-pointer touch-target-44">
                            പിന്നോട്ട്
                        </button>
                        <button type="submit" id="buyer-continue-btn" class="flex-1 min-w-0 ${PREMIUM_PAY_BUTTON_CLASS}">
                            ${renderPremiumPayButtonMarkup({
                                label: "തുടരുക",
                                subtext: `₹${price} • UPI / GPay / PhonePe / കാർഡ്`
                            })}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    `;

    document.body.appendChild(modal);
    modal.querySelector("#pw-close-btn")?.addEventListener("click", () => modal.remove());
    modal.addEventListener("click", (e) => {
        if (e.target === modal) modal.remove();
    });

    modal.querySelector("#buyer-back-btn")?.addEventListener("click", () => {
        modal.remove();
        if (typeof onBack === "function") onBack();
    });

    const form = modal.querySelector("#buyer-details-form");
    const nameInput = modal.querySelector("#buyer-name-input");
    const mobileInput = modal.querySelector("#buyer-mobile-input");
    const placeInput = modal.querySelector("#buyer-place-input");
    const districtSelect = modal.querySelector("#buyer-district-select");
    const nameError = modal.querySelector("#buyer-name-error");
    const mobileError = modal.querySelector("#mobile-error-hint");
    const placeError = modal.querySelector("#buyer-place-error");
    const continueBtn = modal.querySelector("#buyer-continue-btn");
    const backBtn = modal.querySelector("#buyer-back-btn");

    const touched = { name: false, mobile: false, place: false };
    let isSubmitting = false;

    const getFormPayload = () => ({
        name: nameInput?.value || "",
        mobile: mobileInput?.value || "",
        place: placeInput?.value || "",
        district: districtSelect?.value || ""
    });

    const syncValidationState = (forceShowErrors = false) => {
        const res = validateBuyerDetailsClient(getFormPayload());

        if (nameError) {
            const show = (forceShowErrors || touched.name) && Boolean(res.errors.name);
            nameError.textContent = res.errors.name;
            nameError.classList.toggle("hidden", !show);
        }
        if (mobileError) {
            const show = (forceShowErrors || touched.mobile) && Boolean(res.errors.mobile);
            mobileError.textContent = res.errors.mobile;
            mobileError.classList.toggle("hidden", !show);
        }
        if (placeError) {
            const show = (forceShowErrors || touched.place) && Boolean(res.errors.place);
            placeError.textContent = res.errors.place;
            placeError.classList.toggle("hidden", !show);
        }
        if (continueBtn && !isSubmitting) {
            continueBtn.disabled = !res.valid;
        }
        return res;
    };

    nameInput?.addEventListener("input", () => syncValidationState(false));
    nameInput?.addEventListener("blur", () => { touched.name = true; syncValidationState(false); });
    mobileInput?.addEventListener("input", () => syncValidationState(false));
    mobileInput?.addEventListener("blur", () => { touched.mobile = true; syncValidationState(false); });
    placeInput?.addEventListener("input", () => syncValidationState(false));
    placeInput?.addEventListener("blur", () => { touched.place = true; syncValidationState(false); });
    districtSelect?.addEventListener("change", () => syncValidationState(false));

    syncValidationState(false);

    form?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (isSubmitting) return;

        const check = syncValidationState(true);
        if (!check.valid) {
            const firstErr = check.errors.name || check.errors.mobile || check.errors.place;
            showPaywallToast(firstErr, "error");
            return;
        }

        isSubmitting = true;
        if (continueBtn) {
            continueBtn.disabled = true;
            continueBtn.innerHTML = renderPremiumPayButtonMarkup({ loading: true });
        }
        if (backBtn) backBtn.disabled = true;

        try {
            const buyerDetails = check.sanitized;
            await saveUserBillingDetails(uid, buyerDetails);
            modal.remove();

            if (typeof onProceed === "function") {
                onProceed(buyerDetails);
            }
        } catch (err) {
            isSubmitting = false;
            if (backBtn) backBtn.disabled = false;
            if (continueBtn) {
                continueBtn.innerHTML = renderPremiumPayButtonMarkup({
                    label: "തുടരുക",
                    subtext: `₹${price} • UPI / GPay / PhonePe / കാർഡ്`
                });
            }
            syncValidationState(true);
            showPaywallToast(err?.message || "വിവരങ്ങൾ സേവ് ചെയ്യാൻ സാധിച്ചില്ല.", "error");
        }
    });
}

function escapePaywallHtml(val) {
    return String(val || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * Displays the unified mobile-first Malayalam Book Gate Bottom Sheet:
 *  - Logged out -> "ഈ പുസ്തകം വായിക്കാൻ ലോഗിൻ ചെയ്യൂ" with tabs "ലോഗിൻ" and "പുതിയ അക്കൗണ്ട്"
 *  - Unverified email -> "ഇമെയിൽ വെരിഫൈ ചെയ്യൂ" with resend + "ഞാൻ വെരിഫൈ ചെയ്തു"
 *  - Verified email -> Price card + ONE button "₹{price} നൽകി അൺലോക്ക് ചെയ്യൂ" -> Buyer Details -> Razorpay
 */
export function showPaywallModal({ book, onUnlocked, initialTab = "signup" }) {
    if (!book) return;
    ensureAuthInitialized().catch(() => {});

    const activeUser = getCachedAuthUser();
    if (isUserAdmin(activeUser)) {
        if (typeof onUnlocked === "function") onUnlocked();
        return;
    }

    document.getElementById("nuqtha-paywall-modal")?.remove();
    document.getElementById("nuqtha-login-prompt-modal")?.remove();

    const isPremium = isPremiumBook(book);
    const rawPrice = Number(book.price);
    const price = !isNaN(rawPrice) && rawPrice > 0 ? rawPrice : (isPremium ? 49 : 0);
    const isFree = !isPremium || price === 0;
    const rawTitle = String(book.title || "പുസ്തകം").replace(/[*_#~`]/g, "").trim();
    const safeTitle = escapePaywallHtml(rawTitle);

    const modal = document.createElement("div");
    modal.id = "nuqtha-paywall-modal";
    modal.className = "fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-sm";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");

    modal.innerHTML = `
        <div class="relative w-full sm:max-w-md max-h-[92dvh] overflow-y-auto overflow-x-hidden bg-white dark:bg-[#151722] text-slate-900 dark:text-white rounded-t-3xl sm:rounded-3xl border border-slate-200/80 dark:border-white/10 shadow-2xl pb-[env(safe-area-inset-bottom,0px)]">
            <button type="button" id="pw-close-btn" class="absolute top-3.5 right-3.5 min-w-[44px] min-h-[44px] rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center text-sm font-bold transition cursor-pointer z-10" aria-label="Close">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
            <div id="pw-sheet-body"></div>
        </div>
    `;

    document.body.appendChild(modal);

    const closeModal = () => modal.remove();
    const closeBtn = modal.querySelector("#pw-close-btn");
    closeBtn?.addEventListener("click", closeModal);
    modal.addEventListener("click", (e) => {
        if (e.target === modal) closeModal();
    });

    const sheetBody = modal.querySelector("#pw-sheet-body");

    const renderVerifiedCheckoutView = () => {
        if (isFree) {
            closeModal();
            markAppInstalledConfirmed();
            showUnlockSuccessBanner(rawTitle);
            if (typeof onUnlocked === "function") onUnlocked();
            return;
        }

        if (closeBtn) {
            closeBtn.className = "absolute top-3.5 right-3.5 min-w-[44px] min-h-[44px] rounded-full bg-black/5 dark:bg-white/10 text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white flex items-center justify-center text-sm font-bold transition cursor-pointer z-10";
        }

        const payLabel = `₹${price} നൽകി അൺലോക്ക് ചെയ്യൂ`;

        sheetBody.className = "p-5 sm:p-7 bg-[#fbf7ee] dark:bg-[#151722]";
        sheetBody.innerHTML = `
            <div class="space-y-5 text-center pt-1">
                <div class="space-y-2">
                    <div class="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-emerald-700 to-green-900 text-white flex items-center justify-center shadow-lg shadow-emerald-950/25">
                        <svg class="w-6 h-6 text-emerald-100" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 2.75l7 3.1v5.4c0 4.65-2.98 8.9-7 10.25-4.02-1.35-7-5.6-7-10.25v-5.4l7-3.1z"/><path stroke-linecap="round" stroke-linejoin="round" d="M9.75 11.75V10.5a2.25 2.25 0 114.5 0v1.25m-5.25 0h6v3.75h-6v-3.75z"/></svg>
                    </div>
                    <p class="text-xs font-bold text-[#7c6a5d] dark:text-slate-400 font-['Noto_Sans_Malayalam']">
                        പ്രീമിയം പുസ്തകം
                    </p>
                    <h3 class="text-lg sm:text-xl font-black text-[#1e1b18] dark:text-white leading-snug font-['Anek_Malayalam']">
                        ${safeTitle}
                    </h3>
                </div>

                <div class="p-4 rounded-2xl bg-white dark:bg-[#1a1e2e] border border-[#ebdccb] dark:border-white/10 shadow-xs space-y-1.5">
                    <p class="text-xs font-semibold text-[#6f5d53] dark:text-slate-400 font-['Noto_Sans_Malayalam']">
                        ഒറ്റത്തവണ പേയ്‌മെന്റ്
                    </p>
                    <p class="text-3xl font-black text-emerald-800 dark:text-emerald-400 font-english tabular-nums">
                        ₹${price}
                    </p>
                    <p class="text-[11px] text-[#7c6a5d] dark:text-slate-400 font-['Noto_Sans_Malayalam']">
                        പണമടച്ചാൽ ഉടൻ അൺലോക്ക് ആകും • ഏത് ഉപകരണത്തിൽ നിന്നും വായിക്കാം
                    </p>
                </div>

                <button type="button" id="pw-pay-now-btn" class="${PREMIUM_PAY_BUTTON_CLASS}">
                    ${renderPremiumPayButtonMarkup({ label: payLabel })}
                </button>
            </div>
        `;

        const payNowBtn = sheetBody.querySelector("#pw-pay-now-btn");
        let isOpeningDetails = false;
        payNowBtn?.addEventListener("click", async () => {
            if (isOpeningDetails) return;
            isOpeningDetails = true;
            payNowBtn.disabled = true;
            payNowBtn.innerHTML = renderPremiumPayButtonMarkup({ loading: true });

            try {
                const firebaseUser = await resolveAuthenticatedFirebaseUser();
                const latestUser = getCachedAuthUser();
                await showBuyerDetailsModal({
                    book,
                    activeUser: latestUser,
                    firebaseUser,
                    onProceed: (buyerDetails) => {
                        closeModal();
                        triggerRazorpayPayment({
                            book,
                            buyerDetails,
                            onSuccess: (res) => {
                                showUnlockSuccessBanner(rawTitle);
                                if (typeof onUnlocked === "function") {
                                    onUnlocked(res);
                                }
                            },
                            onFailure: (err) => {
                                if (err !== "dismissed") {
                                    showPaywallToast(
                                        err?.message || "പെയ്‌മെന്റ് പൂർത്തിയാക്കാൻ സാധിച്ചില്ല. ദയവായി വീണ്ടും ശ്രമിക്കുക.",
                                        "error"
                                    );
                                }
                            }
                        });
                    },
                    onBack: () => {
                        showPaywallModal({ book, onUnlocked });
                    }
                });
            } catch (err) {
                isOpeningDetails = false;
                payNowBtn.disabled = false;
                payNowBtn.innerHTML = renderPremiumPayButtonMarkup({ label: payLabel });
                showPaywallToast(err?.message || "വിവരങ്ങൾ തുറക്കാൻ സാധിച്ചില്ല. വീണ്ടും ശ്രമിക്കുക.", "error");
            }
        });
    };

    const renderAuthOrVerifyView = (userState) => {
        const needsVerify = Boolean(userState && userState.uid && userState.emailVerified !== true);
        if (closeBtn) {
            closeBtn.className = "absolute top-3.5 right-3.5 min-w-[44px] min-h-[44px] rounded-full bg-white/15 hover:bg-white/25 text-white flex items-center justify-center text-sm font-bold transition cursor-pointer z-10";
        }
        sheetBody.className = "p-0";
        sheetBody.innerHTML = buildReaderAuthMarkup("pw-gate", {
            heading: "NUQTHA",
            subheading: "Create an account or sign in to continue reading"
        });

        const controller = bindReaderAuthInteractions(sheetBody, "pw-gate", {
            onAuthenticated: (verifiedProfile) => {
                if (verifiedProfile && verifiedProfile.emailVerified) {
                    renderVerifiedCheckoutView();
                }
            }
        });

        if (needsVerify) {
            controller?.switchView("verify");
        } else if (initialTab === "login") {
            controller?.switchView("login");
        }
    };

    const currentUser = getCachedAuthUser();
    if (!currentUser || !currentUser.uid || currentUser.emailVerified !== true) {
        renderAuthOrVerifyView(currentUser);
    } else {
        renderVerifiedCheckoutView();
    }
}

/**
 * Displays the mobile-first Malayalam Login Bottom Sheet when needed
 */
export function showLoginRequiredModal({ book, onLoginSuccess }) {
    showPaywallModal({
        book: book || { id: "", title: "NUQTHA", isPremium: false, price: 0 },
        onUnlocked: onLoginSuccess
    });
}

/**
 * Toast / Banner on successful book unlock
 */
function showUnlockSuccessBanner(bookTitle) {
    const safeTitle = escapePaywallHtml(bookTitle || "പുസ്തകം");
    const banner = document.createElement("div");
    banner.className = "fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-6 py-3.5 rounded-2xl bg-emerald-700 text-white font-bold text-xs sm:text-sm font-['Noto_Sans_Malayalam'] shadow-2xl flex items-center gap-2";
    banner.innerHTML = `
        <span>🎉</span>
        <span>'${safeTitle}' പുസ്തകം വിജയകരമായി അൺലോക്ക് ചെയ്തു! എല്ലാ അധ്യായങ്ങളും ഇപ്പോൾ ലഭ്യമാണ്.</span>
    `;
    document.body.appendChild(banner);
    setTimeout(() => banner.remove(), 4000);
}

export function renderAndroidAppBanner() {
    // Removed legacy manual browser install banner; native one-tap install card handles post-auth prompt cleanly.
}

