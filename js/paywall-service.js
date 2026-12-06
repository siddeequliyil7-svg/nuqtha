/**
 * NUQTHA — Premium Book Paywall & Razorpay UPI Payment Service
 * 
 * Features:
 * 1. Seamless iOS Safari Razorpay integration (preloaded embedded modal, no popup blockers or redirect delays)
 * 2. Guided Web App / PWA Installation flow (beforeinstallprompt + Add to Home Screen fallback)
 * 3. Server-side payment verification integration (/api/verify-payment & /api/razorpay-webhook)
 * 4. Purchase verification & synchronization with Firestore `purchases` collection
 * 5. Dynamic book preview (introduction open, chapters locked until purchased)
 */

import {
    getCachedAuthUser,
    checkIsAdminUser,
    signInWithGoogle,
    loadFirebaseAuth,
    ensureAuthInitialized,
    validateDeviceSession
} from "./auth-system.js";
import { openAuthModal } from "./auth-ui.js";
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

    // Must be logged in with a valid Firebase UID for both Free and Paid books
    if (!activeUser || !activeUser.uid) return false;

    try {
        const sessionState = await validateDeviceSession(activeUser.uid);
        if (sessionState && sessionState.valid === false) {
            return false;
        }
    } catch (_) {}

    if (isFree) {
        // Free books require App Installation Confirmation
        return isAppInstalledConfirmed();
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

    // 2. Require signed-in user before creating an order
    if (!activeUser || !activeUser.uid) {
        showLoginRequiredModal({
            book,
            onLoginSuccess: () => {
                triggerRazorpayPayment({ book, onSuccess, onFailure });
            }
        });
        return;
    }

    const firebaseUser = await resolveAuthenticatedFirebaseUser();
    if (!firebaseUser) {
        showLoginRequiredModal({
            book,
            onLoginSuccess: () => {
                triggerRazorpayPayment({ book, onSuccess, onFailure });
            }
        });
        return;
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

/**
 * Displays the Paywall & App Installation Modal.
 *
 * Rules:
 * 1. Admin (sayyidsalman314@gmail.com / admin role) bypasses all locks immediately.
 * 2. Both Free and Paid books require signed-in UID.
 * 3. Paid books unlock via Razorpay checkout (or APK install banner), Free books via App Install confirmation.
 */
export function showPaywallModal({ book, onUnlocked }) {
    if (!book) return;
    ensureAuthInitialized().catch(() => {});

    // 1. Admin Paywall Bypass: Immediately unlock without showing modal
    const activeUser = getCachedAuthUser();
    if (isUserAdmin(activeUser)) {
        if (typeof onUnlocked === "function") onUnlocked();
        return;
    }

    // 2. Mandatory Login Rule: User MUST be logged in with a valid UID
    if (!activeUser || !activeUser.uid) {
        showLoginRequiredModal({
            book,
            onLoginSuccess: () => {
                showPaywallModal({ book, onUnlocked });
            }
        });
        return;
    }

    // Remove any existing paywall modal
    const existingModal = document.getElementById("nuqtha-paywall-modal");
    if (existingModal) existingModal.remove();

    const platform = getDevicePlatform();
    const isIOS = platform === "ios";
    const isPremium = isPremiumBook(book);
    const rawPrice = Number(book.price);
    const price = !isNaN(rawPrice) && rawPrice > 0 ? rawPrice : (isPremium ? 49 : 0);
    const isFree = !isPremium || price === 0;
    const rawTitle = String(book.title || "പുസ്തകം").replace(/[*_#~`]/g, "");
    const cleanTitle = rawTitle
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

    const step1Title = isIOS ? "Tap Share" : "Tap Install";
    const step1Desc = isIOS
        ? "Tap the Share button in Safari's toolbar below."
        : "Tap the Install button below to add NUQTHA to your device.";
    const step2Title = isIOS ? "Add to Home Screen" : "Confirm Install";
    const step2Desc = isIOS
        ? "Scroll down and choose \"Add to Home Screen\" in Safari."
        : "Tap Install on the prompt, or choose \"Install app\" from your browser menu.";
    const step2Hint = isIOS
        ? "Safari Share ➔ Add to Home Screen"
        : "Browser Menu (⋮) ➔ Install app / Add to Home screen";

    const modal = document.createElement("div");
    modal.id = "nuqtha-paywall-modal";
    modal.className = "fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-md animate-fade-in overflow-y-auto";

    modal.innerHTML = `
        <div class="relative w-full max-w-md bg-white dark:bg-[#151722] rounded-3xl border border-[#ebdccb] dark:border-white/10 shadow-2xl p-5 sm:p-7 space-y-5 text-center overflow-hidden my-auto">
            <!-- Background Decorative Ambient Glow -->
            <div class="absolute -top-24 -right-24 w-48 h-48 rounded-full ${isFree ? 'bg-emerald-500/15' : 'bg-amber-500/15'} blur-3xl pointer-events-none" aria-hidden="true"></div>
            <div class="absolute -bottom-24 -left-24 w-48 h-48 rounded-full bg-[#b4532c]/15 blur-3xl pointer-events-none" aria-hidden="true"></div>

            <!-- Close Button -->
            <button id="pw-close-btn" class="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-100 dark:bg-white/10 text-slate-500 hover:text-slate-800 dark:hover:text-white flex items-center justify-center text-xs font-bold transition cursor-pointer z-10" aria-label="Close">
                ✕
            </button>

            <!-- Header Badge & Icon -->
            <div class="space-y-2 pt-1">
                <div class="w-14 h-14 mx-auto rounded-2xl ${isFree ? 'bg-gradient-to-br from-emerald-500 to-teal-600 shadow-emerald-500/25' : 'bg-gradient-to-br from-amber-400 to-amber-600 shadow-amber-500/25'} text-white flex items-center justify-center text-2xl shadow-lg">
                    ${isFree ? '📲' : '🔒'}
                </div>
                
                <!-- Dual Pricing Pill -->
                <div class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full ${isFree ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700' : 'bg-amber-100 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700'} text-xs font-black uppercase tracking-wider font-english">
                    <span>${isFree ? '₹0 • FREE (സൗജന്യം)' : `₹${price} • PREMIUM`}</span>
                </div>

                <h3 class="text-lg sm:text-xl font-black text-[var(--text)] dark:text-white leading-tight font-['Anek_Malayalam']">
                    ${cleanTitle}
                </h3>

                <p class="text-xs text-[#8c7a6b] dark:text-slate-400 font-['Noto_Sans_Malayalam'] leading-relaxed">
                    ${isFree 
                        ? 'ആപ്പ് ഇൻസ്റ്റാൾ ചെയ്താൽ ഈ ബുക്കിലെ മുഴുവൻ അധ്യായങ്ങളും സൗജന്യമായി വായിക്കാം.' 
                        : 'മുഴുവൻ അധ്യായങ്ങളും വായിക്കാൻ ആപ്പ് ഇൻസ്റ്റാൾ ചെയ്യുകയോ ഓൺലൈനായി പെയ്‌മെന്റ് നടത്തുകയോ ചെയ്യുക.'}
                </p>
            </div>

            <!-- 3-Step Guided Web App Installation Card -->
            <div class="space-y-3 text-left">
                <div class="flex items-center justify-between pb-1 border-b border-slate-100 dark:border-white/5">
                    <span class="text-[11px] font-black uppercase tracking-wider text-emerald-800 dark:text-emerald-400 font-english flex items-center gap-1.5">
                        <span class="w-2 h-2 rounded-full bg-emerald-500"></span>
                        <span>Easy 3-Step Web App Install</span>
                    </span>
                    <span class="text-[9px] font-bold text-slate-400 dark:text-slate-500 font-english bg-slate-100 dark:bg-white/5 px-2 py-0.5 rounded-full">Web App</span>
                </div>

                <!-- 3 Steps -->
                <div class="space-y-2.5">
                    <!-- Step 1 -->
                    <div class="flex items-start gap-3 p-3 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/40 transition hover:border-emerald-500 shadow-2xs">
                        <div class="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center text-[11px] font-black flex-shrink-0 shadow-xs">
                            1
                        </div>
                        <div class="min-w-0 flex-1">
                            <h5 class="text-xs font-black text-emerald-950 dark:text-emerald-100 font-english">${step1Title}</h5>
                            <p class="text-[11px] text-emerald-800 dark:text-emerald-300 font-english leading-tight mt-0.5">
                                ${step1Desc}
                            </p>
                        </div>
                        <span class="text-base flex-shrink-0">📲</span>
                    </div>

                    <!-- Step 2 -->
                    <div class="flex items-start gap-3 p-3 rounded-2xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/40 transition hover:border-amber-500 shadow-2xs">
                        <div class="w-6 h-6 rounded-full bg-amber-600 text-white flex items-center justify-center text-[11px] font-black flex-shrink-0 shadow-xs">
                            2
                        </div>
                        <div class="min-w-0 flex-1">
                            <h5 class="text-xs font-black text-amber-950 dark:text-amber-100 font-english">${step2Title}</h5>
                            <p class="text-[11px] text-amber-800 dark:text-amber-300 font-english leading-tight mt-0.5">
                                ${step2Desc}
                            </p>
                            <span class="inline-block mt-1 text-[9px] font-bold text-amber-800 dark:text-amber-300 bg-amber-200/60 dark:bg-amber-900/40 px-2 py-0.5 rounded-md font-english">
                                ${step2Hint}
                            </span>
                        </div>
                        <span class="text-base flex-shrink-0">✨</span>
                    </div>

                    <!-- Step 3 -->
                    <div class="flex items-start gap-3 p-3 rounded-2xl bg-indigo-50/80 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/40 transition hover:border-indigo-500 shadow-2xs">
                        <div class="w-6 h-6 rounded-full bg-indigo-600 text-white flex items-center justify-center text-[11px] font-black flex-shrink-0 shadow-xs">
                            3
                        </div>
                        <div class="min-w-0 flex-1">
                            <h5 class="text-xs font-black text-indigo-950 dark:text-indigo-100 font-english">Open &amp; Read</h5>
                            <p class="text-[11px] text-indigo-800 dark:text-indigo-300 font-english leading-tight mt-0.5">
                                Open NUQTHA from your home screen and enjoy reading your books!
                            </p>
                        </div>
                        <span class="text-base flex-shrink-0">🚀</span>
                    </div>
                </div>
            </div>

            <!-- Action Buttons Row -->
            <div class="space-y-3 pt-2">
                <!-- Primary CTA: Native PWA Install / Guided Add to Home Screen -->
                <button type="button" id="pw-pwa-install-btn" class="w-full py-3.5 px-6 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 text-white font-black text-xs sm:text-sm font-english transition shadow-lg shadow-emerald-700/25 active:scale-98 flex items-center justify-center gap-2 cursor-pointer touch-target-44">
                    <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v12m0 0 4.5-4.5M12 15l-4.5-4.5M5 20h14"/></svg>
                    <span>Install</span>
                </button>

                <!-- Fallback Instructions when browser native install prompt isn't directly exposed -->
                <div id="pw-install-instructions" class="hidden text-left p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-[11px] text-emerald-950 dark:text-emerald-100 font-english space-y-1">
                    <p class="font-bold">How to install NUQTHA:</p>
                    <p>${isIOS
                        ? 'Tap the <strong>Share</strong> button in Safari, then select <strong>Add to Home Screen</strong>.'
                        : 'Open your browser menu (<strong>⋮</strong>) and tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.'}</p>
                </div>

                ${isFree ? `
                    <!-- Free Book Option: Continue Reading after Install / Already Installed -->
                    <button id="pw-continue-free-btn" class="w-full py-3 px-5 rounded-2xl bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 text-[var(--text)] dark:text-white font-bold text-xs sm:text-sm font-['Noto_Sans_Malayalam'] transition flex items-center justify-center gap-2 cursor-pointer touch-target-44">
                        <span>തുടർന്നു വായിക്കുക (Continue / App Installed) &rarr;</span>
                    </button>
                ` : `
                    <!-- Paid Book Option: Razorpay Payment CTA -->
                    <div class="relative flex items-center justify-center py-0.5">
                        <div class="border-t border-slate-200 dark:border-white/10 w-full"></div>
                        <span class="bg-white dark:bg-[#151722] px-2.5 text-[9px] uppercase font-black text-slate-400 font-english tracking-widest relative">or pay to read on web</span>
                    </div>

                    <button id="pw-pay-now-btn" class="w-full py-3.5 px-6 rounded-2xl bg-[#b4532c] hover:bg-[#923e1b] text-white font-bold text-xs sm:text-sm font-english transition shadow-lg shadow-[#b4532c]/30 active:scale-98 flex items-center justify-center gap-2 cursor-pointer touch-target-44">
                        <svg class="w-5 h-5 fill-current" viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/></svg>
                        <span>⚡ Pay ₹${price} to Unlock Full Book</span>
                    </button>
                    <p class="text-[10px] text-[#8c7a6b] dark:text-[#94a3b8] font-english">
                        Instant UPI / GPay / PhonePe / Card payment &bull; Unlocks immediately
                    </p>
                `}
            </div>
        </div>
    `;

    document.body.appendChild(modal);

    // Close button
    const closeBtn = modal.querySelector("#pw-close-btn");
    closeBtn?.addEventListener("click", () => modal.remove());
    modal.addEventListener("click", (e) => {
        if (e.target === modal) modal.remove();
    });

    // Native PWA Install / Add-to-Home-Screen handler
    const installBtn = modal.querySelector("#pw-pwa-install-btn");
    const instructionsBox = modal.querySelector("#pw-install-instructions");
    installBtn?.addEventListener("click", async () => {
        let installed = false;
        installBtn.disabled = true;
        try {
            if (typeof window !== "undefined" && typeof window.NUQTHA_INSTALL?.installNow === "function") {
                installed = await window.NUQTHA_INSTALL.installNow({ silentFallback: true });
            } else if (typeof window !== "undefined" && window.deferredPrompt) {
                const promptEvent = window.deferredPrompt;
                window.deferredPrompt = null;
                await promptEvent.prompt();
                const { outcome } = await promptEvent.userChoice;
                installed = outcome === "accepted";
            }
        } catch (err) {
            console.warn("[Paywall] PWA install prompt error:", err);
        } finally {
            installBtn.disabled = false;
        }

        if (installed) {
            markAppInstalledConfirmed();
            if (isFree) {
                modal.remove();
                showUnlockSuccessBanner(rawTitle);
                if (typeof onUnlocked === "function") {
                    onUnlocked();
                }
            } else {
                showPaywallToast("NUQTHA installed! Complete payment below to unlock this premium book.", "success");
            }
            return;
        }

        // Native prompt not exposed (e.g. iOS Safari or browser menu required): reveal clear PWA steps inside modal
        instructionsBox?.classList.remove("hidden");
        showPwaInstallGuideToast(isIOS);
    });

    // Continue Free Button for Free Books
    const continueFreeBtn = modal.querySelector("#pw-continue-free-btn");
    continueFreeBtn?.addEventListener("click", () => {
        markAppInstalledConfirmed();
        modal.remove();
        showUnlockSuccessBanner(rawTitle);
        if (typeof onUnlocked === "function") {
            onUnlocked();
        }
    });

    // Pay Now button (Web / iOS or Android alternative)
    const payBtn = modal.querySelector("#pw-pay-now-btn");
    payBtn?.addEventListener("click", () => {
        modal.remove();
        triggerRazorpayPayment({
            book,
            onSuccess: (res) => {
                showUnlockSuccessBanner(cleanTitle);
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
}

/**
 * Displays the sleek "Login Required" modal before opening/reading any book
 */
export function showLoginRequiredModal({ book, onLoginSuccess }) {
    const existing = document.getElementById("nuqtha-login-prompt-modal");
    if (existing) existing.remove();

    const cleanTitle = (book?.title || "പുസ്തകം").replace(/[*_#~`]/g, "");

    const modal = document.createElement("div");
    modal.id = "nuqtha-login-prompt-modal";
    modal.className = "fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-md animate-fade-in";

    modal.innerHTML = `
        <div class="relative w-full max-w-sm bg-white dark:bg-[#151722] rounded-3xl border border-[#ebdccb] dark:border-white/10 shadow-2xl p-6 sm:p-7 space-y-5 text-center overflow-hidden my-auto">
            <!-- Close Button -->
            <button id="login-prompt-close-btn" class="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-100 dark:bg-white/10 text-slate-500 hover:text-slate-800 dark:hover:text-white flex items-center justify-center text-xs font-bold transition cursor-pointer" aria-label="Close">
                ✕
            </button>

            <!-- Brand Icon -->
            <div class="space-y-2 pt-2">
                <div class="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-tr from-[#1d4ed8] to-[#3b82f6] text-white flex items-center justify-center text-2xl shadow-lg shadow-blue-500/25">
                    🔑
                </div>
                <div class="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 text-[10px] font-black uppercase tracking-wider font-english">
                    <span>LOGIN REQUIRED • പ്രവേശനം</span>
                </div>
                <h3 class="text-lg font-black text-[var(--text)] dark:text-white leading-tight font-['Anek_Malayalam']">
                    ${cleanTitle}
                </h3>
                <p class="text-xs text-[#8c7a6b] dark:text-slate-400 font-['Noto_Sans_Malayalam'] leading-relaxed">
                    പുസ്തകങ്ങളും അധ്യായങ്ങളും വായിക്കുന്നതിനായി ദയവായി ആദ്യം അക്കൗണ്ടിലേക്ക് ലോഗിൻ ചെയ്യുക.
                </p>
            </div>

            <!-- Action Buttons -->
            <div class="space-y-2.5 pt-1">
                <!-- 1-Click Google Sign In -->
                <button id="prompt-google-signin-btn" class="w-full py-3.5 px-5 rounded-2xl bg-white dark:bg-[#1c2030] hover:bg-slate-50 dark:hover:bg-[#252b40] text-slate-700 dark:text-white border border-slate-200 dark:border-white/15 font-bold text-xs sm:text-sm font-english transition shadow-xs flex items-center justify-center gap-3 cursor-pointer touch-target-44 active:scale-98">
                    <svg class="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/></svg>
                    <span>Continue with Google</span>
                </button>

                <!-- Phone OTP Alternative -->
                <button id="prompt-phone-signin-btn" class="w-full py-3 px-4 rounded-2xl bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 text-slate-600 dark:text-slate-300 font-semibold text-xs font-english transition flex items-center justify-center gap-2 cursor-pointer touch-target-44">
                    <span>📱 Sign in with Phone Number (OTP)</span>
                </button>
            </div>
        </div>
    `;

    document.body.appendChild(modal);

    const closeBtn = modal.querySelector("#login-prompt-close-btn");
    closeBtn?.addEventListener("click", () => modal.remove());
    modal.addEventListener("click", (e) => {
        if (e.target === modal) modal.remove();
    });

    // Google Sign In Click
    const googleBtn = modal.querySelector("#prompt-google-signin-btn");
    googleBtn?.addEventListener("click", async () => {
        try {
            googleBtn.disabled = true;
            googleBtn.innerHTML = `<span>ലോഗിൻ ചെയ്യുന്നു...</span>`;
            await signInWithGoogle();
            modal.remove();
            if (typeof onLoginSuccess === "function") {
                onLoginSuccess();
            }
        } catch (err) {
            console.warn("[Paywall Login] Google error:", err);
            googleBtn.disabled = false;
            googleBtn.innerHTML = `<span>Continue with Google</span>`;
            if (err?.code !== "auth/popup-closed-by-user") {
                showPaywallToast("Google ലോഗിൻ പരാജയപ്പെട്ടു. ദയവായി വീണ്ടും ശ്രമിക്കുക.", "error");
            }
        }
    });

    // Phone OTP Click
    const phoneBtn = modal.querySelector("#prompt-phone-signin-btn");
    phoneBtn?.addEventListener("click", () => {
        modal.remove();
        if (typeof openAuthModal === "function") {
            openAuthModal("phone");
        }
    });
}

/**
 * Toast notification with clear PWA "Add to Home Screen / Install App" guidance
 */
function showPwaInstallGuideToast(isIOS = false) {
    const existing = document.getElementById("nuqtha-download-toast");
    if (existing) existing.remove();

    const toast = document.createElement("div");
    toast.id = "nuqtha-download-toast";
    toast.className = "fixed bottom-5 left-1/2 -translate-x-1/2 z-[80] max-w-sm w-[90%] p-3.5 rounded-2xl bg-emerald-800 text-white shadow-2xl flex items-center gap-3 text-xs font-english";
    toast.innerHTML = `
        <span class="text-xl">📲</span>
        <div class="min-w-0 flex-1">
            <p class="font-bold">Install NUQTHA Web App</p>
            <p class="text-[10px] text-emerald-200">${isIOS ? "Tap Share in Safari, then Add to Home Screen." : "Open browser menu (⋮) and tap Install app / Add to Home screen."}</p>
        </div>
        <button type="button" class="text-white/80 hover:text-white text-xs px-1 cursor-pointer">✕</button>
    `;
    toast.querySelector("button")?.addEventListener("click", () => toast.remove());
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 6000);
}

/**
 * Toast / Banner on successful book unlock
 */
function showUnlockSuccessBanner(bookTitle) {
    const safeTitle = String(bookTitle || "പുസ്തകം")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    const banner = document.createElement("div");
    banner.className = "fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-6 py-3.5 rounded-2xl bg-emerald-700 text-white font-bold text-xs sm:text-sm font-['Noto_Sans_Malayalam'] shadow-2xl flex items-center gap-2 animate-bounce";
    banner.innerHTML = `
        <span>🎉</span>
        <span>'${safeTitle}' പുസ്തകം വിജയകരമായി അൺലോക്ക് ചെയ്തു! എല്ലാ അധ്യായങ്ങളും ഇപ്പോൾ ലഭ്യമാണ്.</span>
    `;
    document.body.appendChild(banner);
    setTimeout(() => banner.remove(), 4000);
}

/**
 * Renders subtle PWA "Install" banner on Free Books when not yet installed
 */
export function renderAndroidAppBanner(container) {
    if (!container || isAppInstalledConfirmed()) return;
    if (
        (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches) ||
        (typeof navigator !== "undefined" && navigator.standalone === true)
    ) {
        return;
    }

    if (document.getElementById("nuqtha-android-free-banner")) return;

    // Check if dismissed previously
    if (sessionStorage.getItem("nuqtha_android_prompt_dismissed") === "true") return;

    const banner = document.createElement("div");
    banner.id = "nuqtha-android-free-banner";
    banner.className = "fixed bottom-5 left-4 right-4 sm:left-auto sm:right-6 sm:max-w-md z-50 p-3.5 sm:p-4 rounded-2xl bg-white/95 dark:bg-[#121622]/95 backdrop-blur-md border border-emerald-300 dark:border-emerald-700/60 shadow-2xl flex items-center justify-between gap-3 text-xs";
    banner.innerHTML = `
        <div class="flex items-center gap-2.5 min-w-0">
            <span class="text-xl flex-shrink-0">📲</span>
            <div class="min-w-0">
                <p class="font-bold text-emerald-950 dark:text-emerald-200 truncate font-['Noto_Sans_Malayalam']">
                    ഹോം സ്ക്രീനിൽ NUQTHA ആപ്പ് ഇൻസ്റ്റാൾ ചെയ്യാം
                </p>
                <p class="text-[10px] text-emerald-800 dark:text-emerald-400 font-english">
                    Install NUQTHA Web App for faster reading
                </p>
            </div>
        </div>
        <div class="flex items-center gap-2 flex-shrink-0">
            <button type="button" id="nuqtha-banner-install-btn" class="px-3.5 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs font-english transition shadow-xs cursor-pointer">
                Install
            </button>
            <button type="button" id="nuqtha-banner-dismiss-btn" class="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xs px-1 cursor-pointer">
                ✕
            </button>
        </div>
    `;

    banner.querySelector("#nuqtha-banner-install-btn")?.addEventListener("click", async () => {
        if (typeof window !== "undefined" && typeof window.NUQTHA_INSTALL?.installNow === "function") {
            const ok = await window.NUQTHA_INSTALL.installNow();
            if (ok) {
                markAppInstalledConfirmed();
                banner.remove();
            }
        } else {
            showPwaInstallGuideToast(getDevicePlatform() === "ios");
        }
    });
    banner.querySelector("#nuqtha-banner-dismiss-btn")?.addEventListener("click", () => {
        banner.remove();
        try { sessionStorage.setItem("nuqtha_android_prompt_dismissed", "true"); } catch (_) {}
    });

    document.body.appendChild(banner);
}
