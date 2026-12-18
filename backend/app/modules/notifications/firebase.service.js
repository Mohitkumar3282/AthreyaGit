import admin from "firebase-admin";
import { getFirebaseAdminApp } from "../../config/firebaseAdmin.js";

const MAX_FCM_MULTICAST_TOKENS = 500;

function toStringMap(data = {}) {
  const out = {};
  for (const [key, value] of Object.entries(data || {})) {
    if (value == null) continue;
    if (typeof value === "string") {
      out[key] = value;
      continue;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      out[key] = String(value);
      continue;
    }
    out[key] = JSON.stringify(value);
  }
  return out;
}

function chunkArray(input = [], size = MAX_FCM_MULTICAST_TOKENS) {
  const chunks = [];
  for (let i = 0; i < input.length; i += size) {
    chunks.push(input.slice(i, i + size));
  }
  return chunks;
}

function getMessagingClient() {
  const app = getFirebaseAdminApp();
  if (!app) {
    const err = new Error("Firebase Admin is not configured for push notifications");
    err.code = "fcm/not-configured";
    throw err;
  }
  return admin.messaging(app);
}

function isWebLink(value = "") {
  const link = String(value || "").trim();
  return /^https?:\/\//i.test(link);
}

function resolveImageUrl(payload = {}, data = {}) {
  const fromData = String(
    data.imageUrl ||
      data.image ||
      payload?.imageUrl ||
      payload?.image ||
      "",
  ).trim();
  return isWebLink(fromData) ? fromData : "";
}

/**
 * Pushes that must make the phone ring: a new order for the shop, a new
 * delivery request for riders. They go out at the highest priority and, if
 * the app defines a dedicated loud channel, on that channel.
 */
const ORDER_ALERT_TTL_SECONDS = 10 * 60;

const ORDER_ALERT_EVENTS = new Set([
  "NEW_ORDER",
  "NEW_DELIVERY_BROADCAST",
  // Return / cancelled-order pickups also wait for the rider to accept.
  "NEW_RETURN_BROADCAST",
  "RETURN_PICKUP_ASSIGNED",
  "CANCELLATION_PICKUP_ASSIGNED",
  "SELLER_ACCEPTANCE_REQUIRED",
  // "Test Notification" button: must behave exactly like a real order alert.
  "TEST_PUSH",
]);

/**
 * Rider app 1.0.3 starts its own ringtone service when a push carries one of
 * these eventTypes, but the app does not declare the Android permission
 * FOREGROUND_SERVICE_MEDIA_PLAYBACK, so Android kills it before the alert is
 * shown. Under another name the app leaves the push alone and Android shows it
 * on the app's own ringtone channel. Both events only ever go to riders.
 * Once a fixed rider app is released, set RIDER_APP_RINGTONE_FIXED=true.
 */
const RIDER_SAFE_EVENT_NAMES = {
  NEW_DELIVERY_BROADCAST: "DELIVERY_REQUEST",
  DELIVERY_ASSIGNED: "DELIVERY_ASSIGNMENT",
};

function eventNameForApp(eventType) {
  if (String(process.env.RIDER_APP_RINGTONE_FIXED || "").toLowerCase() === "true") {
    return eventType;
  }
  return RIDER_SAFE_EVENT_NAMES[eventType] || eventType;
}

/**
 * Native-app (Android / iOS) delivery options. Before this the push carried
 * no sound or priority, so the Flutter app showed it silently — riders and
 * shops did not notice new orders.
 * FCM_ANDROID_CHANNEL_ID / FCM_ORDER_ALERT_CHANNEL_ID: optional channel ids
 * created by the app (e.g. one with a ringtone). If unset or unknown to the
 * app, Android uses the app's default channel — still with sound.
 */
function nativeDeliveryOptions({ title, body, tag, image, eventType }) {
  const isOrderAlert = ORDER_ALERT_EVENTS.has(String(eventType || ""));
  const channelId =
    (isOrderAlert && process.env.FCM_ORDER_ALERT_CHANNEL_ID) ||
    process.env.FCM_ANDROID_CHANNEL_ID ||
    undefined;
  return {
    android: {
      priority: "high",
      // A new-order alert is useless once the accept window has passed;
      // don't let a phone that was offline ring for it much later.
      ttl: isOrderAlert ? ORDER_ALERT_TTL_SECONDS * 1000 : 60 * 60 * 1000,
      notification: {
        title,
        body,
        tag,
        sound: "default",
        defaultSound: true,
        defaultVibrateTimings: true,
        notificationPriority: isOrderAlert ? "PRIORITY_MAX" : "PRIORITY_HIGH",
        visibility: "PUBLIC",
        ...(channelId ? { channelId } : {}),
        ...(image ? { imageUrl: image } : {}),
      },
    },
    apns: {
      headers: {
        "apns-priority": "10",
        ...(isOrderAlert
          ? {
              "apns-expiration": String(
                Math.floor(Date.now() / 1000) + ORDER_ALERT_TTL_SECONDS,
              ),
            }
          : {}),
      },
      payload: {
        aps: {
          sound: "default",
          ...(isOrderAlert ? { "interruption-level": "time-sensitive" } : {}),
        },
      },
    },
  };
}

export async function sendFCM(tokens = [], payload = {}) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return {
      successCount: 0,
      failureCount: 0,
      responses: [],
    };
  }

  const messaging = getMessagingClient();
  const data = toStringMap(payload.data || {});
  const eventType = data.eventType || data.type || payload.type;
  const link = data.link || payload?.data?.link || "";
  const resolvedLink = isWebLink(link) ? link : "";
  const title = payload.title || "";
  const body = payload.body || payload.message || "";
  const tag = data.orderId || data.eventType || "quick-commerce";
  const image = resolveImageUrl(payload, data);
  if (data.eventType) data.eventType = eventNameForApp(data.eventType);
  const chunks = chunkArray(tokens, MAX_FCM_MULTICAST_TOKENS);

  const merged = {
    successCount: 0,
    failureCount: 0,
    responses: [],
  };

  for (const chunk of chunks) {
    const result = await messaging.sendEachForMulticast({
      tokens: chunk,
      notification: {
        title,
        body,
        ...(image ? { image } : {}),
      },
      data,
      ...nativeDeliveryOptions({
        title,
        body,
        tag,
        image,
        eventType,
      }),
      webpush: {
        headers: {
          Urgency: "high",
          TTL: String(60 * 60),
        },
        notification: {
          title,
          body,
          tag,
          requireInteraction: true,
          ...(image ? { image } : {}),
          data: { link: resolvedLink || link },
        },
        fcmOptions: resolvedLink ? { link: resolvedLink } : undefined,
      },
    });

    merged.successCount += Number(result.successCount || 0);
    merged.failureCount += Number(result.failureCount || 0);
    merged.responses.push(...(result.responses || []));
  }

  return merged;
}

export default {
  sendFCM,
};
