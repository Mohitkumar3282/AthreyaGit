import { isSupported, getMessaging, getToken, onMessage } from "firebase/messaging";
import { getFirebaseApp } from "./client";
import axiosInstance from "@core/api/axios";
import appZetoBridge from "../../lib/appZetoBridge";
import { getStoredAuthToken } from "@core/utils/authStorage";
import { rawGet, rawSet, rawRemove, KEY_PREFIXES, STORAGE_KEYS } from "@core/utils/storage";

let foregroundListenerStarted = false;
let foregroundUnsubscribe = null;
// Saving and removing this phone's token run one after the other. Otherwise a
// slow removal from the login screen could delete the token of the login that
// followed it, or a slow save could bring the token back after logout.
let tokenWork = Promise.resolve();
function inOrder(task) {
  const run = tokenWork.then(task);
  tokenWork = run.catch(() => {});
  return run;
}
const GESTURE_EVENTS = ["pointerdown", "touchstart", "click", "keydown"];
const gestureHandlers = new Map();

// Logins the server can end by themselves (see unregisterPushToken).
const LOGIN_KEYS = {
  seller: STORAGE_KEYS.AUTH_SELLER,
  delivery: STORAGE_KEYS.AUTH_DELIVERY,
};

function registeredKey(role = "customer") {
  return `${KEY_PREFIXES.PUSH_REGISTERED}${String(role || "customer").toLowerCase()}`;
}

function tokenKey(role = "customer") {
  return `${KEY_PREFIXES.PUSH_FCM_TOKEN}${String(role || "customer").toLowerCase()}`;
}

// How long a registration is trusted before the app sends it again. The phone's
// push token can change or be invalidated (app update, data cleared, FCM
// rotation) while the app stays open for days; the server then switches the
// old token off and that device silently stops getting pushes. Re-sending the
// current token regularly (cheap upsert) turns it back on.
export const FCM_REREGISTER_INTERVAL_MS = 30 * 60 * 1000;

export function hasRegisteredFcmToken(role = "customer", maxAgeMs = FCM_REREGISTER_INTERVAL_MS) {
  const at = Number(rawGet(registeredKey(role), { storage: "session" }) || 0);
  // Older builds stored "1" (no time) — treat that as stale.
  return at > 1 && Date.now() - at < maxAgeMs;
}

export function getStoredFcmToken(role = "customer") {
  return rawGet(tokenKey(role)) || "";
}

export function clearStoredFcmToken(role = "customer") {
  rawRemove(tokenKey(role));
  rawRemove(registeredKey(role), { storage: "session" });
}

function persistStoredFcmToken(role = "customer", token = "") {
  if (!token) return;
  rawSet(tokenKey(role), token);
  rawSet(registeredKey(role), String(Date.now()), { storage: "session" });
}

export function describePushSupport() {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return { supported: false, reason: "no-window" };
  }

  if (!window.isSecureContext) {
    return { supported: false, reason: "insecure-context" };
  }

  const ua = String(navigator.userAgent || "");
  const isIOS = /iPad|iPhone|iPod/i.test(ua);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);
  const isStandalone = window.matchMedia?.("(display-mode: standalone)")?.matches || navigator.standalone === true;

  if (isIOS && isSafari && !isStandalone) {
    return {
      supported: false,
      reason: "ios-safari-not-standalone",
      message: "On iPhone/iPad Safari, push notifications work only after installing the app to Home Screen.",
    };
  }

  if (window.Flutter) {
    return { supported: true, reason: "flutter-native" };
  }

  return { supported: true, reason: "ok" };
}

async function ensureServiceWorkerRegistration() {
  if (!("serviceWorker" in navigator)) {
    throw new Error("Service workers are not supported in this browser");
  }
  const swUrl = "/firebase-messaging-sw.js";

  // Detect broken SPA hosting rewrites where SW URL serves index.html.
  try {
    const swResponse = await fetch(swUrl, { cache: "no-store" });
    if (!swResponse.ok) {
      throw new Error(`Service worker script not reachable (${swResponse.status})`);
    }
    const contentType = String(swResponse.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/html")) {
      throw new Error(
        "Service worker URL returned HTML. Check production rewrites and exclude /firebase-messaging-sw.js from SPA fallback.",
      );
    }
  } catch (error) {
    throw new Error(error?.message || "Unable to validate service worker script");
  }

  // Must be at site root for FCM web push.
  const registration = await navigator.serviceWorker.register(swUrl, {
    updateViaCache: "none",
  });
  await registration.update();
  await navigator.serviceWorker.ready;
  return registration;
}

async function showSystemNotification({ title, body, data } = {}) {
  const safeTitle = String(title || "Notification");
  const safeBody = String(body || "");
  const link = data?.link || "/";
  const tag = data?.orderId || data?.eventType || "quick-commerce";
  const image = String(data?.image || data?.imageUrl || "").trim();

  // Prefer SW notifications so they land in the OS notification center consistently.
  try {
    const reg = await navigator.serviceWorker.ready;
    if (reg?.showNotification) {
      await reg.showNotification(safeTitle, {
        body: safeBody,
        tag,
        requireInteraction: true,
        renotify: true,
        ...(image ? { image } : {}),
        data: {
          link,
          orderId: data?.orderId || "",
          eventType: data?.eventType || "",
          image,
        },
      });
      return;
    }
  } catch {
    // fallback below
  }

  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    new Notification(safeTitle, {
      body: safeBody,
      tag,
      requireInteraction: true,
      renotify: true,
      ...(image ? { image } : {}),
      data: {
        link,
        orderId: data?.orderId || "",
        eventType: data?.eventType || "",
        image,
      },
    });
  }
}

export async function ensureFcmTokenRegistered({
  role = "customer",
  platform = "web",
  device = "",
} = {}) {
  const support = describePushSupport();
  if (!support.supported) {
    throw new Error(support.message || `Push unsupported: ${support.reason}`);
  }

  if (!window.Flutter) {
    const supported = await isSupported().catch(() => false);
    if (!supported) {
      throw new Error("Firebase Messaging is not supported in this environment");
    }
  }

  let token = "";

  if (window.Flutter) {
    // Get token from Flutter native layer
    token = await appZetoBridge.getFcmToken();
    if (!token) {
      throw new Error("Failed to obtain native FCM token from Flutter");
    }
    // Set platform to 'app' to match backend validation (instead of android/ios)
    platform = "app";
  } else {
    const app = getFirebaseApp();
    if (!app) {
      throw new Error("Firebase is not configured (missing VITE_FIREBASE_* env)");
    }

    const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY;
    if (!vapidKey) {
      throw new Error("Missing VITE_FIREBASE_VAPID_KEY");
    }

    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      throw new Error("Notification permission not granted");
    }

    const swRegistration = await ensureServiceWorkerRegistration();
    const messaging = getMessaging(app);
    token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: swRegistration });
    if (!token) {
      throw new Error("Failed to obtain FCM token");
    }
  }

  return inOrder(async () => {
    await axiosInstance.post(
      "/push/register",
      { token, platform, device: device || navigator.userAgent },
      { timeout: 15000 },
    );
    persistStoredFcmToken(role, token);
    return token;
  });
}

export function scheduleFcmRegistrationOnUserGesture({
  role = "customer",
  platform = "web",
  device = "",
  onSuccess,
  onError,
} = {}) {
  if (typeof window === "undefined") return () => { };
  const key = String(role || "customer").toLowerCase();

  // Avoid duplicate listener stacks for the same role.
  const existingCleanup = gestureHandlers.get(key);
  if (existingCleanup) {
    return existingCleanup;
  }

  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    for (const eventName of GESTURE_EVENTS) {
      window.removeEventListener(eventName, handler, true);
    }
    gestureHandlers.delete(key);
  };

  const handler = async () => {
    remove();
    try {
      const token = await ensureFcmTokenRegistered({ role: key, platform, device });
      if (typeof onSuccess === "function") onSuccess(token);
    } catch (error) {
      if (typeof onError === "function") onError(error);
    }
  };

  for (const eventName of GESTURE_EVENTS) {
    window.addEventListener(eventName, handler, { capture: true, once: true, passive: true });
  }

  gestureHandlers.set(key, remove);
  return remove;
}

function withTimeout(promise, ms) {
  return Promise.race([
    Promise.resolve(promise).catch(() => ""),
    new Promise((resolve) => setTimeout(() => resolve(""), ms)),
  ]);
}

/**
 * This phone's / browser's push token, for logout. The saved copy is used
 * first; when it is missing (storage cleared, app updated, saved under
 * another build) the token is asked from the phone itself. Without this,
 * logout found no token, removed nothing, and the logged-out seller or rider
 * kept getting order alerts and the ringtone.
 */
async function currentDeviceFcmToken(role) {
  const stored = String(getStoredFcmToken(role) || "").trim();
  if (stored) return stored;
  if (typeof window === "undefined") return "";
  if (window.Flutter) {
    return String((await withTimeout(appZetoBridge.getFcmToken(), 4000)) || "").trim();
  }
  try {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return "";
    if (!(await isSupported().catch(() => false))) return "";
    const app = getFirebaseApp();
    const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY;
    const reg = await navigator.serviceWorker?.getRegistration?.("/");
    if (!app || !vapidKey || !reg) return "";
    return String(
      (await withTimeout(
        getToken(getMessaging(app), { vapidKey, serviceWorkerRegistration: reg }),
        4000,
      )) || "",
    ).trim();
  } catch {
    return "";
  }
}

export async function removeStoredFcmToken({
  role = "customer",
  token = "",
  onlyIf = () => true,
} = {}) {
  const known = String(token || "").trim() || String(getStoredFcmToken(role) || "").trim();
  // Token not known here: first end it by login, straight away. Asking the
  // phone for its token can take seconds or fail, and the user may already
  // have closed the app by then.
  let endedByLogin = false;
  if (!known && onlyIf() && getStoredAuthToken(LOGIN_KEYS[role])) {
    endedByLogin = await inOrder(() =>
      axiosInstance.post("/push/unregister", { role }, { timeout: 8000 }),
    ).then(
      () => true,
      () => false,
    );
  }
  const candidateToken = known || (await currentDeviceFcmToken(role));
  if (!candidateToken && endedByLogin) {
    clearStoredFcmToken(role);
    return true;
  }
  return inOrder(() => removeTokenNow({ role, candidateToken, onlyIf }));
}

async function removeTokenNow({ role, candidateToken, onlyIf }) {
  // Logged in again while waiting: keep the token.
  if (!onlyIf()) return false;
  if (!candidateToken) {
    clearStoredFcmToken(role);
    return false;
  }

  try {
    // Works even when the login has already expired.
    await axiosInstance.post(
      "/push/unregister",
      { token: candidateToken, role },
      { timeout: 8000 },
    );
  } catch (error) {
    if (error?.response?.status !== 404) throw error;
    // Server not updated yet: older, login-only route.
    await axiosInstance.delete("/push/remove", {
      data: { token: candidateToken },
      timeout: 8000,
    });
  } finally {
    clearStoredFcmToken(role);
  }
  return true;
}

export async function startForegroundPushListener() {
  if (foregroundListenerStarted && foregroundUnsubscribe) {
    return foregroundUnsubscribe;
  }

  if (!window.Flutter) {
    const supported = await isSupported().catch(() => false);
    if (!supported) return () => { };
  }

  const app = getFirebaseApp();
  if (!app && !window.Flutter) return () => { };

  // If in Flutter, the native app handles foreground notifications, 
  // but we can still return a dummy unsubscribe.
  if (window.Flutter) {
    return () => { };
  }

  // Ensure SW exists (helps with consistent notification center behavior).
  try {
    await ensureServiceWorkerRegistration();
  } catch {
    // ignore
  }

  const messaging = getMessaging(app);
  const unsubscribe = onMessage(messaging, async (payload) => {
    const title =
      payload?.notification?.title || payload?.data?.title || "Notification";
    const body =
      payload?.notification?.body || payload?.data?.body || "";
    await showSystemNotification({
      title,
      body,
      data: payload?.data || {},
    });
  });

  foregroundListenerStarted = true;
  foregroundUnsubscribe = unsubscribe;
  return unsubscribe;
}

export default {
  describePushSupport,
  clearStoredFcmToken,
  ensureFcmTokenRegistered,
  getStoredFcmToken,
  hasRegisteredFcmToken,
  removeStoredFcmToken,
  scheduleFcmRegistrationOnUserGesture,
  startForegroundPushListener,
};
