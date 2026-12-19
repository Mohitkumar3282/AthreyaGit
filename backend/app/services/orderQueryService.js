import Order from "../models/order.js";
import Delivery from "../models/delivery.js";
import Seller from "../models/seller.js";
import mongoose from "mongoose";
import CheckoutGroup from "../models/checkoutGroup.js";
import OrderOtp from "../models/orderOtp.js";
import { WORKFLOW_STATUS } from "../constants/orderWorkflow.js";
import { distanceMeters } from "../utils/geoUtils.js";
import { riderSearchRadiusKm } from "./deliveryNearbyService.js";
import Notification from "../models/notification.js";
import {
  orderMatchQueryFlexible,
} from "../utils/orderLookup.js";
import { buildKey, getOrSet, getTTL } from "./cacheService.js";
import { resolveWorkflowStatus } from "./orderWorkflowService.js";
import logger from "./logger.js";

function svcErr(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function refToIdString(ref) {
  if (ref == null) return "";
  if (typeof ref === "object" && ref._id != null) return String(ref._id);
  return String(ref);
}

/**
 * Orders a seller should see. Athreya Express bookings (home-to-home, cargo,
 * rider pickup) are anchored to a fallback "operations store" seller only for
 * bookkeeping — they are not that shop's orders, so they must not appear in
 * its order list. Shop to Home bookings from a listed shop do involve the shop
 * (it accepts them), so those stay visible.
 */
export const SELLER_VISIBLE_ORDER_SCOPE = Object.freeze({
  $or: [
    { orderType: { $ne: "custom_pickup" } },
    { requiresSellerAcceptance: true },
    // Shop to Home bookings created before `requiresSellerAcceptance` existed.
    { expressService: "shop_to_home", requiresSellerAcceptance: { $exists: false } },
  ],
});

function normalizeSellerStatusFilter(statusParam) {
  if (!statusParam) {
    return {};
  }

  if (statusParam === "pending") {
    return { status: "pending" };
  }
  if (statusParam === "confirmed") {
    return { status: "confirmed" };
  }
  if (statusParam === "packed") {
    return { status: "packed" };
  }
  if (statusParam === "processed") {
    return { status: { $in: ["confirmed", "packed"] } };
  }
  if (statusParam === "out-for-delivery") {
    return { status: "out_for_delivery" };
  }
  if (statusParam === "delivered") {
    return { status: "delivered" };
  }
  if (statusParam === "cancelled") {
    return { status: "cancelled" };
  }
  if (statusParam === "returned") {
    return { returnStatus: { $ne: "none" } };
  }

  return {};
}

function appendDateRange(query, { startDate, endDate }) {
  if (!startDate && !endDate) {
    return query;
  }

  // A plain "YYYY-MM-DD" is a calendar day in India (IST), not a UTC day:
  // an order placed at 1 AM IST belongs to that day, not the previous one.
  const PLAIN_DAY = /^\d{4}-\d{2}-\d{2}$/;
  const range = {};
  if (startDate) {
    range.$gte = PLAIN_DAY.test(String(startDate))
      ? new Date(`${startDate}T00:00:00.000+05:30`)
      : new Date(startDate);
  }
  if (endDate) {
    if (PLAIN_DAY.test(String(endDate))) {
      range.$lte = new Date(`${endDate}T23:59:59.999+05:30`);
    } else {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      range.$lte = end;
    }
  }

  return {
    ...query,
    createdAt: range,
  };
}

export function buildSellerOrdersQuery({
  role,
  userId,
  statusParam,
  startDate,
  endDate,
}) {
  const base =
    role === "admin"
      ? {}
      : {
          seller: new mongoose.Types.ObjectId(userId),
          ...SELLER_VISIBLE_ORDER_SCOPE,
        };
  const withStatus = {
    ...base,
    ...normalizeSellerStatusFilter(statusParam),
  };
  return appendDateRange(withStatus, { startDate, endDate });
}

export async function fetchSellerOrdersPage({
  role,
  userId,
  statusParam,
  startDate,
  endDate,
  skip,
  limit,
}) {
  const query = buildSellerOrdersQuery({
    role,
    userId,
    statusParam,
    startDate,
    endDate,
  });

  const summaryQuery = buildSellerOrdersQuery({
    role,
    userId,
    statusParam: undefined,
    startDate,
    endDate,
  });

  const [orders, total, summaryRows] = await Promise.all([
    Order.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .populate("customer", "name phone")
      .populate("items.product", "name mainImage price salePrice")
      .populate("deliveryBoy", "name phone")
      .populate("seller", "shopName name")
      .lean(),
    Order.countDocuments(query),
    Order.aggregate([
      { $match: summaryQuery },
      {
        $group: {
          _id: null,
          totalOrders: { $sum: 1 },
          totalAmount: { $sum: { $ifNull: ["$pricing.total", 0] } },
          // Value of orders actually delivered (what counts as sales).
          deliveredAmount: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$status", "delivered"] },
                    { $ne: ["$workflowStatus", "CANCELLED"] },
                  ],
                },
                { $ifNull: ["$pricing.total", 0] },
                0,
              ],
            },
          },
          pending: {
            $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] },
          },
          confirmed: {
            $sum: { $cond: [{ $eq: ["$status", "confirmed"] }, 1, 0] },
          },
          packed: {
            $sum: { $cond: [{ $eq: ["$status", "packed"] }, 1, 0] },
          },
          outForDelivery: {
            $sum: { $cond: [{ $eq: ["$status", "out_for_delivery"] }, 1, 0] },
          },
          delivered: {
            $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] },
          },
          cancelled: {
            $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] },
          },
          returned: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $ne: ["$returnStatus", null] },
                    { $ne: ["$returnStatus", ""] },
                    { $ne: ["$returnStatus", "none"] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]),
  ]);

  const rawSummary = summaryRows?.[0] || {};
  const summary = {
    totalOrders: Number(rawSummary.totalOrders || 0),
    totalAmount: Number(rawSummary.totalAmount || 0),
    deliveredAmount: Number(rawSummary.deliveredAmount || 0),
    pending: Number(rawSummary.pending || 0),
    confirmed: Number(rawSummary.confirmed || 0),
    packed: Number(rawSummary.packed || 0),
    outForDelivery: Number(rawSummary.outForDelivery || 0),
    delivered: Number(rawSummary.delivered || 0),
    cancelled: Number(rawSummary.cancelled || 0),
    returned: Number(rawSummary.returned || 0),
  };
  summary.activeOrders =
    summary.pending +
    summary.confirmed +
    summary.packed +
    summary.outForDelivery;

  return {
    query,
    orders,
    total,
    summary,
  };
}

function parseAvailableOrdersLimit(requestedLimit) {
  const maxLimit = 50;
  const parsed = parseInt(requestedLimit, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 20;
  }
  return Math.min(parsed, maxLimit);
}

async function resolveNearbySellerIds(deliveryPartner, userId) {
  const nearbySellers = await Seller.find({
    location: {
      $near: {
        $geometry: deliveryPartner.location,
        $maxDistance: Math.max(riderSearchRadiusKm() * 1000, 5000),
      },
    },
  }).select("_id");

  let sellerIds = nearbySellers.map((seller) => seller._id);
  let usedFallback = false;

  if (sellerIds.length === 0 && process.env.NODE_ENV !== "production") {
    const allSellers = await Seller.find({}).select("_id");
    sellerIds = allSellers.map((seller) => seller._id);
    usedFallback = true;
    console.log(
      `DEV LOG - Radius search found 0 sellers. Bypassing radius check for Delivery Partner: ${userId}`,
    );
  }

  return {
    sellerIds,
    usedFallback,
  };
}

/**
 * Open orders this rider was already alerted about. They stay in the rider's
 * list whatever the distance: opening the app sends a fresh position, which
 * must not make the order from the notification disappear.
 */
async function fetchAlertedOrderIds(userId) {
  try {
    return await Notification.distinct("data.orderId", {
      recipient: userId,
      recipientModel: "Delivery",
      type: "order",
      createdAt: { $gt: new Date(Date.now() - 60 * 60 * 1000) },
    });
  } catch (e) {
    console.warn("[fetchAlertedOrderIds]", e.message);
    return [];
  }
}

export function filterV2OrdersByRadius(v2Orders, deliveryCoords, alertedOrderIds = []) {
  const [dlng, dlat] = deliveryCoords;
  const riderM = riderSearchRadiusKm() * 1000;
  const alerted = new Set(alertedOrderIds);
  return v2Orders.filter((order) => {
    if (alerted.has(order.orderId)) return true;

    // Same distances as the alert (deliveryNearbyService), so a rider who
    // got the notification also finds the order in the app.
    const searchR = Math.max(order.deliverySearchMeta?.radiusMeters || 0, riderM);

    // Athreya Express: the job is anchored at the customer's pickup point
    // (a home, a shop, a cargo office), not at a seller store, so match the
    // rider against that instead. No seller service radius applies.
    if (order.orderType === "custom_pickup" || order.expressService) {
      const plat = Number(order.pickupAddress?.location?.lat);
      const plng = Number(order.pickupAddress?.location?.lng);
      if (!Number.isFinite(plat) || !Number.isFinite(plng)) return true;
      return distanceMeters(dlat, dlng, plat, plng) <= searchR;
    }

    const coords = order.seller?.location?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) return true;

    const [slng, slat] = coords;
    const serviceKm = Number(order.seller?.serviceRadius ?? 5);
    const serviceM = Math.max(serviceKm, 0) * 1000;
    const maxR = Math.min(Math.max(serviceM, riderM), 100 * 1000);
    return distanceMeters(dlat, dlng, slat, slng) <= maxR;
  });
}

function mergeAvailableOrders(v2Orders, legacyOrders, returnPickups, limit) {
  const seen = new Set();
  const merged = [];

  for (const order of [...v2Orders, ...legacyOrders, ...returnPickups]) {
    if (seen.has(order.orderId)) continue;
    seen.add(order.orderId);
    merged.push(order);
    if (merged.length >= limit) break;
  }

  return merged;
}

export async function fetchAvailableOrdersForDelivery({
  userId,
  requestedLimit,
  type = "delivery",
}) {
  const limit = parseAvailableOrdersLimit(requestedLimit);
  const showDeliveries = type === "delivery" || type === "all";
  const showReturns = type === "return" || type === "all";

  let assignedReturnPickups = [];
  if (showReturns) {
    const assignedReturnPickupsRaw = await Order.find({
      returnStatus: "return_pickup_assigned",
      returnDeliveryBoy: userId,
      skippedBy: { $nin: [userId] },
    })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .populate("customer", "name phone")
      .populate("seller", "shopName address name location")
      .lean();

    assignedReturnPickups = assignedReturnPickupsRaw.map((rp) => ({
      ...rp,
      isReturnPickup: true,
    }));
  }

  const deliveryPartner = await Delivery.findById(userId);
  if (
    !deliveryPartner ||
    !deliveryPartner.location ||
    !Array.isArray(deliveryPartner.location.coordinates)
  ) {
    return {
      requiresLocation: showDeliveries && assignedReturnPickups.length === 0,
      orders: assignedReturnPickups,
      limit,
    };
  }

  const { sellerIds } = await resolveNearbySellerIds(deliveryPartner, userId);

  let v2Orders = [];
  if (showDeliveries) {
    // A rider search is only open until its deadline. Expired searches stay
    // in DELIVERY_SEARCH until the timeout job retries / cancels them, and
    // must not be offered again (riders kept getting days-old requests).
    const openSearch = { deliverySearchExpiresAt: { $gt: new Date() } };
    const alertedOrderIds = await fetchAlertedOrderIds(userId);
    const v2OrdersRaw = await Order.find({
      workflowVersion: { $gte: 2 },
      $or: [
        {
          deliveryBoy: userId,
          workflowStatus: WORKFLOW_STATUS.DELIVERY_ASSIGNED,
        },
        {
          deliveryBoy: userId,
          workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
          ...openSearch,
        },
        {
          deliveryBoy: null,
          workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
          seller: { $in: sellerIds },
          ...openSearch,
        },
        // Express jobs aren't tied to a nearby seller — filterV2OrdersByRadius
        // narrows these down by distance to the pickup point.
        {
          deliveryBoy: null,
          workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
          orderType: "custom_pickup",
          ...openSearch,
        },
        {
          deliveryBoy: null,
          workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
          orderId: { $in: alertedOrderIds },
          ...openSearch,
        },
      ],
      skippedBy: { $nin: [userId] },
    })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .populate("customer", "name phone")
      .populate("seller", "shopName address name location serviceRadius")
      .lean();

    v2Orders = filterV2OrdersByRadius(
      v2OrdersRaw,
      deliveryPartner.location.coordinates,
      alertedOrderIds,
    );
  }

  let legacyOrders = [];
  if (showDeliveries) {
    legacyOrders = await Order.find({
      $or: [
        { workflowVersion: { $exists: false } },
        { workflowVersion: { $lt: 2 } },
      ],
      status: { $in: ["confirmed", "packed"] },
      deliveryBoy: null,
      seller: { $in: sellerIds },
      skippedBy: { $nin: [userId] },
    })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .populate("customer", "name phone")
      .populate("seller", "shopName address name location")
      .lean();
  }

  let returnPickups = [];
  if (showReturns) {
    const now = new Date();
    const returnPickupsRaw = await Order.find({
      skippedBy: { $nin: [userId] },
      $or: [
        // Manual reassign queue — seller picked "no specific rider" but
        // the broadcast loop hasn't been kicked off yet (or it expired
        // out). These stay visible until a seller re-assigns.
        {
          returnStatus: "return_approved",
          returnDeliveryBoy: null,
          seller: { $in: sellerIds },
        },
        // Active broadcast — only show while the assignment window is
        // still open. Legacy rows without a stored expiry stay visible
        // for backwards compatibility.
        {
          returnStatus: "return_pickup_assigned",
          returnDeliveryBoy: null,
          seller: { $in: sellerIds },
          $or: [
            { returnSearchExpiresAt: { $exists: false } },
            { returnSearchExpiresAt: null },
            { returnSearchExpiresAt: { $gt: now } },
          ],
        },
        // Mine to handle right now — always show, regardless of expiry.
        {
          returnDeliveryBoy: userId,
        },
      ],
    })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .populate("customer", "name phone")
      .populate("seller", "shopName address name location")
      .lean();

    returnPickups = returnPickupsRaw.map((rp) => ({
      ...rp,
      isReturnPickup: true,
    }));
  }

  const orders = mergeAvailableOrders(
    v2Orders,
    legacyOrders,
    [...assignedReturnPickups, ...returnPickups],
    limit,
  );

  return {
    requiresLocation: false,
    orders,
    limit,
  };
}

/**
 * Customer-facing paginated order list (cached).
 * Replaces inline logic from orderController.getMyOrders.
 */
export async function getCustomerOrders(customerId, pagination) {
  const { page, limit, skip } = pagination;
  const cacheKey = buildKey(
    "orders",
    "customer",
    `${customerId}:p${page}:l${limit}`,
  );

  return getOrSet(
    cacheKey,
    async () => {
      const [orders, total] = await Promise.all([
        Order.find({ customer: customerId })
          .select(
            "orderId checkoutGroupId customer seller items address payment pricing status workflowStatus workflowVersion returnStatus timeSlot createdAt coins",
          )
          .sort({ createdAt: -1, _id: -1 })
          .skip(skip)
          .limit(limit)
          .populate("items.product", "name mainImage price salePrice")
          .lean(),
        Order.countDocuments({ customer: customerId }),
      ]);

      return {
        items: orders,
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      };
    },
    getTTL("orders"),
  );
}

/**
 * Fetches an order with role-based access control. Returns a "virtual" group
 * summary if the ID is a checkout group identifier and no concrete order
 * exists.
 *
 * Throws: 403 (access denied), 404 (not found), 500 (data integrity).
 */
export async function getOrderWithAccess(orderId, userId, role) {
  const orderKey = orderMatchQueryFlexible(orderId);
  if (!orderKey) {
    throw svcErr("Order not found", 404);
  }

  let order = await Order.findOne(orderKey)
    .populate("customer", "name email phone")
    .populate("items.product", "name mainImage price salePrice")
    .populate("deliveryBoy", "name phone rating location lastLocationAt")
    .populate("returnDeliveryBoy", "name phone")
    .populate("seller", "shopName name address phone location")
    .lean();

  if (!order) {
    if (orderId && orderId.startsWith("CHK-")) {
      const group = await CheckoutGroup.findOne({
        checkoutGroupId: orderId,
      }).lean();
      if (group) {
        return {
          isGroupSummary: true,
          payload: {
            orderId: group.checkoutGroupId,
            status: group.status?.toLowerCase() || "pending",
            orderStatus: group.status?.toLowerCase() || "pending",
            paymentStatus:
              group.paymentStatus === "CAPTURED"
                ? "PAID"
                : group.paymentStatus || "CREATED",
            workflowStatus: group.status || "CREATED",
            pricing: {
              subtotal: group.pricingSummary?.subtotal || 0,
              deliveryFee: group.pricingSummary?.deliveryFee || 0,
              platformFee: group.pricingSummary?.platformFee || 0,
              total: group.pricingSummary?.totalAmount || 0,
            },
            address: group.addressSnapshot || {},
            items: [],
            createdAt: group.createdAt,
            isGroupSummary: true,
            isFragmented: true,
          },
        };
      }
    }
    throw svcErr("Order not found", 404);
  }

  // Defensive: customer reference integrity check (BUGFIX preserved)
  if (!order.customer) {
    logger.error("Order has null/undefined customer field", {
      scope: "ORDER_BUG",
      orderId: order.orderId,
      _id: order._id,
      workflowStatus: order.workflowStatus,
    });

    const rawOrder = await Order.findOne(orderKey).lean();
    if (rawOrder && rawOrder.customer) {
      logger.error("Customer reference exists but failed to populate", {
        scope: "ORDER_BUG",
        orderId: order.orderId,
        customerRef: rawOrder.customer,
      });
      order.customer = rawOrder.customer;
    } else {
      logger.error("Customer field is null in database", {
        scope: "ORDER_BUG",
        orderId: order.orderId,
      });
      throw svcErr(
        "Order data integrity error: customer reference is missing",
        500,
      );
    }
  }

  if (!order.workflowStatus) {
    order.workflowStatus = resolveWorkflowStatus(order);
  }

  const uid = userId != null ? String(userId).trim() : "";
  const roleNorm = String(role || "").toLowerCase();
  const sellerIdStr =
    typeof order.seller === "object" && order.seller?._id
      ? order.seller._id.toString()
      : order.seller?.toString();

  const customerIdStr = refToIdString(order.customer);

  const isOwnerCustomer =
    (roleNorm === "customer" || roleNorm === "user") &&
    order.customer &&
    customerIdStr === uid;
  const isOwnerSeller = role === "seller" && sellerIdStr === uid;
  const primaryRiderId = refToIdString(order.deliveryBoy);
  const returnRiderId = refToIdString(order.returnDeliveryBoy);
  const isAssignedDeliveryBoy =
    role === "delivery" &&
    (primaryRiderId === uid || returnRiderId === uid);

  const isBroadcastedOrder =
    role === "delivery" &&
    ((!order.deliveryBoy &&
      order.workflowStatus === WORKFLOW_STATUS.DELIVERY_SEARCH) ||
      (!order.returnDeliveryBoy &&
        ["return_approved", "return_pickup_assigned"].includes(
          order.returnStatus,
        )));

  const isAdmin = role === "admin";

  if (
    !isOwnerCustomer &&
    !isOwnerSeller &&
    !isAssignedDeliveryBoy &&
    !isBroadcastedOrder &&
    !isAdmin
  ) {
    logger.warn("Authorization denied for order", {
      scope: "ORDER_ACCESS",
      orderId: order.orderId,
      requestedBy: uid,
      role: roleNorm,
      customerIdStr,
      hasCustomer: !!order.customer,
    });
    throw svcErr(
      "Access denied. You are not authorized to view this order.",
      403,
    );
  }

  const isV2Out = order.workflowStatus === WORKFLOW_STATUS.OUT_FOR_DELIVERY;
  const isV1Out =
    (order.workflowVersion || 1) < 2 &&
    String(order.status || "").toLowerCase() === "out_for_delivery";

  // Rider's last known position is only shared while the delivery is in
  // progress (so the customer's map can show the rider straight away).
  // For finished/cancelled orders it is removed — a past customer must not
  // be able to see where that rider is now.
  const riderTrackingActive = [
    WORKFLOW_STATUS.DELIVERY_ASSIGNED,
    WORKFLOW_STATUS.PICKUP_READY,
    WORKFLOW_STATUS.OUT_FOR_DELIVERY,
  ].includes(order.workflowStatus);
  if (order.deliveryBoy && typeof order.deliveryBoy === "object" && !riderTrackingActive) {
    delete order.deliveryBoy.location;
    delete order.deliveryBoy.lastLocationAt;
  }

  // SECURITY: the OTP code proves the customer received the parcel, so only
  // the customer (and admin, for support) may see it. The rider only learns
  // that a code is pending (so their app can show the entry boxes again after
  // a reload) — never the digits. Previously the code was returned to every
  // role, letting a rider read it from the API and self-confirm delivery.
  const canSeeOtpCodes = isOwnerCustomer || roleNorm === "admin";

  if (isV2Out || isV1Out) {
    const activeOtp = await OrderOtp.findOne({
      orderId: order.orderId,
      type: "delivery",
      consumedAt: null,
      expiresAt: { $gt: new Date() },
    });
    if (activeOtp) {
      if (canSeeOtpCodes) order.deliveryOtp = activeOtp.code;
      order.deliveryOtpPending = true;
      order.deliveryOtpExpiresAt = activeOtp.expiresAt;
    }
  }

  // Athreya Express: rider asks the sender for a pickup OTP before taking the
  // parcel. Return any active one so it survives a page refresh.
  const isPrePickup =
    order.workflowStatus === WORKFLOW_STATUS.DELIVERY_ASSIGNED ||
    order.workflowStatus === WORKFLOW_STATUS.PICKUP_READY;
  if (isPrePickup) {
    const activePickupOtp = await OrderOtp.findOne({
      orderId: order.orderId,
      type: "pickup",
      consumedAt: null,
      expiresAt: { $gt: new Date() },
    }).sort({ createdAt: -1 });
    if (activePickupOtp) {
      // Same rule as the delivery OTP: the code is for the sender only.
      if (canSeeOtpCodes) order.pickupOtp = activePickupOtp.code;
      order.pickupOtpPending = true;
      order.pickupOtpExpiresAt = activePickupOtp.expiresAt;
    }
  }

  return {
    isGroupSummary: false,
    payload: order,
  };
}

/**
 * Returns paginated seller/admin view of orders with active return status.
 */
export async function getSellerReturns({
  role,
  userId,
  filters = {},
  pagination,
}) {
  const { status, startDate, endDate } = filters;
  const { page, limit, skip } = pagination;

  const query = {};
  if (role !== "admin") {
    query.seller = userId;
  }
  query.returnStatus = { $ne: "none" };

  if (status && status !== "all") {
    query.returnStatus = status;
  }

  if (startDate || endDate) {
    query.returnRequestedAt = {};
    if (startDate) {
      query.returnRequestedAt.$gte = new Date(startDate);
    }
    if (endDate) {
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);
      query.returnRequestedAt.$lte = end;
    }
  }

  const [orders, total] = await Promise.all([
    Order.find(query)
      .sort({ returnRequestedAt: -1, createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .populate("customer", "name phone")
      .populate("returnDeliveryBoy", "name phone")
      .lean(),
    Order.countDocuments(query),
  ]);

  return {
    items: orders,
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit) || 1,
  };
}

export default {
  buildSellerOrdersQuery,
  fetchSellerOrdersPage,
  fetchAvailableOrdersForDelivery,
  getCustomerOrders,
  getOrderWithAccess,
  getSellerReturns,
};
