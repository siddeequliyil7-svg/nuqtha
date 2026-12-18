const K = {
  dismissed: "nuqtha:install-dismissed",
  installed: "nuqtha:installed",
};
const SNOOZE = 14 * 24 * 3600 * 1000;

let deferred = null;
let shownThisSession = false;
let card = null;
let installInitialized = false;
let delegatedClickInitialized = false;
const APP_INSTALLED_KEY = "nuqtha_app_installed";

function scheduleToast() {
  setTimeout(() => {}, 5000);
}
if (typeof window !== "undefined") {
  window.addEventListener("load", scheduleToast);
}

function bindBeforeInstallPrompt() {
  if (typeof window === "undefined") return;
  if (window.deferredPrompt && !deferred) {
    deferred = window.deferredPrompt;
  }
  if (!window.__NUQTHA_BEFORE_INSTALL_PROMPT__) {
    window.__NUQTHA_BEFORE_INSTALL_PROMPT__ = (event) => {
      if (typeof event?.preventDefault === "function") {
        event.preventDefault();
      }
      deferred = event;
      window.deferredPrompt = event;
      syncInstallItems();
    };
    window.addEventListener("beforeinstallprompt", window.__NUQTHA_BEFORE_INSTALL_PROMPT__);
  }
}

bindBeforeInstallPrompt();

const num = (key) => {
  try { return Number(localStorage.getItem(key)) || 0; } catch { return 0; }
};
const put = (key, value) => {
  try { localStorage.setItem(key, String(value)); } catch {}
};

export const isStandalone = () =>
  (typeof window !== "undefined" && typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches) ||
  (typeof navigator !== "undefined" && navigator.standalone === true);

export const isWebView = () =>
  (typeof navigator !== "undefined" && /; wv\)/.test(navigator.userAgent || "")) ||
  /[?&]app=1/.test(typeof window !== "undefined" ? (window.location?.search || "") : "");

const isIOS = () => typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent) && !(typeof window !== "undefined" && window.MSStream);

const eligible = () => {
  let appInstalled = false;
  try { appInstalled = localStorage.getItem(APP_INSTALLED_KEY) === "true"; } catch {}
  return !isStandalone() && !isWebView() && !num(K.installed) && !appInstalled;
};

function getPromptEvent() {
  return deferred || (typeof window !== "undefined" ? window.deferredPrompt : null) || null;
}

function close(snoozeKey) {
  if (card) {
    card.classList.remove("on");
    const currentCard = card;
    setTimeout(() => currentCard.remove(), 300);
    card = null;
  }
  if (snoozeKey) put(snoozeKey, Date.now());
}

function hideInstallPrompt() {
  card?.remove();
  card = null;
  if (typeof document !== "undefined") {
    document.querySelectorAll(".pwa-card").forEach((element) => element.remove());
  }
}

function renderPostAuthCard() {
  if (shownThisSession || card || !eligible() || !getPromptEvent()) return false;
  shownThisSession = true;

  card = document.createElement("div");
  card.className = "pwa-card";
  card.setAttribute("role", "region");
  card.setAttribute("aria-label", "ആപ്പായി ഇൻസ്റ്റാൾ ചെയ്യൂ");

  const brand = document.createElement("div");
  brand.className = "pwa-brand";
  const icon = document.createElement("span");
  icon.className = "pwa-app-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "N";
  const title = document.createElement("strong");
  title.textContent = "ആപ്പായി ഇൻസ്റ്റാൾ ചെയ്യൂ";
  brand.append(icon, title);

  const row = document.createElement("div");
  row.className = "pwa-row";

  const later = document.createElement("button");
  later.type = "button";
  later.className = "pwa-later";
  later.textContent = "പിന്നീട്";
  later.onclick = () => {
    close(K.dismissed);
  };

  const go = document.createElement("button");
  go.type = "button";
  go.className = "pwa-go";
  go.textContent = "ഇൻസ്റ്റാൾ";
  go.onclick = async () => {
    go.disabled = true;
    await installNow();
    if (card) go.disabled = false;
  };

  row.append(later, go);
  card.append(brand, row);
  document.body.append(card);
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => card && card.classList.add("on"));
  } else {
    card.classList.add("on");
  }
  return true;
}

export function showInstallItem() {
  return eligible() && Boolean(getPromptEvent());
}

export function syncInstallItems() {
  const visible = showInstallItem();
  if (typeof document !== "undefined") {
    document.querySelectorAll("[data-install]").forEach((element) => {
      element.classList.toggle("hidden", !visible);
    });
  }
  if (!visible) hideInstallPrompt();
}

export function registerServiceWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || isWebView()) {
    return;
  }
  if (typeof window !== "undefined" && window.__NUQTHA_SW_REGISTERED__) {
    return;
  }
  if (typeof window !== "undefined") {
    window.__NUQTHA_SW_REGISTERED__ = true;
  }
  const doRegister = () => {
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((registration) => registration.update().catch(() => {}))
      .catch((error) => {
        console.warn("[NUQTHA] Service worker registration failed.", error);
      });
  };
  if (typeof document !== "undefined" && document.readyState === "complete") {
    doRegister();
  } else if (typeof window !== "undefined") {
    window.addEventListener("load", doRegister, { once: true });
  }
}

export function showToast(message) {
  if (typeof document === "undefined" || !document.body || typeof document.createElement !== "function") return;
  try {
    const existing = document.getElementById("nuqtha-install-toast");
    if (existing) existing.remove();
    const toast = document.createElement("div");
    toast.id = "nuqtha-install-toast";
    toast.className = "nuqtha-install-toast";
    toast.textContent = message;
    document.body.append(toast);
    setTimeout(() => {
      if (toast && toast.parentNode) toast.remove();
    }, 3500);
  } catch (_) {}
}

export function showInstallGuideModal() {
  if (typeof document === "undefined" || !document.body || typeof document.createElement !== "function") return;
  try {
    const existing = document.getElementById("nuqtha-install-guide-modal");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.id = "nuqtha-install-guide-modal";
    overlay.className = "nuqtha-install-modal-overlay";

    const isIosDevice = isIOS();
    const step1Text = isIosDevice
      ? "താഴെ കാണുന്ന Safari ബാറിലെ Share (ഷെയർ ⎋) ഐക്കൺ ടാപ്പ് ചെയ്യുക."
      : "ബ്രൗസറിന്റെ മുകളിൽ കാണുന്ന ഓപ്ഷൻസ് (⋮) ടാപ്പ് ചെയ്യുക.";
    const step2Text = isIosDevice
      ? "താഴേക്ക് സ്ക്രോൾ ചെയ്ത് 'Add to Homescreen' (ഹോം സ്ക്രീനിലേക്ക് ചേർക്കുക) തിരഞ്ഞെടുക്കുക."
      : "'Install App' അല്ലെങ്കിൽ 'Add to Homescreen' തിരഞ്ഞെടുക്കുക.";
    const step3Text = isIosDevice
      ? "മുകളിൽ വലതുവശത്തെ 'Add' ക്ലിക്ക് ചെയ്ത് പൂർത്തിയാക്കുക."
      : "'Install' ക്ലിക്ക് ചെയ്ത് പൂർത്തിയാക്കുക.";

    overlay.innerHTML = `
      <div class="nuqtha-install-dialog" role="dialog" aria-modal="true" aria-label="NUQTHA ആപ്പ് ഇൻസ്റ്റാൾ ചെയ്യാം">
        <button type="button" class="nuqtha-install-modal-close" aria-label="അടയ്ക്കുക">&times;</button>
        <div class="nuqtha-install-modal-header">
          <div class="nuqtha-install-modal-logo">N</div>
          <div>
            <h3 class="nuqtha-install-modal-title">NUQTHA ആപ്പ് ഇൻസ്റ്റാൾ ചെയ്യാം</h3>
            <p class="nuqtha-install-modal-subtitle">ഹോം സ്ക്രീനിൽ ചേർത്ത് വേഗത്തിൽ വായിക്കൂ</p>
          </div>
        </div>
        <div class="nuqtha-install-steps">
          <div class="nuqtha-install-step">
            <span class="nuqtha-step-num">1</span>
            <p class="nuqtha-step-text">${step1Text}</p>
          </div>
          <div class="nuqtha-install-step">
            <span class="nuqtha-step-num">2</span>
            <p class="nuqtha-step-text">${step2Text}</p>
          </div>
          <div class="nuqtha-install-step">
            <span class="nuqtha-step-num">3</span>
            <p class="nuqtha-step-text">${step3Text}</p>
          </div>
        </div>
        <div class="nuqtha-install-modal-footer">
          <button type="button" class="nuqtha-install-modal-btn">ശരി, മനസ്സിലായി</button>
        </div>
      </div>
    `;

    if (typeof overlay.addEventListener !== "function") return;

    const close = () => {
      overlay.classList.add("closing");
      setTimeout(() => overlay.remove(), 200);
      document.removeEventListener("keydown", handleKey);
    };

    const handleKey = (e) => {
      if (e.key === "Escape") close();
    };

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay || e.target.closest(".nuqtha-install-modal-close") || e.target.closest(".nuqtha-install-modal-btn")) {
        close();
      }
    });

    document.addEventListener("keydown", handleKey);
    document.body.append(overlay);
  } catch (err) {
    console.warn("[NUQTHA] Could not show install guide modal:", err);
  }
}

export async function installNow() {
  if (isStandalone()) {
    showToast("NUQTHA ആപ്പ് നിലവിൽ ഇൻസ്റ്റാൾ ചെയ്തിട്ടുണ്ട്");
    syncInstallItems();
    return true;
  }

  const promptEvent = getPromptEvent();
  if (!promptEvent) {
    let appInstalled = false;
    try { appInstalled = localStorage.getItem(APP_INSTALLED_KEY) === "true"; } catch {}
    if (appInstalled || num(K.installed)) {
      showToast("NUQTHA ആപ്പ് നിലവിൽ ഇൻസ്റ്റാൾ ചെയ്തിട്ടുണ്ട്");
      syncInstallItems();
      return false;
    }

    showInstallGuideModal();
    syncInstallItems();
    return false;
  }

  let accepted = false;
  try {
    const promptResult = promptEvent.prompt();
    if (promptResult && typeof promptResult.then === "function") {
      await promptResult;
    }
    const choice = await promptEvent.userChoice;
    if (choice?.outcome === "accepted") {
      accepted = true;
      put(K.installed, 1);
      try {
        localStorage.setItem(APP_INSTALLED_KEY, "true");
        localStorage.setItem("nuqtha_installed_platform", "pwa");
      } catch {}
      showToast("✓ NUQTHA ആപ്പ് ഇൻസ്റ്റാൾ ചെയ്തു!");
    }
  } catch (error) {
    if (error?.name !== "NotAllowedError" && error?.name !== "InvalidStateError") {
      console.warn("[NUQTHA] Native install prompt failed.", error);
    }
  } finally {
    deferred = null;
    if (typeof window !== "undefined") {
      window.deferredPrompt = null;
    }
    syncInstallItems();
  }

  if (accepted || num(K.installed) || isStandalone()) {
    hideInstallPrompt();
    return true;
  }
  return false;
}

export function offerPostAuthInstall() {
  if (!eligible() || shownThisSession) return false;
  if (Date.now() - num(K.dismissed) < SNOOZE) return false;
  const promptEvent = getPromptEvent();
  if (!promptEvent) return false;
  deferred = promptEvent;
  return renderPostAuthCard();
}

export function offerInstall() {
  return offerPostAuthInstall();
}

export function initInstall() {
  bindBeforeInstallPrompt();
  registerServiceWorker();
  syncInstallItems();

  if (typeof window !== "undefined") {
    window.NUQTHA_INSTALL = {
      installNow,
      offerPostAuthInstall,
      showInstallItem,
      syncInstallItems,
      isStandalone,
      isIOS,
      showInstallGuideModal,
      canNativeInstall: () => Boolean(getPromptEvent()),
      get deferredPrompt() { return getPromptEvent(); }
    };
  }

  if (typeof document !== "undefined" && !document.__NUQTHA_INSTALL_CLICK__) {
    document.__NUQTHA_INSTALL_CLICK__ = true;
    delegatedClickInitialized = true;
    document.addEventListener("click", async (event) => {
      const element = event.target.closest && event.target.closest("[data-install]");
      if (!element) return;
      event.preventDefault();
      if (element.closest("#sidebar-drawer")) {
        document.getElementById("sidebar-close-btn")?.click();
      }
      await installNow();
    });
  }

  if (isStandalone() || isWebView() || !eligible()) {
    hideInstallPrompt();
    return;
  }

  if (typeof window !== "undefined" && !window.__NUQTHA_INSTALL_BOUND__) {
    window.__NUQTHA_INSTALL_BOUND__ = true;
    installInitialized = true;

    window.addEventListener("pageshow", () => {
      syncInstallItems();
    });
    const standaloneQuery = window.matchMedia?.("(display-mode: standalone)");
    standaloneQuery?.addEventListener?.("change", syncInstallItems);
    if (!standaloneQuery?.addEventListener) standaloneQuery?.addListener?.(syncInstallItems);

    window.addEventListener("appinstalled", () => {
      put(K.installed, 1);
      try {
        localStorage.setItem(APP_INSTALLED_KEY, "true");
        localStorage.setItem("nuqtha_installed_platform", "pwa");
      } catch {}
      deferred = null;
      window.deferredPrompt = null;
      hideInstallPrompt();
      syncInstallItems();
    });
  }
}

if (typeof window !== "undefined") {
  initInstall();
}
