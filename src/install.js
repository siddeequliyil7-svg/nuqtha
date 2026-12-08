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

const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;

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

export async function installNow() {
  if (!eligible()) {
    syncInstallItems();
    return false;
  }

  const promptEvent = getPromptEvent();
  if (!promptEvent) {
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
      canNativeInstall: () => Boolean(getPromptEvent()),
      get deferredPrompt() { return getPromptEvent(); }
    };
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

  if (typeof document !== "undefined" && !document.__NUQTHA_INSTALL_CLICK__) {
    document.__NUQTHA_INSTALL_CLICK__ = true;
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
}
