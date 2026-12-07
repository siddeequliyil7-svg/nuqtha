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

/**
 * Generates accessible Malayalam Reader Auth markup (Login / Signup / Reset / Email Verification)
 * Can be rendered inside the universal auth modal OR embedded inside the book purchase bottom sheet.
 */
export function buildReaderAuthMarkup(prefix = "reader", options = {}) {
    const p = escapeAttr(prefix);
    const heading = escapeAttr(options.heading || "NUQTHA പ്രവേശനം");
    const subheading = escapeAttr(options.subheading || "തുടരാൻ ലോഗിൻ ചെയ്യുക അല്ലെങ്കിൽ പുതിയ അക്കൗണ്ട് തുറക്കുക");

    return `
        <div class="space-y-4" data-auth-root="${p}">
            <div class="text-center space-y-1">
                <h3 data-role="auth-heading" class="text-lg sm:text-xl font-black text-[#1e1b18] dark:text-white leading-tight font-['Anek_Malayalam']">
                    ${heading}
                </h3>
                <p data-role="auth-subheading" class="text-xs text-[#6f5d53] dark:text-slate-400 font-['Noto_Sans_Malayalam']">
                    ${subheading}
                </p>
            </div>

            <!-- Tabs: Login & Signup -->
            <div data-role="auth-tabs" class="grid grid-cols-2 gap-1 p-1 bg-black/5 dark:bg-white/5 rounded-2xl text-xs font-bold font-['Noto_Sans_Malayalam']" role="tablist">
                <button type="button" role="tab" aria-selected="true" class="auth-tab-btn min-h-[44px] py-2.5 px-3 rounded-xl transition active bg-white dark:bg-[#1a1e2e] shadow-xs text-[#b4532c] dark:text-amber-400 cursor-pointer" data-auth-tab="login">
                    ലോഗിൻ
                </button>
                <button type="button" role="tab" aria-selected="false" class="auth-tab-btn min-h-[44px] py-2.5 px-3 rounded-xl transition text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer" data-auth-tab="signup">
                    പുതിയ അക്കൗണ്ട്
                </button>
            </div>

            <!-- Error & Status Banners -->
            <div id="${p}-auth-error" class="hidden p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 text-xs font-['Noto_Sans_Malayalam']" role="alert"></div>
            <div id="${p}-auth-info" class="hidden p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/60 text-emerald-800 dark:text-emerald-300 text-xs font-['Noto_Sans_Malayalam']" role="status"></div>

            <!-- ════ TAB 1: LOGIN ════ -->
            <form id="${p}-login-form" class="auth-pane space-y-3.5" data-auth-pane="login" novalidate>
                <div class="space-y-1">
                    <div class="flex items-center justify-between gap-2">
                        <label for="${p}-login-identifier" class="block text-xs font-bold text-[#3f342d] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                            ഉപയോക്തൃനാമം
                        </label>
                        <span class="text-[11px] text-[#7c6a5d] dark:text-slate-400 font-['Noto_Sans_Malayalam']">
                            അല്ലെങ്കിൽ ഇമെയിൽ
                        </span>
                    </div>
                    <input
                        id="${p}-login-identifier"
                        name="username"
                        type="text"
                        autocomplete="username"
                        autocapitalize="none"
                        spellcheck="false"
                        required
                        placeholder="ഉദാ: salman_k അല്ലെങ്കിൽ email@example.com"
                        class="w-full min-h-[44px] px-4 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/15 bg-white dark:bg-[#1a1e2e] text-sm font-medium text-[#1e1b18] dark:text-white outline-none focus:border-[#b4532c] dark:focus:border-amber-400 transition"
                    >
                </div>

                <div class="space-y-1">
                    <label for="${p}-login-password" class="block text-xs font-bold text-[#3f342d] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                        പാസ്‌വേഡ്
                    </label>
                    <div class="relative flex items-center">
                        <input
                            id="${p}-login-password"
                            name="password"
                            type="password"
                            autocomplete="current-password"
                            required
                            placeholder="നിങ്ങളുടെ പാസ്‌വേഡ്"
                            class="w-full min-h-[44px] pl-4 pr-12 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/15 bg-white dark:bg-[#1a1e2e] text-sm font-medium text-[#1e1b18] dark:text-white outline-none focus:border-[#b4532c] dark:focus:border-amber-400 transition"
                        >
                        <button
                            type="button"
                            class="password-toggle-btn absolute right-1 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center text-[#705e50] dark:text-slate-400 hover:text-[#b4532c] cursor-pointer"
                            data-target="${p}-login-password"
                            aria-label="പാസ്‌വേഡ് കാണിക്കുക"
                            aria-pressed="false"
                        >
                            ${buildEyeIconSvg(false)}
                        </button>
                    </div>
                </div>

                <div class="flex justify-end">
                    <button type="button" id="${p}-forgot-btn" class="min-h-[44px] px-2 text-xs font-bold text-[#b4532c] dark:text-amber-400 hover:underline font-['Noto_Sans_Malayalam'] cursor-pointer">
                        പാസ്‌വേഡ് മറന്നോ?
                    </button>
                </div>

                <button type="submit" id="${p}-login-submit-btn" class="w-full min-h-[48px] py-3 px-5 rounded-2xl bg-[#b4532c] hover:bg-[#923e1b] text-white font-bold text-sm font-['Noto_Sans_Malayalam'] shadow-lg shadow-[#b4532c]/25 transition flex items-center justify-center gap-2 cursor-pointer">
                    ലോഗിൻ ചെയ്യൂ
                </button>
            </form>

            <!-- ════ TAB 2: SIGNUP ════ -->
            <form id="${p}-signup-form" class="auth-pane hidden space-y-3" data-auth-pane="signup" novalidate>
                <div class="space-y-1">
                    <label for="${p}-signup-name" class="block text-xs font-bold text-[#3f342d] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                        പേര്
                    </label>
                    <input
                        id="${p}-signup-name"
                        name="name"
                        type="text"
                        autocomplete="name"
                        required
                        placeholder="നിങ്ങളുടെ പൂർണ്ണ പേര്"
                        class="w-full min-h-[44px] px-4 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/15 bg-white dark:bg-[#1a1e2e] text-sm font-medium text-[#1e1b18] dark:text-white outline-none focus:border-[#b4532c] dark:focus:border-amber-400 transition"
                    >
                </div>

                <div class="space-y-1">
                    <label for="${p}-signup-username" class="block text-xs font-bold text-[#3f342d] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                        ഉപയോക്തൃനാമം
                    </label>
                    <input
                        id="${p}-signup-username"
                        name="username"
                        type="text"
                        autocomplete="username"
                        autocapitalize="none"
                        spellcheck="false"
                        maxlength="20"
                        required
                        placeholder="3-20 അക്ഷരങ്ങൾ (a-z, 0-9, _, .)"
                        class="w-full min-h-[44px] px-4 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/15 bg-white dark:bg-[#1a1e2e] text-sm font-medium text-[#1e1b18] dark:text-white outline-none focus:border-[#b4532c] dark:focus:border-amber-400 transition"
                    >
                    <p id="${p}-username-status" class="text-[11px] text-[#7c6a5d] dark:text-slate-400 font-['Noto_Sans_Malayalam'] min-h-[16px]"></p>
                </div>

                <div class="space-y-1">
                    <label for="${p}-signup-email" class="block text-xs font-bold text-[#3f342d] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                        ഇമെയിൽ
                    </label>
                    <input
                        id="${p}-signup-email"
                        name="email"
                        type="email"
                        autocomplete="email"
                        inputmode="email"
                        required
                        placeholder="email@example.com"
                        class="w-full min-h-[44px] px-4 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/15 bg-white dark:bg-[#1a1e2e] text-sm font-medium text-[#1e1b18] dark:text-white outline-none focus:border-[#b4532c] dark:focus:border-amber-400 transition"
                    >
                </div>

                <div class="space-y-1">
                    <label for="${p}-signup-password" class="block text-xs font-bold text-[#3f342d] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                        പാസ്‌വേഡ്
                    </label>
                    <div class="relative flex items-center">
                        <input
                            id="${p}-signup-password"
                            name="new-password"
                            type="password"
                            autocomplete="new-password"
                            minlength="8"
                            required
                            placeholder="കുറഞ്ഞത് 8 അക്ഷരങ്ങൾ"
                            class="w-full min-h-[44px] pl-4 pr-12 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/15 bg-white dark:bg-[#1a1e2e] text-sm font-medium text-[#1e1b18] dark:text-white outline-none focus:border-[#b4532c] dark:focus:border-amber-400 transition"
                        >
                        <button
                            type="button"
                            class="password-toggle-btn absolute right-1 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center text-[#705e50] dark:text-slate-400 hover:text-[#b4532c] cursor-pointer"
                            data-target="${p}-signup-password"
                            aria-label="പാസ്‌വേഡ് കാണിക്കുക"
                            aria-pressed="false"
                        >
                            ${buildEyeIconSvg(false)}
                        </button>
                    </div>
                    <p id="${p}-password-strength" class="text-[11px] text-[#7c6a5d] dark:text-slate-400 font-['Noto_Sans_Malayalam'] min-h-[16px]">കുറഞ്ഞത് 8 അക്ഷരങ്ങൾ വേണം</p>
                </div>

                <button type="submit" id="${p}-signup-submit-btn" class="w-full min-h-[48px] py-3 px-5 rounded-2xl bg-[#b4532c] hover:bg-[#923e1b] text-white font-bold text-sm font-['Noto_Sans_Malayalam'] shadow-lg shadow-[#b4532c]/25 transition flex items-center justify-center gap-2 cursor-pointer">
                    പുതിയ അക്കൗണ്ട് തുറക്കൂ
                </button>
            </form>

            <!-- ════ PASSWORD RESET PANEL ════ -->
            <form id="${p}-reset-form" class="auth-pane hidden space-y-3.5" data-auth-pane="reset" novalidate>
                <p class="text-xs text-[#6f5d53] dark:text-slate-300 font-['Noto_Sans_Malayalam'] leading-relaxed">
                    നിങ്ങളുടെ ഉപയോക്തൃനാമം അല്ലെങ്കിൽ ഇമെയിൽ നൽകുക. പാസ്‌വേഡ് പുനഃക്രമീകരിക്കാനുള്ള ലിങ്ക് ഇമെയിലിലേക്ക് അയക്കുന്നതാണ്.
                </p>
                <div class="space-y-1">
                    <label for="${p}-reset-identifier" class="block text-xs font-bold text-[#3f342d] dark:text-slate-200 font-['Noto_Sans_Malayalam']">
                        ഉപയോക്തൃനാമം അല്ലെങ്കിൽ ഇമെയിൽ
                    </label>
                    <input
                        id="${p}-reset-identifier"
                        name="username"
                        type="text"
                        autocomplete="username"
                        autocapitalize="none"
                        required
                        placeholder="ഉപയോക്തൃനാമം അല്ലെങ്കിൽ ഇമെയിൽ"
                        class="w-full min-h-[44px] px-4 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/15 bg-white dark:bg-[#1a1e2e] text-sm font-medium text-[#1e1b18] dark:text-white outline-none focus:border-[#b4532c] dark:focus:border-amber-400 transition"
                    >
                </div>
                <button type="submit" id="${p}-reset-submit-btn" class="w-full min-h-[48px] py-3 px-5 rounded-2xl bg-[#b4532c] hover:bg-[#923e1b] text-white font-bold text-sm font-['Noto_Sans_Malayalam'] shadow-md transition cursor-pointer">
                    റീസെറ്റ് ലിങ്ക് അയക്കൂ
                </button>
                <button type="button" id="${p}-reset-back-btn" class="w-full min-h-[44px] py-2 text-xs font-bold text-[#6f5d53] dark:text-slate-300 hover:text-[#b4532c] font-['Noto_Sans_Malayalam'] cursor-pointer">
                    ← ലോഗിനിലേക്ക് മടങ്ങുക
                </button>
            </form>

            <!-- ════ EMAIL VERIFICATION SCREEN ════ -->
            <div id="${p}-verify-pane" class="auth-pane hidden space-y-4 text-center" data-auth-pane="verify">
                <div class="w-12 h-12 mx-auto rounded-2xl bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 flex items-center justify-center text-2xl">
                    ✉️
                </div>
                <div class="space-y-1.5">
                    <h4 class="text-base sm:text-lg font-black text-[#1e1b18] dark:text-white font-['Anek_Malayalam']">
                        ഇമെയിൽ വെരിഫൈ ചെയ്യൂ
                    </h4>
                    <p class="text-xs text-[#6f5d53] dark:text-slate-300 font-['Noto_Sans_Malayalam'] leading-relaxed">
                        <strong id="${p}-verify-email-label" class="font-english"></strong> എന്ന ഇമെയിലിലേക്ക് അയച്ച വെരിഫിക്കേഷൻ ലിങ്കിൽ ക്ലിക്ക് ചെയ്യുക. ഇൻബോക്സിൽ കണ്ടില്ലെങ്കിൽ സ്പാം ഫോൾഡറും പരിശോധിക്കുക.
                    </p>
                </div>
                <div class="space-y-2.5 pt-1">
                    <button type="button" id="${p}-verify-check-btn" class="w-full min-h-[48px] py-3 px-5 rounded-2xl bg-[#b4532c] hover:bg-[#923e1b] text-white font-bold text-sm font-['Noto_Sans_Malayalam'] shadow-lg shadow-[#b4532c]/25 transition cursor-pointer">
                        ഞാൻ വെരിഫൈ ചെയ്തു
                    </button>
                    <button type="button" id="${p}-verify-resend-btn" class="w-full min-h-[44px] py-2.5 px-4 rounded-2xl border border-[#ebdccb] dark:border-white/15 bg-white dark:bg-[#1a1e2e] text-xs font-bold text-[#3f342d] dark:text-slate-200 hover:border-[#b4532c] font-['Noto_Sans_Malayalam'] transition cursor-pointer">
                        വെരിഫിക്കേഷൻ ഇമെയിൽ വീണ്ടും അയക്കൂ
                    </button>
                    <button type="button" id="${p}-verify-signout-btn" class="w-full min-h-[44px] py-2 text-xs font-semibold text-[#7c6a5d] dark:text-slate-400 hover:text-red-600 font-['Noto_Sans_Malayalam'] cursor-pointer">
                        മറ്റൊരു അക്കൗണ്ടിൽ ലോഗിൻ ചെയ്യൂ
                    </button>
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

    const clearMessages = () => {
        if (errorBox) {
            errorBox.textContent = "";
            errorBox.classList.add("hidden");
        }
        if (infoBox) {
            infoBox.textContent = "";
            infoBox.classList.add("hidden");
        }
    };

    const showError = (msg) => {
        if (infoBox) infoBox.classList.add("hidden");
        if (errorBox) {
            errorBox.textContent = msg;
            errorBox.classList.remove("hidden");
        }
    };

    const showInfo = (msg) => {
        if (errorBox) errorBox.classList.add("hidden");
        if (infoBox) {
            infoBox.textContent = msg;
            infoBox.classList.remove("hidden");
        }
    };

    const switchView = (viewName) => {
        const cleanView = ["login", "signup", "reset", "verify"].includes(viewName) ? viewName : "login";
        clearMessages();

        if (tabsContainer) {
            tabsContainer.classList.toggle("hidden", cleanView === "reset" || cleanView === "verify");
        }

        tabButtons.forEach((btn) => {
            const isMatch = btn.dataset.authTab === cleanView;
            btn.setAttribute("aria-selected", isMatch ? "true" : "false");
            btn.classList.toggle("active", isMatch);
            btn.classList.toggle("bg-white", isMatch);
            btn.classList.toggle("dark:bg-[#1a1e2e]", isMatch);
            btn.classList.toggle("shadow-xs", isMatch);
            btn.classList.toggle("text-[#b4532c]", isMatch);
            btn.classList.toggle("dark:text-amber-400", isMatch);
            btn.classList.toggle("text-slate-600", !isMatch);
            btn.classList.toggle("dark:text-slate-400", !isMatch);
        });

        panes.forEach((pane) => {
            pane.classList.toggle("hidden", pane.dataset.authPane !== cleanView);
        });

        if (cleanView === "verify" && verifyEmailLabel) {
            const cached = getCachedAuthUser();
            verifyEmailLabel.textContent = cached?.email || "";
        }
    };

    // Tab clicks
    tabButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
            switchView(btn.dataset.authTab || "login");
        });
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
            toggleBtn.setAttribute("aria-label", willShow ? "പാസ്‌വേഡ് മറയ്ക്കുക" : "പാസ്‌വേഡ് കാണിക്കുക");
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
                usernameStatusEl.textContent = "";
                usernameStatusEl.className = "text-[11px] text-[#7c6a5d] dark:text-slate-400 font-['Noto_Sans_Malayalam'] min-h-[16px]";
                return;
            }

            const formatCheck = validateUsernameFormat(clean);
            if (!formatCheck.valid) {
                usernameStatusEl.textContent = formatCheck.error;
                usernameStatusEl.className = "text-[11px] text-amber-700 dark:text-amber-300 font-['Noto_Sans_Malayalam'] min-h-[16px]";
                return;
            }

            usernameStatusEl.textContent = "പരിശോധിക്കുന്നു...";
            usernameStatusEl.className = "text-[11px] text-[#7c6a5d] dark:text-slate-400 font-['Noto_Sans_Malayalam'] min-h-[16px]";

            usernameDebounceTimer = setTimeout(async () => {
                const res = await checkUsernameAvailable(clean);
                if (signupUsernameInput.value.trim().toLowerCase() !== clean) return;
                lastCheckedUsername = clean;
                lastUsernameAvailable = Boolean(res.available);
                if (res.available) {
                    usernameStatusEl.textContent = "✓ ഈ പേര് ഉപയോഗിക്കാം";
                    usernameStatusEl.className = "text-[11px] font-bold text-emerald-700 dark:text-emerald-400 font-['Noto_Sans_Malayalam'] min-h-[16px]";
                } else {
                    usernameStatusEl.textContent = res.reason || "ഈ പേര് ലഭ്യമല്ല";
                    usernameStatusEl.className = "text-[11px] font-bold text-red-600 dark:text-red-400 font-['Noto_Sans_Malayalam'] min-h-[16px]";
                }
            }, 260);
        });
    }

    // Live password strength hint
    if (signupPasswordInput && passwordStrengthEl) {
        signupPasswordInput.addEventListener("input", () => {
            const strength = evaluatePasswordStrength(signupPasswordInput.value);
            passwordStrengthEl.textContent = strength.label;
            if (!strength.valid) {
                passwordStrengthEl.className = "text-[11px] text-amber-700 dark:text-amber-300 font-['Noto_Sans_Malayalam'] min-h-[16px]";
            } else if (strength.tone === "strong") {
                passwordStrengthEl.className = "text-[11px] font-bold text-emerald-700 dark:text-emerald-400 font-['Noto_Sans_Malayalam'] min-h-[16px]";
            } else if (strength.tone === "good") {
                passwordStrengthEl.className = "text-[11px] font-bold text-emerald-600 dark:text-emerald-300 font-['Noto_Sans_Malayalam'] min-h-[16px]";
            } else {
                passwordStrengthEl.className = "text-[11px] text-[#7c6a5d] dark:text-slate-400 font-['Noto_Sans_Malayalam'] min-h-[16px]";
            }
        });
    }

    // Login Submit
    if (loginForm) {
        loginForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            clearMessages();
            const identifier = loginIdentifierInput?.value?.trim() || "";
            const password = loginPasswordInput?.value || "";

            if (!identifier || !password) {
                showError("ഉപയോക്തൃനാമമോ പാസ്‌വേഡോ തെറ്റാണ്");
                return;
            }

            try {
                if (loginSubmitBtn) {
                    loginSubmitBtn.disabled = true;
                    loginSubmitBtn.textContent = "ലോഗിൻ ചെയ്യുന്നു...";
                }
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
                if (loginSubmitBtn) {
                    loginSubmitBtn.disabled = false;
                    loginSubmitBtn.textContent = "ലോഗിൻ ചെയ്യൂ";
                }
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

            if (lastCheckedUsername === username && !lastUsernameAvailable && usernameStatusEl?.textContent.includes("ലഭ്യമല്ല")) {
                showError("ഈ പേര് ലഭ്യമല്ല");
                signupUsernameInput?.focus();
                return;
            }

            try {
                if (signupSubmitBtn) {
                    signupSubmitBtn.disabled = true;
                    signupSubmitBtn.textContent = "അക്കൗണ്ട് സൃഷ്ടിക്കുന്നു...";
                }
                const result = await registerReaderAccount({ name, username, email, password });
                if (verifyEmailLabel) {
                    verifyEmailLabel.textContent = result?.profile?.email || email;
                }
                switchView("verify");
                if (result?.verificationSent) {
                    showInfo("വെരിഫിക്കേഷൻ ഇമെയിൽ അയച്ചിട്ടുണ്ട്. ഇമെയിൽ തുറന്ന് ലിങ്കിൽ ക്ലിക്ക് ചെയ്യുക.");
                }
            } catch (err) {
                const msg = getFriendlyMalayalamAuthError(err, "signup");
                showError(msg);
                if (msg === "ഈ പേര് ലഭ്യമല്ല" && usernameStatusEl) {
                    usernameStatusEl.textContent = "ഈ പേര് ലഭ്യമല്ല";
                    usernameStatusEl.className = "text-[11px] font-bold text-red-600 dark:text-red-400 font-['Noto_Sans_Malayalam'] min-h-[16px]";
                }
            } finally {
                if (signupSubmitBtn) {
                    signupSubmitBtn.disabled = false;
                    signupSubmitBtn.textContent = "പുതിയ അക്കൗണ്ട് തുറക്കൂ";
                }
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
            if (resetSubmitBtn) {
                resetSubmitBtn.disabled = true;
                resetSubmitBtn.textContent = "അയക്കുന്നു...";
            }
            const msg = await sendReaderPasswordReset(identifier);
            showInfo(msg);
        } catch (err) {
            showError(getFriendlyMalayalamAuthError(err, "reset"));
        } finally {
            if (resetSubmitBtn) {
                resetSubmitBtn.disabled = false;
                resetSubmitBtn.textContent = "റീസെറ്റ് ലിങ്ക് അയക്കൂ";
            }
        }
    });

    // Verification screen handlers
    verifyResendBtn?.addEventListener("click", async () => {
        clearMessages();
        try {
            verifyResendBtn.disabled = true;
            await resendVerificationEmailForCurrentUser();
            showInfo("വെരിഫിക്കേഷൻ ഇമെയിൽ വീണ്ടും അയച്ചിട്ടുണ്ട്.");
        } catch (err) {
            showError(getFriendlyMalayalamAuthError(err, "verify"));
        } finally {
            verifyResendBtn.disabled = false;
        }
    });

    verifyCheckBtn?.addEventListener("click", async () => {
        clearMessages();
        try {
            verifyCheckBtn.disabled = true;
            verifyCheckBtn.textContent = "പരിശോധിക്കുന്നു...";
            const profile = await reloadCurrentUserVerification();
            if (profile && profile.emailVerified) {
                if (typeof window !== "undefined") {
                    window.NUQTHA_INSTALL?.offerPostAuthInstall?.();
                }
                onAuthenticated(profile);
            } else {
                showError("ഇമെയിൽ ഇതുവരെ വെരിഫൈ ചെയ്തിട്ടില്ല. ഇൻബോക്സ് അല്ലെങ്കിൽ സ്പാം ഫോൾഡർ പരിശോധിച്ച ശേഷം വീണ്ടും ക്ലിക്ക് ചെയ്യൂ.");
            }
        } catch (err) {
            showError(getFriendlyMalayalamAuthError(err, "verify"));
        } finally {
            verifyCheckBtn.disabled = false;
            verifyCheckBtn.textContent = "ഞാൻ വെരിഫൈ ചെയ്തു";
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

/**
 * Injects universal reader Auth bottom sheet into DOM if not present
 */
export function ensureAuthModalDOM() {
    if (document.getElementById("nuqtha-auth-modal")) return;

    const modalHTML = `
    <div id="nuqtha-auth-modal" class="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/60 backdrop-blur-sm hidden opacity-0 transition-opacity duration-200" aria-modal="true" role="dialog" aria-labelledby="nuqtha-auth-modal-heading">
        <div class="relative w-full sm:max-w-md max-h-[92dvh] overflow-y-auto bg-[#fbf7ee] dark:bg-[#12151f] text-[#1e1b18] dark:text-[#f8fafc] rounded-t-3xl sm:rounded-3xl shadow-2xl border border-[#ebdccb] dark:border-white/10 transform translate-y-4 sm:translate-y-0 sm:scale-95 transition-all duration-200" id="nuqtha-auth-modal-card">
            <div class="w-10 h-1 bg-[#d8c7b6] dark:bg-white/20 rounded-full mx-auto mt-3 sm:hidden" aria-hidden="true"></div>
            <button type="button" id="auth-modal-close-btn" class="absolute top-3 right-3 min-w-[44px] min-h-[44px] rounded-full bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/20 flex items-center justify-center text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white transition cursor-pointer z-10" aria-label="അടയ്ക്കുക">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>
            </button>
            <div class="p-5 sm:p-7 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))]" id="nuqtha-auth-modal-body">
                ${buildReaderAuthMarkup("reader-modal", {
                    heading: "NUQTHA പ്രവേശനം",
                    subheading: "വായന തുടരാൻ ലോഗിൻ ചെയ്യുക അല്ലെങ്കിൽ പുതിയ അക്കൗണ്ട് തുറക്കുക"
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
 * Opens the reader Auth modal/bottom-sheet
 */
export function openAuthModal(defaultTab = "login", options = {}) {
    ensureAuthInitialized().catch(() => {});
    ensureAuthModalDOM();
    const modal = document.getElementById("nuqtha-auth-modal");
    const card = document.getElementById("nuqtha-auth-modal-card");
    if (!modal) return;

    modalAuthSuccessCallback = typeof options?.onSuccess === "function" ? options.onSuccess : null;

    const current = getCachedAuthUser();
    let initialView = defaultTab === "signup" ? "signup" : (defaultTab === "verify" ? "verify" : "login");
    if (current && current.uid && current.emailVerified === false && defaultTab !== "signup") {
        initialView = "verify";
    }

    authModalUiState?.switchView(initialView);

    modal.classList.remove("hidden");
    requestAnimationFrame(() => {
        modal.classList.remove("opacity-0");
        if (card) {
            card.classList.remove("translate-y-4", "sm:scale-95");
            card.classList.add("translate-y-0", "sm:scale-100");
        }
    });
}

/**
 * Closes the reader Auth modal
 */
export function closeAuthModal() {
    const modal = document.getElementById("nuqtha-auth-modal");
    const card = document.getElementById("nuqtha-auth-modal-card");
    if (!modal) return;

    if (card) {
        card.classList.remove("translate-y-0", "sm:scale-100");
        card.classList.add("translate-y-4", "sm:scale-95");
    }
    modal.classList.add("opacity-0");
    setTimeout(() => {
        modal.classList.add("hidden");
        window.dispatchEvent(new CustomEvent("nuqtha:auth-modal-closed"));
        authModalUiState?.clearMessages();
    }, 200);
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
            openAuthModal("login");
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
            if (typeof window.filterBySavedArticles === "function") {
                window.filterBySavedArticles();
            } else {
                window.location.href = "index.html?view=saved";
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

    let savedCount = 0;
    try {
        const saved = JSON.parse(localStorage.getItem("nuqtha_saved_books") || "[]");
        savedCount = Array.isArray(saved) ? saved.length : 0;
    } catch (_) {}
    if (dropSavedCount) dropSavedCount.textContent = savedCount;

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
