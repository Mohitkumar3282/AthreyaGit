import mongoose from "mongoose";
import Delivery from "../models/delivery.js";
import Seller from "../models/seller.js";
import Order from "../models/order.js";
import { WORKFLOW_STATUS } from "../constants/orderWorkflow.js";
import { distanceMeters } from "../utils/geoUtils.js";

/** When true, only verified riders receive broadcasts (stricter). Default: do not require. */
const requireVerifiedForBroadcast = () =>
  process.env.DELIVERY_BROADCAST_REQUIRE_VERIFIED === "true";

const HAVERSINE_FALLBACK_LIMIT = () =>
  parseInt(process.env.DELIVERY_BROADCAST_HAVERSINE_LIMIT || "2000", 10);

/**
 * A rider already juggling this many un-finished orders (assigned, at the
 * store, or out for delivery) is skipped when building a NEW broadcast pool —
 * they can still finish what they have, they just don't get piled on further.
 * Exception: they are alerted when no free, active rider is in range.
 */
const MAX_ACTIVE_ORDERS_PER_RIDER = () =>
  parseInt(process.env.DELIVERY_MAX_ACTIVE_ORDERS_PER_RIDER || "2", 10);

/**
 * Of the riders left after the capacity filter, only the nearest N are
 * actually notified for a given broadcast attempt — this is what makes
 * assignment "smart" (closest + least-loaded first) instead of ringing
 * every phone in the radius at once. If nobody from this shortlist accepts,
 * the existing retry job widens the radius and re-ranks on the next attempt.
 */
const BROADCAST_TOP_N = () =>
  parseInt(process.env.DELIVERY_BROADCAST_TOP_N || "6", 10);

/**
 * An "active" order older than this (hours since it was assigned) is treated
 * as abandoned / stuck and no longer counts toward the cap above. Without
 * this, a rider with two old orders nobody closed never received another
 * new-order alert (no ring, no push) and only saw orders by opening the app.
 */
const ACTIVE_ORDER_STALE_HOURS = () =>
  Number(process.env.DELIVERY_ACTIVE_ORDER_STALE_HOURS || 6);

/**
 * A rider whose phone reported its location within this many minutes is
 * treated as really active. Riders often stay "online" for days after they
 * stopped working, so the online switch alone does not prove it.
 */
const RIDER_LIVE_MINUTES = () =>
  Number(process.env.DELIVERY_RIDER_LIVE_MINUTES || 15);

/**
 * Riders within this many km of the pickup point (shop, or the customer's
 * pickup address for Athreya Express) receive the order. Separate from the
 * seller's `serviceRadius`, which decides which customers can see the shop.
 * A seller with a larger service radius keeps it.
 */
export function riderSearchRadiusKm() {
  const n = Number(process.env.DELIVERY_RIDER_RADIUS_KM || 10);
  return Number.isFinite(n) && n > 0 ? n : 10;
}

/**
 * A phone stops reporting its position when the rider closes the app, so an
 * old position only tells roughly where the rider is. Such riders are matched
 * within this many km from the first alert on. It equals what the last search
 * round reaches (10 km, 15 km, 22.5 km): they used to be alerted only then,
 * 1-2 minutes after the order.
 */
function oldPositionRadiusKm() {
  const n = Number(process.env.DELIVERY_OLD_POSITION_RADIUS_KM || 22.5);
  return Number.isFinite(n) && n > 0 ? n : 22.5;
}

/** How far to look in the database; `filterByHaversine` then decides per rider. */
function widestSearchM(maxDistanceM) {
  return Math.max(maxDistanceM, oldPositionRadiusKm() * 1000);
}

function isRiderLive(lastLocationAt) {
  const at = lastLocationAt ? new Date(lastLocationAt).getTime() : NaN;
  return Number.isFinite(at) && Date.now() - at <= RIDER_LIVE_MINUTES() * 60 * 1000;
}

/** Workflow states that mean a rider is still working an order. */
const ACTIVE_ORDER_STATUSES = [
  WORKFLOW_STATUS.DELIVERY_ASSIGNED,
  WORKFLOW_STATUS.PICKUP_READY,
  WORKFLOW_STATUS.OUT_FOR_DELIVERY,
];

function buildDeliveryFilter() {
  const q = {
    isOnline: true,
    isActive: { $ne: false },
    deletedAt: null,
    $or: [{ breakUntil: null }, { breakUntil: { $lte: new Date() } }],
  };
  if (requireVerifiedForBroadcast()) {
    q.isVerified = true;
  }
  return q;
}

/**
 * Candidates in range, paired with their real (Haversine) distance in meters.
 * Riders whose position is old get the wider range (see oldPositionRadiusKm).
 */
function filterByHaversine(candidates, lat, lng, maxDistanceM) {
  const out = [];
  for (const d of candidates) {
    const c = d.location?.coordinates;
    if (!Array.isArray(c) || c.length < 2) continue;
    const [dlng, dlat] = c;
    if (!Number.isFinite(dlat) || !Number.isFinite(dlng)) continue;
    if (Math.abs(dlat) < 1e-5 && Math.abs(dlng) < 1e-5) continue;
    const distanceM = distanceMeters(dlat, dlng, lat, lng);
    const isLive = isRiderLive(d.lastLocationAt);
    if (distanceM <= (isLive ? maxDistanceM : widestSearchM(maxDistanceM))) {
      out.push({ id: d._id.toString(), distanceM, isLive });
    }
  }
  return out;
}

/**
 * Given riders already known to be within range, return the nearest
 * `BROADCAST_TOP_N` to ping for this broadcast attempt. Riders at/over their
 * active-order cap are left out as long as a free rider is really active
 * nearby. If there is none, busy riders are alerted too (after the free ones):
 * otherwise the order alerted nobody, or only riders who had stopped working,
 * and was cancelled with "No delivery partner".
 */
async function rankAndSelectRiders(idsWithDistance, excludeIds = []) {
  const excludeSet = new Set((excludeIds || []).map((id) => String(id)));
  const candidates = idsWithDistance.filter((c) => !excludeSet.has(c.id));
  if (!candidates.length) return [];

  const maxActive = MAX_ACTIVE_ORDERS_PER_RIDER();
  let activeCountById = new Map();
  if (maxActive > 0) {
    const staleHours = ACTIVE_ORDER_STALE_HOURS();
    const staleCutoff =
      Number.isFinite(staleHours) && staleHours > 0
        ? new Date(Date.now() - staleHours * 3600 * 1000)
        : null;
    try {
      const counts = await Order.aggregate([
        {
          $match: {
            deliveryBoy: {
              $in: candidates.map((c) => new mongoose.Types.ObjectId(c.id)),
            },
            workflowStatus: { $in: ACTIVE_ORDER_STATUSES },
            ...(staleCutoff
              ? {
                  $or: [
                    { assignedAt: { $gte: staleCutoff } },
                    { assignedAt: { $exists: false }, createdAt: { $gte: staleCutoff } },
                    { assignedAt: null, createdAt: { $gte: staleCutoff } },
                  ],
                }
              : {}),
          },
        },
        { $group: { _id: "$deliveryBoy", count: { $sum: 1 } } },
      ]);
      activeCountById = new Map(counts.map((c) => [String(c._id), c.count]));
    } catch (e) {
      console.warn("[deliveryNearby] active-order count query failed:", e.message);
    }
  }

  const hasCapacity = (c) =>
    maxActive <= 0 || (activeCountById.get(c.id) || 0) < maxActive;
  const free = candidates.filter(hasCapacity);
  const eligible = free.some((c) => c.isLive) ? free : [...candidates];

  eligible.sort(
    (a, b) =>
      Number(hasCapacity(b)) - Number(hasCapacity(a)) ||
      a.distanceM - b.distanceM,
  );

  const topN = BROADCAST_TOP_N();
  const shortlist = topN > 0 ? eligible.slice(0, topN) : eligible;
  return shortlist.map((c) => c.id);
}

/**
 * Delivery partner IDs whose last known location is within the seller's
 * `serviceRadius` (km) of the seller store — ranked by distance and
 * capped to the nearest, least-loaded riders (see `rankAndSelectRiders`).
 * Uses MongoDB $near first; if that returns no rows, falls back to Haversine
 * (helps when geo index / $near is strict or data is borderline).
 */
export async function getDeliveryPartnerIdsWithinSellerRadius(sellerId, { excludeIds } = {}) {
  if (!sellerId) return [];

  const seller = await Seller.findById(sellerId)
    .select("location serviceRadius")
    .lean();

  if (!seller?.location?.coordinates?.length) return [];

  const [lng, lat] = seller.location.coordinates;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
  if (Math.abs(lat) < 1e-5 && Math.abs(lng) < 1e-5) return [];

  const radiusKm = Math.min(
    Math.max(Number(seller.serviceRadius) || 5, riderSearchRadiusKm(), 1),
    100,
  );
  const maxDistanceM = radiusKm * 1000;

  const base = buildDeliveryFilter();

  let ranked = [];
  try {
    const candidates = await Delivery.find({
      ...base,
      location: {
        $near: {
          $geometry: { type: "Point", coordinates: [lng, lat] },
          $maxDistance: widestSearchM(maxDistanceM),
        },
      },
    })
      .select("_id location lastLocationAt")
      .lean();

    ranked = await rankAndSelectRiders(
      filterByHaversine(candidates, lat, lng, maxDistanceM),
      excludeIds,
    );
  } catch (e) {
    console.warn(
      "[deliveryNearby] $near query failed, using Haversine fallback:",
      e.message,
    );
  }

  if (ranked.length) return ranked;

  try {
    const rough = await Delivery.find({
      ...base,
      "location.coordinates": { $exists: true },
    })
      .select("_id location lastLocationAt")
      .limit(HAVERSINE_FALLBACK_LIMIT())
      .lean();

    return await rankAndSelectRiders(
      filterByHaversine(rough, lat, lng, maxDistanceM),
      excludeIds,
    );
  } catch (e) {
    console.warn("[deliveryNearby] Haversine fallback failed:", e.message);
    return [];
  }
}

/**
 * Generic nearby rider search by coordinates — ranked by distance and capped
 * to the nearest, least-loaded riders (see `rankAndSelectRiders`).
 */
export async function getDeliveryPartnerIdsWithinRadius(lat, lng, radiusKm = 5, { excludeIds } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];

  const maxDistanceM = radiusKm * 1000;
  const base = buildDeliveryFilter();

  let ranked = [];
  try {
    const candidates = await Delivery.find({
      ...base,
      location: {
        $near: {
          $geometry: { type: "Point", coordinates: [lng, lat] },
          $maxDistance: widestSearchM(maxDistanceM),
        },
      },
    })
      .select("_id location lastLocationAt")
      .lean();

    ranked = await rankAndSelectRiders(
      filterByHaversine(candidates, lat, lng, maxDistanceM),
      excludeIds,
    );
  } catch (e) {
    console.warn("[deliveryNearby] $near fallback search failed:", e.message);
  }

  if (ranked.length) return ranked;

  try {
    const rough = await Delivery.find({
      ...base,
      "location.coordinates": { $exists: true },
    })
      .select("_id location lastLocationAt")
      .limit(HAVERSINE_FALLBACK_LIMIT())
      .lean();

    return await rankAndSelectRiders(
      filterByHaversine(rough, lat, lng, maxDistanceM),
      excludeIds,
    );
  } catch (e) {
    return [];
  }
}

/**
 * Finds riders near a customer's location for return pickup.
 */
export async function getDeliveryPartnerIdsWithinCustomerRadius(customerLocation, radiusKm = 5, opts) {
  const lat = customerLocation?.lat;
  const lng = customerLocation?.lng;
  return getDeliveryPartnerIdsWithinRadius(lat, lng, radiusKm, opts);
}
