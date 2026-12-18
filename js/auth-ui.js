/**
 * NUQTHA Reader Auth Bottom Sheet & Header UI Manager
 * - Reader login: Username (default) or Email + Password, Signup with atomic unique Username,
 *   Malayalam email verification, password reset, and single-device session enforcement.
 * - Zero Google/Phone OTP for readers (Admin login stays on /admin.html).
 * - Strict header UI and Admin Portal visibility preservation.
 */

import {
    initAuthStateListener,
    ensureAuthInitialized,
    signInReader,
    registerReaderAccount,
    checkUsernameAvailable,
    sendReaderPasswordReset,
    resendVerificationEmailForCurrentUser,
    reloadCurrentUserVerification,
    evaluatePasswordStrength,
    getFriendlyMalayalamAuthError,
    validateUsernameFormat,
    signOutUser,
    getCachedAuthUser,
    isVerifiedApprovedAdmin
} from "./auth-system.js";

import {
    ensureProfileDashboardDOM,
    openProfileDashboard,
    closeProfileDashboard
} from "./profile-dashboard.js";

export {
    ensureAuthInitialized,
    ensureProfileDashboardDOM,
    openProfileDashboard,
    closeProfileDashboard
};

let modalAuthSuccessCallback = null;
let authModalUiState = null;

function escapeAttr(val) {
    return String(val || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function buildEyeIconSvg(visible = false) {
    if (visible) {
        return `<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M3 3l18 18M10.584 10.587a2 2 0 002.828 2.83M9.363 5.365A9.466 9.466 0 0112 5c4.478 0 8.268 2.943 9.542 7a9.956 9.956 0 01-1.563 3.029m-2.14 2.14A9.455 9.455 0 0112 19c-4.478 0-8.268-2.943-9.542-7a9.97 9.97 0 012.71-4.362"/></svg>`;
    }
    return `<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/><path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/></svg>`;
}

function buildBrandBookSvg() {
    return `<svg class="w-7 h-7 text-amber-100" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25"/></svg>`;
}

function buildInputIconSvg(kind) {
    if (kind === "lock") {
        return `<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z"/></svg>`;
    }
    if (kind === "user") {
        return `<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z"/></svg>`;
    }
    if (kind === "at") {
        return `<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 12a4.5 4.5 0 11-9 0 4.5 4.5 0 019 0zm0 0c0 1.657 1.007 3 2.25 3S21 13.657 21 12a9 9 0 10-2.636 6.364M16.5 12V8.25"/></svg>`;
    }
    if (kind === "shield") {
        return `<svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z"/></svg>`;
    }
    return `<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25h-15a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25m19.5 0v.243a2.25 2.25 0 01-1.07 1.916l-7.5 4.615a2.25 2.25 0 01-2.36 0L3.32 8.91a2.25 2.25 0 01-1.07-1.916V6.75"/></svg>`;
}

/**
 * Generates clean English Official Card Reader Auth markup (New Account first / Login / Reset / Verification)
 * Can be rendered inside the universal auth modal OR embedded inside the book purchase sheet.
 */
export function buildReaderAuthMarkup(prefix = "reader", options = {}) {
    const p = escapeAttr(prefix);
    const heading = escapeAttr(options.heading || "NUQTHA");
    const subheading = escapeAttr(options.subheading || "Reader Portal · Digital Library & Editions");

    return `
        <div class="font-english" data-auth-root="${p}">
            <!-- Header Block: Midnight Indigo gradient with champagne gold glow & subtle geometric pattern -->
            <div class="auth-header-block">
                <div class="auth-header-inner">
                    <div class="auth-header-logo-tile">
                        <img
                            src="/icons/icon-192.png"
                            alt="NUQTHA"
                            width="64"
                            height="64"
                            onerror="this.style.display='none'; const fb = this.nextElementSibling; if (fb) { fb.classList.remove('hidden'); fb.style.display='flex'; }"
                        >
                        <div class="auth-fallback-icon hidden w-full h-full items-center justify-center bg-white/10 rounded-[15px]" aria-hidden="true">
                            ${buildBrandBookSvg()}
                        </div>
                    </div>
                    <h3 data-role="auth-heading" id="${p}-auth-heading" class="text-2xl font-extrabold tracking-wide text-white leading-tight">
                        ${heading}
                    </h3>
                    <p data-role="auth-subheading" class="mt-1 text-xs font-semibold tracking-wide" style="color: var(--auth-gold);">
                        ${subheading}
                    </p>
                </div>
            </div>

            <!-- Body Container -->
            <div class="auth-body-container p-6 sm:p-7 space-y-4" style="background: var(--auth-bg); color: var(--auth-text);">
                <!-- Tabs: Segmented Control with Sliding Pill -->
                <div data-role="auth-tabs" class="auth-tabs-segmented" role="tablist" aria-label="Authentication Options">
                    <div class="auth-tabs-pill" aria-hidden="true" style="transform: translateX(0);"></div>
                    <button type="button" role="tab" id="${p}-tab-signup" aria-controls="${p}-signup-form" aria-selected="true" class="auth-tab-btn active" data-auth-tab="signup">
                        New Account
                    </button>
                    <button type="button" role="tab" id="${p}-tab-login" aria-controls="${p}-login-form" aria-selected="false" class="auth-tab-btn" data-auth-tab="login">
                        Login
                    </button>
                </div>

                <!-- Error & Status Banners -->
                <div id="${p}-auth-error" class="hidden p-3.5 rounded-[14px] bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-[var(--auth-error)] dark:text-red-300 text-xs font-semibold flex items-center gap-2" role="alert" aria-live="polite">
                    <svg class="w-4 h-4 shrink-0 text-[var(--auth-error)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
                    <span class="auth-error-msg"></span>
                </div>
                <div id="${p}-auth-info" class="hidden p-3.5 rounded-[14px] bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-300 text-xs font-semibold flex items-center gap-2" role="status">
                    <svg class="w-4 h-4 shrink-0 text-[var(--auth-ok)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg>
                    <span class="auth-info-msg"></span>
                </div>

                <!-- ════ TAB 1 (DEFAULT): NEW ACCOUNT ════ -->
                <form id="${p}-signup-form" class="auth-pane space-y-3.5" data-auth-pane="signup" novalidate>
                    <div class="space-y-1">
                        <label for="${p}-signup-name" class="auth-field-label">
                            Full Name
                        </label>
                        <div class="auth-input-wrapper">
                            <span class="auth-input-icon">
                                ${buildInputIconSvg("user")}
                            </span>
                            <input
                                id="${p}-signup-name"
                                name="name"
                                type="text"
                                autocomplete="name"
                                autocorrect="off"
                                spellcheck="false"
                                enterkeyhint="next"
                                required
                                placeholder="Enter your full name"
                                class="auth-input"
                            >
                        </div>
                    </div>

                    <div class="space-y-1">
                        <label for="${p}-signup-username" class="auth-field-label">
                            Username
                        </label>
                        <div class="auth-input-wrapper">
                            <span class="auth-input-icon">
                                ${buildInputIconSvg("at")}
                            </span>
                            <input
                                id="${p}-signup-username"
                                name="username"
                                type="text"
                                autocomplete="username"
                                autocapitalize="off"
                                autocorrect="off"
                                spellcheck="false"
                                enterkeyhint="next"
                                maxlength="20"
                                required
                                placeholder="3-20 chars (a-z, 0-9, _, .)"
                                class="auth-input"
                            >
                        </div>
                        <p id="${p}-username-status" class="text-[11px] text-[var(--auth-muted)] min-h-[16px] mt-1"></p>
                    </div>

                    <div class="space-y-1">
                        <label for="${p}-signup-email" class="auth-field-label">
                            Email Address
                        </label>
                        <div class="auth-input-wrapper">
                            <span class="auth-input-icon">
                                ${buildInputIconSvg("mail")}
                            </span>
                            <input
                                id="${p}-signup-email"
                                name="email"
                                type="email"
                                autocomplete="email"
                                inputmode="email"
                                autocapitalize="off"
                                autocorrect="off"
                                spellcheck="false"
                                enterkeyhint="next"
                                required
                                placeholder="reader@example.com"
                                class="auth-input"
                            >
                        </div>
                    </div>

                    <div class="space-y-1">
                        <label for="${p}-signup-password" class="auth-field-label">
                            Password
                        </label>
                        <div class="auth-input-wrapper">
                            <span class="auth-input-icon">
                                ${buildInputIconSvg("lock")}
                            </span>
                            <input
                                id="${p}-signup-password"
                                name="new-password"
                                type="password"
                                autocomplete="new-password"
                                autocapitalize="off"
                                autocorrect="off"
                                spellcheck="false"
                                enterkeyhint="done"
                                minlength="8"
                                required
                                placeholder="Minimum 8 characters"
                                class="auth-input pr-[52px]"
                            >
                            <button
                                type="button"
                                class="password-toggle-btn absolute right-1 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center text-[var(--auth-muted)] hover:text-[var(--auth-focus)] cursor-pointer transition-colors"
                                data-target="${p}-signup-password"
                                aria-label="Show password"
                                aria-pressed="false"
                            >
                                ${buildEyeIconSvg(false)}
                            </button>
                        </div>
                        <!-- 4-segment strength bar (sign-up only) -->
                        <div class="auth-strength-meter grid grid-cols-4 gap-1.5 pt-1.5" aria-hidden="true">
                            <div class="auth-strength-seg h-1 rounded-full bg-[var(--auth-input-border)] transition-colors duration-200" data-seg="1"></div>
                            <div class="auth-strength-seg h-1 rounded-full bg-[var(--auth-input-border)] transition-colors duration-200" data-seg="2"></div>
                            <div class="auth-strength-seg h-1 rounded-full bg-[var(--auth-input-border)] transition-colors duration-200" data-seg="3"></div>
                            <div class="auth-strength-seg h-1 rounded-full bg-[var(--auth-input-border)] transition-colors duration-200" data-seg="4"></div>
                        </div>
                        <p id="${p}-password-strength" class="text-[11px] text-[var(--auth-muted)] min-h-[16px] mt-1">Minimum 8 characters required</p>
                    </div>

                    <button type="submit" id="${p}-signup-submit-btn" class="auth-primary-btn">
                        <svg class="auth-btn-spinner hidden w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                        <span class="auth-btn-icon">${buildInputIconSvg("shield")}</span>
                        <span data-role="btn-label">Create Account</span>
                    </button>
                </form>

                <!-- ════ TAB 2: LOGIN ════ -->
                <form id="${p}-login-form" class="auth-pane hidden space-y-4" data-auth-pane="login" novalidate>
                    <div class="space-y-1.5">
                        <label for="${p}-login-identifier" class="auth-field-label">
                            Username / Email
                        </label>
                        <div class="auth-input-wrapper">
                            <span class="auth-input-icon">
                                ${buildInputIconSvg("mail")}
                            </span>
                            <input
                                id="${p}-login-identifier"
                                name="username"
                                type="text"
                                autocomplete="username"
                                autocapitalize="off"
                                autocorrect="off"
                                spellcheck="false"
                                enterkeyhint="next"
                                required
                                placeholder="username or email@example.com"
                                class="auth-input"
                            >
                        </div>
                    </div>

                    <div class="space-y-1.5">
                        <div class="flex items-center justify-between gap-2">
                            <label for="${p}-login-password" class="auth-field-label">
                                Password
                            </label>
                            <button type="button" id="${p}-forgot-btn" class="min-h-[44px] flex items-center px-1 -my-2 text-xs font-semibold text-[var(--auth-hero-3)] dark:text-[var(--auth-gold)] hover:underline cursor-pointer">
                                Forgot password?
                            </button>
                        </div>
                        <div class="auth-input-wrapper">
                            <span class="auth-input-icon">
                                ${buildInputIconSvg("lock")}
                            </span>
                            <input
                                id="${p}-login-password"
                                name="password"
                                type="password"
                                autocomplete="current-password"
                                autocapitalize="off"
                                autocorrect="off"
                                spellcheck="false"
                                enterkeyhint="done"
                                required
                                placeholder="Enter your password"
                                class="auth-input pr-[52px]"
                            >
                            <button
                                type="button"
                                class="password-toggle-btn absolute right-1 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center text-[var(--auth-muted)] hover:text-[var(--auth-focus)] cursor-pointer transition-colors"
                                data-target="${p}-login-password"
                                aria-label="Show password"
                                aria-pressed="false"
                            >
                                ${buildEyeIconSvg(false)}
                            </button>
                        </div>
                    </div>

                    <button type="submit" id="${p}-login-submit-btn" class="auth-primary-btn">
                        <svg class="auth-btn-spinner hidden w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                        <span class="auth-btn-icon">${buildInputIconSvg("shield")}</span>
                        <span data-role="btn-label">Secure Sign In</span>
                    </button>
                </form>

                <!-- ════ PASSWORD RESET PANEL ════ -->
                <form id="${p}-reset-form" class="auth-pane hidden space-y-4" data-auth-pane="reset" novalidate>
                    <p class="text-xs text-[var(--auth-muted)] leading-relaxed">
                        Enter your username or email address and we will send a password reset link to your email.
                    </p>
                    <div class="space-y-1.5">
                        <label for="${p}-reset-identifier" class="auth-field-label">
                            Username / Email
                        </label>
                        <div class="auth-input-wrapper">
                            <span class="auth-input-icon">
                                ${buildInputIconSvg("mail")}
                            </span>
                            <input
                                id="${p}-reset-identifier"
                                name="username"
                                type="text"
                                autocomplete="username"
                                autocapitalize="none"
                                autocorrect="off"
                                spellcheck="false"
                                enterkeyhint="done"
                                required
                                placeholder="username or email@example.com"
                                class="auth-input"
                            >
                        </div>
                    </div>
                    <button type="submit" id="${p}-reset-submit-btn" class="auth-primary-btn">
                        <svg class="auth-btn-spinner hidden w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                        <span data-role="btn-label">Send Reset Link</span>
                    </button>
                    <button type="button" id="${p}-reset-back-btn" class="w-full min-h-[44px] flex items-center justify-center py-2 text-xs font-semibold text-[var(--auth-muted)] hover:text-[var(--auth-focus)] cursor-pointer transition-colors">
                        ← Back to Login
                    </button>
                </form>

                <!-- ════ EMAIL VERIFICATION SCREEN ════ -->
                <div id="${p}-verify-pane" class="auth-pane hidden space-y-4 text-center" data-auth-pane="verify">
                    <div class="w-14 h-14 mx-auto rounded-2xl bg-[var(--auth-gold-soft)] flex items-center justify-center text-[var(--auth-hero-3)] dark:text-[var(--auth-gold)]">
                        ${buildInputIconSvg("mail")}
                    </div>
                    <div class="space-y-1.5">
                        <h4 class="text-base sm:text-lg font-extrabold text-[var(--auth-text)]">
                            Verify Your Email
                        </h4>
                        <p class="text-xs text-[var(--auth-muted)] leading-relaxed">
                            We sent a verification link to <strong id="${p}-verify-email-label" class="font-semibold text-[var(--auth-text)]"></strong>. Open your inbox (or spam folder) and click the link to continue.
                        </p>
                    </div>
                    <div class="space-y-2.5 pt-1">
                        <button type="button" id="${p}-verify-check-btn" class="auth-primary-btn">
                            <svg class="auth-btn-spinner hidden w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                            <span data-role="btn-label">I've Verified My Email</span>
                        </button>
                        <button type="button" id="${p}-verify-resend-btn" class="w-full min-h-[44px] py-2.5 px-4 rounded-[14px] border border-[var(--auth-input-border)] bg-[var(--auth-input-bg)] text-xs font-semibold text-[var(--auth-text)] hover:border-[var(--auth-focus)] transition cursor-pointer">
                            Resend Verification Email
                        </button>
                        <button type="button" id="${p}-verify-signout-btn" class="w-full min-h-[44px] py-2 text-xs font-semibold text-[var(--auth-muted)] hover:text-[var(--auth-error)] cursor-pointer transition-colors">
                            Sign in with another account
                        </button>
                    </div>
                </div>

                <!-- Hairline divider & Footer -->
                <div class="pt-4 border-t border-[var(--auth-input-border)] text-center">
                    <p class="text-xs font-medium text-[var(--auth-muted)]">NUQTHA © 2026</p>
                </div>
            </div>
        </div>
    `;
}

/**
 * Attaches complete interactive handlers to a mounted Reader Auth UI tree.
 */
export function bindReaderAuthInteractions(rootEl, prefix = "reader", options = {}) {
    if (!rootEl) return null;
    const p = String(prefix);
    const onAuthenticated = typeof options.onAuthenticated === "function" ? options.onAuthenticated : () => {};

    const tabsContainer = rootEl.querySelector('[data-role="auth-tabs"]');
    const tabButtons = Array.from(rootEl.querySelectorAll(".auth-tab-btn"));
    const panes = Array.from(rootEl.querySelectorAll(".auth-pane"));
    const errorBox = rootEl.querySelector(`#${p}-auth-error`);
    const infoBox = rootEl.querySelector(`#${p}-auth-info`);

    const loginForm = rootEl.querySelector(`#${p}-login-form`);
    const loginIdentifierInput = rootEl.querySelector(`#${p}-login-identifier`);
    const loginPasswordInput = rootEl.querySelector(`#${p}-login-password`);
    const loginSubmitBtn = rootEl.querySelector(`#${p}-login-submit-btn`);
    const forgotBtn = rootEl.querySelector(`#${p}-forgot-btn`);

    const signupForm = rootEl.querySelector(`#${p}-signup-form`);
    const signupNameInput = rootEl.querySelector(`#${p}-signup-name`);
    const signupUsernameInput = rootEl.querySelector(`#${p}-signup-username`);
    const usernameStatusEl = rootEl.querySelector(`#${p}-username-status`);
    const signupEmailInput = rootEl.querySelector(`#${p}-signup-email`);
    const signupPasswordInput = rootEl.querySelector(`#${p}-signup-password`);
    const passwordStrengthEl = rootEl.querySelector(`#${p}-password-strength`);
    const signupSubmitBtn = rootEl.querySelector(`#${p}-signup-submit-btn`);

    const resetForm = rootEl.querySelector(`#${p}-reset-form`);
    const resetIdentifierInput = rootEl.querySelector(`#${p}-reset-identifier`);
    const resetSubmitBtn = rootEl.querySelector(`#${p}-reset-submit-btn`);
    const resetBackBtn = rootEl.querySelector(`#${p}-reset-back-btn`);

    const verifyPane = rootEl.querySelector(`#${p}-verify-pane`);
    const verifyEmailLabel = rootEl.querySelector(`#${p}-verify-email-label`);
    const verifyCheckBtn = rootEl.querySelector(`#${p}-verify-check-btn`);
    const verifyResendBtn = rootEl.querySelector(`#${p}-verify-resend-btn`);
    const verifySignoutBtn = rootEl.querySelector(`#${p}-verify-signout-btn`);

    let usernameDebounceTimer = null;
    let lastCheckedUsername = "";
    let lastUsernameAvailable = false;

    let lastFocusedElementBeforeModal = null;

    const clearMessages = () => {
        if (errorBox) {
            const msgEl = errorBox.querySelector(".auth-error-msg");
            if (msgEl) msgEl.textContent = "";
            else errorBox.textContent = "";
            errorBox.classList.add("hidden");
        }
        if (infoBox) {
            const msgEl = infoBox.querySelector(".auth-info-msg");
            if (msgEl) msgEl.textContent = "";
            else infoBox.textContent = "";
            infoBox.classList.add("hidden");
        }
    };

    const showError = (msg) => {
        if (infoBox) infoBox.classList.add("hidden");
        if (errorBox) {
            const msgEl = errorBox.querySelector(".auth-error-msg");
            if (msgEl) msgEl.textContent = msg;
            else errorBox.textContent = msg;
            errorBox.classList.remove("hidden");
        }
    };

    const showInfo = (msg) => {
        if (errorBox) errorBox.classList.add("hidden");
        if (infoBox) {
            const msgEl = infoBox.querySelector(".auth-info-msg");
            if (msgEl) msgEl.textContent = msg;
            else infoBox.textContent = msg;
            infoBox.classList.remove("hidden");
        }
    };

    const setButtonLabel = (btn, text) => {
        if (!btn) return;
        const labelEl = btn.querySelector('[data-role="btn-label"]');
        if (labelEl) {
            labelEl.textContent = text;
        } else {
            btn.textContent = text;
        }
    };

    const setButtonLoading = (btn, isLoading, label = "Please wait…") => {
        if (!btn) return;
        btn.disabled = isLoading;
        const spinner = btn.querySelector('.auth-btn-spinner');
        const icon = btn.querySelector('.auth-btn-icon');
        const labelEl = btn.querySelector('[data-role="btn-label"]');
        if (spinner) spinner.classList.toggle('hidden', !isLoading);
        if (icon) icon.classList.toggle('hidden', isLoading);
        if (label) {
            if (labelEl) labelEl.textContent = label;
            else btn.textContent = label;
        }
    };

    const switchView = (viewName) => {
        const cleanView = ["signup", "login", "reset", "verify"].includes(viewName) ? viewName : "signup";
        clearMessages();

        if (tabsContainer) {
            tabsContainer.classList.toggle("hidden", cleanView === "reset" || cleanView === "verify");
        }

        tabButtons.forEach((btn) => {
            const isMatch = btn.dataset.authTab === cleanView;
            btn.setAttribute("aria-selected", isMatch ? "true" : "false");
            btn.classList.toggle("active", isMatch);
            btn.setAttribute("tabindex", isMatch ? "0" : "-1");
        });

        const pill = rootEl.querySelector('.auth-tabs-pill');
        if (pill) {
            pill.style.transform = cleanView === "login" ? "translateX(100%)" : "translateX(0)";
        }

        panes.forEach((pane) => {
            pane.classList.toggle("hidden", pane.dataset.authPane !== cleanView);
        });

        if (cleanView === "verify" && verifyEmailLabel) {
            const cached = getCachedAuthUser();
            verifyEmailLabel.textContent = cached?.email || "";
        }
    };

    // Tab clicks & Keyboard Arrow Navigation
    tabButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
            switchView(btn.dataset.authTab || "signup");
        });
    });

    tabsContainer?.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            const currentActive = tabButtons.find(b => b.getAttribute("aria-selected") === "true");
            const nextTab = currentActive?.dataset.authTab === "signup" ? "login" : "signup";
            switchView(nextTab);
            const nextBtn = tabButtons.find(b => b.dataset.authTab === nextTab);
            nextBtn?.focus();
        }
    });

    // Show/hide password toggles
    rootEl.querySelectorAll(".password-toggle-btn").forEach((toggleBtn) => {
        toggleBtn.addEventListener("click", () => {
            const targetId = toggleBtn.getAttribute("data-target");
            const input = targetId ? rootEl.querySelector(`#${targetId}`) : null;
            if (!input) return;
            const willShow = input.type === "password";
            input.type = willShow ? "text" : "password";
            toggleBtn.setAttribute("aria-pressed", willShow ? "true" : "false");
            toggleBtn.setAttribute("aria-label", willShow ? "Hide password" : "Show password");
            toggleBtn.innerHTML = buildEyeIconSvg(willShow);
        });
    });

    // Instant username availability check
    if (signupUsernameInput && usernameStatusEl) {
        signupUsernameInput.addEventListener("input", () => {
            const clean = signupUsernameInput.value.toLowerCase().replace(/[^a-z0-9_.]/g, "");
            if (signupUsernameInput.value !== clean) {
                signupUsernameInput.value = clean;
            }
            clearTimeout(usernameDebounceTimer);
            lastUsernameAvailable = false;

            if (!clean) {
                usernameStatusEl.textContent = "3-20 characters (a-z, 0-9, _, .)";
                usernameStatusEl.className = "text-[11px] text-[var(--auth-muted)] min-h-[16px] mt-1";
                return;
            }

            const formatCheck = validateUsernameFormat(clean);
            if (!formatCheck.valid) {
                usernameStatusEl.textContent = formatCheck.error;
                usernameStatusEl.className = "text-[11px] font-semibold text-[var(--auth-error)] min-h-[16px] mt-1";
                return;
            }

            usernameStatusEl.textContent = "Checking availability...";
            usernameStatusEl.className = "text-[11px] text-[var(--auth-muted)] min-h-[16px] mt-1";

            usernameDebounceTimer = setTimeout(async () => {
                const res = await checkUsernameAvailable(clean);
                if (signupUsernameInput.value.trim().toLowerCase() !== clean) return;
                lastCheckedUsername = clean;
                lastUsernameAvailable = Boolean(res.available);
                if (res.available) {
                    usernameStatusEl.textContent = "✓ Username available";
                    usernameStatusEl.className = "text-[11px] font-semibold text-[var(--auth-ok)] min-h-[16px] mt-1";
                } else {
                    usernameStatusEl.textContent = res.reason || "This username is not available.";
                    usernameStatusEl.className = "text-[11px] font-semibold text-[var(--auth-error)] min-h-[16px] mt-1";
                }
            }, 260);
        });
    }

    // Live password strength hint & 4-segment strength bar
    if (signupPasswordInput && passwordStrengthEl) {
        const segs = Array.from(rootEl.querySelectorAll(".auth-strength-seg"));
        const updateStrengthMeter = () => {
            const val = signupPasswordInput.value || "";
            if (!val) {
                passwordStrengthEl.textContent = "Minimum 8 characters required";
                passwordStrengthEl.className = "text-[11px] text-[var(--auth-muted)] min-h-[16px] mt-1";
                segs.forEach(s => {
                    s.style.backgroundColor = "var(--auth-input-border)";
                });
                return;
            }
            const strength = evaluatePasswordStrength(val);
            passwordStrengthEl.textContent = strength.label;

            let activeCount = 0;
            let barColor = "var(--auth-error)";

            if (!strength.valid) {
                activeCount = 1;
                barColor = "var(--auth-error)";
                passwordStrengthEl.className = "text-[11px] font-semibold text-[var(--auth-error)] min-h-[16px] mt-1";
            } else if (strength.tone === "strong") {
                activeCount = 4;
                barColor = "var(--auth-ok)";
                passwordStrengthEl.className = "text-[11px] font-semibold text-[var(--auth-ok)] min-h-[16px] mt-1";
            } else if (strength.tone === "good") {
                activeCount = 3;
                barColor = "var(--auth-gold)";
                passwordStrengthEl.className = "text-[11px] font-semibold text-[var(--auth-gold)] min-h-[16px] mt-1";
            } else {
                activeCount = 2;
                barColor = "var(--auth-gold)";
                passwordStrengthEl.className = "text-[11px] text-[var(--auth-muted)] min-h-[16px] mt-1";
            }

            segs.forEach((seg, idx) => {
                seg.style.backgroundColor = idx < activeCount ? barColor : "var(--auth-input-border)";
            });
        };

        signupPasswordInput.addEventListener("input", updateStrengthMeter);
    }

    // Login Submit
    if (loginForm) {
        loginForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            clearMessages();
            const identifier = loginIdentifierInput?.value?.trim() || "";
            const password = loginPasswordInput?.value || "";

            if (!identifier || !password) {
                showError("Incorrect username or password.");
                return;
            }

            try {
                setButtonLoading(loginSubmitBtn, true, "Please wait…");
                const profile = await signInReader(identifier, password);
                if (!profile.emailVerified) {
                    if (verifyEmailLabel) verifyEmailLabel.textContent = profile.email || "";
                    switchView("verify");
                    return;
                }
                if (typeof window !== "undefined") {
                    window.NUQTHA_INSTALL?.offerPostAuthInstall?.();
                }
                onAuthenticated(profile);
            } catch (err) {
                showError(getFriendlyMalayalamAuthError(err, "login"));
            } finally {
                setButtonLoading(loginSubmitBtn, false, "Secure Sign In");
            }
        });
    }

    // Signup Submit
    if (signupForm) {
        signupForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            clearMessages();
            const name = signupNameInput?.value?.trim() || "";
            const username = signupUsernameInput?.value?.trim()?.toLowerCase() || "";
            const email = signupEmailInput?.value?.trim()?.toLowerCase() || "";
            const password = signupPasswordInput?.value || "";

            if (lastCheckedUsername === username && !lastUsernameAvailable && usernameStatusEl?.textContent.toLowerCase().includes("not available")) {
                showError("This username is not available.");
                signupUsernameInput?.focus();
                return;
            }

            try {
                setButtonLoading(signupSubmitBtn, true, "Please wait…");
                const result = await registerReaderAccount({ name, username, email, password });
                if (verifyEmailLabel) {
                    verifyEmailLabel.textContent = result?.profile?.email || email;
                }
                switchView("verify");
                if (result?.verificationSent) {
                    showInfo("Verification email sent. Please open your inbox and click the link.");
                }
            } catch (err) {
                const msg = getFriendlyMalayalamAuthError(err, "signup");
                showError(msg);
                if (msg === "This username is not available." && usernameStatusEl) {
                    usernameStatusEl.textContent = "This username is not available.";
                    usernameStatusEl.className = "text-[11px] font-semibold text-[var(--auth-error)] min-h-[16px] mt-1";
                }
            } finally {
                setButtonLoading(signupSubmitBtn, false, "Create Account");
            }
        });
    }

    // Password reset navigation & submit
    forgotBtn?.addEventListener("click", () => {
        if (resetIdentifierInput && loginIdentifierInput?.value) {
            resetIdentifierInput.value = loginIdentifierInput.value.trim();
        }
        switchView("reset");
    });

    resetBackBtn?.addEventListener("click", () => {
        switchView("login");
    });

    resetForm?.addEventListener("submit", async (e) => {
        e.preventDefault();
        clearMessages();
        const identifier = resetIdentifierInput?.value?.trim() || "";
        try {
            setButtonLoading(resetSubmitBtn, true, "Please wait…");
            const msg = await sendReaderPasswordReset(identifier);
            showInfo(msg);
        } catch (err) {
            showError(getFriendlyMalayalamAuthError(err, "reset"));
        } finally {
            setButtonLoading(resetSubmitBtn, false, "Send Reset Link");
        }
    });

    // Verification screen handlers
    verifyResendBtn?.addEventListener("click", async () => {
        clearMessages();
        try {
            verifyResendBtn.disabled = true;
            await resendVerificationEmailForCurrentUser();
            showInfo("Verification email has been resent.");
        } catch (err) {
            showError(getFriendlyMalayalamAuthError(err, "verify"));
        } finally {
            verifyResendBtn.disabled = false;
        }
    });

    verifyCheckBtn?.addEventListener("click", async () => {
        clearMessages();
        try {
            setButtonLoading(verifyCheckBtn, true, "Please wait…");
            const profile = await reloadCurrentUserVerification();
            if (profile && profile.emailVerified) {
                if (typeof window !== "undefined") {
                    window.NUQTHA_INSTALL?.offerPostAuthInstall?.();
                }
                onAuthenticated(profile);
            } else {
                showError("Your email is not verified yet. Please check your inbox or spam folder and try again.");
            }
        } catch (err) {
            showError(getFriendlyMalayalamAuthError(err, "verify"));
        } finally {
            setButtonLoading(verifyCheckBtn, false, "I've Verified My Email");
        }
    });

    verifySignoutBtn?.addEventListener("click", async () => {
        await signOutUser();
        switchView("login");
    });

    return {
        switchView,
        clearMessages,
        showError,
        showInfo
    };
}

let lastFocusedElementBeforeModal = null;

function trapAuthModalFocus(modalEl, e) {
    if (e.key !== "Tab") return;
    const focusable = Array.from(modalEl.querySelectorAll(
        'button:not([disabled]):not([aria-hidden="true"]), input:not([disabled]), [tabindex="0"]'
    )).filter(el => el.offsetParent !== null && !el.closest('.hidden'));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (e.shiftKey) {
        if (document.activeElement === first) {
            e.preventDefault();
            last.focus();
        }
    } else {
        if (document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    }
}

/**
 * Injects universal reader Auth bottom sheet into DOM if not present
 */
export function ensureAuthModalDOM() {
    if (document.getElementById("nuqtha-auth-modal")) return;

    const modalHTML = `
    <div id="nuqtha-auth-modal" class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 hidden opacity-0 transition-opacity duration-250" aria-modal="true" role="dialog" aria-labelledby="reader-modal-auth-heading">
        <div class="relative w-full sm:max-w-[440px] max-h-[92dvh] overflow-y-auto overflow-x-hidden rounded-t-[28px] sm:rounded-[28px] shadow-2xl transform translate-y-6 sm:translate-y-0 sm:scale-95 transition-all duration-250" id="nuqtha-auth-modal-card">
            <!-- Mobile Drag Handle -->
            <div class="auth-drag-handle sm:hidden absolute top-2.5 left-1/2 -translate-x-1/2 w-10 h-1 rounded-full bg-white/30 z-20 pointer-events-none" aria-hidden="true"></div>

            <!-- Close Button: 40px round, translucent white, clear focus ring -->
            <button type="button" id="auth-modal-close-btn" class="absolute top-3.5 right-3.5 w-10 h-10 min-w-[44px] min-h-[44px] rounded-full bg-white/15 hover:bg-white/25 active:scale-95 flex items-center justify-center text-white transition-all cursor-pointer z-20 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E8C77A]" aria-label="Close">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>

            <!-- Body Content -->
            <div class="p-0 pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))]" id="nuqtha-auth-modal-body">
                ${buildReaderAuthMarkup("reader-modal", {
                    heading: "NUQTHA",
                    subheading: "Reader Portal · Digital Library & Editions"
                })}
            </div>
        </div>
    </div>
    `;

    document.body.insertAdjacentHTML("beforeend", modalHTML);
    const modal = document.getElementById("nuqtha-auth-modal");
    const closeBtn = document.getElementById("auth-modal-close-btn");
    const bodyEl = document.getElementById("nuqtha-auth-modal-body");

    closeBtn?.addEventListener("click", closeAuthModal);
    modal?.addEventListener("click", (e) => {
        if (e.target === modal) closeAuthModal();
    });

    // Keyboard focus trap inside modal
    modal?.addEventListener("keydown", (e) => {
        trapAuthModalFocus(modal, e);
    });

    // Global Esc key listener
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && modal && !modal.classList.contains("hidden")) {
            closeAuthModal();
        }
    });

    authModalUiState = bindReaderAuthInteractions(bodyEl, "reader-modal", {
        onAuthenticated: (profile) => {
            const cb = modalAuthSuccessCallback;
            modalAuthSuccessCallback = null;
            closeAuthModal();
            if (typeof cb === "function") cb(profile);
        }
    });
}

/**
 * Opens the reader Auth modal/bottom-sheet (defaults to New Account first)
 */
export function openAuthModal(defaultTab = "signup", options = {}) {
    ensureAuthInitialized().catch(() => {});
    ensureAuthModalDOM();
    const modal = document.getElementById("nuqtha-auth-modal");
    const card = document.getElementById("nuqtha-auth-modal-card");
    if (!modal) return;

    lastFocusedElementBeforeModal = document.activeElement;
    modalAuthSuccessCallback = typeof options?.onSuccess === "function" ? options.onSuccess : null;

    const current = getCachedAuthUser();
    let initialView = defaultTab === "login" ? "login" : (defaultTab === "verify" ? "verify" : "signup");
    if (current && current.uid && current.emailVerified === false && defaultTab !== "login" && options?.forceTab !== true) {
        initialView = "verify";
    }

    authModalUiState?.switchView(initialView);

    modal.classList.remove("hidden");
    requestAnimationFrame(() => {
        modal.classList.remove("opacity-0");
        if (card) {
            card.classList.remove("translate-y-6", "sm:scale-95");
            card.classList.add("translate-y-0", "sm:scale-100");
        }

        // Move focus into the active view's first input
        const activePane = modal.querySelector('.auth-pane:not(.hidden)');
        const firstInput = activePane?.querySelector('input:not([disabled])') || modal.querySelector('.auth-tab-btn[aria-selected="true"]');
        if (firstInput && typeof firstInput.focus === "function") {
            try { firstInput.focus(); } catch (_) {}
        }
    });
}

/**
 * Closes the reader Auth modal and restores focus
 */
export function closeAuthModal() {
    const modal = document.getElementById("nuqtha-auth-modal");
    const card = document.getElementById("nuqtha-auth-modal-card");
    if (!modal || modal.classList.contains("hidden")) return;

    if (card) {
        card.classList.remove("translate-y-0", "sm:scale-100");
        card.classList.add("translate-y-6", "sm:scale-95");
    }
    modal.classList.add("opacity-0");
    setTimeout(() => {
        modal.classList.add("hidden");
        window.dispatchEvent(new CustomEvent("nuqtha:auth-modal-closed"));
        authModalUiState?.clearMessages();

        // Restore focus to element that triggered the modal
        if (lastFocusedElementBeforeModal && typeof lastFocusedElementBeforeModal.focus === "function") {
            try { lastFocusedElementBeforeModal.focus(); } catch (_) {}
        }
        lastFocusedElementBeforeModal = null;
    }, 250);
}

/**
 * Initializes header auth UI and binds auth state listener
 */
export function initHeaderAuthUI(options = {}) {
    ensureAuthModalDOM();
    ensureProfileDashboardDOM();

    // Render cached state synchronously to prevent any header flicker (0ms)
    try {
        updateHeaderUserUI(getCachedAuthUser());
    } catch (_) {}

    const signinBtn = document.getElementById("header-signin-btn");
    const userBtn = document.getElementById("header-user-btn");
    const userDropdown = document.getElementById("header-user-dropdown");
    const signoutBtn = document.getElementById("dropdown-signout-btn");
    const savedBtn = document.getElementById("dropdown-saved-btn");
    const profileBtn = document.getElementById("dropdown-profile-btn");
    const dropdownHeaderBlock = document.getElementById("dropdown-user-header-block");

    if (signinBtn) {
        signinBtn.addEventListener("click", () => {
            ensureAuthInitialized().catch(() => {});
            openAuthModal("signup");
        });
    }

    if (userBtn && userDropdown) {
        userBtn.addEventListener("click", (e) => {
            ensureAuthInitialized().catch(() => {});
            e.stopPropagation();
            const isHidden = userDropdown.classList.contains("hidden");
            userDropdown.classList.toggle("hidden", !isHidden);
            userBtn.setAttribute("aria-expanded", isHidden ? "true" : "false");
        });

        document.addEventListener("click", (e) => {
            if (!userDropdown.contains(e.target) && !userBtn.contains(e.target)) {
                userDropdown.classList.add("hidden");
                userBtn.setAttribute("aria-expanded", "false");
            }
        });
    }

    if (profileBtn) {
        profileBtn.addEventListener("click", () => {
            ensureAuthInitialized().catch(() => {});
            if (userDropdown) userDropdown.classList.add("hidden");
            openProfileDashboard();
        });
    }

    if (dropdownHeaderBlock) {
        dropdownHeaderBlock.addEventListener("click", () => {
            ensureAuthInitialized().catch(() => {});
            if (userDropdown) userDropdown.classList.add("hidden");
            openProfileDashboard();
        });
    }

    if (signoutBtn) {
        signoutBtn.addEventListener("click", async () => {
            await signOutUser();
            if (userDropdown) userDropdown.classList.add("hidden");
        });
    }

    if (savedBtn) {
        savedBtn.addEventListener("click", () => {
            if (userDropdown) userDropdown.classList.add("hidden");
            if (typeof window.showNuqthaView === "function") {
                window.showNuqthaView("library", "saved");
            } else if (typeof window.filterBySavedArticles === "function") {
                window.filterBySavedArticles();
            } else {
                window.location.href = "/#saved";
            }
        });
    }

    try {
        if (typeof window !== "undefined") {
            const hash = window.location.hash;
            const search = new URLSearchParams(window.location.search);
            if (hash === "#profile" || search.get("view") === "profile" || search.get("profile") === "1") {
                setTimeout(() => openProfileDashboard(), 300);
            }
        }
    } catch (_) {}

    initAuthStateListener((user) => {
        updateHeaderUserUI(user);
        if (typeof options.onAuthStateChanged === "function") {
            options.onAuthStateChanged(user);
        }
    });

    if (typeof window !== "undefined") {
        window.addEventListener("nuqtha_profile_updated", (e) => {
            if (e?.detail?.user) {
                updateHeaderUserUI(e.detail.user);
            }
        });
        window.addEventListener("nuqtha:saved-updated", () => {
            try {
                const saved = JSON.parse(localStorage.getItem("nuqtha_saved_books") || "[]");
                const count = Array.isArray(saved) ? saved.length : 0;
                const dropSavedCountEl = document.getElementById("dropdown-saved-count");
                if (dropSavedCountEl) dropSavedCountEl.textContent = String(count);
                const drawerSavedCountEl = document.getElementById("drawer-saved-count");
                if (drawerSavedCountEl) {
                    drawerSavedCountEl.textContent = String(count);
                    drawerSavedCountEl.classList.toggle("hidden", count <= 0);
                }
            } catch (_) {}
        });
    }
}

/**
 * Updates header elements to reflect user login state
 */
export function updateHeaderUserUI(user) {
    const signinBtn = document.getElementById("header-signin-btn");
    const userBtn = document.getElementById("header-user-btn");
    const userName = document.getElementById("header-user-name");
    const userInitial = document.getElementById("header-user-avatar-initial");
    const userAvatarImg = document.getElementById("header-user-avatar-img");
    const userFallbackSvg = document.getElementById("header-user-avatar-fallback");

    const dropName = document.getElementById("dropdown-user-name");
    const dropIdent = document.getElementById("dropdown-user-ident");
    const dropRole = document.getElementById("dropdown-user-role-badge");
    const dropInitial = document.getElementById("dropdown-user-avatar-initial");
    const dropAvatarImg = document.getElementById("dropdown-user-avatar-img");
    const dropFallbackSvg = document.getElementById("dropdown-user-avatar-fallback");
    const dropAdminLink = document.getElementById("dropdown-admin-link");
    const dropSavedCount = document.getElementById("dropdown-saved-count");
    const drawerSavedCount = document.getElementById("drawer-saved-count");

    let savedCount = 0;
    try {
        const saved = JSON.parse(localStorage.getItem("nuqtha_saved_books") || "[]");
        savedCount = Array.isArray(saved) ? saved.length : 0;
    } catch (_) {}
    if (dropSavedCount) dropSavedCount.textContent = savedCount;
    if (drawerSavedCount) {
        drawerSavedCount.textContent = String(savedCount);
        drawerSavedCount.classList.toggle("hidden", savedCount <= 0);
    }

    if (user && (user.name || user.username || user.email || user.phoneNumber)) {
        if (signinBtn) signinBtn.classList.add("hidden");
        if (userBtn) {
            userBtn.classList.remove("hidden");
            userBtn.classList.add("inline-flex");
        }

        const displayName = user.name || user.username || (user.email ? user.email.split("@")[0] : "വായനക്കാരൻ");
        if (userName) userName.textContent = displayName;
        if (dropName) dropName.textContent = displayName;
        if (dropIdent) dropIdent.textContent = user.username ? `@${user.username}` : (user.email || user.phoneNumber || "");

        const initialLetter = displayName.charAt(0).toUpperCase() || "";

        if (user.avatar) {
            if (userAvatarImg) {
                userAvatarImg.src = user.avatar;
                userAvatarImg.hidden = false;
                userAvatarImg.classList.remove("hidden");
                userAvatarImg.style.display = "block";
            }
            if (userInitial) {
                userInitial.textContent = "";
                userInitial.classList.add("hidden");
                userInitial.style.display = "none";
            }
            if (userFallbackSvg) {
                userFallbackSvg.classList.add("hidden");
                userFallbackSvg.style.display = "none";
            }
        } else if (initialLetter) {
            if (userAvatarImg) {
                userAvatarImg.removeAttribute("src");
                userAvatarImg.hidden = true;
                userAvatarImg.classList.add("hidden");
                userAvatarImg.style.display = "none";
            }
            if (userInitial) {
                userInitial.textContent = initialLetter;
                userInitial.classList.remove("hidden");
                userInitial.style.display = "flex";
            }
            if (userFallbackSvg) {
                userFallbackSvg.classList.add("hidden");
                userFallbackSvg.style.display = "none";
            }
        } else {
            if (userAvatarImg) {
                userAvatarImg.removeAttribute("src");
                userAvatarImg.hidden = true;
                userAvatarImg.classList.add("hidden");
                userAvatarImg.style.display = "none";
            }
            if (userInitial) {
                userInitial.textContent = "";
                userInitial.classList.add("hidden");
                userInitial.style.display = "none";
            }
            if (userFallbackSvg) {
                userFallbackSvg.classList.remove("hidden");
                userFallbackSvg.style.display = "block";
            }
        }

        if (user.avatar) {
            if (dropAvatarImg) {
                dropAvatarImg.src = user.avatar;
                dropAvatarImg.hidden = false;
                dropAvatarImg.classList.remove("hidden");
                dropAvatarImg.style.display = "block";
            }
            if (dropInitial) {
                dropInitial.textContent = "";
                dropInitial.classList.add("hidden");
                dropInitial.style.display = "none";
            }
            if (dropFallbackSvg) {
                dropFallbackSvg.classList.add("hidden");
                dropFallbackSvg.style.display = "none";
            }
        } else if (initialLetter) {
            if (dropAvatarImg) {
                dropAvatarImg.removeAttribute("src");
                dropAvatarImg.hidden = true;
                dropAvatarImg.classList.add("hidden");
                dropAvatarImg.style.display = "none";
            }
            if (dropInitial) {
                dropInitial.textContent = initialLetter;
                dropInitial.classList.remove("hidden");
                dropInitial.style.display = "flex";
            }
            if (dropFallbackSvg) {
                dropFallbackSvg.classList.add("hidden");
                dropFallbackSvg.style.display = "none";
            }
        } else {
            if (dropAvatarImg) {
                dropAvatarImg.removeAttribute("src");
                dropAvatarImg.hidden = true;
                dropAvatarImg.classList.add("hidden");
                dropAvatarImg.style.display = "none";
            }
            if (dropInitial) {
                dropInitial.textContent = "";
                dropInitial.classList.add("hidden");
                dropInitial.style.display = "none";
            }
            if (dropFallbackSvg) {
                dropFallbackSvg.classList.remove("hidden");
                dropFallbackSvg.style.display = "block";
            }
        }

        const isVerifiedAdmin = isVerifiedApprovedAdmin(user);
        if (dropRole) {
            if (isVerifiedAdmin) {
                dropRole.textContent = "Admin / അഡ്മിൻ";
                dropRole.className = "inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider font-english bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700";
            } else {
                dropRole.textContent = "Reader / വായനക്കാരൻ";
                dropRole.className = "inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider font-english bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800";
            }
        }

        syncAdminPortalVisibility(isVerifiedAdmin, dropAdminLink);
    } else {
        if (signinBtn) signinBtn.classList.remove("hidden");
        if (userBtn) {
            userBtn.classList.add("hidden");
            userBtn.classList.remove("inline-flex");
        }
        if (userInitial) {
            userInitial.textContent = "";
            userInitial.classList.add("hidden");
        }
        if (userAvatarImg) {
            userAvatarImg.src = "";
            userAvatarImg.hidden = true;
            userAvatarImg.classList.add("hidden");
        }
        if (dropInitial) {
            dropInitial.textContent = "";
            dropInitial.classList.add("hidden");
        }
        if (dropAvatarImg) {
            dropAvatarImg.removeAttribute("src");
            dropAvatarImg.hidden = true;
            dropAvatarImg.classList.add("hidden");
        }
        if (dropFallbackSvg) {
            dropFallbackSvg.classList.remove("hidden");
        }
        const userDropdown = document.getElementById("header-user-dropdown");
        if (userDropdown) userDropdown.classList.add("hidden");

        syncAdminPortalVisibility(false, dropAdminLink);
    }
}

function syncAdminPortalVisibility(isVerifiedAdmin, dropAdminLinkEl = null) {
    const show = Boolean(isVerifiedAdmin);
    const dropAdmin = dropAdminLinkEl || document.getElementById("dropdown-admin-link");
    const drawerAdminLink = document.getElementById("drawer-admin-link");
    const drawerAdminGroup = document.getElementById("drawer-admin-group");
    const footerAdminLink = document.getElementById("footer-admin-link");
    const moreAdminLink = document.getElementById("more-dropdown-admin-link");
    const moreAdminDivider = document.getElementById("more-dropdown-admin-divider");

    if (dropAdmin) {
        dropAdmin.hidden = !show;
        dropAdmin.classList.toggle("hidden", !show);
        dropAdmin.classList.toggle("flex", show);
    }
    if (drawerAdminLink) {
        drawerAdminLink.hidden = !show;
        drawerAdminLink.classList.toggle("hidden", !show);
        drawerAdminLink.classList.toggle("flex", show);
    }
    if (drawerAdminGroup) {
        drawerAdminGroup.hidden = !show;
        drawerAdminGroup.classList.toggle("hidden", !show);
    }
    if (footerAdminLink) {
        footerAdminLink.hidden = !show;
        footerAdminLink.classList.toggle("hidden", !show);
    }
    if (moreAdminLink) {
        moreAdminLink.hidden = !show;
        moreAdminLink.classList.toggle("hidden", !show);
        moreAdminLink.classList.toggle("flex", show);
    }
    if (moreAdminDivider) {
        moreAdminDivider.hidden = !show;
        moreAdminDivider.classList.toggle("hidden", !show);
    }
}
