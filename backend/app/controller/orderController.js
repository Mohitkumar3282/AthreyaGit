import { getOrderTypeLabel } from "../utils/orderTypeLabel.js";
import { sellerToNotify } from "../utils/sellerToNotify.js";
import { notifyAdminNewOrderSms } from "../services/adminOrderSmsService.js";
import Order from "../models/order.js";
import Cart from "../models/cart.js";
import Product from "../models/product.js";
import Transaction from "../models/transaction.js";
import StockHistory from "../models/stockHistory.js";
import Seller from "../models/seller.js";
import Delivery from "../models/delivery.js";
import User from "../models/customer.js";
import Payout from "../models/payout.js";
import OrderOtp from "../models/orderOtp.js";
import handleResponse from "../utils/helper.js";
import getPagination from "../utils/pagination.js";
import { WORKFLOW_STATUS, DEFAULT_SELLER_TIMEOUT_MS } from "../constants/orderWorkflow.js";
import { ORDER_PAYMENT_STATUS } from "../constants/finance.js";
import {
  afterPlaceOrderV2,
  afterPlaceExpressOrderV2,
  sellerAcceptAtomic,
  sellerRejectAtomic,
  deliveryAcceptAtomic,
  customerCancelV2,
  startReturnPickupBroadcast,
  removeReturnPickupTimeoutJob,
} from "../services/orderWorkflowService.js";
import { applyDeliveredSettlement } from "../services/orderSettlement.js";
import {
  freezeFinancialSnapshot,
  reverseOrderFinanceOnCancellation,
} from "../services/finance/orderFinanceService.js";
import {
  generateOrderPaymentBreakdown,
  hydrateOrderItems,
  calculateCustomerDeliveryFee,
  calculateRiderPayout,
} from "../services/finance/pricingService.js";
import { getShopStatus } from "../services/shopHoursService.js";
import { getOrCreateFinanceSettings } from "../services/finance/financeSettingsService.js";
import { generateUniquePublicOrderId } from "../services/orderIdService.js";
import { estimateDeliveryEta } from "../services/deliveryEtaService.js";
import { customerAddressList, manualOrderDistance, rankRidersForSeller } from "./manualOrderAssistController.js";
import {
  calculateExpressFare,
  getExpressFareSettings,
  isExpressServiceEnabled,
  resolveExpressDistanceKm,
  estimateExpressEta,
  isWithinExpressRadius,
  validateExpressTiming,
} from "../services/finance/expressFareService.js";
import { addMoney, subtractMoney } from "../utils/money.js";
import { distanceMeters } from "../utils/geoUtils.js";
import {
  fetchAvailableOrdersForDelivery,
  fetchSellerOrdersPage,
  getCustomerOrders,
  getOrderWithAccess,
  getSellerReturns as getSellerReturnsFromService,
} from "../services/orderQueryService.js";
import { orderMatchQueryFromRouteParam } from "../utils/orderLookup.js";
import { emitOrderStatusUpdate } from "../services/orderSocketEmitter.js";
import { createFinanceOrderSchema } from "../validation/financeValidation.js";
import { placeOrderAtomic } from "../services/orderPlacementService.js";
import { emitNotificationEvent } from "../modules/notifications/notification.emitter.js";
import { NOTIFICATION_EVENTS } from "../modules/notifications/notification.constants.js";
import {
  emitDeliveryBroadcastForSeller,
  retractDeliveryBroadcastForOrder,
  emitToSeller,
  emitToDelivery,
} from "../services/orderSocketEmitter.js";
import * as walletService from "../services/finance/walletService.js";
import { OWNER_TYPE, LEDGER_TRANSACTION_TYPE } from "../constants/finance.js";
import { processPayout } from "../services/finance/payoutService.js";
import { buildKey, invalidate } from "../services/cacheService.js";
import { computeReturnWindowForOrder } from "../utils/returnWindow.js";
import logger from "../services/logger.js";
import { validateBody as validateWithJoi } from "../middleware/validate.js";
import OrderReturnService from "../services/order/orderReturnService.js";

function normalizePaymentMode(value) {
  const raw = String(value || "").trim().toUpperCase();
  if (!raw) return null;
  if (raw === "ONLINE") return "ONLINE";
  if (raw === "COD" || raw === "CASH") return "COD";
  return null;
}

function inferPaymentMode(payment = {}) {
  const candidates = [
    payment.paymentMode,
    payment.mode,
    payment.method,
    payment.type,
    payment.paymentMethod,
  ]
    .filter(Boolean)
    .map((value) => String(value).trim().toLowerCase());

  if (
    candidates.some(
      (value) =>
        value.includes("online") || value.includes("upi") || value.includes("card"),
    )
  ) {
    return "ONLINE";
  }
  if (candidates.some((value) => value.includes("cod") || value.includes("cash"))) {
    return "COD";
  }
  return null;
}

async function deriveDistanceKm({ sellerId, addressLocation }) {
  if (
    typeof addressLocation?.lat !== "number" ||
    typeof addressLocation?.lng !== "number" ||
    !Number.isFinite(addressLocation.lat) ||
    !Number.isFinite(addressLocation.lng) ||
    !sellerId
  ) {
    return 0;
  }

  const seller = await Seller.findById(sellerId).select("location").lean();
  const coords = seller?.location?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return 0;
  const [lng, lat] = coords;
  const meters = distanceMeters(
    Number(addressLocation.lat),
    Number(addressLocation.lng),
    Number(lat),
    Number(lng),
  );
  return Number((meters / 1000).toFixed(3));
}

function buildFallbackBreakdownFromPricing(pricing = {}) {
  const subtotal = Number(pricing.subtotal || 0);
  const deliveryFee = Number(pricing.deliveryFee || 0);
  const handlingFee = Number(pricing.platformFee || 0);
  const taxTotal = Number(pricing.gst || 0);
  const discountTotal = Number(pricing.discount || 0);
  const grandTotal = Number(pricing.total || 0);

  return {
    productSubtotal: Number.isFinite(subtotal) ? subtotal : 0,
    deliveryFeeCharged: Number.isFinite(deliveryFee) ? deliveryFee : 0,
    handlingFeeCharged: Number.isFinite(handlingFee) ? handlingFee : 0,
    discountTotal: Number.isFinite(discountTotal) ? discountTotal : 0,
    taxTotal: Number.isFinite(taxTotal) ? taxTotal : 0,
    grandTotal: Number.isFinite(grandTotal) ? grandTotal : 0,
    snapshots: {
      deliverySettings: {},
      categoryCommissionSettings: [],
      handlingFeeStrategy: null,
      handlingCategoryUsed: {},
    },
    lineItems: [],
  };
}

/* ===============================
   PLACE ORDER
================================ */
export const placeOrder = async (req, res) => {
  try {
    const customerId = req.user?.id;
    if (!customerId) {
      return handleResponse(res, 401, "Unauthorized");
    }

    const { address, payment, timeSlot, items, paymentMode: paymentModeRaw } =
      req.body || {};

    const payload = validateWithJoi(createFinanceOrderSchema, {
      items,
      address,
      paymentMode:
        normalizePaymentMode(paymentModeRaw) ||
        normalizePaymentMode(payment?.paymentMode) ||
        inferPaymentMode(payment) ||
        "COD",
      timeSlot: timeSlot || "now",
      tipAmount: Number(req.body?.tipAmount || 0),
    });

    const onlineBlocked = await assertOnlinePaymentAllowed(payload.paymentMode);
    if (onlineBlocked) return handleResponse(res, 400, onlineBlocked);

    const idempotencyKey = String(req.headers?.["idempotency-key"] || "").trim() || null;
    const placement = await placeOrderAtomic({
      customerId,
      payload,
      idempotencyKey,
    });

    try {
      await invalidate(buildKey("orders", "customer", `${customerId}:*`));
    } catch (cacheErr) {
      logger.warn("placeOrder cache invalidation failed", {
        scope: "placeOrder",
        customerId,
        correlationId: req.correlationId,
        error: cacheErr.message,
      });
    }

    return handleResponse(
      res,
      placement.duplicate ? 200 : 201,
      placement.duplicate
        ? "Duplicate request resolved using existing order"
        : "Order placed successfully",
      {
        order: placement.order,
        orders: placement.orders,
        checkoutGroup: placement.checkoutGroup,
        paymentRef:
          (Array.isArray(placement.orders) && placement.orders.length > 1
            ? placement.checkoutGroup?.checkoutGroupId
            : placement.order?.orderId) ||
          placement.checkoutGroup?.checkoutGroupId ||
          null,
      },
    );
  } catch (error) {
    logger.error("Place Order Error", {
      scope: "placeOrder",
      customerId: req.user?.id,
      correlationId: req.correlationId,
      error,
    });
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* ===============================
   ATHREYA EXPRESS (custom pickup)
================================ */
const EXPRESS_SERVICES = [
  "home_to_home",
  "shop_to_home",
  "cargo_to_home",
  "rider_delivery",
  "whatsapp",
];

const escapeRegExp = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const EXPRESS_META_FIELDS = [
  "shopName",
  "shopLocality",
  "cargoPointName",
  "lrNumber",
  "originCity",
  "senderContact",
  "taskType",
  "instructions",
  "timing",
  "scheduledAt",
  "parcelCategory",
  "parcelWeight",
  "senderName",
  "senderPhone",
  "receiverName",
  "receiverPhone",
  // Items + weight (home_to_home, shop_to_home, cargo_to_home) and
  // estimated trip distance (rider_delivery) — shown to the rider and in
  // the admin Express tab.
  "weight",
  "itemsCount",
  "distanceKm",
];

/**
 * Admin can switch online payment off (Fees & Charges -> Online payment). While
 * it is off, every order channel must refuse ONLINE so nobody can pay by a
 * route the app no longer shows.
 */
async function assertOnlinePaymentAllowed(paymentMode) {
  if (String(paymentMode || "").toUpperCase() !== "ONLINE") return null;
  const settings = await getOrCreateFinanceSettings();
  if (settings.onlineEnabled === false) {
    return "Online payment is currently unavailable. Please choose Cash on Delivery.";
  }
  return null;
}

function sanitizeExpressMeta(meta) {
  if (!meta || typeof meta !== "object") return {};
  const out = {};
  for (const key of EXPRESS_META_FIELDS) {
    const value = meta[key];
    if (value === undefined || value === null || value === "") continue;
    if (key === "scheduledAt") {
      const d = new Date(value);
      if (!Number.isNaN(d.getTime())) out[key] = d;
      continue;
    }
    if (key === "timing") {
      if (["instant", "scheduled"].includes(value)) out[key] = value;
      continue;
    }
    out[key] = String(value).slice(0, 500);
  }
  return out;
}

/**
 * The rider's first stop. Without this persisted the rider would be routed to
 * the fallback operations store instead of where the parcel actually is.
 */
function normalizePickupAddress(pickupAddress) {
  if (!pickupAddress || typeof pickupAddress !== "object") return undefined;
  const lat = Number(pickupAddress.location?.lat);
  const lng = Number(pickupAddress.location?.lng);
  return {
    name: pickupAddress.name ? String(pickupAddress.name).slice(0, 200) : "",
    phone: pickupAddress.phone ? String(pickupAddress.phone).slice(0, 20) : "",
    address: pickupAddress.address ? String(pickupAddress.address).slice(0, 500) : "",
    city: pickupAddress.city ? String(pickupAddress.city).slice(0, 100) : "Aswapuram",
    landmark: pickupAddress.landmark ? String(pickupAddress.landmark).slice(0, 200) : "",
    location:
      Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : undefined,
  };
}

/* ===============================
   PLACE CUSTOM PICKUP ORDER
================================ */
export const placeCustomPickupOrder = async (req, res) => {
  try {
    const customerId = req.user?.id;
    if (!customerId) {
      return handleResponse(res, 401, "Unauthorized");
    }

    const {
      sellerId,
      pickupAddress,
      parcelDetails,
      parcelImage,
      pickupType,
      billAmount,
      address,
      expressService,
      expressMeta,
    } = req.body || {};

    if (!parcelDetails && !parcelImage) return handleResponse(res, 400, "Parcel details or image is required");
    const normalizedPickupType = pickupType && ["pay_and_collect", "prepaid"].includes(pickupType) ? pickupType : "prepaid";
    if (!address || !address.location) return handleResponse(res, 400, "Delivery address is required");

    const expressOnlineBlocked = await assertOnlinePaymentAllowed(req.body?.paymentMode);
    if (expressOnlineBlocked) return handleResponse(res, 400, expressOnlineBlocked);

    const normalizedExpressService = EXPRESS_SERVICES.includes(expressService)
      ? expressService
      : "home_to_home";

    let seller = null;
    if (sellerId) {
      seller = await Seller.findById(sellerId).lean();
    }
    // Only a real, customer-chosen shop can accept/reject. A custom (unlisted)
    // shop or the fallback operations store below goes straight to riders.
    const requiresSellerAcceptance =
      normalizedExpressService === "shop_to_home" && Boolean(seller);
    // Same rule as regular orders: a listed shop can only be ordered from
    // while it is open.
    if (requiresSellerAcceptance) {
      const shopStatus = getShopStatus(seller);
      if (!shopStatus.isOpen) {
        return handleResponse(res, 409, shopStatus.closedMessage || "Shop is closed");
      }
    }
    if (!seller) {
      seller = await Seller.findOne({ isActive: true, isVerified: true }).lean() || await Seller.findOne({}).lean();
    }
    if (!seller) {
      return handleResponse(res, 400, "No active operations store available");
    }

    // Same distance + fare the booking screen quoted (services/finance/
    // expressFareService.js), so what the customer saw is what they are charged.
    const fareSettings = await getExpressFareSettings();
    const distanceKm = await resolveExpressDistanceKm({
      pickupAddress,
      address,
      sellerId: seller._id,
      factor: fareSettings.distanceFactor,
    });
    if (!isWithinExpressRadius(distanceKm, fareSettings)) {
      return handleResponse(
        res,
        400,
        `This location is outside the Athreya Express service area (maximum ${fareSettings.maxDistanceKm} km).`,
      );
    }
    if (!isExpressServiceEnabled(fareSettings, normalizedExpressService)) {
      return handleResponse(
        res,
        403,
        "This Athreya Express service is temporarily unavailable. Please try again later.",
      );
    }

    // Booking time rules set by admin (instant on/off, schedule window, lead time).
    if (normalizedExpressService === "rider_delivery") {
      const timingError = validateExpressTiming({
        timing: expressMeta?.timing,
        scheduledAt: expressMeta?.scheduledAt,
        settings: fareSettings,
      });
      if (timingError) return handleResponse(res, 400, timingError);
    }

    // Admin can switch the express fare table off; bookings then fall back to
    // the platform-wide delivery fee (Fees & Charges).
    let deliveryFee;
    let riderPricing;
    let expressFare = null;
    if (fareSettings.enabled) {
      expressFare = calculateExpressFare({
        distanceKm,
        service: normalizedExpressService,
        weight: expressMeta?.weight || expressMeta?.parcelWeight,
        settings: fareSettings,
      });
      deliveryFee = expressFare.total;
      riderPricing = {
        riderPayoutBase: expressFare.rider.base,
        riderPayoutDistance: expressFare.rider.distance,
        riderPayoutBonus: expressFare.rider.surchargeShare,
      };
    } else {
      const settings = await getOrCreateFinanceSettings();
      deliveryFee = calculateCustomerDeliveryFee(distanceKm, settings).deliveryFeeCharged;
      riderPricing = { ...calculateRiderPayout(distanceKm, settings), riderPayoutBonus: 0 };
    }
    const riderPayoutTotal = addMoney(
      riderPricing.riderPayoutBase,
      riderPricing.riderPayoutDistance,
      riderPricing.riderPayoutBonus,
    );

    // Freeze the delivery-time promise at placement, same as regular orders, so
    // the order page can show what the customer accepted instead of a made-up
    // number. Skipped for scheduled rider bookings: "15-20 mins" would be a
    // wrong promise for a job booked for later.
    const isScheduledExpress = expressMeta?.timing === "scheduled";
    const quotedEta = isScheduledExpress
      ? null
      : estimateExpressEta(distanceKm, fareSettings);

    const billAmt = normalizedPickupType === "pay_and_collect" ? Number(billAmount || 0) : 0;
    const grandTotal = addMoney(deliveryFee, billAmt);

    const orderId = await generateUniquePublicOrderId();
    const now = new Date();
    const sellerTimeoutMs = DEFAULT_SELLER_TIMEOUT_MS();

    const orderObj = new Order({
      orderId,
      customer: customerId,
      seller: seller._id,
      orderType: "custom_pickup",
      workflowVersion: 2,
      expressService: normalizedExpressService,
      requiresSellerAcceptance,
      expressMeta: {
        ...sanitizeExpressMeta(expressMeta),
        // Server-measured, not whatever the client sent.
        distanceKm: String(distanceKm),
      },
      ...(expressFare
        ? {
            expressFare: {
              baseFare: expressFare.baseFare,
              distanceFare: expressFare.distanceFare,
              extraKm: expressFare.extraKm,
              weightBand: expressFare.weightBand,
              weightSurcharge: expressFare.weightSurcharge,
              serviceFee: expressFare.serviceFee,
              nightCharge: expressFare.nightCharge,
              surgeAmount: expressFare.surgeAmount,
              minimumFareTopUp: expressFare.minimumFareTopUp,
              total: expressFare.total,
              distanceKm: expressFare.distanceKm,
            },
          }
        : {}),
      ...(quotedEta
        ? {
            deliveryEta: {
              minMinutes: quotedEta.minMinutes,
              maxMinutes: quotedEta.maxMinutes,
              label: quotedEta.label,
              distanceKm: quotedEta.distanceKm,
              quotedAt: now,
            },
          }
        : {}),
      parcelDetails,
      parcelImage,
      pickupAddress: normalizePickupAddress(pickupAddress),
      pickupType: normalizedPickupType,
      billAmount: billAmt,
      address,
      status: "pending",
      // afterPlaceOrderV2 flips this straight to DELIVERY_SEARCH for most
      // express orders. Shop to Home from a listed shop stays here until the
      // shop accepts (requiresSellerAcceptance).
      workflowStatus: WORKFLOW_STATUS.SELLER_PENDING,
      sellerPendingExpiresAt: new Date(now.getTime() + sellerTimeoutMs),
      paymentMode: req.body.paymentMode || "COD",
      paymentStatus: req.body.paymentMode === "ONLINE" ? "CREATED" : "PENDING_CASH_COLLECTION",
      pricing: {
        subtotal: 0,
        deliveryFee: deliveryFee,
        platformFee: 0,
        gst: 0,
        total: grandTotal,
      },
      paymentBreakdown: {
        productSubtotal: 0,
        deliveryFeeCharged: deliveryFee,
        handlingFeeCharged: 0,
        tipTotal: 0,
        discountTotal: 0,
        taxTotal: 0,
        grandTotal: grandTotal,
        sellerPayoutTotal: 0,
        adminProductCommissionTotal: 0,
        riderPayoutBase: riderPricing.riderPayoutBase,
        riderPayoutDistance: riderPricing.riderPayoutDistance,
        riderPayoutBonus: riderPricing.riderPayoutBonus,
        riderTipAmount: 0,
        riderPayoutTotal,
        platformLogisticsMargin: subtractMoney(deliveryFee, riderPayoutTotal),
        platformTotalEarning: subtractMoney(deliveryFee, riderPayoutTotal),
        // Filled in when the rider collects the cash (handleCodOrderFinance).
        codCollectedAmount: 0,
        codRemittedAmount: 0,
        codPendingAmount: 0,
        walletAmount: 0,
        distanceKmActual: distanceKm,
        distanceKmRounded: Math.ceil(distanceKm),
      }
    });

    await orderObj.save();

    // Immediately alert Admin by SMS for all Express orders regardless of
    // payment mode or seller acceptance.
    void notifyAdminNewOrderSms(orderObj).catch((error) => {
      logger.warn("notifyAdminNewOrderSms failed", {
        scope: "placeCustomPickupOrder",
        orderId: orderObj.orderId,
        error: error.message,
      });
    });

    await afterPlaceOrderV2(orderObj);

    return handleResponse(res, 201, "Custom pickup order placed successfully", { order: orderObj });
  } catch (error) {
    logger.error("Place Custom Pickup Order Error", {
      scope: "placeCustomPickupOrder",
      customerId: req.user?.id,
      error,
    });
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* ===============================
   GET CUSTOMER ORDERS
================================ */
export const getMyOrders = async (req, res) => {
  try {
    const pagination = getPagination(req, {
      defaultLimit: 20,
      maxLimit: 100,
    });
    const result = await getCustomerOrders(req.user.id, pagination);
    return handleResponse(res, 200, "Orders fetched successfully", result);
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* ===============================
   GET SELLER RETURNS (Admin/Seller)
================================ */
export const getSellerReturns = async (req, res) => {
  try {
    const pagination = getPagination(req, {
      defaultLimit: 25,
      maxLimit: 100,
    });
    const result = await getSellerReturnsFromService({
      role: req.user.role,
      userId: req.user.id,
      filters: req.query || {},
      pagination,
    });
    return handleResponse(res, 200, "Seller returns fetched", result);
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* ===============================
   GET ORDER DETAILS
================================ */
export const getOrderDetails = async (req, res) => {
  try {
    const userIdRaw = req.user?.id ?? req.user?._id;
    const result = await getOrderWithAccess(
      req.params.orderId,
      userIdRaw,
      req.user.role,
    );
    if (result.isGroupSummary) {
      return handleResponse(
        res,
        200,
        "Group summary retrieved",
        result.payload,
      );
    }
    return handleResponse(res, 200, "Order details fetched", result.payload);
  } catch (error) {
    if (!error.statusCode || error.statusCode === 500) {
      logger.error("Error fetching order details", {
        scope: "ORDER_ERROR",
        orderId: req.params?.orderId,
        userId: req.user?.id,
        correlationId: req.correlationId,
        error,
      });
    }
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* ===============================
   CANCEL ORDER
================================ */
export const cancelOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { reason } = req.body;
    const customerId = req.user.id;

    if (!String(reason || "").trim()) {
      return handleResponse(res, 400, "A cancellation reason is required");
    }

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) {
      return handleResponse(res, 404, "Order not found");
    }

    const order = await Order.findOne({ ...orderKey, customer: customerId });

    if (!order) {
      return handleResponse(res, 404, "Order not found");
    }

    if (order.workflowVersion >= 2) {
      try {
        const updated = await customerCancelV2(
          customerId,
          order.orderId,
          reason,
        );
        return handleResponse(res, 200, "Order cancelled successfully", updated);
      } catch (e) {
        return handleResponse(res, e.statusCode || 500, e.message);
      }
    }

    if (order.status === "delivered" || order.status === "cancelled") {
      return handleResponse(
        res,
        400,
        "Order cannot be cancelled after delivery or if already cancelled",
      );
    }

    order.status = "cancelled";
    order.orderStatus = "cancelled";
    order.cancelledBy = "customer";
    order.cancelReason = reason || "Cancelled by user";
    await order.save();

    try {
      await invalidate(buildKey("orders", "customer", `${customerId}:*`));
    } catch (cacheErr) {
      logger.warn("cancelOrder cache invalidation failed", {
        scope: "cancelOrder",
        orderId: order.orderId,
        customerId,
        correlationId: req.correlationId,
        error: cacheErr.message,
      });
    }

    if (order.paymentBreakdown?.grandTotal != null) {
      try {
        await reverseOrderFinanceOnCancellation(order._id, {
          actorId: customerId,
          reason: reason || "Cancelled by customer before acceptance",
        });
      } catch (financeError) {
        logger.warn("cancelOrder finance reversal failed", {
          scope: "cancelOrder",
          orderId: order.orderId,
          customerId,
          correlationId: req.correlationId,
          error: financeError.message,
        });
      }
    }

    return handleResponse(res, 200, "Order cancelled successfully", order);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   RATE RIDER (Customer)
================================ */
export const rateRider = async (req, res) => {
  try {
    const { orderId } = req.params;
    const stars = Number(req.body?.stars);
    const comment =
      typeof req.body?.comment === "string" ? req.body.comment.trim().slice(0, 500) : "";
    const tipAmount = req.body?.tipAmount != null ? Number(req.body.tipAmount) : 0;
    const customerId = req.user.id;

    if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
      return handleResponse(res, 400, "stars must be an integer between 1 and 5");
    }
    if (!Number.isFinite(tipAmount) || tipAmount < 0 || tipAmount > 500) {
      return handleResponse(res, 400, "tipAmount must be between 0 and 500");
    }

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) {
      return handleResponse(res, 404, "Order not found");
    }

    const order = await Order.findOne({ ...orderKey, customer: customerId });
    if (!order) {
      return handleResponse(res, 404, "Order not found");
    }

    const isDelivered =
      order.workflowStatus === WORKFLOW_STATUS.DELIVERED || order.status === "delivered";
    if (!isDelivered) {
      return handleResponse(res, 400, "You can only rate the rider after delivery");
    }

    if (!order.deliveryBoy) {
      return handleResponse(res, 400, "This order has no assigned rider to rate");
    }

    if (order.riderRating?.stars) {
      return handleResponse(res, 409, "You have already rated this delivery");
    }

    order.riderRating = { stars, comment, ratedAt: new Date() };
    await order.save();

    // Atomic pipeline update — sum/count/average move together in one
    // operation so concurrent ratings for the same rider can't race each
    // other into a stale average.
    try {
      await Delivery.findByIdAndUpdate(order.deliveryBoy, [
        {
          $set: {
            ratingSum: { $add: [{ $ifNull: ["$ratingSum", 0] }, stars] },
            ratingCount: { $add: [{ $ifNull: ["$ratingCount", 0] }, 1] },
          },
        },
        {
          $set: {
            rating: { $round: [{ $divide: ["$ratingSum", "$ratingCount"] }, 2] },
          },
        },
      ]);
    } catch (aggErr) {
      logger.warn("rateRider: failed to update rider aggregate rating", {
        orderId: order.orderId,
        deliveryBoy: String(order.deliveryBoy),
        error: aggErr.message,
      });
    }

    let tipError = null;
    if (tipAmount > 0) {
      try {
        // Real money movement — comes out of the customer's wallet balance
        // (no payment-gateway flow for a post-delivery top-up yet, so a
        // customer with no wallet balance can't tip today).
        await walletService.debitWallet({
          ownerType: OWNER_TYPE.CUSTOMER,
          ownerId: customerId,
          amount: tipAmount,
          ledgerType: LEDGER_TRANSACTION_TYPE.ADJUSTMENT,
          ledgerDescription: `Tip to delivery partner for order #${order.orderId}`,
          orderId: order._id,
        });
        await walletService.creditWallet({
          ownerType: OWNER_TYPE.DELIVERY_PARTNER,
          ownerId: order.deliveryBoy,
          amount: tipAmount,
          ledgerType: LEDGER_TRANSACTION_TYPE.ADJUSTMENT,
          ledgerDescription: `Tip received for order #${order.orderId}`,
          orderId: order._id,
        });
        // Mirrors it into the legacy Transaction ledger the earnings page
        // actually reads from (see deliveryEarningsService.resolveTipAmount).
        await Transaction.findOneAndUpdate(
          { reference: `TIP-${order.orderId}` },
          {
            $setOnInsert: {
              user: order.deliveryBoy,
              userModel: "Delivery",
              order: order._id,
              type: "Delivery Earning",
              amount: tipAmount,
              status: "Settled",
              reference: `TIP-${order.orderId}`,
              meta: { tipAmount, source: "customer_tip" },
            },
          },
          { upsert: true, new: true },
        );
      } catch (walletErr) {
        tipError = walletErr.message;
        logger.warn("rateRider: tip transfer failed", {
          orderId: order.orderId,
          customerId,
          tipAmount,
          error: walletErr.message,
        });
      }
    }

    if (tipError) {
      return handleResponse(
        res,
        200,
        `Thanks for rating your delivery partner! (Tip failed: ${tipError})`,
        order,
      );
    }
    return handleResponse(res, 200, "Thanks for rating your delivery partner!", order);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   REQUEST RETURN (Customer)
================================ */
export const requestReturn = async (req, res) => {
  try {
    const order = await OrderReturnService.createReturnRequest(
      req.user.id,
      req.params.orderId,
      req.body || {},
    );
    return handleResponse(
      res,
      200,
      "Return request submitted successfully",
      order,
    );
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* ===============================
   GET RETURN DETAILS (Order-scoped)
================================ */
export const getReturnDetails = async (req, res) => {
  try {
    const payload = await OrderReturnService.getReturnDetails(
      req.params.orderId,
      req.user.id,
      req.user.role,
    );
    return handleResponse(res, 200, "Return details fetched", payload);
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* ===============================
   UPDATE ORDER STATUS (Admin/Seller/Delivery)
================================ */
export const updateOrderStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { status, deliveryBoyId } = req.body;
    const { id: userId, role } = req.user;

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) {
      return handleResponse(res, 404, "Order not found");
    }

    const order = await Order.findOne(orderKey);

    if (!order) {
      return handleResponse(res, 404, "Order not found");
    }

    const canonicalOrderId = order.orderId;

    if (order.workflowVersion >= 2 && role === "seller") {
      if (status === "confirmed") {
        try {
          const updated = await sellerAcceptAtomic(userId, canonicalOrderId);
          return handleResponse(res, 200, "Order accepted", updated);
        } catch (e) {
          return handleResponse(res, e.statusCode || 500, e.message);
        }
      }
      if (status === "cancelled") {
        try {
          const updated = await sellerRejectAtomic(userId, canonicalOrderId);
          return handleResponse(res, 200, "Order rejected", updated);
        } catch (e) {
          return handleResponse(res, e.statusCode || 500, e.message);
        }
      }
    }

    // --- Data Isolation Check ---
    const isOwnerSeller =
      role === "seller" && order.seller?.toString() === userId;
    const isAssignedDeliveryBoy =
      role === "delivery" && order.deliveryBoy?.toString() === userId;
    const isAdmin = role === "admin";

    if (!isOwnerSeller && !isAssignedDeliveryBoy && !isAdmin) {
      return handleResponse(
        res,
        403,
        "Access denied. You are not authorized to update this order.",
      );
    }
    // -----------------------------

    // Delivery is proven by the customer's OTP, entered by the rider. Only an
    // admin may override it (support cases). A seller setting "delivered" or
    // "out_for_delivery" by hand skipped the OTP and left the order stuck
    // half-way (status delivered, workflow still out for delivery).
    if (
      !isAdmin &&
      (status === "delivered" ||
        (status === "out_for_delivery" && order.workflowVersion >= 2))
    ) {
      return handleResponse(
        res,
        403,
        status === "delivered"
          ? "Orders are marked delivered when the rider enters the customer's OTP."
          : "Out for delivery is set by the rider when they pick up the order.",
      );
    }

    const oldStatus = order.status;
    if (status) {
      order.status = status;
      order.orderStatus = status;
    }
    if (deliveryBoyId) order.deliveryBoy = deliveryBoyId;

    // Legacy orders: keep rider UI step in sync with status (delivery app refresh-safe)
    if (
      isAssignedDeliveryBoy &&
      role === "delivery" &&
      order.workflowVersion < 2 &&
      status
    ) {
      if (status === "packed") order.deliveryRiderStep = 2;
      else if (status === "out_for_delivery") order.deliveryRiderStep = 3;
    }

    // Handle Cancellation (Stock Reversal & Transaction Update)
    if (status === "cancelled" && oldStatus !== "cancelled") {
      const cancelReason = String(req.body?.reason || "").trim();
      if (!cancelReason) {
        return handleResponse(res, 400, "A cancellation reason is required");
      }

      order.workflowStatus = WORKFLOW_STATUS.CANCELLED;
      order.cancelledBy = "admin";
      order.cancelReason = cancelReason;

      // 1. Reverse Stock
      for (const item of order.items) {
        if (!item?.product) continue;
        await Product.findByIdAndUpdate(item.product, {
          $inc: { stock: item.quantity },
        });

        await StockHistory.create({
          product: item.product,
          seller: order.seller,
          type: "Correction",
          quantity: item.quantity,
          note: `Order #${canonicalOrderId} Cancelled`,
          order: order._id,
        });
      }

      // 2. Update Transaction
      await Transaction.findOneAndUpdate(
        { reference: canonicalOrderId },
        { status: "Failed" },
      );

      emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_CANCELLED, {
        orderId: canonicalOrderId,
        customerId: order.customer,
        userId: order.customer,
        sellerId: sellerToNotify(order),
        deliveryId: order.deliveryBoy,
      });
    }

    // Handle Confirmation/Delivery (Settle Transaction for Demo)
    if (status === "delivered" && oldStatus !== "delivered") {
      order.deliveredAt = new Date();

      // Important: persist deliveryBoy/status first so settlement can correctly:
      // - queue rider payout
      // - mark COD cash collected (system float)
      await order.save();
      await applyDeliveredSettlement(order, canonicalOrderId);
      // Tell the customer's and rider's open screens (settlement already
      // moved a v2 order's workflow to DELIVERED).
      emitOrderStatusUpdate(
        canonicalOrderId,
        { status: "delivered", workflowStatus: WORKFLOW_STATUS.DELIVERED },
        order.customer,
      );

      emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_DELIVERED, {
        orderId: canonicalOrderId,
        customerId: order.customer,
        userId: order.customer,
        sellerId: sellerToNotify(order),
        deliveryId: order.deliveryBoy,
      });

      const refreshed = await Order.findById(order._id);
      return handleResponse(res, 200, "Order status updated", refreshed || order);
    }

    await order.save();

    if (status === "cancelled" && oldStatus !== "cancelled") {
      // Update open customer / seller screens and close any rider request
      // pop-up for this order (emitOrderStatusUpdate retracts on CANCELLED).
      emitOrderStatusUpdate(
        canonicalOrderId,
        { status: "cancelled", workflowStatus: WORKFLOW_STATUS.CANCELLED },
        order.customer,
      );
    }

    try {
      await invalidate(buildKey("orders", "customer", `${order.customer.toString()}:*`));
    } catch (cacheErr) {
      logger.warn("updateOrderStatus cache invalidation failed", {
        scope: "updateOrderStatus",
        orderId: order.orderId,
        customerId: order.customer?.toString?.(),
        correlationId: req.correlationId,
        error: cacheErr.message,
      });
    }

    if (status === "confirmed" && role === "seller") {
      // This order is now 'Automatic' for delivery partners
      emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_CONFIRMED, {
        orderId: canonicalOrderId,
        customerId: order.customer,
        userId: order.customer,
        sellerId: order.seller,
      });
    }

    if (status === "packed") {
      emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_PACKED, {
        orderId: canonicalOrderId,
        customerId: order.customer,
        userId: order.customer,
        sellerId: order.seller,
        deliveryId: order.deliveryBoy,
      });
      // Not when the rider set this status themselves.
      if (order.deliveryBoy && !isAssignedDeliveryBoy) {
        emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_READY, {
          orderId: canonicalOrderId,
          deliveryId: order.deliveryBoy,
          sellerId: order.seller,
        });
      }
    }

    if (status === "out_for_delivery") {
      emitNotificationEvent(NOTIFICATION_EVENTS.OUT_FOR_DELIVERY, {
        orderId: canonicalOrderId,
        customerId: order.customer,
        userId: order.customer,
        sellerId: order.seller,
        deliveryId: order.deliveryBoy,
      });
    }

    return handleResponse(res, 200, "Order status updated", order);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   APPROVE RETURN (Seller/Admin)
================================ */
export const approveReturnRequest = async (req, res) => {
  try {
    const order = await OrderReturnService.approveReturn(
      req.params.orderId,
      req.user.id,
      req.user.role,
    );
    return handleResponse(res, 200, "Return request approved", order);
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* ===============================
   REJECT RETURN (Seller/Admin)
================================ */
export const rejectReturnRequest = async (req, res) => {
  try {
    const order = await OrderReturnService.rejectReturn(
      req.params.orderId,
      req.user.id,
      req.user.role,
      req.body?.reason,
    );
    return handleResponse(res, 200, "Return request rejected", order);
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* ===============================
   QC CHECK (Admin)
================================ */
export const updateReturnQcStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { qcStatus, note } = req.body || {};
    const { id: userId, role } = req.user;

    if (role !== "admin") {
      return handleResponse(res, 403, "Access denied. Admins only.");
    }

    if (!["qc_passed", "qc_failed"].includes(qcStatus)) {
      return handleResponse(res, 400, "Invalid qcStatus value.");
    }

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) {
      return handleResponse(res, 404, "Order not found");
    }

    const order = await Order.findOne(orderKey);
    if (!order) {
      return handleResponse(res, 404, "Order not found");
    }

    if (order.returnStatus !== "returned") {
      return handleResponse(
        res,
        400,
        "QC can only be completed after the item is returned.",
      );
    }

    order.returnStatus = qcStatus;
    order.returnQcStatus = qcStatus === "qc_passed" ? "passed" : "failed";
    order.returnQcAt = new Date();
    order.returnQcBy = userId;
    order.returnQcNote = note ? String(note).trim().slice(0, 500) : undefined;

    await order.save();

    if (qcStatus === "qc_passed") {
      const updated = await completeReturnAndRefund(order);
      return handleResponse(res, 200, "QC passed and refund processed", updated);
    }

    // QC failed: allow seller payout release if on hold
    // Fraud guard — prevent double release
    if (order.sellerPayoutReleasedAt) {
      return handleResponse(res, 409, "Seller payout already released for this order.");
    }
    const autoRelease =
      String(process.env.AUTO_RELEASE_SELLER_PAYOUT || "true").toLowerCase() === "true";
    if (autoRelease) {
      const payout = await Payout.findOne({
        payoutType: "SELLER",
        relatedOrderIds: order._id,
        status: { $in: ["PENDING", "PROCESSING"] },
      }).select("_id").lean();
      if (payout?._id) {
        try {
          await processPayout(payout._id);
        } catch (error) {
          logger.warn("Auto-release payout failed", {
            scope: "ReturnQC",
            error: error.message,
          });
        }
      }
    } else {
      await Order.updateOne(
        { _id: order._id },
        {
          $set: {
            "settlementStatus.sellerPayout": "PENDING",
            "financeFlags.sellerPayoutHeld": false,
          },
        },
      );
    }

    return handleResponse(res, 200, "QC failed recorded", order);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   ASSIGN RETURN DELIVERY (Seller/Admin)
================================ */
export const assignReturnDelivery = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { id: userId, role } = req.user;
    const { deliveryBoyId } = req.body || {};

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) {
      return handleResponse(res, 404, "Order not found");
    }

    const order = await Order.findOne(orderKey);
    if (!order) {
      return handleResponse(res, 404, "Order not found");
    }

    const isOwnerSeller = role === "seller" && order.seller?.toString() === userId;
    const isAdmin = role === "admin";

    if (!isOwnerSeller && !isAdmin) {
      return handleResponse(
        res,
        403,
        "Access denied. You are not authorized to assign return pickup.",
      );
    }

    if (order.returnStatus !== "return_requested" && order.returnStatus !== "return_approved") {
      return handleResponse(
        res,
        400,
        "Return pickup can only be assigned for pending or approved returns.",
      );
    }

    const riderId =
      typeof deliveryBoyId === "string" && deliveryBoyId.trim().length > 0
        ? deliveryBoyId.trim()
        : null;

    // If Admin/Seller manually specified a rider
    if (riderId) {
      const partner = await Delivery.findById(riderId);
      if (!partner) {
        return handleResponse(res, 404, "Delivery partner not found.");
      }
      order.returnDeliveryBoy = riderId;
    } else {
      // If undefined/empty object, we want nearby riders to pick it up via broadcast (available orders pool)
      // `orderQueryService` will serve orders where `returnStatus="return_pickup_assigned"` and `returnDeliveryBoy=null`
      order.returnDeliveryBoy = null;
    }

    order.returnStatus = "return_pickup_assigned";

    await order.save();
    if (riderId) {
      // Manual assignment — no broadcast state machine needed. The rider
      // already has a direct task; UI shows a fixed 60s acceptance window.
      const directExpiresAt = new Date(Date.now() + 60 * 1000).toISOString();
      emitNotificationEvent(NOTIFICATION_EVENTS.RETURN_PICKUP_ASSIGNED, {
        orderId: order.orderId,
        deliveryId: riderId,
        assignedAt: new Date(),
        data: { commission: Number(order.returnDeliveryCommission) || undefined },
        sellerId: order.seller,
        customerId: order.customer,
      });
      emitToDelivery(riderId, {
        event: "delivery:broadcast",
        payload: {
          orderId: order.orderId,
          type: "RETURN_PICKUP",
          preview: {
            pickup: "Customer Address",
            drop: "Seller Store",
            total: order.pricing?.total || 0,
          },
          deliverySearchExpiresAt: directExpiresAt,
          at: new Date().toISOString(),
        },
      });
    } else {
      // Broadcast assignment — hand off to the workflow service so the
      // pickup gets a real timeout / rebroadcast / radius-expansion loop
      // instead of a one-shot socket emit with a fake 60s expiry.
      const broadcastResult = await startReturnPickupBroadcast(order);
      if (broadcastResult) {
        // Reflect the persisted expiry/meta in the response so admin UIs
        // can show the live deadline instead of a stale snapshot.
        order.returnSearchExpiresAt = broadcastResult.returnSearchExpiresAt;
        order.returnSearchMeta = broadcastResult.returnSearchMeta;
      }

      emitNotificationEvent(NOTIFICATION_EVENTS.RETURN_PICKUP_ASSIGNED, {
        orderId: order.orderId,
        sellerId: order.seller,
        customerId: order.customer,
      });
    }

    return handleResponse(
      res,
      200,
      "Return pickup assigned successfully",
      order,
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   ACCEPT RETURN PICKUP (Delivery)
================================ */
export const acceptReturnPickup = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { id: userId, role } = req.user;

    if (role !== "delivery" && role !== "admin") {
      return handleResponse(res, 403, "Access denied.");
    }

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    const order = await Order.findOne(orderKey);

    if (!order) return handleResponse(res, 404, "Order not found");

    if (order.returnDeliveryBoy && order.returnDeliveryBoy.toString() !== userId) {
      return handleResponse(
        res,
        403,
        "This return pickup is already assigned to another rider.",
      );
    }

    if (!order.returnDeliveryBoy) {
      order.returnDeliveryBoy = userId;
      order.returnStatus = "return_pickup_assigned";
      const acceptedAttempt = order.returnSearchMeta?.attempt || 1;
      // Clear the assignment expiry now that a rider owns this pickup —
      // prevents the orderQueryService stale-filter from accidentally
      // hiding this pickup from the rider's own task list.
      order.returnSearchExpiresAt = undefined;
      await order.save();

      // Cancel the pending timeout for whichever attempt the rider grabbed.
      try {
        await removeReturnPickupTimeoutJob(order.orderId, acceptedAttempt);
      } catch (e) {
        logger.warn("acceptReturnPickup remove timeout failed", {
          scope: "acceptReturnPickup",
          error: e.message,
        });
      }

      // Retract broadcast so other riders stop seeing this task
      try {
        await retractDeliveryBroadcastForOrder(order.orderId, userId);
      } catch (e) {
        logger.warn("acceptReturnPickup retract broadcast failed", {
          scope: "acceptReturnPickup",
          error: e.message,
        });
      }

      // Notify customer their return pickup is assigned
      emitNotificationEvent(NOTIFICATION_EVENTS.RETURN_PICKUP_ASSIGNED, {
        orderId: order.orderId,
        customerId: order.customer,
        userId: order.customer,
        deliveryId: userId,
        data: { message: "A delivery partner has accepted your return pickup!" },
      });
    }

    return handleResponse(res, 200, "Return pickup accepted", order);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   REJECT RETURN PICKUP (Delivery)
================================ */
export const rejectReturnPickup = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { id: userId, role } = req.user;

    if (role !== "delivery" && role !== "admin") {
      return handleResponse(res, 403, "Access denied.");
    }

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    const order = await Order.findOne(orderKey);

    if (!order) return handleResponse(res, 404, "Order not found");

    if (order.returnDeliveryBoy?.toString() !== userId) {
      // If it's a broadcast order, add to skippedBy
      if (!order.returnDeliveryBoy) {
        if (!order.skippedBy.includes(userId)) {
          order.skippedBy.push(userId);
          await order.save();
        }
        return handleResponse(res, 200, "Return pickup skipped");
      }
      return handleResponse(
        res,
        403,
        "You are not assigned to this return pickup.",
      );
    }

    if (order.returnStatus !== "return_pickup_assigned") {
      return handleResponse(res, 400, "Cannot reject in current status.");
    }

    const rejectedAttempt = order.returnSearchMeta?.attempt || 1;
    order.returnDeliveryBoy = null;
    if (!order.skippedBy.includes(userId)) {
      order.skippedBy.push(userId);
    }
    order.returnStatus = "return_approved";
    order.returnSearchExpiresAt = undefined;
    order.returnSearchMeta = undefined;
    await order.save();

    // Cancel any pending broadcast-timeout for this attempt — we're
    // leaving the broadcast pool, so the radius-expansion clock should
    // not keep ticking.
    try {
      await removeReturnPickupTimeoutJob(order.orderId, rejectedAttempt);
    } catch (e) {
      logger.warn("rejectReturnPickup remove timeout failed", {
        scope: "rejectReturnPickup",
        error: e.message,
      });
    }

    // Notify seller
    emitNotificationEvent(NOTIFICATION_EVENTS.RETURN_REJECTED, {
      orderId: order.orderId,
      sellerId: order.seller,
      customerId: order.customer,
      data: { reason: "Delivery partner rejected the pickup request." },
    });

    return handleResponse(res, 200, "Pickup rejected successfully.");
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

// Phase 2 P2-4: refund flow is now extracted to OrderReturnService and
// wrapped in a Mongo transaction. The legacy non-transactional body
// below is preserved verbatim as `completeReturnAndRefundLegacy` and is
// reachable by flipping TRANSACTIONAL_REFUND_ENABLED=false in env, giving
// us an instant rollback path without a redeploy.
function isTransactionalRefundEnabled() {
  const raw = process.env.TRANSACTIONAL_REFUND_ENABLED;
  if (raw == null) return true;
  return String(raw).toLowerCase() !== "false";
}

export const completeReturnAndRefund = async (order) => {
  if (!order) return null;
  if (isTransactionalRefundEnabled()) {
    return OrderReturnService.completeReturnAndRefund(order);
  }
  return completeReturnAndRefundLegacy(order);
};

const completeReturnAndRefundLegacy = async (order) => {
  if (!order) return null;
  if (order.returnStatus === "refund_completed") {
    return order;
  }
  if (order.returnStatus !== "qc_passed") {
    return order;
  }

  const refundAmount =
    order.returnRefundAmount ||
    (Array.isArray(order.returnItems)
      ? order.returnItems.reduce(
        (sum, item) => sum + (item.price || 0) * (item.quantity || 0),
        0,
      )
      : 0);

  const commission = order.returnDeliveryCommission || 0;
  const walletRefundTotal = refundAmount;

  // 1. Credit customer wallet (full refund, even for COD)
  if (order.customer && walletRefundTotal > 0) {
    const customer = await User.findById(order.customer);
    if (customer) {
      customer.walletBalance = (customer.walletBalance || 0) + Number(walletRefundTotal.toFixed(2));
      await customer.save();

      await Transaction.create({
        user: customer._id,
        userModel: "User",
        order: order._id,
        type: "Refund",
        amount: Number(walletRefundTotal.toFixed(2)),
        status: "Settled",
        reference: `REF-WALLET-${order.orderId}`,
        meta: { orderId: order._id, type: "return_wallet" }
      });
    }
  }

  // 2. Seller adjustment (cancel payout if on hold, else debit available balance)
  if (order.seller && (refundAmount > 0 || commission > 0)) {
    const isHeld =
      order.settlementStatus?.sellerPayout === "HOLD" ||
      order.financeFlags?.sellerPayoutHeld;

    if (isHeld) {
      try {
        const { cancelPendingPayoutForOrder } = await import("../services/finance/payoutService.js");
        const cancelled = await cancelPendingPayoutForOrder(order._id, "SELLER", {
          remarks: `Payout cancelled due to return QC passed.`,
        });

        if (cancelled) {
          // If payout was cancelled, we don't need to debit the seller's available balance
          // because they never received the money in the first place.
          await Order.findByIdAndUpdate(order._id, {
            "settlementStatus.sellerPayout": "CANCELLED",
            "financeFlags.sellerPayoutHeld": false,
          });
        }
      } catch (error) {
        logger.error("Payout cancellation failed for seller", {
          scope: "ReturnFinance",
          sellerId: order.seller,
          error: error.message,
        });
      }
    } else {
      // If payment was already released (Available balance), we must debit to recover funds.
      const adjustment = Math.max(0, refundAmount + commission);
      try {
        const { debitWallet } = await import("../services/finance/walletService.js");
        await debitWallet({
          ownerType: "SELLER",
          ownerId: order.seller,
          amount: adjustment,
          bucket: "available",
        });
      } catch (error) {
        logger.warn("Wallet debit failed for seller", {
          scope: "ReturnFinance",
          sellerId: order.seller,
          error: error.message,
        });
      }
    }

    const adjustment = Math.max(0, refundAmount + commission);
    await Transaction.create({
      user: order.seller,
      userModel: "Seller",
      order: order._id,
      type: "Refund",
      amount: -adjustment,
      status: "Settled",
      reference: `REF-SELL-${order.orderId}`,
    });
  }

  // 3. Delivery partner earning for return pickup
  // Guard: commission is already credited at pickupOTP time (verifyReturnPickupOtp)
  // Only credit here if it wasn't already paid to prevent double payment
  const commissionAlreadyPaid = order.financeFlags?.returnPickupCommissionPaid;
  if (order.returnDeliveryBoy && commission > 0 && !commissionAlreadyPaid) {
    try {
      await walletService.creditWallet({
        ownerType: "DELIVERY_PARTNER",
        ownerId: order.returnDeliveryBoy,
        amount: commission,
        bucket: "available"
      });
    } catch (error) {
      logger.error("Failed to credit delivery boy", {
        scope: "ReturnFinance",
        deliveryBoyId: order.returnDeliveryBoy,
        error: error.message,
      });
    }

    await Transaction.create({
      user: order.returnDeliveryBoy,
      userModel: "Delivery",
      order: order._id,
      type: "Delivery Earning",
      amount: commission,
      status: "Settled",
      reference: `RET-DEL-${order.orderId}`,
    });
  }

  order.returnStatus = "refund_completed";
  if (order.payment) {
    order.payment.status = "refunded";
  }

  await order.save();
  emitNotificationEvent(NOTIFICATION_EVENTS.REFUND_COMPLETED, {
    orderId: order.orderId,
    customerId: order.customer,
    userId: order.customer,
    sellerId: order.seller,
    deliveryId: order.returnDeliveryBoy,
    data: {
      refundAmount,
      returnDeliveryCommission: commission,
      isCOD: order.paymentMode === "COD"
    },
  });
  return order;
};

/* ===============================
   UPDATE RETURN STATUS (Delivery/Admin)
================================ */
export const updateReturnStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { returnStatus } = req.body || {};
    const { id: userId, role } = req.user;

    if (!returnStatus) {
      return handleResponse(res, 400, "returnStatus is required.");
    }

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) {
      return handleResponse(res, 404, "Order not found");
    }

    const order = await Order.findOne(orderKey);

    if (!order) {
      return handleResponse(res, 404, "Order not found");
    }

    const isAssignedReturnDelivery =
      role === "delivery" && order.returnDeliveryBoy?.toString() === userId;
    const isAdmin = role === "admin";

    if (!isAssignedReturnDelivery && !isAdmin) {
      return handleResponse(
        res,
        403,
        "Access denied. You are not authorized to update this return.",
      );
    }

    const oldStatus = order.returnStatus;
    const allowedStatuses = [
      "return_pickup_assigned",
      "return_in_transit",
      "returned",
    ];

    if (!allowedStatuses.includes(returnStatus)) {
      return handleResponse(res, 400, "Invalid returnStatus value.");
    }

    // Only allow forward transitions
    const orderOf = (s) =>
      s === "return_pickup_assigned"
        ? 1
        : s === "return_in_transit"
          ? 2
          : s === "returned"
            ? 3
            : 0;

    if (orderOf(returnStatus) < orderOf(oldStatus)) {
      return handleResponse(res, 400, "Return status cannot move backwards.");
    }

    const now = new Date();

    if (returnStatus === "return_in_transit") {
      order.returnStatus = "return_in_transit";
      if (!order.returnPickedAt) {
        order.returnPickedAt = now;
      }
      await order.save();
      return handleResponse(res, 200, "Return status updated", order);
    }

    if (returnStatus === "returned") {
      order.returnStatus = "returned";
      if (!order.returnDeliveredBackAt) {
        order.returnDeliveredBackAt = now;
      }
      await order.save();
      return handleResponse(res, 200, "Return received", order);
    }

    order.returnStatus = returnStatus;
    await order.save();

    return handleResponse(res, 200, "Return status updated", order);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

const SELLER_HIDDEN_ORDER_FIELDS = [
  "customer",
  "address",
  "pickupAddress",
  "pricing",
  "paymentBreakdown",
  "payment",
  "paymentMode",
  "deliveryBoy",
  "deliveryOtp",
  "deliveryOTP",
  "tip",
  "cashback",
  "billAmount",
];

function toSellerOrderView(order) {
  const view = { ...order };
  for (const key of SELLER_HIDDEN_ORDER_FIELDS) delete view[key];
  return view;
}

/* ===============================
   GET SELLER ORDERS
================================ */
export const getSellerOrders = async (req, res) => {
  try {
    const { id: userId, role } = req.user;
    const { startDate, endDate, status: statusParam } = req.query;

    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 25,
      maxLimit: 100,
    });

    const { orders, total, summary } = await fetchSellerOrdersPage({
      role,
      userId,
      statusParam,
      startDate,
      endDate,
      skip,
      limit,
    });


    // Sellers only see what was ordered and each item's price - never the
    // customer's identity/contact/address or the order-level bill.
    const items = role === "admin" ? orders : orders.map(toSellerOrderView);
    if (role !== "admin") delete summary.totalAmount;

    return handleResponse(
      res,
      200,
      role === "admin" ? "All orders fetched" : "Seller orders fetched",
      {
        items,
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
        summary,
      },
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   ADMIN — ATHREYA EXPRESS ORDERS
================================ */
const EXPRESS_STATUS_GROUPS = {
  searching: [WORKFLOW_STATUS.SELLER_PENDING, WORKFLOW_STATUS.DELIVERY_SEARCH],
  active: [
    WORKFLOW_STATUS.DELIVERY_ASSIGNED,
    WORKFLOW_STATUS.PICKUP_READY,
    WORKFLOW_STATUS.OUT_FOR_DELIVERY,
  ],
  delivered: [WORKFLOW_STATUS.DELIVERED],
  cancelled: [WORKFLOW_STATUS.CANCELLED],
};

export const getExpressOrders = async (req, res) => {
  try {
    if (req.user?.role !== "admin") {
      return handleResponse(res, 403, "Access denied.");
    }

    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 25,
      maxLimit: 100,
    });

    const { service, status, search, startDate, endDate } = req.query;

    const filter = { orderType: "custom_pickup" };

    if (service && EXPRESS_SERVICES.includes(service)) {
      filter.expressService = service;
    }

    if (status && status !== "all" && EXPRESS_STATUS_GROUPS[status]) {
      filter.workflowStatus = { $in: EXPRESS_STATUS_GROUPS[status] };
    }

    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) filter.createdAt.$gte = new Date(startDate);
      if (endDate) filter.createdAt.$lte = new Date(endDate);
    }

    const term = String(search || "").trim();
    if (term) {
      const rx = new RegExp(escapeRegExp(term), "i");
      filter.$or = [
        { orderId: rx },
        { parcelDetails: rx },
        { "address.phone": rx },
        { "pickupAddress.phone": rx },
        { "expressMeta.lrNumber": rx },
        { "expressMeta.shopName": rx },
      ];
    }

    const [orders, total, serviceCounts, statusCounts] = await Promise.all([
      Order.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate("customer", "name phone email")
        .populate("deliveryBoy", "name phone vehicleNumber isOnline")
        .lean(),
      Order.countDocuments(filter),
      Order.aggregate([
        { $match: { orderType: "custom_pickup" } },
        { $group: { _id: "$expressService", count: { $sum: 1 } } },
      ]),
      Order.aggregate([
        { $match: { orderType: "custom_pickup" } },
        {
          $group: {
            _id: "$workflowStatus",
            count: { $sum: 1 },
            revenue: { $sum: "$paymentBreakdown.grandTotal" },
          },
        },
      ]),
    ]);

    const byService = EXPRESS_SERVICES.reduce((acc, key) => {
      acc[key] = serviceCounts.find((s) => s._id === key)?.count || 0;
      return acc;
    }, {});

    const countFor = (group) =>
      statusCounts
        .filter((s) => EXPRESS_STATUS_GROUPS[group].includes(s._id))
        .reduce((sum, s) => sum + s.count, 0);

    const summary = {
      total: statusCounts.reduce((sum, s) => sum + s.count, 0),
      searching: countFor("searching"),
      active: countFor("active"),
      delivered: countFor("delivered"),
      cancelled: countFor("cancelled"),
      revenue: statusCounts
        .filter((s) => s._id === WORKFLOW_STATUS.DELIVERED)
        .reduce((sum, s) => sum + (s.revenue || 0), 0),
      byService,
    };

    return handleResponse(res, 200, "Express orders fetched", {
      items: orders,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
      summary,
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/**
 * Put a stalled express order back in front of riders — used when the search
 * ring timed out with nobody available, or every nearby rider skipped it.
 */
export const rebroadcastExpressOrder = async (req, res) => {
  try {
    if (req.user?.role !== "admin") {
      return handleResponse(res, 403, "Access denied.");
    }

    const orderKey = orderMatchQueryFromRouteParam(req.params.orderId);
    if (!orderKey) return handleResponse(res, 404, "Order not found");

    const order = await Order.findOne({
      ...orderKey,
      orderType: "custom_pickup",
    });
    if (!order) return handleResponse(res, 404, "Express order not found");

    if (order.deliveryBoy) {
      return handleResponse(
        res,
        409,
        "A rider is already assigned. Unassign before re-broadcasting.",
      );
    }
    if (
      [WORKFLOW_STATUS.DELIVERED, WORKFLOW_STATUS.CANCELLED].includes(
        order.workflowStatus,
      )
    ) {
      return handleResponse(res, 409, "Order is already closed");
    }

    // Reset so the search ring restarts from the inner radius and riders who
    // skipped it earlier get another look.
    order.workflowStatus = WORKFLOW_STATUS.SELLER_PENDING;
    order.skippedBy = [];
    await order.save();

    const updated = await afterPlaceExpressOrderV2(order);
    if (!updated) {
      return handleResponse(res, 409, "Could not re-broadcast this order");
    }

    return handleResponse(
      res,
      200,
      "Express order sent to riders again",
      updated,
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   GET AVAILABLE ORDERS (Delivery Boy)
================================ */
export const getAvailableOrders = async (req, res) => {
  try {
    const { id: userId, role } = req.user;

    if (role !== "delivery" && role !== "admin") {
      return handleResponse(
        res,
        403,
        "Access denied. Only delivery partners can view available orders.",
      );
    }

    const { requiresLocation, orders } = await fetchAvailableOrdersForDelivery({
      userId,
      requestedLimit: req.query.limit,
      type: req.query.type || "delivery",
    });

    if (requiresLocation) {
      return handleResponse(
        res,
        200,
        "Update your location to see nearby orders",
        [],
      );
    }

    return handleResponse(
      res,
      200,
      orders.length > 0 ? "Available orders fetched" : "No orders found",
      orders,
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   ACCEPT ORDER (Delivery Boy)
================================ */
export const acceptOrder = async (req, res) => {
  try {
    const orderId = decodeURIComponent(String(req.params.orderId || "")).trim();
    const userId = req.user?.id ?? req.user?._id;
    const { role } = req.user;

    if (!userId) {
      return handleResponse(res, 401, "Invalid or incomplete token");
    }

    if (role !== "delivery" && role !== "admin") {
      return handleResponse(res, 403, "Access denied.");
    }

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) {
      return handleResponse(res, 404, "Order not found");
    }

    const order = await Order.findOne(orderKey);

    if (!order) {
      return handleResponse(res, 404, "Order not found");
    }

    if (order.workflowVersion >= 2) {
      try {
        const idem = req.headers["idempotency-key"];
        const { order: updated, duplicate } = await deliveryAcceptAtomic(
          userId,
          order.orderId,
          idem,
        );
        return handleResponse(
          res,
          200,
          duplicate ? "Already accepted" : "Order accepted successfully",
          updated,
        );
      } catch (e) {
        return handleResponse(res, e.statusCode || 500, e.message);
      }
    }

    if (order.deliveryBoy) {
      return handleResponse(
        res,
        400,
        "Order already assigned to another delivery partner",
      );
    }

    order.deliveryBoy = userId;
    if (order.status === "pending") {
      order.status = "confirmed";
    }

    await order.save();
    emitNotificationEvent(NOTIFICATION_EVENTS.DELIVERY_ASSIGNED, {
      orderId: order.orderId,
      orderTypeLabel: getOrderTypeLabel(order),
      deliveryId: userId,
      customerId: order.customer,
      sellerId: order.seller,
    });

    return handleResponse(res, 200, "Order accepted successfully", order);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   SKIP ORDER (Delivery Boy)
================================ */
/**
 * Is this delivery request still open for the calling rider? The rider app
 * polls this while the Accept / Reject pop-up is on screen, so the pop-up
 * closes even when the socket "withdrawn" event was missed (phone asleep,
 * network drop) — e.g. another rider accepted, the order was cancelled or
 * the accept window ran out.
 */
export const getDeliveryOfferStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { id: userId } = req.user;
    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) return handleResponse(res, 404, "Order not found");

    const order = await Order.findOne(orderKey)
      .select("orderId workflowStatus deliveryBoy deliverySearchExpiresAt skippedBy")
      .lean();
    if (!order) return handleResponse(res, 404, "Order not found");

    const now = Date.now();
    const mine = order.deliveryBoy && String(order.deliveryBoy) === String(userId);
    let reason = null;
    if (order.workflowStatus === WORKFLOW_STATUS.CANCELLED) reason = "cancelled";
    else if (order.deliveryBoy) reason = mine ? "accepted_by_you" : "taken";
    else if (order.workflowStatus !== WORKFLOW_STATUS.DELIVERY_SEARCH) reason = "closed";
    else if (
      !order.deliverySearchExpiresAt ||
      new Date(order.deliverySearchExpiresAt).getTime() <= now
    ) {
      reason = "expired";
    } else if ((order.skippedBy || []).some((id) => String(id) === String(userId))) {
      reason = "skipped";
    }

    return handleResponse(res, 200, "Offer status", {
      orderId: order.orderId,
      open: reason === null,
      reason,
      workflowStatus: order.workflowStatus,
      deliverySearchExpiresAt: order.deliverySearchExpiresAt || null,
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const skipOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { id: userId, role } = req.user;

    if (role !== "delivery" && role !== "admin") {
      return handleResponse(res, 403, "Access denied.");
    }

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) {
      return handleResponse(res, 404, "Order not found");
    }

    const order = await Order.findOne(orderKey);

    if (!order) {
      return handleResponse(res, 404, "Order not found");
    }

    // Add user to skippedBy array if not already there
    if (order.workflowVersion >= 2) {
      if (order.workflowStatus !== WORKFLOW_STATUS.DELIVERY_SEARCH) {
        return handleResponse(
          res,
          400,
          "Order cannot be skipped in current state",
        );
      }
    }

    if (!order.skippedBy.includes(userId)) {
      order.skippedBy.push(userId);
      await order.save();
    }

    return handleResponse(res, 200, "Order skipped successfully");
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   UPLOAD RETURN PICKUP PROOF (Delivery)
================================ */
export const uploadReturnPickupProof = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { id: userId, role } = req.user;
    const { images, condition, conditionNote } = req.body || {};

    if (role !== "delivery" && role !== "admin") {
      return handleResponse(res, 403, "Access denied.");
    }

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) return handleResponse(res, 404, "Order not found");

    const order = await Order.findOne(orderKey);
    if (!order) return handleResponse(res, 404, "Order not found");

    if (role === "delivery" && order.returnDeliveryBoy?.toString() !== userId) {
      return handleResponse(res, 403, "Not assigned to this return pickup.");
    }

    if (order.returnStatus !== "return_pickup_assigned") {
      return handleResponse(
        res,
        400,
        "Proof can only be uploaded when status is return_pickup_assigned.",
      );
    }

    if (!Array.isArray(images) || images.length === 0) {
      return handleResponse(res, 400, "At least one image URL is required.");
    }

    const validConditions = ["good", "damaged", "suspicious"];
    if (condition && !validConditions.includes(condition)) {
      return handleResponse(res, 400, "Condition must be: good, damaged, or suspicious.");
    }

    order.returnPickupImages = images.slice(0, 10);
    if (condition) order.returnPickupCondition = condition;
    if (conditionNote) order.returnPickupConditionNote = String(conditionNote).trim().slice(0, 500);
    await order.save();

    return handleResponse(res, 200, "Pickup proof uploaded", {
      returnPickupImages: order.returnPickupImages,
      returnPickupCondition: order.returnPickupCondition,
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   UPLOAD SHOP BILL IMAGE (Delivery)
================================ */
export const uploadBillImage = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { billImage } = req.body || {};

    if (!billImage) {
      return handleResponse(res, 400, "Bill image URL is required");
    }

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) return handleResponse(res, 404, "Order not found");

    const order = await Order.findOne(orderKey);
    if (!order) return handleResponse(res, 404, "Order not found");

    if (req.user.role === "delivery" && order.deliveryBoy?.toString() !== req.user.id) {
      return handleResponse(res, 403, "Not assigned to this order");
    }

    order.shopBillImage = billImage;
    await order.save();

    emitOrderStatusUpdate(
      order.orderId,
      {
        shopBillImage: billImage,
      },
      order.customer,
    );

    return handleResponse(res, 200, "Bill image uploaded successfully", {
      shopBillImage: billImage,
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   CREATE MANUAL / WHATSAPP ORDER (Admin / Seller)
================================ */
export const createManualOrder = async (req, res) => {
  try {
    const {
      customerId,
      sellerId,
      deliveryBoyId,
      items = [],
      totalAmount,
      deliveryFee: customDeliveryFee,
      address,
      addressIndex,
      paymentMode = "COD",
      notes,
    } = req.body || {};

    if (!sellerId) return handleResponse(res, 400, "Seller is required");
    if (!customerId) return handleResponse(res, 400, "Customer is required");
    const manualOnlineBlocked = await assertOnlinePaymentAllowed(paymentMode);
    if (manualOnlineBlocked) return handleResponse(res, 400, manualOnlineBlocked);

    const sellerDoc = await Seller.findById(sellerId).lean();
    if (!sellerDoc) return handleResponse(res, 400, "Invalid Seller ID");

    const customerDoc = await User.findById(customerId).lean();
    if (!customerDoc) return handleResponse(res, 400, "Invalid Customer ID");

    let userSavedAddress = "";
    let userSavedCity = "Local";
    let userLocation = sellerDoc.location || { lat: 17.385, lng: 78.486 };

    if (Array.isArray(customerDoc.addresses) && customerDoc.addresses.length > 0) {
      const firstAddr = customerDoc.addresses[0];
      userSavedAddress = firstAddr.fullAddress || firstAddr.formattedAddress || firstAddr.address || "";
      if (firstAddr.city) userSavedCity = firstAddr.city;
      if (firstAddr.location?.lat && firstAddr.location?.lng) {
        userLocation = firstAddr.location;
      }
    } else if (customerDoc.address) {
      if (typeof customerDoc.address === "string") {
        userSavedAddress = customerDoc.address;
      } else if (typeof customerDoc.address === "object") {
        userSavedAddress = customerDoc.address.address || customerDoc.address.fullAddress || customerDoc.address.formattedAddress || "";
        if (customerDoc.address.city) userSavedCity = customerDoc.address.city;
        if (customerDoc.address.location?.lat) userLocation = customerDoc.address.location;
      }
    }

    // Admin picked one of the customer's saved addresses (with its map point).
    let pickedSaved = null;
    if (addressIndex !== undefined && addressIndex !== null && addressIndex !== "") {
      pickedSaved = customerAddressList(customerDoc)[Number(addressIndex)] || null;
      if (pickedSaved) {
        userSavedAddress = pickedSaved.address || userSavedAddress;
        if (pickedSaved.city) userSavedCity = pickedSaved.city;
        if (pickedSaved.location) userLocation = pickedSaved.location;
      }
    }

    const inputAddr = typeof address === "string" ? address.trim() : (address?.address?.trim() || "");
    const fallbackNotes = (typeof notes === "string" && notes.trim().length > 5) ? notes.trim() : "";
    const finalAddressLine = inputAddr || userSavedAddress || fallbackNotes || "WhatsApp Order - Direct Delivery";

    const deliveryAddress = {
      name: customerDoc.name || "WhatsApp Customer",
      phone: customerDoc.phone || "",
      address: finalAddressLine,
      city: (typeof address === "object" && address?.city) || userSavedCity,
      location: (typeof address === "object" && address?.location) || userLocation,
    };

    // Real road distance (what Google Maps shows); straight line only if Google is unreachable.
    const measured = await manualOrderDistance(sellerDoc, deliveryAddress.location);
    const distanceKm = measured.km || (await deriveDistanceKm({ sellerId, addressLocation: deliveryAddress.location }));
    const financeSettings = await getOrCreateFinanceSettings();
    const deliveryPricing = calculateCustomerDeliveryFee(distanceKm, financeSettings);
    const riderPricing = calculateRiderPayout(distanceKm, financeSettings);

    const calculatedDeliveryFee = customDeliveryFee !== undefined ? Number(customDeliveryFee) : deliveryPricing.deliveryFeeCharged;
    
    // Process items
    let formattedItems = [];
    let productSubtotal = 0;

    if (Array.isArray(items) && items.length > 0) {
      for (const it of items) {
        if (it.product) {
          const prod = await Product.findById(it.product).lean();
          if (prod) {
            const price = Number(it.price || prod.price || 0);
            const qty = Number(it.quantity || 1);
            formattedItems.push({
              product: prod._id,
              name: prod.name,
              quantity: qty,
              price,
              image: prod.image,
            });
            productSubtotal += price * qty;
          }
        } else if (it.name) {
          const price = Number(it.price || 0);
          const qty = Number(it.quantity || 1);
          formattedItems.push({
            name: it.name,
            quantity: qty,
            price,
          });
          productSubtotal += price * qty;
        }
      }
    }

    if (formattedItems.length === 0) {
      productSubtotal = Number(totalAmount || 0);
      formattedItems.push({
        name: notes || "WhatsApp Order Package",
        quantity: 1,
        price: productSubtotal,
      });
    }

    const grandTotal = productSubtotal + calculatedDeliveryFee;
    const publicOrderId = await generateUniquePublicOrderId();

    let assignedRiderId = null;

    if (deliveryBoyId === "auto") {
      // Smart assignment: nearest online rider to the shop, fewest running orders,
      // skipping anyone whose cash limit this COD order would break.
      const ranked = await rankRidersForSeller(sellerDoc, {
        limit: 5,
        codAmount: paymentMode === "COD" ? grandTotal : 0,
      });
      const best = ranked.find((r) => !r.cashLimitReached);
      if (best) assignedRiderId = best.id;
    } else if (deliveryBoyId) {
      const riderDoc = await Delivery.findById(deliveryBoyId).lean();
      if (riderDoc) {
        assignedRiderId = riderDoc._id;
      }
    }

    const sellerPendingUntil = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes accept window for seller

    const newOrder = new Order({
      orderId: publicOrderId,
      customer: customerId,
      seller: sellerId,
      deliveryBoy: assignedRiderId,
      assignedAt: assignedRiderId ? new Date() : undefined,
      orderType: "whatsapp_order",
      workflowVersion: 2,
      items: formattedItems,
      address: deliveryAddress,
      status: "pending",
      workflowStatus: WORKFLOW_STATUS.SELLER_PENDING,
      sellerPendingExpiresAt: sellerPendingUntil,
      expiresAt: sellerPendingUntil,
      paymentMode,
      paymentStatus: paymentMode === "ONLINE" ? "COMPLETED" : "PENDING_CASH_COLLECTION",
      pricing: {
        subtotal: productSubtotal,
        deliveryFee: calculatedDeliveryFee,
        platformFee: 0,
        gst: 0,
        total: grandTotal,
      },
      paymentBreakdown: {
        productSubtotal,
        deliveryFeeCharged: calculatedDeliveryFee,
        handlingFeeCharged: 0,
        tipTotal: 0,
        discountTotal: 0,
        taxTotal: 0,
        grandTotal,
        sellerPayoutTotal: productSubtotal,
        adminProductCommissionTotal: 0,
        riderPayoutBase: riderPricing.riderPayoutBase,
        riderPayoutDistance: riderPricing.riderPayoutDistance,
        riderPayoutBonus: riderPricing.riderPayoutBonus,
        riderTipAmount: 0,
        riderPayoutTotal: riderPricing.riderPayoutBase + riderPricing.riderPayoutDistance + riderPricing.riderPayoutBonus,
        platformLogisticsMargin: calculatedDeliveryFee - (riderPricing.riderPayoutBase + riderPricing.riderPayoutDistance),
        platformTotalEarning: calculatedDeliveryFee - (riderPricing.riderPayoutBase + riderPricing.riderPayoutDistance),
        // Filled in when the rider collects the cash (handleCodOrderFinance).
        codCollectedAmount: 0,
        codRemittedAmount: 0,
        codPendingAmount: 0,
        walletAmount: 0,
        distanceKmActual: distanceKm,
        distanceKmRounded: Math.ceil(distanceKm),
      },
    });

    await newOrder.save();

    // 1. Customer socket update
    emitOrderStatusUpdate(newOrder.orderId, { status: newOrder.status, workflowStatus: newOrder.workflowStatus }, customerId);

    // 2. Seller notification & socket events (triggers order alert modal & ringtone sound)
    if (sellerId) {
      const sellerIdStr = sellerId.toString();
      emitNotificationEvent(NOTIFICATION_EVENTS.NEW_ORDER, {
        orderId: newOrder.orderId,
        orderTypeLabel: getOrderTypeLabel(newOrder),
        sellerId: sellerIdStr,
        customerId: customerId ? customerId.toString() : undefined,
        totalAmount: newOrder.pricing?.total,
      });
      emitToSeller(sellerIdStr, {
        event: "order:new",
        payload: { order: newOrder },
      });
      emitToSeller(sellerIdStr, {
        event: "new_order",
        payload: { order: newOrder },
      });
    }

    return handleResponse(res, 201, "Manual WhatsApp order created successfully", {
      order: newOrder,
      autoAssignedRider: deliveryBoyId === "auto" ? (assignedRiderId ? String(assignedRiderId) : null) : undefined,
      distanceKm,
    });
  } catch (error) {
    logger.error("Create Manual Order Error", { scope: "createManualOrder", error });
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   ASSIGN RIDER TO ORDER (Admin / Seller)
================================ */
export const assignRiderToOrder = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { deliveryBoyId } = req.body || {};

    if (!deliveryBoyId) return handleResponse(res, 400, "deliveryBoyId is required");

    const orderKey = orderMatchQueryFromRouteParam(orderId);
    if (!orderKey) return handleResponse(res, 404, "Order not found");

    const order = await Order.findOne(orderKey);
    if (!order) return handleResponse(res, 404, "Order not found");

    const rider = await Delivery.findById(deliveryBoyId);
    if (!rider) return handleResponse(res, 400, "Rider not found");

    const previousRiderId = order.deliveryBoy ? String(order.deliveryBoy) : null;
    order.deliveryBoy = rider._id;
    order.deliveryPartner = rider._id;
    order.assignedAt = new Date();
    order.workflowStatus = WORKFLOW_STATUS.DELIVERY_ASSIGNED;
    if (order.status === "pending") {
      order.status = "confirmed";
    }

    await order.save();

    const riderIdStr = rider._id.toString();
    const broadcastPayload = {
      orderId: order.orderId,
      orderType: order.orderType || "regular",
      orderTypeLabel: getOrderTypeLabel(order),
      isExpress: order.orderType === "custom_pickup",
      expressService: order.expressService || null,
      preview: {
        pickup: "Seller Store",
        drop: order.address?.address || "Customer Address",
        total: order.pricing?.total || 0,
        earnings: order.paymentBreakdown?.riderPayoutTotal || Math.round((order.pricing?.total || 0) * 0.1),
      },
      deliverySearchExpiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      at: new Date().toISOString(),
    };

    emitOrderStatusUpdate(order.orderId, { deliveryBoy: rider._id, workflowStatus: order.workflowStatus }, order.customer);

    emitNotificationEvent(NOTIFICATION_EVENTS.DELIVERY_ASSIGNED, {
      orderId: order.orderId,
      orderTypeLabel: getOrderTypeLabel(order),
      deliveryId: riderIdStr,
      assignedAt: order.assignedAt,
      sellerId: order.seller ? order.seller.toString() : undefined,
      customerId: order.customer ? order.customer.toString() : undefined,
    });

    if (previousRiderId && previousRiderId !== riderIdStr) {
      emitNotificationEvent(NOTIFICATION_EVENTS.DELIVERY_UNASSIGNED, {
        kind: "order",
        orderId: order.orderId,
        deliveryId: previousRiderId,
        assignedAt: order.assignedAt,
      });
    }

    emitToDelivery(riderIdStr, {
      event: "delivery:broadcast",
      payload: broadcastPayload,
    });

    emitToDelivery(riderIdStr, {
      event: "order_assigned",
      payload: { order },
    });

    return handleResponse(res, 200, "Rider assigned successfully", { order });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

