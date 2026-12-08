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
export async function recordPurchase({ book, user, paymentId, orderId, amount }) {
    if (!book || !book.id) return false;
    const bId = String(book.id).trim();
    const activeUser = user || getCachedAuthUser();
    const uid = String(activeUser?.uid || "").trim();
    if (!uid) return false;

    const platform = getDevicePlatform();
    const docId = buildDeterministicPurchaseDocId(uid, bId);

    const record = {
        bookId: bId,
        bookTitle: book.title || "Premium Book",
        userId: uid,
        userEmail: (activeUser?.email || "").toLowerCase(),
        userName: activeUser?.name || "വായനക്കാരൻ",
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
export async function triggerRazorpayPayment({ book, user, onSuccess, onFailure }) {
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
                triggerRazorpayPayment({ book, onSuccess, onFailure });
            }
        });
        return;
    }

    const firebaseUser = await resolveAuthenticatedFirebaseUser();
    if (!firebaseUser) {
        showPaywallModal({
            book,
            onUnlocked: () => {
                triggerRazorpayPayment({ book, onSuccess, onFailure });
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
                    triggerRazorpayPayment({ book, onSuccess, onFailure });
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

    const cleanTitle = (book.title || "Premium Book").replace(/[*_#~`]/g, "").trim();
    const bookId = String(book.id || book.bookId || "").trim();
    const bookSlug = String(book.slug || book.bookSlug || "").trim();
    const alternateBookIds = Array.isArray(book._mergedBookIds)
        ? book._mergedBookIds.map((v) => String(v || "").trim()).filter(Boolean)
        : [];

    try {
        showPaywallToast("Preparing secure Razorpay checkout...", "info");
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
                ...(alternateBookIds.length ? { alternateBookIds } : {})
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
                name: activeUser?.name || firebaseUser.displayName || "",
                email: activeUser?.email || firebaseUser.email || "",
                contact: activeUser?.phoneNumber || firebaseUser.phoneNumber || ""
            },
            notes: {
                bookId: orderData.bookId || bookId,
                bookTitle: orderData.bookTitle || cleanTitle,
                userId: firebaseUser.uid,
                userName: activeUser?.name || firebaseUser.displayName || "വായനക്കാരൻ"
            },
            theme: {
                color: "#b4532c",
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
                    showPaywallToast("Verifying payment with server...", "info");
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
                            bookTitle: orderData.bookTitle || cleanTitle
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
                        amount: orderData.amount || Number(book.price) || 49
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
                    console.error("[VerifyPayment] Verification failed:", verifyErr);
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
        console.error("[Paywall] Razorpay checkout error:", err?.message || err);
        showPaywallToast(
            err?.message || "പെയ്‌മെന്റ് ആരംഭിക്കാൻ സാധിച്ചില്ല. ദയവായി വീണ്ടും ശ്രമിക്കുക.",
            "error"
        );
        if (typeof onFailure === "function") onFailure(err);
    }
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
 *  - Verified email -> Price card + ONE button "₹{price} നൽകി പുസ്തകം അൺലോക്ക് ചെയ്യൂ"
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

        sheetBody.className = "p-5 sm:p-7 bg-[#fbf7ee] dark:bg-[#151722]";
        sheetBody.innerHTML = `
            <div class="space-y-5 text-center pt-1">
                <div class="space-y-2">
                    <div class="w-14 h-14 mx-auto rounded-2xl bg-[#b4532c] text-white flex items-center justify-center text-2xl shadow-lg shadow-[#b4532c]/25">
                        🔒
                    </div>
                    <p class="text-xs font-bold text-[#8c7a6b] dark:text-slate-400 font-['Noto_Sans_Malayalam']">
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
                    <p class="text-3xl font-black text-[#1e1b18] dark:text-white font-english tabular-nums">
                        ₹${price}
                    </p>
                    <p class="text-[11px] text-[#7c6a5d] dark:text-slate-400 font-['Noto_Sans_Malayalam']">
                        പണമടച്ചാൽ ഉടൻ അൺലോക്ക് ആകും • ഏത് ഉപകരണത്തിൽ നിന്നും വായിക്കാം
                    </p>
                </div>

                <button type="button" id="pw-pay-now-btn" class="w-full min-h-[50px] py-3.5 px-6 rounded-2xl bg-[#b4532c] hover:bg-[#923e1b] text-white font-bold text-sm font-['Noto_Sans_Malayalam'] transition shadow-lg shadow-[#b4532c]/30 active:scale-[0.99] flex items-center justify-center gap-2 cursor-pointer touch-target-44">
                    ₹${price} നൽകി പുസ്തകം അൺലോക്ക് ചെയ്യൂ
                </button>
            </div>
        `;

        sheetBody.querySelector("#pw-pay-now-btn")?.addEventListener("click", () => {
            closeModal();
            triggerRazorpayPayment({
                book,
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

