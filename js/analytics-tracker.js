/**
 * NUQTHA User Tracking & Advanced Reading Analytics Module
 * - Tracks per-session reader logins in `users/{uid}` (strictly excluding approved admins).
 * - Dispatches non-blocking server-side view counts via POST /api/track-view.
 * - Maintains 3-stage reading engagements in `reading_history` (excluding admins).
 */

import { db, doc, collection, addDoc, getDoc, updateDoc, setDoc, serverTimestamp, increment } from "../firebase-config.js";
import {
    APPROVED_ADMIN_EMAILS,
    checkIsAdminUser,
    getCachedAuthUser,
    initAuthStateListener,
    loadFirebaseAuth
} from "./auth-system.js";
import { checkIsRateLimited } from "./firestore-cache.js";
import {
    getCoarseDeviceLabel,
    normalizeLoginProvider,
    isAdminAnalyticsExcluded as isAdminAnalyticsExcludedCore
} from "./analytics-core.js";

export { getCoarseDeviceLabel, normalizeLoginProvider };

const GUEST_STORAGE_KEY = "nuqtha_guest_id";
const ANON_DEVICE_STORAGE_KEY = "nuqtha_anon_device_id";
const LOGIN_SESSION_PREFIX = "nuqtha_login_session_recorded_";

const inFlightLoginRecords = new Map();
const recentViewDispatchTimestamps = new Map();

function isPermissionError(err) {
    if (!err) return false;
    const code = String(err.code || "").toLowerCase();
    const msg = String(err.message || "").toLowerCase();
    return code.includes("permission-denied") || msg.includes("permission") || msg.includes("insufficient");
}

/**
 * Checks whether the given user profile is an approved admin.
 * Admin activity must NEVER be recorded in users analytics or view stats.
 */
export function isAdminAnalyticsExcluded(user) {
    if (!user) return false;
    if (checkIsAdminUser(user)) return true;
    return isAdminAnalyticsExcludedCore(user, APPROVED_ADMIN_EMAILS);
}

function readLoginSessionMarker(uid) {
    try {
        return typeof sessionStorage !== "undefined" && sessionStorage.getItem(`${LOGIN_SESSION_PREFIX}${uid}`) === "1";
    } catch (_) {
        return false;
    }
}

function writeLoginSessionMarker(uid, active) {
    try {
        if (typeof sessionStorage === "undefined") return;
        if (active) sessionStorage.setItem(`${LOGIN_SESSION_PREFIX}${uid}`, "1");
        else sessionStorage.removeItem(`${LOGIN_SESSION_PREFIX}${uid}`);
    } catch (_) {}
}

export function clearRecordedLoginSessionMarkers() {
    try {
        if (typeof sessionStorage === "undefined") return;
        const toRemove = [];
        for (let i = 0; i < sessionStorage.length; i++) {
            const key = sessionStorage.key(i);
            if (key && key.startsWith(LOGIN_SESSION_PREFIX)) {
                toRemove.push(key);
            }
        }
        toRemove.forEach((k) => sessionStorage.removeItem(k));
    } catch (_) {}
}

/**
 * Returns a persistent Guest Visitor ID or creates a new one
 */
export function getOrCreateGuestId() {
    try {
        let guestId = localStorage.getItem(GUEST_STORAGE_KEY);
        if (!guestId) {
            const rand = Math.random().toString(36).substring(2, 9) + Date.now().toString(36).slice(-4);
            guestId = "guest_" + rand;
            localStorage.setItem(GUEST_STORAGE_KEY, guestId);
        }
        return guestId;
    } catch (_) {
        return "guest_" + Math.random().toString(36).substring(2, 9);
    }
}

/**
 * Persistent random anonymous deviceId for view deduplication (zero PII, no IP).
 */
export function getOrCreateAnonymousDeviceId() {
    try {
        let deviceId = localStorage.getItem(ANON_DEVICE_STORAGE_KEY);
        if (!deviceId || !/^[a-zA-Z0-9_-]{6,120}$/.test(deviceId)) {
            const randomPart = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                ? crypto.randomUUID().replace(/-/g, "")
                : (Math.random().toString(36).slice(2, 12) + Date.now().toString(36));
            deviceId = `dev_${randomPart}`;
            localStorage.setItem(ANON_DEVICE_STORAGE_KEY, deviceId);
        }
        return deviceId;
    } catch (_) {
        return "dev_" + Math.random().toString(36).slice(2, 12);
    }
}

/**
 * Records a user login once per session in `users/{uid}`:
 * - Skips approved admins completely.
 * - Sets `createdAt` and `loginCount: 1` on first login; increments `loginCount` on returning sessions.
 */
export async function recordUserLoginSession(user, options = {}) {
    if (!user || !user.uid) return null;
    if (isAdminAnalyticsExcluded(user)) {
        return { skipped: true, reason: "admin_excluded" };
    }

    const uid = String(user.uid).trim();
    if (!uid) return null;

    if (!options.force && readLoginSessionMarker(uid)) {
        return { skipped: true, reason: "already_recorded_this_session" };
    }

    if (inFlightLoginRecords.has(uid)) {
        return inFlightLoginRecords.get(uid);
    }

    writeLoginSessionMarker(uid, true);

    const task = (async () => {
        try {
            const userRef = doc(db, "users", uid);
            let existingDoc = options.existingProfile || null;
            if (!existingDoc) {
                try {
                    const snap = await getDoc(userRef);
                    existingDoc = snap && snap.exists() ? snap.data() : null;
                } catch (_) {
                    existingDoc = null;
                }
            }

            const providerId = String(user.providerId || existingDoc?.providerId || "google.com");
            const provider = normalizeLoginProvider(providerId);
            const displayName = String(
                user.displayName || user.name || existingDoc?.displayName || existingDoc?.name || "Google User"
            ).trim().slice(0, 150);
            const email = String(user.email || existingDoc?.email || "").trim().slice(0, 200);
            const rawPhoto = typeof user.photoURL === "string"
                ? user.photoURL
                : (typeof user.avatar === "string" ? user.avatar : "");
            const lastDevice = getCoarseDeviceLabel();

            if (!existingDoc) {
                const createPayload = {
                    uid,
                    displayName: displayName === "Google User" && !user.providerId?.includes("google") ? "വായനക്കാരൻ" : displayName,
                    email,
                    provider,
                    providerId,
                    role: "reader",
                    createdAt: serverTimestamp(),
                    lastLoginAt: serverTimestamp(),
                    lastLogin: serverTimestamp(),
                    lastActive: serverTimestamp(),
                    loginCount: 1,
                    lastDevice
                };
                if (typeof user.username === "string" && /^[a-z0-9_.]{3,20}$/.test(user.username.trim().toLowerCase())) {
                    createPayload.username = user.username.trim().toLowerCase();
                }
                if (rawPhoto && rawPhoto.length <= 200000) {
                    createPayload.photoURL = rawPhoto;
                }
                if (typeof user.bio === "string") {
                    createPayload.bio = user.bio;
                }
                await setDoc(userRef, createPayload, { merge: true });
                return { recorded: true, isNewUser: true, uid };
            }

            const updatePayload = {
                uid,
                displayName,
                email,
                provider,
                providerId,
                lastLoginAt: serverTimestamp(),
                lastLogin: serverTimestamp(),
                lastActive: serverTimestamp(),
                loginCount: increment(1),
                lastDevice
            };
            if (rawPhoto && rawPhoto.length <= 200000) {
                updatePayload.photoURL = rawPhoto;
            }
            if (typeof user.bio === "string") {
                updatePayload.bio = user.bio;
            }
            if (!existingDoc.createdAt) {
                updatePayload.createdAt = serverTimestamp();
            }
            if (!existingDoc.role) {
                updatePayload.role = "reader";
            }

            await updateDoc(userRef, updatePayload);
            return { recorded: true, isNewUser: false, uid };
        } catch (err) {
            writeLoginSessionMarker(uid, false);
            if (!isPermissionError(err)) {
                console.warn("[Analytics] Failed to record user login session:", err);
            }
            return null;
        } finally {
            inFlightLoginRecords.delete(uid);
        }
    })();

    inFlightLoginRecords.set(uid, task);
    return task;
}

/**
 * Syncs authenticated user profile to `users` collection in Firestore:
 * { uid, displayName, email, photoURL, bio, lastLogin: serverTimestamp() }
 */
export async function syncUserProfileToFirestore(user) {
    if (!user || !user.uid) return null;
    if (isAdminAnalyticsExcluded(user)) return null;
    if (!user._forceSync && checkIsRateLimited({ scope: "background" })) {
        return null;
    }
    try {
        const userRef = doc(db, "users", user.uid);
        const providerId = String(user.providerId || "google.com");
        const userPayload = {
            uid: user.uid,
            displayName: user.displayName || user.name || "വായനക്കാരൻ",
            email: user.email || "",
            phoneNumber: user.phoneNumber || "",
            provider: normalizeLoginProvider(providerId),
            providerId,
            lastLogin: serverTimestamp(),
            lastActive: serverTimestamp()
        };
        if (typeof user.username === "string" && /^[a-z0-9_.]{3,20}$/.test(user.username.trim().toLowerCase()) && !user._skipUsernameSync) {
            userPayload.username = user.username.trim().toLowerCase();
        }
        if (typeof user.photoURL === "string") {
            userPayload.photoURL = user.photoURL;
        } else if (typeof user.avatar === "string") {
            userPayload.photoURL = user.avatar;
        }
        if (typeof user.bio === "string") {
            userPayload.bio = user.bio;
        }
        if (typeof user.activeDeviceId === "string" && user.activeDeviceId) {
            userPayload.activeDeviceId = user.activeDeviceId;
        }
        if (typeof user.activeSessionToken === "string" && user.activeSessionToken) {
            userPayload.activeSessionToken = user.activeSessionToken;
        }
        if (typeof user.sessionUpdatedAt === "number" && Number.isFinite(user.sessionUpdatedAt)) {
            userPayload.sessionUpdatedAt = user.sessionUpdatedAt;
        }
        if (typeof user.sessionDeviceLabel === "string" && user.sessionDeviceLabel) {
            userPayload.sessionDeviceLabel = user.sessionDeviceLabel;
        }
        await setDoc(userRef, userPayload, { merge: true });
        return userPayload;
    } catch (err) {
        if (!isPermissionError(err)) {
            console.warn("[Analytics] Failed to sync user profile to Firestore:", err);
        }
        return null;
    }
}

/**
 * Dispatches a non-blocking server-side view count to POST /api/track-view.
 * Only called on article/unlocked-chapter render (never on Home feed or book chapter-list overview).
 */
export async function trackContentView({ itemType = "article", itemId = "", bookId = "", article = null } = {}) {
    const cleanType = String(itemType || "").trim().toLowerCase();
    const cleanId = String(itemId || article?.id || "").trim();
    const cleanBookId = String(bookId || "").trim();
    if (!cleanId || (cleanType !== "article" && cleanType !== "chapter")) {
        return { counted: false, reason: "invalid_item" };
    }

    const cachedUser = getCachedAuthUser() || (typeof window !== "undefined" ? window.currentUser : null);
    if (isAdminAnalyticsExcluded(cachedUser)) {
        return { counted: false, reason: "admin_excluded" };
    }

    const dispatchKey = `${cleanType}:${cleanId}`;
    const nowMs = Date.now();
    const lastDispatchedAt = recentViewDispatchTimestamps.get(dispatchKey) || 0;
    if (nowMs - lastDispatchedAt < 5000) {
        return { counted: false, reason: "debounced_window" };
    }
    recentViewDispatchTimestamps.set(dispatchKey, nowMs);

    try {
        let idToken = "";
        try {
            const authMod = await Promise.race([
                loadFirebaseAuth(),
                new Promise((resolve) => setTimeout(() => resolve(null), 1500))
            ]);
            const fbUser = authMod?.auth?.currentUser || null;
            if (fbUser) {
                if (isAdminAnalyticsExcluded({
                    email: fbUser.email || "",
                    phoneNumber: fbUser.phoneNumber || "",
                    uid: fbUser.uid
                })) {
                    return { counted: false, reason: "admin_excluded" };
                }
                idToken = await fbUser.getIdToken().catch(() => "");
            }
        } catch (_) {
            idToken = "";
        }

        const deviceId = getOrCreateAnonymousDeviceId();
        const payload = {
            itemType: cleanType,
            itemId: cleanId,
            bookId: cleanBookId,
            deviceId
        };
        if (idToken) {
            payload.idToken = idToken;
        }

        const bodyJson = JSON.stringify(payload);
        if (typeof fetch === "function") {
            const res = await fetch("/api/track-view", {
                method: "POST",
                keepalive: true,
                headers: {
                    "Content-Type": "application/json",
                    ...(idToken ? { Authorization: `Bearer ${idToken}` } : {})
                },
                body: bodyJson
            });
            return await res.json().catch(() => ({ counted: res.ok }));
        }

        if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
            const blob = new Blob([bodyJson], { type: "application/json" });
            navigator.sendBeacon("/api/track-view", blob);
            return { counted: true, via: "beacon" };
        }
        return { counted: false, reason: "no_transport" };
    } catch (_) {
        return { counted: false, reason: "network_error" };
    }
}

// Active session tracking state in current window
let currentSession = {
    historyDocId: null,
    articleId: null,
    engagedTimer: null,
    scrollListener: null,
    hasEngaged: false,
    hasFullRead: false
};

/**
 * 3-Stage Reading Activity Tracker for /story/[slug] & article.html
 */
export async function trackReadingActivity(article) {
    if (!article || (!article.id && !article.slug && !article.title)) return;

    const targetArticleId = String(article.id || article.slug || article.title);

    // 1. Identify User (Google User OR Persistent Guest Visitor) — exclude admins immediately
    const currentUser = getCachedAuthUser() || (typeof window !== "undefined" ? window.currentUser : null);
    if (isAdminAnalyticsExcluded(currentUser)) {
        return;
    }

    // If already tracked this exact article session in this window load, do not duplicate
    if (currentSession.articleId === targetArticleId && currentSession.historyDocId) {
        return;
    }

    // Cleanup any previous tracking session if navigating between chapters/articles
    cleanupCurrentSession();

    currentSession.articleId = targetArticleId;

    const isGuest = !currentUser || !currentUser.uid;
    const guestId = isGuest ? getOrCreateGuestId() : null;

    const userDetails = isGuest ? {
        userType: "guest",
        isGuest: true,
        guestId: guestId,
        displayName: `Guest (${guestId.slice(-6)})`,
        email: "",
        photoURL: ""
    } : {
        userType: "google",
        isGuest: false,
        uid: currentUser.uid,
        displayName: currentUser.displayName || currentUser.name || "Google User",
        email: currentUser.email || "",
        photoURL: currentUser.photoURL || currentUser.avatar || ""
    };

    // If user is logged in, ensure profile is synced to users collection
    if (!isGuest && currentUser) {
        syncUserProfileToFirestore(currentUser).catch(() => {});
    }

    const rawPath = typeof window !== "undefined" ? (window.location.pathname || "") : "";
    const articleTitle = article.title || article.bookName || "Untitled Article";
    const articleCategory = article.category || "General";
    const articleAuthor = article.author || "NUQTHA";
    const articleSlug = article.slug || article.id || "";

    // ── STAGE 1: Instant Page View ──
    try {
        const payload = {
            event: "page_view",
            status: "page_view",
            engagementStatus: "page_view",
            articleId: targetArticleId,
            articleTitle: articleTitle,
            slug: articleSlug,
            category: articleCategory,
            author: articleAuthor,
            path: rawPath,
            ...userDetails,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        };

        const docRef = await addDoc(collection(db, "reading_history"), payload);
        currentSession.historyDocId = docRef.id;
        if (typeof window !== "undefined") {
            window.__currentTrackedHistoryId = docRef.id;
            window.__currentTrackedArticleId = targetArticleId;
        }
    } catch (err) {
        if (!isPermissionError(err)) {
            console.warn("[Analytics] Error logging Stage 1 Page View:", err);
        }
        return;
    }

    const historyDocId = currentSession.historyDocId;

    // ── STAGE 2: Engaged Read (5+ Seconds) ──
    currentSession.engagedTimer = setTimeout(async () => {
        if (!currentSession.historyDocId || currentSession.hasEngaged) return;
        try {
            currentSession.hasEngaged = true;
            const historyRef = doc(db, "reading_history", historyDocId);
            await updateDoc(historyRef, {
                event: "engaged_read",
                status: "engaged_read",
                engagementStatus: "engaged_read",
                durationSeconds: 5,
                engagedAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            });
        } catch (err) {
            if (!isPermissionError(err)) {
                console.warn("[Analytics] Error updating Stage 2 Engaged Read:", err);
            }
        }
    }, 5000);

    // ── STAGE 3: Full Read (80%+ Scroll Depth) ──
    function checkScrollDepth() {
        if (!currentSession.historyDocId || currentSession.hasFullRead) return;

        const scrollPercent = calculateScrollPercent();
        if (scrollPercent >= 80) {
            currentSession.hasFullRead = true;
            if (currentSession.scrollListener) {
                window.removeEventListener("scroll", currentSession.scrollListener);
                currentSession.scrollListener = null;
            }

            const historyRef = doc(db, "reading_history", historyDocId);
            updateDoc(historyRef, {
                event: "full_read",
                status: "full_read",
                engagementStatus: "full_read",
                scrollPercent: Math.round(scrollPercent),
                fullReadAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            }).catch(err => {
                if (!isPermissionError(err)) {
                    console.warn("[Analytics] Error updating Stage 3 Full Read:", err);
                }
            });
        }
    }

    currentSession.scrollListener = throttle(checkScrollDepth, 250);
    window.addEventListener("scroll", currentSession.scrollListener, { passive: true });

    // Initial check in case of short content or small screen
    setTimeout(checkScrollDepth, 1200);

    // Auto-update history document if a guest logs in during this reading session
    listenAuthUpgrade(historyDocId);
}

function cleanupCurrentSession() {
    if (currentSession.engagedTimer) {
        clearTimeout(currentSession.engagedTimer);
        currentSession.engagedTimer = null;
    }
    if (currentSession.scrollListener) {
        window.removeEventListener("scroll", currentSession.scrollListener);
        currentSession.scrollListener = null;
    }
    currentSession.historyDocId = null;
    currentSession.articleId = null;
    currentSession.hasEngaged = false;
    currentSession.hasFullRead = false;
}

function calculateScrollPercent() {
    if (typeof window === "undefined" || typeof document === "undefined") return 0;
    const docEl = document.documentElement;
    const body = document.body;

    const contentEl = document.getElementById("article-content") ||
                      document.getElementById("standard-article-view") ||
                      document.getElementById("art-content");

    if (contentEl) {
        const rect = contentEl.getBoundingClientRect();
        const winHeight = window.innerHeight || 800;
        const totalHeight = rect.height;

        // If whole article fits in viewport
        if (totalHeight <= winHeight) return 100;

        const scrolled = Math.max(0, -rect.top + (winHeight * 0.75));
        const progress = Math.min(100, Math.round((scrolled / totalHeight) * 100));
        if (progress >= 80) return progress;
    }

    const scrollTop = window.pageYOffset || docEl.scrollTop || body.scrollTop || 0;
    const scrollHeight = Math.max(docEl.scrollHeight, body.scrollHeight) - (window.innerHeight || 800);
    if (scrollHeight <= 0) return 100;
    return Math.min(100, Math.round((scrollTop / scrollHeight) * 100));
}

function throttle(func, wait) {
    let timeout = null;
    let previous = 0;
    return function (...args) {
        const now = Date.now();
        const remaining = wait - (now - previous);
        if (remaining <= 0 || remaining > wait) {
            if (timeout) {
                clearTimeout(timeout);
                timeout = null;
            }
            previous = now;
            func.apply(this, args);
        } else if (!timeout) {
            timeout = setTimeout(() => {
                previous = Date.now();
                timeout = null;
                func.apply(this, args);
            }, remaining);
        }
    };
}

let isAuthUpgradeListening = false;
function listenAuthUpgrade(historyDocId) {
    if (isAuthUpgradeListening) return;
    isAuthUpgradeListening = true;

    initAuthStateListener((user) => {
        if (user && user.uid && !isAdminAnalyticsExcluded(user) && currentSession.historyDocId) {
            syncUserProfileToFirestore(user).catch(() => {});
            try {
                const historyRef = doc(db, "reading_history", currentSession.historyDocId);
                updateDoc(historyRef, {
                    userType: "google",
                    isGuest: false,
                    uid: user.uid,
                    displayName: user.displayName || user.name || "Google User",
                    email: user.email || "",
                    photoURL: user.photoURL || user.avatar || "",
                    updatedAt: serverTimestamp()
                }).catch(() => {});
            } catch (_) {}
        }
    });
}

if (typeof window !== "undefined") {
    window.trackReadingActivity = trackReadingActivity;
    window.trackContentView = trackContentView;
    window.syncUserProfileToFirestore = syncUserProfileToFirestore;
    window.recordUserLoginSession = recordUserLoginSession;
    window.getOrCreateGuestId = getOrCreateGuestId;
    window.getOrCreateAnonymousDeviceId = getOrCreateAnonymousDeviceId;
}
