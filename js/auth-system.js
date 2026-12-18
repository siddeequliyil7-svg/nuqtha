/**
 * NUQTHA Authentication & Role-Based Access Control (RBAC) System
 * Supports Google Sign-In, Email/Password, and Phone Number (OTP)
 * Powered by Firebase Auth v10.8.0
 */

import { app, db, doc, getDoc, setDoc, serverTimestamp, onSnapshot, uploadImageDataUrl } from "../firebase-config.js";
import { checkIsRateLimited } from "./firestore-cache.js";
import {
    clearRecordedLoginSessionMarkers,
    recordUserLoginSession,
    syncUserProfileToFirestore
} from "./analytics-tracker.js";

// Cache for loaded Firebase Auth & Firestore SDK modules
let authModulePromise = null;
let firestoreSdkPromise = null;
let currentRecaptchaVerifier = null;
let currentConfirmationResult = null;
let activeSessionUnsubscribe = null;
let deferredSessionWatchTimer = null;
let activeSessionWatchUid = "";
let claimingSessionUid = "";
let isHandlingSessionConflict = false;

export const USERNAME_PATTERN = /^[a-z0-9_.]{3,20}$/;
export const GENERIC_CREDENTIAL_ERROR = "Incorrect username or password.";

// Approved Admin Identifiers
export const APPROVED_ADMIN_EMAILS = [
    "sayyidsalman314@gmail.com",
    "aboobakersiddeequliyil@gmail.com",
    "admin@nuqtha.com",
    "nuqtha.editor@gmail.com"
];

export const APPROVED_ADMIN_PHONES = [];

export const AUTH_STORAGE_KEY = "nuqtha_auth_user";
export const LEGACY_GOOGLE_KEY = "nuqtha_google_user";
export const ADMIN_SESSION_KEY = "nuqtha_admin_auth";
export const DEVICE_ID_STORAGE_KEY = "nuqtha_device_id";
export const SESSION_TOKEN_STORAGE_KEY = "nuqtha_session_token";

let memoryDeviceId = "";
let memorySessionToken = "";

function readStorageValue(key) {
    try {
        const localVal = typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
        if (localVal) return localVal;
    } catch (_) {}
    try {
        const sessVal = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(key) : null;
        if (sessVal) return sessVal;
    } catch (_) {}
    return "";
}

function writeStorageValue(key, value) {
    try {
        if (typeof localStorage !== "undefined") {
            if (value) localStorage.setItem(key, value);
            else localStorage.removeItem(key);
        }
    } catch (_) {}
    try {
        if (typeof sessionStorage !== "undefined") {
            if (value) sessionStorage.setItem(key, value);
            else sessionStorage.removeItem(key);
        }
    } catch (_) {}
}

function generateOpaqueId(prefix) {
    try {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
            return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
        }
    } catch (_) {}
    const randA = Math.random().toString(36).slice(2, 10);
    const randB = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${randA}${randB}_${Date.now().toString(36)}`;
}

export function getOrCreateDeviceId() {
    const existing = readStorageValue(DEVICE_ID_STORAGE_KEY) || memoryDeviceId;
    if (existing) {
        memoryDeviceId = existing;
        writeStorageValue(DEVICE_ID_STORAGE_KEY, existing);
        return existing;
    }
    const created = generateOpaqueId("dev");
    memoryDeviceId = created;
    writeStorageValue(DEVICE_ID_STORAGE_KEY, created);
    return created;
}

export function getOrCreateSessionToken() {
    const existing = readStorageValue(SESSION_TOKEN_STORAGE_KEY) || memorySessionToken;
    if (existing) {
        memorySessionToken = existing;
        writeStorageValue(SESSION_TOKEN_STORAGE_KEY, existing);
        return existing;
    }
    const created = generateOpaqueId("sess");
    memorySessionToken = created;
    writeStorageValue(SESSION_TOKEN_STORAGE_KEY, created);
    return created;
}

export function rotateSessionToken() {
    const nextToken = generateOpaqueId("sess");
    memorySessionToken = nextToken;
    writeStorageValue(SESSION_TOKEN_STORAGE_KEY, nextToken);
    return nextToken;
}

export function clearLocalSessionToken() {
    memorySessionToken = "";
    writeStorageValue(SESSION_TOKEN_STORAGE_KEY, "");
}

export function evaluateDeviceSessionMatch(remoteProfile, localIdentity = {}) {
    if (!remoteProfile || typeof remoteProfile !== "object") {
        return { valid: true, needsBackfill: true };
    }
    // Check if exempt admin account (sayyidsalman314@gmail.com or aboobakersiddeequliyil@gmail.com)
    const remoteEmail = String(remoteProfile.email || "").toLowerCase().trim();
    if (isExemptAdminUser(remoteEmail)) {
        return { valid: true, exemptAdmin: true };
    }

    const remoteDeviceId = typeof remoteProfile.activeDeviceId === "string" ? remoteProfile.activeDeviceId.trim() : "";
    const remoteSessionToken = typeof remoteProfile.activeSessionToken === "string" ? remoteProfile.activeSessionToken.trim() : "";

    if (!remoteDeviceId && !remoteSessionToken) {
        return { valid: true, needsBackfill: true };
    }

    const localDeviceId = String(localIdentity.deviceId || getOrCreateDeviceId() || "").trim();
    const localSessionToken = String(localIdentity.sessionToken || getOrCreateSessionToken() || "").trim();

    if (remoteDeviceId && localDeviceId && remoteDeviceId !== localDeviceId) {
        return {
            valid: false,
            reason: "device_mismatch",
            remoteDeviceId,
            remoteSessionToken
        };
    }

    if (remoteSessionToken && localSessionToken && remoteSessionToken !== localSessionToken) {
        return {
            valid: false,
            reason: "session_token_mismatch",
            remoteDeviceId,
            remoteSessionToken
        };
    }

    return {
        valid: true,
        needsBackfill: !remoteDeviceId || !remoteSessionToken
    };
}

/**
 * Dynamically loads Firebase Auth SDK from CDN
 */
export function loadFirebaseAuth() {
    if (!authModulePromise) {
        authModulePromise = import("https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js")
            .then(mod => {
                const auth = mod.getAuth(app);
                auth.languageCode = "ml";
                return { auth, ...mod };
            })
            .catch(err => {
                console.warn("[Auth] Failed to load firebase-auth.js:", err);
                authModulePromise = null;
                throw err;
            });
    }
    return authModulePromise;
}

/**
 * Dynamically loads Firebase Firestore SDK helpers (e.g., runTransaction) when needed
 */
export function loadFirebaseFirestoreSdk() {
    if (!firestoreSdkPromise) {
        firestoreSdkPromise = import("https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js")
            .catch(err => {
                console.warn("[Auth] Failed to load firebase-firestore.js:", err);
                firestoreSdkPromise = null;
                throw err;
            });
    }
    return firestoreSdkPromise;
}

/**
 * Maps a Firebase user object into a clean normalized NUQTHA profile
 */
export function mapFirebaseUser(user) {
    if (!user) return null;
    const email = user.email || "";
    const phone = user.phoneNumber || "";
    const name = user.displayName || (phone ? `User (${phone.slice(-4)})` : (email ? email.split("@")[0] : "വായനക്കാരൻ"));
    const isAdmin = checkIsAdminUser({ email, phoneNumber: phone, uid: user.uid });

    return {
        uid: user.uid,
        name: name,
        email: email,
        phoneNumber: phone,
        avatar: user.photoURL || "",
        emailVerified: user.emailVerified === true,
        role: isAdmin ? "admin" : "reader",
        isAdmin: isAdmin,
        providerId: user.providerData && user.providerData[0] ? user.providerData[0].providerId : "firebase"
    };
}

/**
 * Checks if a user has admin privileges
 */
export function checkIsAdminUser(user) {
    if (!user) return false;
    if (user.isAdmin === true || user.role === "admin") return true;

    // Check email against approved list
    const email = (user.email || "").toLowerCase().trim();
    if (email) {
        if (APPROVED_ADMIN_EMAILS.map(e => e.toLowerCase()).includes(email)) return true;
        if (window.APPROVED_ADMIN_EMAILS && Array.isArray(window.APPROVED_ADMIN_EMAILS)) {
            if (window.APPROVED_ADMIN_EMAILS.map(e => e.toLowerCase()).includes(email)) return true;
        }
    }

    // Check phone against approved list
    const phone = (user.phoneNumber || "").replace(/\s+/g, "");
    if (phone) {
        if (APPROVED_ADMIN_PHONES.includes(phone)) return true;
        if (window.APPROVED_ADMIN_PHONES && Array.isArray(window.APPROVED_ADMIN_PHONES)) {
            if (window.APPROVED_ADMIN_PHONES.includes(phone)) return true;
        }
    }

    // Check admin session key
    if (typeof sessionStorage !== "undefined" && sessionStorage.getItem(ADMIN_SESSION_KEY) === "true") {
        return true;
    }

    return false;
}

/**
 * Strictly checks if a user is signed in, has a verified email, and matches an approved admin email
 */
export function isVerifiedApprovedAdmin(user) {
    if (!user || !user.uid || user.emailVerified !== true) return false;
    const email = String(user.email || "").toLowerCase().trim();
    if (!email) return false;
    const baseList = APPROVED_ADMIN_EMAILS.map(e => String(e || "").toLowerCase().trim());
    if (baseList.includes(email)) return true;
    if (typeof window !== "undefined" && Array.isArray(window.APPROVED_ADMIN_EMAILS)) {
        return window.APPROVED_ADMIN_EMAILS.map(e => String(e || "").toLowerCase().trim()).includes(email);
    }
    return false;
}

/**
 * Checks if the user is one of the exempt multi-device admin accounts
 * (sayyidsalman314@gmail.com or aboobakersiddeequliyil@gmail.com case-insensitively)
 */
export function isExemptAdminUser(userOrEmail) {
    const email = typeof userOrEmail === "string" 
        ? userOrEmail.toLowerCase().trim() 
        : String(userOrEmail?.email || "").toLowerCase().trim();
    if (!email) return false;
    const exemptEmails = [
        "sayyidsalman314@gmail.com",
        "aboobakersiddeequliyil@gmail.com"
    ];
    return exemptEmails.includes(email);
}

/**
 * Safely persists user to localStorage with fallback
 */
export function safeSaveAuthUser(profile) {
    try {
        if (profile) {
            const data = JSON.stringify(profile);
            localStorage.setItem(AUTH_STORAGE_KEY, data);
            localStorage.setItem(LEGACY_GOOGLE_KEY, data);
        } else {
            localStorage.removeItem(AUTH_STORAGE_KEY);
            localStorage.removeItem(LEGACY_GOOGLE_KEY);
        }
    } catch (e) {
        try {
            if (profile) {
                const data = JSON.stringify(profile);
                sessionStorage.setItem(AUTH_STORAGE_KEY, data);
                sessionStorage.setItem(LEGACY_GOOGLE_KEY, data);
            } else {
                sessionStorage.removeItem(AUTH_STORAGE_KEY);
                sessionStorage.removeItem(LEGACY_GOOGLE_KEY);
            }
        } catch (_) {}
    }
    if (typeof window !== "undefined") {
        try {
            window.dispatchEvent(new CustomEvent("nuqtha_auth_changed", { detail: { user: profile } }));
        } catch (_) {}
    }
}

/**
 * Retrieves cached user to prevent UI flicker
 */
export function getCachedAuthUser() {
    try {
        const stored = localStorage.getItem(AUTH_STORAGE_KEY) || localStorage.getItem(LEGACY_GOOGLE_KEY) || sessionStorage.getItem(AUTH_STORAGE_KEY);
        if (stored) {
            const parsed = JSON.parse(stored);
            if (parsed && (parsed.uid || parsed.name || parsed.email || parsed.phoneNumber)) {
                // Re-evaluate admin state
                parsed.isAdmin = checkIsAdminUser(parsed);
                parsed.role = parsed.isAdmin ? "admin" : "reader";
                return parsed;
            }
        }
    } catch (_) {}
    return null;
}

function mergeStoredProfileFields(baseProfile, storedProfile, options = {}) {
    if (!baseProfile || !storedProfile || typeof storedProfile !== "object") return baseProfile;
    if (storedProfile.uid && baseProfile.uid && storedProfile.uid !== baseProfile.uid) {
        return baseProfile;
    }

    const preferSource = options.preferSource === true;
    const merged = { ...baseProfile };

    const storedName = typeof storedProfile.displayName === "string" && storedProfile.displayName.trim()
        ? storedProfile.displayName.trim()
        : (typeof storedProfile.name === "string" && storedProfile.name.trim() ? storedProfile.name.trim() : "");
    if (storedName && (preferSource || !merged.name || storedProfile.updatedAt)) {
        merged.name = storedName;
        merged.displayName = storedName;
    }

    const hasStoredPhotoProp = Object.prototype.hasOwnProperty.call(storedProfile, "photoURL") ||
        Object.prototype.hasOwnProperty.call(storedProfile, "avatar");
    const storedAvatar = storedProfile.photoURL !== undefined
        ? storedProfile.photoURL
        : storedProfile.avatar;

    if (typeof storedAvatar === "string") {
        const isCustomDataUrl = storedAvatar.startsWith("data:image/");
        if (preferSource && hasStoredPhotoProp) {
            merged.avatar = storedAvatar;
            merged.photoURL = storedAvatar;
        } else if (isCustomDataUrl || (storedAvatar && !merged.avatar)) {
            merged.avatar = storedAvatar;
            merged.photoURL = storedAvatar;
        } else if (storedProfile.updatedAt && storedAvatar === "") {
            merged.avatar = "";
            merged.photoURL = "";
        }
    }

    if (typeof storedProfile.username === "string" && storedProfile.username.trim()) {
        merged.username = storedProfile.username.trim().toLowerCase();
    }
    if (typeof storedProfile.bio === "string") {
        merged.bio = storedProfile.bio;
    }
    if (storedProfile.updatedAt) {
        merged.updatedAt = storedProfile.updatedAt;
    }

    return merged;
}

async function fetchUserProfileFromFirestore(uid) {
    if (!uid || checkIsRateLimited({ scope: "background" })) return null;
    try {
        const snap = await getDoc(doc(db, "users", uid));
        return snap.exists() ? snap.data() : null;
    } catch (err) {
        console.warn("[Auth] Failed to fetch profile from Firestore:", err);
        return null;
    }
}

function getDeviceLabel() {
    if (typeof navigator === "undefined") return "Web Browser";
    const ua = String(navigator.userAgent || "Web Browser");
    if (/android/i.test(ua)) return "Android Device";
    if (/iphone|ipad|ipod/i.test(ua)) return "iOS Device";
    if (/windows/i.test(ua)) return "Windows Browser";
    if (/macintosh|mac os/i.test(ua)) return "Mac Browser";
    return ua.slice(0, 80);
}

/**
 * Claims single-device session ownership in Firestore `users/{uid}` upon sign-in or legacy backfill.
 */
export async function claimActiveDeviceSession(profile, options = {}) {
    if (!profile || !profile.uid) return null;
    const uid = String(profile.uid).trim();
    const deviceId = getOrCreateDeviceId();
    const sessionToken = options.rotate ? rotateSessionToken() : getOrCreateSessionToken();
    const sessionUpdatedAt = Date.now();
    const sessionDeviceLabel = getDeviceLabel();

    claimingSessionUid = uid;
    try {
        const enriched = {
            ...profile,
            activeDeviceId: deviceId,
            activeSessionToken: sessionToken,
            sessionUpdatedAt,
            sessionDeviceLabel,
            _forceSync: true
        };
        const synced = await syncUserProfileToFirestore(enriched);
        if (!synced) {
            await setDoc(doc(db, "users", uid), {
                uid,
                activeDeviceId: deviceId,
                activeSessionToken: sessionToken,
                sessionUpdatedAt,
                sessionDeviceLabel,
                lastActive: serverTimestamp()
            }, { merge: true });
        }
        return { deviceId, sessionToken, sessionUpdatedAt };
    } catch (err) {
        console.warn("[SessionLock] Could not claim device session:", err?.message || err);
        return null;
    } finally {
        setTimeout(() => {
            if (claimingSessionUid === uid) claimingSessionUid = "";
        }, 1200);
    }
}

export function stopSessionWatch() {
    if (deferredSessionWatchTimer) {
        clearTimeout(deferredSessionWatchTimer);
        deferredSessionWatchTimer = null;
    }
    if (typeof activeSessionUnsubscribe === "function") {
        try {
            activeSessionUnsubscribe();
        } catch (_) {}
    }
    activeSessionUnsubscribe = null;
    activeSessionWatchUid = "";
}

export function showSessionConflictModal() {
    if (typeof document === "undefined") return null;
    const existing = document.getElementById("nuqtha-session-conflict-modal");
    if (existing) existing.remove();

    const modal = document.createElement("div");
    modal.id = "nuqtha-session-conflict-modal";
    modal.className = "fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.innerHTML = `
        <div class="relative w-full max-w-sm bg-white dark:bg-[#151722] rounded-3xl border border-[#ebdccb] dark:border-white/10 shadow-2xl p-6 text-center space-y-4">
            <div class="w-12 h-12 mx-auto rounded-2xl bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 flex items-center justify-center text-2xl">
                🔐
            </div>
            <h3 class="text-lg font-black text-[#1e1b18] dark:text-white font-['Anek_Malayalam']">
                മറ്റൊരു ഉപകരണത്തിൽ ലോഗിൻ ചെയ്തു
            </h3>
            <p class="text-xs text-[#5a4b41] dark:text-slate-300 font-['Noto_Sans_Malayalam'] leading-relaxed">
                ഒരേസമയം ഒരു ഫോണിലോ ബ്രൗസറിലോ മാത്രമേ അക്കൗണ്ട് ഉപയോഗിക്കാൻ കഴിയൂ. മറ്റൊരു ഉപകരണത്തിൽ ലോഗിൻ ചെയ്തതിനാൽ ഇവിടെയുള്ള സെഷൻ സുരക്ഷാ കാരണങ്ങളാൽ അവസാനിപ്പിച്ചിരിക്കുന്നു. തുടരാൻ വീണ്ടും ലോഗിൻ ചെയ്യൂ.
            </p>
            <button id="nuqtha-session-conflict-ok" type="button" class="w-full min-h-[44px] py-3 rounded-2xl bg-[#b4532c] hover:bg-[#923e1b] text-white font-bold text-xs font-['Noto_Sans_Malayalam'] transition cursor-pointer">
                ശരി, മനസ്സിലായി
            </button>
        </div>
    `;
    document.body.appendChild(modal);
    const closeBtn = modal.querySelector("#nuqtha-session-conflict-ok");
    closeBtn?.addEventListener("click", () => modal.remove());
    modal.addEventListener("click", (e) => {
        if (e.target === modal) modal.remove();
    });
    return modal;
}

async function handleSessionConflict() {
    if (isHandlingSessionConflict) return;
    isHandlingSessionConflict = true;
    stopSessionWatch();
    clearLocalSessionToken();
    safeSaveAuthUser(null);
    try {
        const { auth, signOut } = await loadFirebaseAuth();
        await signOut(auth);
    } catch (e) {
        console.warn("[SessionLock] Error signing out conflicting session:", e);
    }
    try {
        if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(ADMIN_SESSION_KEY);
    } catch (_) {}
    if (typeof window !== "undefined") {
        try {
            window.dispatchEvent(new CustomEvent("nuqtha:session-conflict"));
        } catch (_) {}
    }
    setTimeout(() => {
        isHandlingSessionConflict = false;
    }, 1000);
}

/**
 * Validates that the current device/session matches the user's active session lock in Firestore.
 * Fails open ({ valid: true, offline: true }) on network errors or Firestore 429 quotas so readers are never falsely kicked offline.
 */
export async function validateDeviceSession(uid, preloadedProfile = null) {
    if (!uid) return { valid: false, reason: "no_uid" };
    if (claimingSessionUid === String(uid).trim()) {
        return { valid: true };
    }

    let remoteProfile = preloadedProfile;
    if (!remoteProfile) {
        if (checkIsRateLimited({ scope: "foreground" })) {
            return { valid: true, offline: true };
        }
        try {
            const snap = await getDoc(doc(db, "users", String(uid).trim()));
            if (!snap.exists()) {
                return { valid: true, needsBackfill: true };
            }
            if (snap.metadata?.fromCache) {
                return { valid: true, offline: true };
            }
            remoteProfile = snap.data();
        } catch (err) {
            const code = String(err?.code || "").toLowerCase();
            const msg = String(err?.message || "").toLowerCase();
            if (
                code.includes("unavailable") ||
                code.includes("resource-exhausted") ||
                code.includes("permission-denied") ||
                msg.includes("offline") ||
                msg.includes("network") ||
                msg.includes("429")
            ) {
                return { valid: true, offline: true };
            }
            console.warn("[SessionLock] Session check skipped due to error:", err?.message || err);
            return { valid: true, offline: true };
        }
    }

    const deviceId = getOrCreateDeviceId();
    const sessionToken = getOrCreateSessionToken();
    const match = evaluateDeviceSessionMatch(remoteProfile, { deviceId, sessionToken });
    if (!match.valid) {
        await handleSessionConflict();
        return { valid: false, reason: match.reason };
    }
    if (match.needsBackfill && !remoteProfile?.activeDeviceId) {
        await claimActiveDeviceSession({ uid: String(uid).trim() }, { rotate: false });
    }
    return { valid: true };
}

function ensureRealtimeSessionWatcher(uid) {
    const cleanUid = String(uid || "").trim();
    if (!cleanUid || activeSessionWatchUid === cleanUid) return;

    // Do NOT open Firestore realtime listener (Listen/channel) on the home page!
    // Home page uses one-time session validation to prevent long-polling socket timeouts (ERR_TIMED_OUT).
    if (typeof window !== "undefined") {
        const path = window.location?.pathname || "";
        const isHomePage = path === "/" || path === "" || path.endsWith("/index.html") || (typeof document !== "undefined" && document.body?.classList?.contains("home-page"));
        if (isHomePage) {
            validateDeviceSession(cleanUid).catch(() => {});
            return;
        }
    }

    stopSessionWatch();
    activeSessionWatchUid = cleanUid;
    const attachListener = () => {
        if (activeSessionWatchUid !== cleanUid) return;
        deferredSessionWatchTimer = null;
        try {
            activeSessionUnsubscribe = onSnapshot(doc(db, "users", cleanUid), (snap) => {
                if (!snap.exists() || snap.metadata?.fromCache) return;
                if (claimingSessionUid === cleanUid) return;
                const data = snap.data();
                const match = evaluateDeviceSessionMatch(data, {
                    deviceId: getOrCreateDeviceId(),
                    sessionToken: getOrCreateSessionToken()
                });
                if (!match.valid) {
                    console.warn("[SessionLock] Active session claimed by another device:", match.reason);
                    void handleSessionConflict();
                }
            }, () => {
                // Silently ignore offline / permission / listener transient drops
            });
        } catch (_) {
            activeSessionWatchUid = "";
        }
    };

    // Defer realtime Listen/channel on non-home pages so slow mobile loads do not hit ERR_TIMED_OUT during hydration.
    deferredSessionWatchTimer = setTimeout(attachListener, 4500);
}

const authStateSubscribers = new Set();
let authInitPromise = null;

/**
 * Lazily loads Firebase Auth and registers the authoritative onAuthStateChanged listener
 */
export function ensureAuthInitialized() {
    if (authInitPromise) return authInitPromise;

    authInitPromise = loadFirebaseAuth().then(({ auth, onAuthStateChanged }) => {
        onAuthStateChanged(auth, async (firebaseUser) => {
            if (firebaseUser) {
                const baseProfile = mapFirebaseUser(firebaseUser);
                const latestCached = getCachedAuthUser();
                let profile = mergeStoredProfileFields(baseProfile, latestCached);
                safeSaveAuthUser(profile);
                authStateSubscribers.forEach(cb => { try { cb(profile); } catch (_) {} });

                const firestoreProfile = await fetchUserProfileFromFirestore(firebaseUser.uid);
                if (firestoreProfile) {
                    const sessionCheck = await validateDeviceSession(firebaseUser.uid, firestoreProfile);
                    if (!sessionCheck.valid) {
                        authStateSubscribers.forEach(cb => { try { cb(null); } catch (_) {} });
                        return;
                    }
                    profile = mergeStoredProfileFields(profile, firestoreProfile, { preferSource: true });
                    safeSaveAuthUser(profile);
                    authStateSubscribers.forEach(cb => { try { cb(profile); } catch (_) {} });
                } else {
                    await claimActiveDeviceSession(profile, { rotate: false });
                }

                ensureRealtimeSessionWatcher(firebaseUser.uid);
                try {
                    recordUserLoginSession(profile, { existingProfile: firestoreProfile }).catch(() => {});
                } catch (_) {}
            } else {
                stopSessionWatch();
                safeSaveAuthUser(null);
                authStateSubscribers.forEach(cb => { try { cb(null); } catch (_) {} });
            }
        });
        return auth;
    }).catch(err => {
        console.warn("[Auth] Failed to initialize auth state listener:", err);
        authInitPromise = null;
        throw err;
    });

    return authInitPromise;
}

/**
 * Sets up the Firebase Auth state change listener.
 * Synchronously dispatches cached profile (0ms) and defers SDK init until load + idle or explicit user interaction.
 */
export function initAuthStateListener(onUserChange) {
    // Dispatch cached state immediately to eliminate UI flicker
    const cached = getCachedAuthUser();
    if (typeof onUserChange === "function") {
        authStateSubscribers.add(onUserChange);
        onUserChange(cached);
    }

    if (typeof window !== "undefined") {
        const scheduleIdleAuth = () => {
            if (typeof window.requestIdleCallback === "function") {
                window.requestIdleCallback(() => {
                    ensureAuthInitialized().catch(() => {});
                }, { timeout: 4000 });
            } else {
                setTimeout(() => {
                    ensureAuthInitialized().catch(() => {});
                }, 2500);
            }
        };

        if (document.readyState === "complete") {
            scheduleIdleAuth();
        } else {
            window.addEventListener("load", scheduleIdleAuth, { once: true });
        }
    }
}

/**
 * 1-Click Google Sign-In with popup
 */
export async function signInWithGoogle() {
    const { auth, signInWithPopup, GoogleAuthProvider } = await loadFirebaseAuth();
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const res = await signInWithPopup(auth, provider);
    const profile = mapFirebaseUser(res.user);
    rotateSessionToken();
    safeSaveAuthUser(profile);
    await claimActiveDeviceSession(profile, { rotate: false });
    recordUserLoginSession(profile).catch(() => {});
    ensureRealtimeSessionWatcher(profile.uid);
    return profile;
}

/**
 * Email & Password Sign-In
 */
export async function signInWithEmailPassword(email, password) {
    const { auth, signInWithEmailAndPassword } = await loadFirebaseAuth();
    const res = await signInWithEmailAndPassword(auth, email.trim(), password);
    const profile = mapFirebaseUser(res.user);
    rotateSessionToken();
    safeSaveAuthUser(profile);
    await claimActiveDeviceSession(profile, { rotate: false });
    recordUserLoginSession(profile).catch(() => {});
    ensureRealtimeSessionWatcher(profile.uid);
    return profile;
}

/**
 * Email & Password Registration
 */
export async function registerWithEmailPassword(email, password, displayName) {
    const { auth, createUserWithEmailAndPassword, updateProfile } = await loadFirebaseAuth();
    const res = await createUserWithEmailAndPassword(auth, email.trim(), password);
    if (displayName && displayName.trim()) {
        try {
            await updateProfile(res.user, { displayName: displayName.trim() });
        } catch (_) {}
    }
    const profile = mapFirebaseUser(res.user);
    if (displayName && displayName.trim()) {
        profile.name = displayName.trim();
    }
    rotateSessionToken();
    safeSaveAuthUser(profile);
    await claimActiveDeviceSession(profile, { rotate: false });
    recordUserLoginSession(profile).catch(() => {});
    ensureRealtimeSessionWatcher(profile.uid);
    return profile;
}

export function normalizeUsername(raw = "") {
    return String(raw || "").trim().toLowerCase();
}

export function validateUsernameFormat(raw = "") {
    const clean = normalizeUsername(raw);
    if (!clean || clean.length < 3 || clean.length > 20) {
        return {
            valid: false,
            username: clean,
            error: "Username must be 3 to 20 characters (a-z, 0-9, _, . only)."
        };
    }
    if (!USERNAME_PATTERN.test(clean)) {
        return {
            valid: false,
            username: clean,
            error: "Only lowercase letters (a-z), numbers (0-9), _ and . are allowed."
        };
    }
    return { valid: true, username: clean, error: "" };
}

export function evaluatePasswordStrength(password = "") {
    const value = String(password || "");
    if (value.length < 8) {
        return {
            valid: false,
            score: 0,
            label: "Minimum 8 characters required",
            tone: "weak"
        };
    }
    let score = 1;
    if (value.length >= 10) score++;
    if (/[A-Z]/.test(value) && /[a-z]/.test(value)) score++;
    if (/[0-9]/.test(value)) score++;
    if (/[^A-Za-z0-9]/.test(value)) score++;

    if (score >= 4) {
        return { valid: true, score: 3, label: "Strong password", tone: "strong" };
    }
    if (score >= 2) {
        return { valid: true, score: 2, label: "Good password", tone: "good" };
    }
    return {
        valid: true,
        score: 1,
        label: "Fair password (add numbers or symbols for extra security)",
        tone: "fair"
    };
}

export function getFriendlyMalayalamAuthError(err, context = "login") {
    const code = String(err?.code || "").toLowerCase().trim();
    const rawMsg = String(err?.message || "").toLowerCase();

    if (code === "username_taken" || rawMsg.includes("ഈ പേര് ലഭ്യമല്ല") || rawMsg.includes("username is not available")) {
        return "This username is not available.";
    }
    if (code === "email_not_verified") {
        return "Please verify your email address first.";
    }
    if (code === "rate_limited" || code === "auth/too-many-requests") {
        return "Too many failed attempts. Please wait a few minutes and try again.";
    }
    if (code === "auth/weak-password") {
        return "Password is too weak. Use at least 8 characters.";
    }
    if (code === "auth/email-already-in-use") {
        return "An account with this email already exists. Please sign in instead.";
    }
    if (code === "auth/invalid-email" && context === "signup") {
        return "Please enter a valid email address.";
    }
    if (
        code === "auth/network-request-failed" ||
        err?.name === "TypeError" ||
        rawMsg.includes("failed to fetch") ||
        rawMsg.includes("network")
    ) {
        return "Network connection unavailable. Please check your connection and try again.";
    }

    if (
        context === "login" ||
        code === "auth/invalid-credential" ||
        code === "auth/invalid-login-credentials" ||
        code === "auth/wrong-password" ||
        code === "auth/user-not-found" ||
        code === "invalid_credentials"
    ) {
        return GENERIC_CREDENTIAL_ERROR;
    }

    return err?.message && !/[\u0D00-\u0D7F]/.test(err.message)
        ? err.message
        : "Could not complete your request. Please try again.";
}

/**
 * Checks instant username availability against usernames/{username} without leaking any user emails
 */
export async function checkUsernameAvailable(rawUsername) {
    const check = validateUsernameFormat(rawUsername);
    if (!check.valid) {
        return { available: false, username: check.username, reason: check.error };
    }
    try {
        const snap = await getDoc(doc(db, "usernames", check.username));
        if (snap.exists()) {
            return { available: false, username: check.username, reason: "This username is not available." };
        }
        return { available: true, username: check.username, reason: "Username available" };
    } catch (_) {
        try {
            const res = await fetch("/api/resolve-login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "check", identifier: check.username })
            });
            if (res.ok) {
                const json = await res.json();
                return {
                    available: Boolean(json?.available),
                    username: check.username,
                    reason: json?.available ? "Username available" : "This username is not available."
                };
            }
        } catch (_) {}
        return { available: false, username: check.username, reason: "Could not verify right now" };
    }
}

/**
 * Reader Signup with Name, atomic Unique Username, Email, Password, and Malayalam Verification Email
 */
export async function registerReaderAccount({ name, username, email, password }) {
    const cleanName = String(name || "").trim();
    const cleanEmail = String(email || "").trim().toLowerCase();
    const usernameCheck = validateUsernameFormat(username);

    if (!cleanName || cleanName.length < 2) {
        throw new Error("Please enter your full name.");
    }
    if (!usernameCheck.valid) {
        throw new Error(usernameCheck.error);
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        throw new Error("Please enter a valid email address.");
    }
    const strength = evaluatePasswordStrength(password);
    if (!strength.valid) {
        throw new Error(strength.label);
    }

    const cleanUsername = usernameCheck.username;
    const precheck = await checkUsernameAvailable(cleanUsername);
    if (!precheck.available && precheck.reason === "This username is not available.") {
        const err = new Error("This username is not available.");
        err.code = "USERNAME_TAKEN";
        throw err;
    }

    const authMod = await loadFirebaseAuth();
    const firestoreSdk = await loadFirebaseFirestoreSdk();
    const { auth, createUserWithEmailAndPassword, updateProfile, sendEmailVerification } = authMod;
    auth.languageCode = "ml";

    const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
    const fbUser = cred.user;

    try {
        await updateProfile(fbUser, { displayName: cleanName });
    } catch (_) {}

    const runTx = firestoreSdk?.runTransaction;
    try {
        if (typeof runTx === "function") {
            await runTx(db, async (tx) => {
                const usernameRef = doc(db, "usernames", cleanUsername);
                const existingUsername = await tx.get(usernameRef);
                if (existingUsername.exists()) {
                    const takenErr = new Error("This username is not available.");
                    takenErr.code = "USERNAME_TAKEN";
                    throw takenErr;
                }
                const userRef = doc(db, "users", fbUser.uid);
                tx.set(usernameRef, {
                    uid: fbUser.uid,
                    createdAt: serverTimestamp()
                });
                tx.set(userRef, {
                    uid: fbUser.uid,
                    displayName: cleanName,
                    name: cleanName,
                    username: cleanUsername,
                    email: cleanEmail,
                    provider: "password",
                    providerId: "password",
                    role: "reader",
                    createdAt: serverTimestamp(),
                    lastLoginAt: serverTimestamp(),
                    lastLogin: serverTimestamp(),
                    lastActive: serverTimestamp(),
                    loginCount: 1
                }, { merge: true });
            });
        } else {
            await setDoc(doc(db, "usernames", cleanUsername), {
                uid: fbUser.uid,
                createdAt: serverTimestamp()
            });
        }
    } catch (txErr) {
        try {
            if (typeof authMod?.deleteUser === "function") {
                await authMod.deleteUser(fbUser);
            } else if (typeof fbUser.delete === "function") {
                await fbUser.delete();
            }
        } catch (_) {}
        const msg = String(txErr?.message || "").toLowerCase();
        if (txErr?.code === "USERNAME_TAKEN" || txErr?.code === "permission-denied" || msg.includes("already exists")) {
            const err = new Error("This username is not available.");
            err.code = "USERNAME_TAKEN";
            throw err;
        }
        throw txErr;
    }

    let verificationSent = false;
    try {
        auth.languageCode = "ml";
        await sendEmailVerification(fbUser);
        verificationSent = true;
    } catch (verErr) {
        console.warn("[Auth] Failed to send verification email at signup:", verErr?.message || verErr);
    }

    const profile = {
        ...mapFirebaseUser(fbUser),
        name: cleanName,
        displayName: cleanName,
        username: cleanUsername,
        emailVerified: fbUser.emailVerified === true
    };
    rotateSessionToken();
    safeSaveAuthUser(profile);
    await claimActiveDeviceSession(profile, { rotate: false });
    ensureRealtimeSessionWatcher(profile.uid);
    return { profile, verificationSent };
}

/**
 * Primary Reader Login via Username (server-side /api/resolve-login custom token) or Email + Password.
 * Always produces the same generic Malayalam error on wrong/unknown credentials.
 */
export async function signInReader(identifier, password) {
    const cleanIdentifier = String(identifier || "").trim().toLowerCase();
    const rawPassword = String(password || "");
    if (!cleanIdentifier || !rawPassword) {
        const err = new Error(GENERIC_CREDENTIAL_ERROR);
        err.code = "INVALID_CREDENTIALS";
        throw err;
    }

    const authMod = await loadFirebaseAuth();
    const { auth, signInWithEmailAndPassword, signInWithCustomToken } = authMod;
    auth.languageCode = "ml";

    let firebaseUser = null;

    if (cleanIdentifier.includes("@")) {
        try {
            const res = await signInWithEmailAndPassword(auth, cleanIdentifier, rawPassword);
            firebaseUser = res.user;
        } catch (err) {
            const code = String(err?.code || "").toLowerCase();
            if (code === "auth/too-many-requests" || code === "auth/network-request-failed") {
                throw new Error(getFriendlyMalayalamAuthError(err, "login"));
            }
            const credErr = new Error(GENERIC_CREDENTIAL_ERROR);
            credErr.code = "INVALID_CREDENTIALS";
            throw credErr;
        }
    } else {
        const check = validateUsernameFormat(cleanIdentifier);
        if (!check.valid) {
            const credErr = new Error(GENERIC_CREDENTIAL_ERROR);
            credErr.code = "INVALID_CREDENTIALS";
            throw credErr;
        }

        let response;
        try {
            response = await fetch("/api/resolve-login", {
                method: "POST",
                cache: "no-store",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    action: "login",
                    identifier: check.username,
                    password: rawPassword
                })
            });
        } catch (netErr) {
            throw new Error(getFriendlyMalayalamAuthError(netErr, "login"));
        }

        const payload = await response.json().catch(() => ({}));
        if (response.status === 429 || payload?.code === "RATE_LIMITED") {
            const serverMsg = payload?.error && !/[\u0D00-\u0D7F]/.test(payload.error) ? payload.error : "";
            const rateErr = new Error(serverMsg || "Too many failed attempts. Please try again in 15 minutes.");
            rateErr.code = "RATE_LIMITED";
            throw rateErr;
        }
        if (!response.ok || !payload?.customToken) {
            const credErr = new Error(GENERIC_CREDENTIAL_ERROR);
            credErr.code = "INVALID_CREDENTIALS";
            throw credErr;
        }

        try {
            const res = await signInWithCustomToken(auth, payload.customToken);
            firebaseUser = res.user;
        } catch (tokenErr) {
            const credErr = new Error(GENERIC_CREDENTIAL_ERROR);
            credErr.code = "INVALID_CREDENTIALS";
            throw credErr;
        }
    }

    let profile = mapFirebaseUser(firebaseUser);
    const firestoreProfile = await fetchUserProfileFromFirestore(firebaseUser.uid);
    if (firestoreProfile) {
        profile = mergeStoredProfileFields(profile, firestoreProfile, { preferSource: true });
    }
    rotateSessionToken();
    safeSaveAuthUser(profile);
    await claimActiveDeviceSession(profile, { rotate: false });
    recordUserLoginSession(profile, { existingProfile: firestoreProfile }).catch(() => {});
    ensureRealtimeSessionWatcher(profile.uid);
    return profile;
}

export async function sendReaderPasswordReset(identifierOrEmail) {
    const clean = String(identifierOrEmail || "").trim().toLowerCase();
    if (!clean) {
        throw new Error("Please enter your username or email address.");
    }
    const authMod = await loadFirebaseAuth();
    const { auth, sendPasswordResetEmail } = authMod;
    auth.languageCode = "ml";

    if (clean.includes("@")) {
        try {
            await sendPasswordResetEmail(auth, clean);
        } catch (err) {
            const code = String(err?.code || "").toLowerCase();
            if (code === "auth/network-request-failed" || code === "auth/too-many-requests" || code === "auth/invalid-email") {
                throw new Error(getFriendlyMalayalamAuthError(err, "reset"));
            }
        }
        return "If an account exists for that username or email, a password reset link has been sent.";
    }

    const res = await fetch("/api/resolve-login", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset", identifier: clean })
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 429) {
        const serverErr = data?.error && !/[\u0D00-\u0D7F]/.test(data.error) ? data.error : "";
        throw new Error(serverErr || "Too many attempts. Please try again in 15 minutes.");
    }
    const serverMsg = data?.message && !/[\u0D00-\u0D7F]/.test(data.message) ? data.message : "";
    return serverMsg || "If an account exists for that username or email, a password reset link has been sent.";
}

export async function resendVerificationEmailForCurrentUser() {
    const authMod = await loadFirebaseAuth();
    const { auth, sendEmailVerification } = authMod;
    const current = auth?.currentUser;
    if (!current) {
        throw new Error("Please sign in first.");
    }
    auth.languageCode = "ml";
    await sendEmailVerification(current);
    return { ok: true, email: current.email || "" };
}

export async function reloadCurrentUserVerification() {
    const authMod = await loadFirebaseAuth();
    const { auth } = authMod;
    const current = auth?.currentUser;
    if (!current) {
        return null;
    }
    if (typeof current.reload === "function") {
        await current.reload();
    } else if (typeof authMod.reload === "function") {
        await authMod.reload(current);
    }
    const refreshed = auth.currentUser || current;
    if (refreshed.emailVerified) {
        await refreshed.getIdToken(true).catch(() => "");
    }
    const cached = getCachedAuthUser();
    let profile = mergeStoredProfileFields(mapFirebaseUser(refreshed), cached || {}, { preferSource: false });
    profile.emailVerified = refreshed.emailVerified === true;
    safeSaveAuthUser(profile);
    authStateSubscribers.forEach(cb => { try { cb(profile); } catch (_) {} });
    return profile;
}

/**
 * Phone Number (OTP) - Clean Recaptcha lifecycle management
 */
export function cleanupRecaptcha() {
    if (currentRecaptchaVerifier) {
        try {
            currentRecaptchaVerifier.clear();
        } catch (e) {
            console.warn("[Auth] Recaptcha cleanup error:", e);
        }
        currentRecaptchaVerifier = null;
    }
    const container = document.getElementById("recaptcha-container");
    if (container) {
        container.innerHTML = "";
    }
}

/**
 * Sends OTP to the provided phone number
 */
export async function sendPhoneOtp(phoneNumber, containerId = "recaptcha-container") {
    cleanupRecaptcha();
    const { auth, RecaptchaVerifier, signInWithPhoneNumber } = await loadFirebaseAuth();

    currentRecaptchaVerifier = new RecaptchaVerifier(auth, containerId, {
        size: "invisible",
        callback: () => {
            // Invisible reCAPTCHA completed
        },
        "expired-callback": () => {
            console.warn("[Auth] reCAPTCHA expired, resetting");
            cleanupRecaptcha();
        }
    });

    await currentRecaptchaVerifier.render();
    currentConfirmationResult = await signInWithPhoneNumber(auth, phoneNumber, currentRecaptchaVerifier);
    return currentConfirmationResult;
}

/**
 * Verifies the 6-digit phone OTP code
 */
export async function verifyPhoneOtp(otpCode) {
    if (!currentConfirmationResult) {
        throw new Error("ആദ്യം ഫോൺ നമ്പറിലേക്ക് OTP അയക്കുക (Please request OTP first)");
    }
    const res = await currentConfirmationResult.confirm(otpCode.trim());
    const profile = mapFirebaseUser(res.user);
    rotateSessionToken();
    safeSaveAuthUser(profile);
    await claimActiveDeviceSession(profile, { rotate: false });
    recordUserLoginSession(profile).catch(() => {});
    ensureRealtimeSessionWatcher(profile.uid);
    cleanupRecaptcha();
    return profile;
}

/**
 * Signs out current user and clears session
 */
export async function signOutUser() {
    stopSessionWatch();
    clearLocalSessionToken();
    clearRecordedLoginSessionMarkers();
    try {
        const { auth, signOut } = await loadFirebaseAuth();
        await signOut(auth);
    } catch (e) {
        console.warn("[Auth] Sign out error:", e);
    }
    safeSaveAuthUser(null);
    try {
        sessionStorage.removeItem(ADMIN_SESSION_KEY);
    } catch (_) {}
    cleanupRecaptcha();
}

/**
 * Updates authenticated user profile (displayName, photoURL/avatar, bio)
 * Synchronizes with Firebase Storage (for image uploads), Firebase Auth, Firestore `users/{uid}`, and local cache
 */
export async function updateUserProfile({ displayName, photoURL, bio }) {
    const cached = getCachedAuthUser();
    let authUser = null;
    let authMod = null;

    try {
        authMod = await loadFirebaseAuth();
        authUser = authMod.auth.currentUser;
    } catch (e) {
        console.warn("[Auth] Firebase Auth unavailable for profile update:", e);
    }

    const uid = authUser?.uid || cached?.uid || "user_" + Date.now();
    const cleanDisplayName = typeof displayName === "string" ? displayName.trim() : undefined;
    let resolvedPhotoURL = typeof photoURL === "string" ? photoURL : undefined;

    // Upload base64 data URLs to Firebase Storage when available; fall back to compact data URL if Storage fails
    if (typeof resolvedPhotoURL === "string" && resolvedPhotoURL.startsWith("data:image/") && authUser?.uid) {
        try {
            const uploadedUrl = await uploadImageDataUrl(resolvedPhotoURL, `users/${uid}/avatar`, {
                timeoutMs: 7000,
                maxBytes: 5 * 1024 * 1024
            });
            if (uploadedUrl) {
                resolvedPhotoURL = uploadedUrl;
            }
        } catch (storageErr) {
            console.warn("[Auth] Storage avatar upload skipped/failed; saving compact image in profile:", storageErr?.message || storageErr);
        }
    }

    // Firebase Auth updateProfile rejects long data URLs (>2048 chars), so only pass short HTTPS URLs or ""
    const authUpdates = {};
    if (cleanDisplayName) {
        authUpdates.displayName = cleanDisplayName;
    }
    if (typeof resolvedPhotoURL === "string") {
        if (resolvedPhotoURL === "" || (/^https?:\/\//i.test(resolvedPhotoURL) && resolvedPhotoURL.length <= 2000)) {
            authUpdates.photoURL = resolvedPhotoURL;
        }
    }

    if (authUser && authMod && typeof authMod.updateProfile === "function" && Object.keys(authUpdates).length > 0) {
        try {
            await authMod.updateProfile(authUser, authUpdates);
        } catch (authErr) {
            console.warn("[Auth] Failed to update Firebase Auth profile:", authErr);
        }
    }

    const effectiveName = cleanDisplayName !== undefined && cleanDisplayName !== ""
        ? cleanDisplayName
        : (cached?.name || authUser?.displayName || "വായനക്കാരൻ");

    const effectiveAvatar = resolvedPhotoURL !== undefined
        ? resolvedPhotoURL
        : (cached?.avatar ?? authUser?.photoURL ?? "");

    const effectiveBio = typeof bio === "string"
        ? bio.trim()
        : (cached?.bio || "");

    const updatedProfile = {
        ...(cached || {}),
        uid,
        name: effectiveName,
        displayName: effectiveName,
        avatar: effectiveAvatar,
        photoURL: effectiveAvatar,
        bio: effectiveBio,
        email: authUser?.email || cached?.email || "",
        phoneNumber: authUser?.phoneNumber || cached?.phoneNumber || "",
        emailVerified: authUser?.emailVerified === true || cached?.emailVerified === true,
        role: cached?.role || (cached?.isAdmin ? "admin" : "reader"),
        isAdmin: checkIsAdminUser(cached || authUser),
        providerId: authUser?.providerData?.[0]?.providerId || cached?.providerId || "firebase",
        updatedAt: Date.now()
    };

    safeSaveAuthUser(updatedProfile);

    // Sync to Firestore users collection (source of truth for bio + custom avatar)
    try {
        await syncUserProfileToFirestore({ ...updatedProfile, _forceSync: true });
    } catch (fsErr) {
        console.warn("[Auth] Failed to sync updated profile to Firestore:", fsErr);
    }

    return updatedProfile;
}

