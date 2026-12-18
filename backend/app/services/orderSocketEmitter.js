/**
 * Emits Socket.IO events for order workflow. Safe if socket not initialized.
 */

import mongoose from "mongoose";
import Notification from "../models/notification.js";
import { 
  getDeliveryPartnerIdsWithinSellerRadius,
  getDeliveryPartnerIdsWithinCustomerRadius,
  getDeliveryPartnerIdsWithinRadius,
  riderSearchRadiusKm,
} from "./deliveryNearbyService.js";
import { emitNotificationEvent } from "../modules/notifications/notification.emitter.js";
import { NOTIFICATION_EVENTS } from "../modules/notifications/notification.constants.js";

let _getIo = null;

export function registerOrderSocketGetter(fn) {
  _getIo = fn;
}

function getIo() {
  try {
    return _getIo ? _getIo() : null;
  } catch {
    return null;
  }
}

function normalizeSellerId(sellerId) {
  if (sellerId == null) return null;
  if (typeof sellerId === "object" && sellerId._id) {
    return sellerId._id.toString();
  }
  return String(sellerId);
}

function normalizeDeliveryId(deliveryId) {
  if (deliveryId == null) return null;
  if (typeof deliveryId === "object" && deliveryId._id) {
    return deliveryId._id.toString();
  }
  return String(deliveryId);
}

/**
 * Emit workflow status to the order room (clients that joined `join_order`)
 * and optionally to the customer’s personal room so the app updates even before
 * opening order details (e.g. checkout success overlay).
 */
export function emitOrderStatusUpdate(orderId, payload, customerId) {
  const s = getIo();
  if (!s) return;
  const body = {
    orderId,
    ...payload,
    at: new Date().toISOString(),
  };
  s.to(`order:${orderId}`).emit("order:status:update", body);
  const cid =
    customerId != null &&
    typeof customerId === "object" &&
    typeof customerId.toString === "function"
      ? customerId.toString()
      : customerId;
  if (cid) {
    s.to(`customer:${cid}`).emit("order:status:update", body);
  }
  // Also tell every device the shop is logged in on. Without this, when the
  // seller accepted on one phone the other phones kept ringing / showing the
  // order as new (they only learned of it on their next 15 s poll, or never
  // if the order was handled by a device that was not polling).
  emitStatusToSellerRoom(orderId, body);

  // A cancelled order must disappear from every rider's screen at once —
  // close open request pop-ups and clear the stored request notifications,
  // whichever path cancelled it (customer, seller, admin, timeout).
  if (String(payload?.workflowStatus || "").toUpperCase() === "CANCELLED") {
    retractDeliveryBroadcastForOrder(orderId, null, {
      reason: "cancelled",
      broadcastIfNoRecipients: false,
    }).catch(
      () => {},
    );
  }
}

// orderId -> sellerId, so a status burst for one order costs one lookup.
const sellerIdByOrderId = new Map();
const SELLER_ID_CACHE_MAX = 2000;

async function lookupSellerIdForOrder(orderId) {
  const key = String(orderId);
  if (sellerIdByOrderId.has(key)) return sellerIdByOrderId.get(key);
  let sellerId = null;
  try {
    const Order = mongoose.models.Order;
    if (!Order) return null;
    const doc = await Order.findOne({ orderId: key }).select("seller").lean();
    sellerId = doc?.seller ? String(doc.seller) : null;
  } catch {
    return null;
  }
  if (sellerIdByOrderId.size >= SELLER_ID_CACHE_MAX) {
    // Drop the oldest entry (Map keeps insertion order).
    sellerIdByOrderId.delete(sellerIdByOrderId.keys().next().value);
  }
  sellerIdByOrderId.set(key, sellerId);
  return sellerId;
}

function emitStatusToSellerRoom(orderId, body) {
  if (!orderId) return;
  lookupSellerIdForOrder(orderId)
    .then((sellerId) => {
      if (!sellerId) return;
      const s = getIo();
      if (s) s.to(`seller:${sellerId}`).emit("order:status:update", body);
    })
    .catch(() => {});
}

export function emitToSeller(sellerId, { event, payload }) {
  const s = getIo();
  if (!s || !sellerId) return;
  s.to(`seller:${sellerId}`).emit(event, payload);
}

export function emitToDelivery(deliveryId, { event, payload }) {
  const s = getIo();
  const id = normalizeDeliveryId(deliveryId);
  if (!s || !id) return;
  s.to(`delivery:${id}`).emit(event, payload);
}

/**
 * Emit a custom event to a single admin's per-admin room
 * (joined as `admin:<userId>` in socketManager.js). Used for
 * `notification:new` deltas that should only wake up the specific
 * admin who owns the Notification row.
 */
export function emitToAdmin(adminId, { event, payload }) {
  const s = getIo();
  if (!s || !adminId || !event) return;
  const id =
    adminId && typeof adminId === "object" && typeof adminId.toString === "function"
      ? adminId.toString()
      : String(adminId);
  s.to(`admin:${id}`).emit(event, payload);
}

/**
 * Emit a custom event to everyone who has joined the order room
 * (via `join_order`). Used for events that aren't pure workflow
 * status updates — e.g. `delivery:otp:validated`, `delivery:otp:generated`.
 */
export function emitToOrder(orderId, { event, payload }) {
  const s = getIo();
  if (!s || !orderId || !event) return;
  s.to(`order:${orderId}`).emit(event, payload);
}

/**
 * Riders (from `ids`) who do not have this order in their in-app notification
 * list yet, so a retry does not add it twice. (The phone alert is repeated on
 * every attempt, see pushDeliveryRequest.)
 */
async function ridersWithoutInboxRow(orderId, ids) {
  if (!orderId || !ids.length) return ids;
  try {
    const alreadyAlerted = await Notification.distinct("recipient", {
      recipientModel: "Delivery",
      type: "order",
      "data.orderId": orderId,
      recipient: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) },
    });
    const alerted = new Set(alreadyAlerted.map((r) => String(r)));
    return ids.filter((id) => !alerted.has(String(id)));
  } catch (e) {
    console.warn("[ridersWithoutInboxRow]", e.message);
    return [];
  }
}

/**
 * Phone alert for an order request. Sent on every search attempt to each rider
 * who has not answered (riders who rejected are already left out of `ids`):
 * with the app closed this is the only way to reach them, and a single alert
 * per order was easily missed. The phone replaces the earlier alert of the
 * same order instead of stacking them.
 */
function pushDeliveryRequest(payload, ids) {
  emitNotificationEvent(NOTIFICATION_EVENTS.NEW_DELIVERY_BROADCAST, {
    orderId: payload.orderId,
    orderTypeLabel: payload.orderTypeLabel,
    deliveryIds: ids,
    searchDeadline: payload.deliverySearchExpiresAt,
  });
}

/**
 * Notify only delivery partners whose live location is within the seller's
 * service radius (see Delivery model location + Seller.serviceRadius).
 */
export async function emitDeliveryBroadcastForSeller(sellerId, payload, { excludeIds } = {}) {
  const s = getIo();
  const sid = normalizeSellerId(sellerId);
  if (!sid) return;

  const ids = await getDeliveryPartnerIdsWithinSellerRadius(sid, { excludeIds });
  if (!ids.length) {
    if (process.env.NODE_ENV !== "production" && s) {
      s.to("delivery:online").emit("delivery:broadcast", {
        ...payload,
        at: new Date().toISOString(),
        _devFallback: true,
      });
    }
    return;
  }

  const body = { ...payload, at: new Date().toISOString() };

  if (s) {
    for (const id of ids) {
      s.to(`delivery:${id}`).emit("delivery:broadcast", body);
    }
  }

  pushDeliveryRequest(payload, ids);

  const newIds = payload.retryAttempt
    ? await ridersWithoutInboxRow(payload.orderId, ids)
    : ids;

  if (newIds.length > 0) {
    try {
      await Notification.insertMany(
        newIds.map((id) => ({
          recipient: new mongoose.Types.ObjectId(id),
          recipientModel: "Delivery",
          title: "New delivery order",
          message: `Order ${payload.orderId} — tap Accept on the alert or open this list.`,
          type: "order",
          data: {
            orderId: payload.orderId,
            preview: payload.preview || null,
            deliverySearchExpiresAt: payload.deliverySearchExpiresAt || null,
          },
        })),
        { ordered: false },
      );
    } catch (e) {
      console.warn("[emitDeliveryBroadcastForSeller] notifications", e.message);
    }
  }
}

/**
 * Retract an order request from every delivery partner except the winner.
 * This clears stale push/in-app notifications and closes any open popup.
 */
/**
 * Athreya Express broadcast. Express orders have no seller shop to anchor on —
 * the pickup point is an address the customer typed (home, shop, cargo office),
 * so riders are picked by proximity to that point instead of a store.
 */
export async function emitDeliveryBroadcastNearLocation(location, payload, { excludeIds } = {}) {
  const s = getIo();
  const lat = Number(location?.lat);
  const lng = Number(location?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  const radiusKm = Math.max(
    riderSearchRadiusKm(),
    Math.round((payload?.radiusMeters || 5000) / 1000),
  );
  const ids = await getDeliveryPartnerIdsWithinRadius(lat, lng, radiusKm, { excludeIds });

  if (!ids.length) {
    if (process.env.NODE_ENV !== "production" && s) {
      s.to("delivery:online").emit("delivery:broadcast", {
        ...payload,
        at: new Date().toISOString(),
        _devFallback: true,
      });
    }
    return;
  }

  const body = { ...payload, at: new Date().toISOString() };

  if (s) {
    for (const id of ids) {
      s.to(`delivery:${id}`).emit("delivery:broadcast", body);
    }
  }

  pushDeliveryRequest(payload, ids);

  const newIds = payload.retryAttempt
    ? await ridersWithoutInboxRow(payload.orderId, ids)
    : ids;

  if (newIds.length > 0) {
    try {
      await Notification.insertMany(
        newIds.map((id) => ({
          recipient: new mongoose.Types.ObjectId(id),
          recipientModel: "Delivery",
          title: "New Athreya Express request",
          message: `Express ${payload.orderId} nearby — tap Accept on the alert or open this list.`,
          type: "order",
          data: {
            orderId: payload.orderId,
            isExpress: true,
            expressService: payload.expressService || null,
            preview: payload.preview || null,
          },
        })),
        { ordered: false },
      );
    } catch (e) {
      console.warn("[emitDeliveryBroadcastNearLocation] notifications", e.message);
    }
  }
}

export async function retractDeliveryBroadcastForOrder(
  orderId,
  winnerDeliveryId,
  { reason, broadcastIfNoRecipients = true } = {},
) {
  const why = reason || (winnerDeliveryId ? "taken" : "closed");
  const s = getIo();
  const winnerId = normalizeDeliveryId(winnerDeliveryId);
  const winnerObjectId =
    winnerId && mongoose.Types.ObjectId.isValid(winnerId)
      ? new mongoose.Types.ObjectId(winnerId)
      : null;

  // The winning rider may be logged in on more than one phone. Tell all of
  // them too (flagged as theirs), so the request popup closes on the other
  // phones and they show the order as accepted instead of still ringing.
  if (s && winnerId) {
    s.to(`delivery:${winnerId}`).emit("delivery:broadcast:withdrawn", {
      orderId,
      winnerDeliveryId: winnerId,
      acceptedByYou: true,
      reason: "accepted_by_you",
      at: new Date().toISOString(),
    });
  }

  try {
    const query = {
      recipientModel: "Delivery",
      type: "order",
      "data.orderId": orderId,
    };

    if (winnerObjectId) {
      query.recipient = { $ne: winnerObjectId };
    }

    const notifications = await Notification.find(query)
      .select("_id recipient")
      .lean();

    if (!notifications.length) {
      // No rider was sent this request (e.g. a seller-timeout cancel), so no
      // rider can have it on screen — don't ping every online rider.
      if (s && broadcastIfNoRecipients) {
        s.to("delivery:online").emit("delivery:broadcast:withdrawn", {
          orderId,
          winnerDeliveryId: winnerId,
          reason: why,
          at: new Date().toISOString(),
        });
      }
      return { removedCount: 0 };
    }

    const recipientIds = [
      ...new Set(
        notifications
          .map((n) => n.recipient?.toString?.() || String(n.recipient || ""))
          .filter(Boolean),
      ),
    ];

    if (s) {
      for (const recipientId of recipientIds) {
        s.to(`delivery:${recipientId}`).emit("delivery:broadcast:withdrawn", {
          orderId,
          winnerDeliveryId: winnerId,
          reason: why,
          at: new Date().toISOString(),
        });
      }
    }

    await Notification.deleteMany({
      recipientModel: "Delivery",
      type: "order",
      "data.orderId": orderId,
      ...(winnerObjectId ? { recipient: { $ne: winnerObjectId } } : {}),
    });

    return { removedCount: notifications.length };
  } catch (error) {
    console.warn(
      "[retractDeliveryBroadcastForOrder] failed",
      orderId,
      error.message,
    );
    return { removedCount: 0 };
  }
}

/** Broadcast to all sockets in delivery:online (legacy / dev only). */
export function emitDeliveryBroadcast(payload) {
  const s = getIo();
  if (!s) return;
  s.to("delivery:online").emit("delivery:broadcast", {
    ...payload,
    at: new Date().toISOString(),
  });
}

export function emitToCustomer(customerId, { event, payload }) {
  const s = getIo();
  if (!s || !customerId) return;
  s.to(`customer:${customerId}`).emit(event, payload);
}

/**
 * Notify delivery partners near a CUSTOMER for return pickups.
 * Sends both Socket events (for open app) and Push (for background).
 */
export async function emitReturnBroadcastForCustomer(customerLocation, payload) {
  const s = getIo();
  if (!customerLocation) return;

  const ids = await getDeliveryPartnerIdsWithinCustomerRadius(customerLocation);
  if (!ids.length) {
    if (process.env.NODE_ENV !== "production" && s) {
      s.to("delivery:online").emit("delivery:broadcast", { ...payload, at: new Date().toISOString() });
    }
    return;
  }

  const body = { ...payload, at: new Date().toISOString() };

  if (s) {
    for (const id of ids) {
      s.to(`delivery:${id}`).emit("delivery:broadcast", body);
    }
  }

  // Send Push Notification
  emitNotificationEvent(NOTIFICATION_EVENTS.NEW_RETURN_BROADCAST, {
    orderId: payload.orderId,
    deliveryIds: ids,
    // Each search attempt alerts again, like delivery requests.
    searchDeadline: payload.deliverySearchExpiresAt,
  });

  // DB Sync for in-app notification list
  try {
    await Notification.insertMany(
      ids.map((id) => ({
        recipient: new mongoose.Types.ObjectId(id),
        recipientModel: "Delivery",
        title: "New Return Pickup Task",
        message: `Return pickup ${payload.orderId} nearby — tap to Accept.`,
        type: "order",
        data: {
          orderId: payload.orderId,
          type: "RETURN_PICKUP",
          preview: payload.preview || null,
        },
      })),
      { ordered: false }
    );
  } catch (err) {
    console.warn("[emitReturnBroadcastForCustomer] DB error", err.message);
  }
}
