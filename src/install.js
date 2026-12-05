const K = {
  dismissed: "nuqtha:install-dismissed",
  ios: "nuqtha:install-ios-shown",
  active: "nuqtha:active-ms",
  installed: "nuqtha:installed",
};
const ACTIVE_GOAL = 3 * 60 * 1000;
const SNOOZE = 14 * 24 * 3600 * 1000;
const IOS_SNOOZE = 30 * 24 * 3600 * 1000;

let deferred = null;
let shownThisSession = false;
let card = null;
let toastTimer = null;
let toastDismissTimer = null;
let installInitialized = false;
let delegatedClickInitialized = false;
const TOAST_SESSION_KEY = "nuqtha:install-toast-shown";
const APP_INSTALLED_KEY = "nuqtha_app_installed";

if (typeof window !== "undefined") {
  if (window.deferredPrompt && !deferred) {
    deferred = window.deferredPrompt;
  }
  if (!window.__NUQTHA_BEFORE_INSTALL_PROMPT__) {
    window.__NUQTHA_BEFORE_INSTALL_PROMPT__ = (event) => {
      if (typeof event?.preventDefault === "function") {
        event.preventDefault();
      }
      if (!eligible()) {
        syncInstallItems();
        return;
      }
      deferred = event;
      window.deferredPrompt = event;
      syncInstallItems();
    };
    window.addEventListener("beforeinstallprompt", window.__NUQTHA_BEFORE_INSTALL_PROMPT__);
  }
}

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
export const isWebView = () => /; wv\)/.test(navigator.userAgent) || /[?&]app=1/.test(location.search);
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
const eligible = () => {
  let appInstalled = false;
  try { appInstalled = localStorage.getItem(APP_INSTALLED_KEY) === "true"; } catch {}
  return !isStandalone() && !isWebView() && !num(K.installed) && !appInstalled;
};

function close(snoozeKey) {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (toastDismissTimer) {
    clearTimeout(toastDismissTimer);
    toastDismissTimer = null;
  }
  if (card) {
    card.classList.remove("on");
    const currentCard = card;
    setTimeout(() => currentCard.remove(), 300);
    card = null;
  }
  if (snoozeKey) put(snoozeKey, Date.now());
}

function hideInstallPrompt() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  if (toastDismissTimer) {
    clearTimeout(toastDismissTimer);
    toastDismissTimer = null;
  }
  card?.remove();
  card = null;
  document.querySelectorAll(".pwa-card").forEach(element => element.remove());
}

function show({ ios, manual = false, manualText = "", toast = false }) {
  if (!manual && (shownThisSession || card || !eligible())) return;
  if (!manual) shownThisSession = true;
  if (card) close(null);
  card = document.createElement("div");
  card.className = toast ? "pwa-card pwa-toast" : "pwa-card";
  card.setAttribute("role", "region");
  card.setAttribute("aria-label", "Install NUQTHA");

  const brand = document.createElement("div");
  brand.className = "pwa-brand";
  const icon = document.createElement("span");
  icon.className = "pwa-app-icon";
  icon.textContent = "N";
  const title = document.createElement("strong");
  title.textContent = toast ? "Add NUQTHA to your device" : "Install NUQTHA";
  brand.append(icon, title);
  const paragraph = document.createElement("p");
  paragraph.textContent = manual
    ? (ios
      ? "Tap the Share button, then \u201cAdd to Home Screen\u201d."
      : (manualText || "Open your browser menu and choose Install app or Add to Home screen."))
    : (ios
      ? "Tap the Share button, then \u201cAdd to Home Screen\u201d."
      : "Add NUQTHA to your home screen to read faster, even on a weak connection.");
  const row = document.createElement("div");
  row.className = "pwa-row";

  const later = document.createElement("button");
  later.type = "button";
  later.className = "pwa-later";
  later.textContent = ios ? "Got it" : "Not now";
  later.onclick = () => {
    if (toast) {
      try { sessionStorage.setItem(TOAST_SESSION_KEY, "1"); } catch {}
      close(null);
    } else {
      close(ios ? K.ios : K.dismissed);
    }
  };
  row.append(later);

  if (!ios || toast) {
    const go = document.createElement("button");
    go.type = "button";
    go.className = "pwa-go";
    go.textContent = "Install";
    go.onclick = async () => {
      go.disabled = true;
      await installNow();
      if (!toast) go.disabled = false;
    };
    row.append(go);
  }

  card.append(brand, paragraph, row);
  if (toast) {
    const progress = document.createElement("span");
    progress.className = "pwa-toast-progress";
    progress.setAttribute("aria-hidden", "true");
    card.append(progress);
  }
  document.body.append(card);
  requestAnimationFrame(() => card && card.classList.add("on"));

  if (toast) {
    toastDismissTimer = setTimeout(() => {
      try { sessionStorage.setItem(TOAST_SESSION_KEY, "1"); } catch {}
      close(null);
    }, 5500);
  }
}

export function showInstallItem() {
  return eligible();
}

export function syncInstallItems() {
  const visible = showInstallItem();
  document.querySelectorAll("[data-install]").forEach((element) => {
    element.classList.toggle("hidden", !visible);
  });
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

export async function installNow({ silentFallback = false } = {}) {
  if (!showInstallItem()) {
    syncInstallItems();
    return false;
  }

  const promptEvent = deferred || window.deferredPrompt;
  if (promptEvent) {
    let accepted = false;
    try {
      const promptResult = promptEvent.prompt();
      if (promptResult && typeof promptResult.then === "function") {
        await promptResult;
      }
      const { outcome } = await promptEvent.userChoice;
      if (outcome === "accepted") {
        accepted = true;
        put(K.installed, 1);
        try {
          localStorage.setItem(APP_INSTALLED_KEY, "true");
          localStorage.setItem("nuqtha_installed_platform", "pwa");
        } catch {}
      }
    } catch (error) {
      if (error?.name !== "NotAllowedError" && error?.name !== "InvalidStateError") {
        console.warn("[NUQTHA] Native install prompt failed.", error);
      }
    } finally {
      deferred = null;
      window.deferredPrompt = null;
      syncInstallItems();
    }
    if (accepted || num(K.installed) || isStandalone()) {
      hideInstallPrompt();
      return true;
    }
    return false;
  }

  if (silentFallback) {
    return false;
  }

  if (isIOS()) {
    show({ ios: true, manual: true });
    return false;
  }
  show({
    ios: false,
    manual: true,
    manualText: "Open your browser menu (⋮) and choose \u201cInstall app\u201d or \u201cAdd to Home screen\u201d."
  });
  return false;
}

export function offerInstall(reason) {
  if (!eligible() || shownThisSession) return;
  if (Date.now() - num(K.dismissed) < SNOOZE) return;
  if (deferred || window.deferredPrompt) {
    deferred = deferred || window.deferredPrompt;
    show({ ios: false });
    return;
  }
  if (isIOS() && Date.now() - num(K.ios) > IOS_SNOOZE) {
    show({ ios: true });
  }
}

export function initInstall() {
  if (typeof window !== "undefined" && window.deferredPrompt && !deferred) {
    deferred = window.deferredPrompt;
  }
  registerServiceWorker();
  syncInstallItems();

  if (typeof window !== "undefined") {
    window.NUQTHA_INSTALL = {
      installNow,
      showInstallItem,
      syncInstallItems,
      isStandalone,
      isIOS,
      canNativeInstall: () => Boolean(deferred || window.deferredPrompt),
      get deferredPrompt() { return deferred || window.deferredPrompt || null; }
    };
  }
  if (isStandalone() || isWebView() || !eligible()) {
    hideInstallPrompt();
    return;
  }
  if (installInitialized) return;
  installInitialized = true;


  try {
    if (!isStandalone() && !isWebView() && !sessionStorage.getItem(TOAST_SESSION_KEY)) {
      const scheduleToast = () => {
        if (toastTimer || !eligible() || card) return;
        toastTimer = setTimeout(() => {
          toastTimer = null;
          if (!eligible() || card) return;
          try { sessionStorage.setItem(TOAST_SESSION_KEY, "1"); } catch {}
          show({ ios: isIOS(), toast: true });
        }, 5000);
      };
      if (typeof document !== "undefined" && document.readyState === "complete") {
        scheduleToast();
      } else {
        window.addEventListener("load", scheduleToast, { once: true });
      }
    }
  } catch {}

  window.addEventListener("pageshow", () => {
    syncInstallItems();
  });
  const standaloneQuery = window.matchMedia?.("(display-mode: standalone)");
  standaloneQuery?.addEventListener?.("change", syncInstallItems);
  if (!standaloneQuery?.addEventListener) standaloneQuery?.addListener?.(syncInstallItems);

  if (!delegatedClickInitialized) {
    delegatedClickInitialized = true;
    document.addEventListener("click", async (event) => {
      const element = event.target.closest("[data-install]");
      if (!element) return;
      event.preventDefault();
      if (element.closest("#sidebar-drawer")) {
        document.getElementById("sidebar-close-btn")?.click();
      }
      await installNow();
    });
  }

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

  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    const total = num(K.active) + 5000;
    put(K.active, total);
    if (total >= ACTIVE_GOAL) offerInstall("time");
  }, 5000);

  if (/[?&]installdemo=1/.test(location.search)) {
    localStorage.removeItem(K.dismissed);
    put(K.active, ACTIVE_GOAL);
    offerInstall("time");
  }
}
