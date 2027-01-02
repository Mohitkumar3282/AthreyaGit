import mongoose from "mongoose";
import { WORKFLOW_STATUS } from "../constants/orderWorkflow.js";
import {
  ALL_ORDER_PAYMENT_STATUSES,
  ALL_ORDER_SETTLEMENT_STATUSES,
  ALL_PAYMENT_MODES,
  CURRENCY,
} from "../constants/finance.js";

const orderSchema = new mongoose.Schema(
  {
    orderId: {
      type: String,
      required: true,
      unique: true,
    },
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    seller: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Seller",
    },
    items: [
      {
        product: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Product",
        },
        name: String,
        quantity: {
          type: Number,
          required: true,
          min: 1,
        },
        price: {
          type: Number,
          required: true,
        },
        variantSlot: String,
        image: String,
      },
    ],
    address: {
      type: {
        type: String,
        enum: ["Home", "Work", "Other"],
        default: "Home",
      },
      name: String,
      address: String,
      city: String,
      phone: String,
      landmark: String,
      location: {
        lat: Number,
        lng: Number,
      },
    },
    /**
     * @deprecated Phase 4 (P4-7). Use the canonical `paymentMode` +
     * `paymentStatus` top-level fields and the `paymentBreakdown` nested
     * doc instead. This nested doc remains as a legacy mirror for the
     * frontend; the `pre('save')`/`pre('findOneAndUpdate')` sync hooks
     * keep `payment.method` / `payment.status` aligned with the canonical
     * fields. Will be removed in Phase 7.
     */
    payment: {
      method: {
        type: String,
        enum: ["cash", "online", "wallet"],
        default: "cash",
      },
      status: {
        type: String,
        enum: ["pending", "completed", "failed", "refunded"],
        default: "pending",
      },
      transactionId: String,
    },
    /**
     * @deprecated Phase 4 (P4-7). Use the canonical `paymentBreakdown`
     * nested doc (frozen finance snapshot) instead. Kept as a read-only
     * mirror for legacy clients. Writes here propagate via the pre('save')
     * snapshot logic; new flows should write to `paymentBreakdown.*`.
     */
    pricing: {
      subtotal: Number,
      deliveryFee: Number,
      platformFee: Number,
      gst: Number,
      tip: {
        type: Number,
        default: 0,
      },
      discount: {
        type: Number,
        default: 0,
      },
      total: Number,
      walletAmount: {
        type: Number,
        default: 0,
      },
    },
    paymentMode: {
      type: String,
      enum: ALL_PAYMENT_MODES,
      default: "COD",
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ALL_ORDER_PAYMENT_STATUSES,
      default: "CREATED",
      index: true,
    },
    stockReservation: {
      status: {
        type: String,
        enum: ["RESERVED", "COMMITTED", "RELEASED"],
        default: "COMMITTED",
        index: true,
      },
      reservedAt: {
        type: Date,
        default: Date.now,
      },
      expiresAt: {
        type: Date,
        default: null,
      },
      releasedAt: {
        type: Date,
        default: null,
      },
    },
    checkoutGroupId: {
      type: String,
      index: true,
      default: null,
    },
    checkoutGroupSize: {
      type: Number,
      default: 1,
    },
    checkoutGroupIndex: {
      type: Number,
      default: 0,
    },
    placement: {
      idempotencyKey: {
        type: String,
        default: undefined,
      },
      idempotencyKeyExpiry: {
        type: Date,
        default: null,
      },
      createdFrom: {
        type: String,
        enum: ["DIRECT_ITEMS", "CART"],
        default: "DIRECT_ITEMS",
      },
    },
    orderStatus: {
      type: String,
      default: "pending",
      index: true,
    },
    settlementStatus: {
      overall: {
        type: String,
        enum: ALL_ORDER_SETTLEMENT_STATUSES,
        default: "PENDING",
      },
      sellerPayout: {
        type: String,
        enum: ["NOT_APPLICABLE", "HOLD", "PENDING", "PROCESSING", "COMPLETED", "FAILED", "CANCELLED"],
        default: "PENDING",
      },
      riderPayout: {
        type: String,
        enum: ["NOT_APPLICABLE", "PENDING", "PROCESSING", "COMPLETED", "FAILED"],
        default: "PENDING",
      },
      adminEarningCredited: {
        type: Boolean,
        default: false,
      },
      reconciledAt: {
        type: Date,
        default: null,
      },
    },
    distanceSnapshot: {
      distanceKmActual: { type: Number, default: 0 },
      distanceKmRounded: { type: Number, default: 0 },
      source: { type: String, default: "haversine" },
    },
    pricingSnapshot: {
      deliverySettings: {
        type: Object,
        default: {},
      },
      handlingFeeStrategy: {
        type: String,
        default: null,
      },
      handlingCategoryUsed: {
        type: Object,
        default: {},
      },
      categoryCommissionSettings: {
        type: Array,
        default: [],
      },
    },
    paymentBreakdown: {
      currency: { type: String, default: CURRENCY },
      productSubtotal: { type: Number, default: 0 },
      deliveryFeeCharged: { type: Number, default: 0 },
      handlingFeeCharged: { type: Number, default: 0 },
      tipTotal: { type: Number, default: 0 },
      discountTotal: { type: Number, default: 0 },
      taxTotal: { type: Number, default: 0 },
      // Pre-wallet, pre-coins customer-payable. Produced by
      // `generateOrderPaymentBreakdown`; persisted so a reconciliation can
      // replay the redemption chain without recomputing pricing.
      grossTotal: { type: Number, default: 0 },
      grandTotal: { type: Number, default: 0 },
      // Mirror of `grandTotal` after every redemption is applied. The
      // frontend renders this as the "To Pay" line.
      payableAmount: { type: Number, default: 0 },
      // Catalog savings (MRP minus paid), the base Athreya Coins are minted from.
      productSavings: { type: Number, default: 0 },
      // Coin redemption applied to this order.
      coinsRedeemed: { type: Number, default: 0 },
      coinsDiscount: { type: Number, default: 0 },
      sellerPayoutTotal: { type: Number, default: 0 },
      adminProductCommissionTotal: { type: Number, default: 0 },
      riderPayoutBase: { type: Number, default: 0 },
      riderPayoutDistance: { type: Number, default: 0 },
      riderPayoutBonus: { type: Number, default: 0 },
      riderTipAmount: { type: Number, default: 0 },
      riderPayoutTotal: { type: Number, default: 0 },
      platformLogisticsMargin: { type: Number, default: 0 },
      platformTotalEarning: { type: Number, default: 0 },
      codCollectedAmount: { type: Number, default: 0 },
      codRemittedAmount: { type: Number, default: 0 },
      codPendingAmount: { type: Number, default: 0 },
      walletAmount: { type: Number, default: 0 },
      distanceKmActual: { type: Number, default: 0 },
      distanceKmRounded: { type: Number, default: 0 },
      snapshots: {
        isPrimaryDeliverySeller: Boolean,
        multiShopPickupFeeCharged: Number,
        deliverySettings: { type: Object, default: {} },
        categoryCommissionSettings: { type: Array, default: [] },
        handlingFeeStrategy: { type: String, default: null },
        handlingCategoryUsed: { type: Object, default: {} },
      },
      lineItems: {
        type: Array,
        default: [],
      },
    },
    financeFlags: {
      onlinePaymentCaptured: { type: Boolean, default: false },
      codMarkedCollected: { type: Boolean, default: false },
      deliveredSettlementApplied: { type: Boolean, default: false },
      sellerPayoutQueued: { type: Boolean, default: false },
      riderPayoutQueued: { type: Boolean, default: false },
      adminEarningCredited: { type: Boolean, default: false },
      // Added in Phase 1 (audit-plan ticket P1-3). These flags were
      // already written and read by orderController, orderFinanceService,
      // orderWorkflowController, and returnWindowReleaseJob, but they
      // weren't declared on the schema, so Mongoose silently dropped
      // every write. Declaring them here makes the existing logic
      // actually take effect; no code change is needed elsewhere.
      sellerPayoutHeld: { type: Boolean, default: false },
      returnPickupCommissionPaid: { type: Boolean, default: false },
      // Audit Phase 3 (C-3): set by `reverseOrderFinanceOnCancellation`
      // inside the same transaction that issues the wallet refund and the
      // gateway debit. Acts as the idempotency guard so that every v2
      // cancellation entry point (sellerRejectAtomic, seller/delivery
      // timeout jobs, customerCancelV2, orderAutoCancelJob) can call the
      // reversal through `compensateOrderCancellation` without risk of
      // double-refunding when retries fire. Pre-existing cancelled orders
      // default to `false`; their reversal has never run and they will
      // refund on the next call. If that is undesired for a historical
      // dataset, gate the v2 call with `paymentBreakdown.grandTotal != null`
      // (already enforced) and an operational backfill.
      cancellationReversalApplied: { type: Boolean, default: false },
    },
    // Audit Phase 5 (C-2 + C-4 + H-2 + H-6 + H-7): canonical coupon
    // reference + frozen rule snapshot persisted at place-order so the
    // discount decision can be audited and per-user usage counts can be
    // computed from real data. Both fields are additive and default to
    // null — historical orders are unaffected. Populated only when the
    // `SERVER_SIDE_COUPON_ENGINE` feature flag is on; legacy/off-flag
    // orders keep these fields empty.
    coupon: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Coupon",
      default: null,
      index: true,
    },
    couponSnapshot: {
      couponId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Coupon",
        default: null,
      },
      code: { type: String, default: null },
      title: { type: String, default: null },
      discountType: { type: String, default: null },
      discountValue: { type: Number, default: 0 },
      maxDiscount: { type: Number, default: null },
      couponType: { type: String, default: null },
      minOrderValue: { type: Number, default: 0 },
      minItems: { type: Number, default: 0 },
      perUserLimit: { type: Number, default: null },
      usageLimit: { type: Number, default: null },
      validFrom: { type: Date, default: null },
      validTill: { type: Date, default: null },
      // Resolved at apply time so the snapshot is a self-contained record.
      cartSubtotalAtApply: { type: Number, default: 0 },
      discountAmountApplied: { type: Number, default: 0 },
      freeDeliveryApplied: { type: Boolean, default: false },
      appliedAt: { type: Date, default: null },
    },
    status: {
      type: String,
      enum: [
        "pending",
        "confirmed",
        "packed",
        "out_for_delivery",
        "delivered",
        "cancelled",
      ],
      default: "pending",
    },
    workflowStatus: {
      type: String,
      enum: Object.values(WORKFLOW_STATUS),
    },
    workflowVersion: {
      type: Number,
      default: 1,
    },
    sellerPendingExpiresAt: Date,
    deliverySearchExpiresAt: Date,
    sellerAcceptedAt: Date,
    assignedAt: Date,
    assignmentVersion: {
      type: Number,
      default: 0,
    },
    deliverySearchMeta: {
      radiusMeters: { type: Number, default: 5000 },
      attempt: { type: Number, default: 1 },
      lastBroadcastAt: Date,
    },
    pickupConfirmedAt: Date,
    pickupReadyAt: Date,
    outForDeliveryAt: Date,
    deliveryRiderStep: {
      type: Number,
      min: 1,
      max: 4,
    },
    timeSlot: {
      type: String,
      default: "now",
    },
    /**
     * Delivery-time estimate frozen at placement, derived from the
     * seller-to-address distance by `services/deliveryEtaService.js`.
     * Frozen (rather than recomputed on read) so the promise shown on the
     * order detail page is the promise the customer actually accepted.
     */
    deliveryEta: {
      minMinutes: { type: Number, default: null },
      maxMinutes: { type: Number, default: null },
      label: { type: String, default: null },
      distanceKm: { type: Number, default: null },
      quotedAt: { type: Date, default: null },
    },
    /**
     * Wallet Cashback for this order.
     *   amount       – rupees credited (or to be credited) to the customer's
     *                  wallet, frozen at placement from the order's savings.
     *   savingsBase  – the savings the rate was applied to, kept so a credit
     *                  can be audited without re-deriving pricing.
     *   ratePercent  – the rate in effect at placement, so a later config
     *                  change cannot rewrite history.
     *   credited     – flipped true once the money actually lands (on
     *                  delivery). Doubles as the idempotency guard.
     *   reversed     – true once a cancellation clawed the credit back.
     */
    cashback: {
      amount: { type: Number, default: 0 },
      savingsBase: { type: Number, default: 0 },
      ratePercent: { type: Number, default: 0 },
      credited: { type: Boolean, default: false },
      creditedAt: { type: Date, default: null },
      reversed: { type: Boolean, default: false },
    },
    /**
     * Athreya Coins for this order.
     *   earned          – projected grant, computed from the order's savings.
     *   earnedCredited  – flipped true once the coins actually land (on
     *                     delivery by default, see COIN_CREDIT_TRIGGER).
     *   redeemed        – coins spent at checkout on this order.
     *   redeemedValue   – the rupee discount those coins bought.
     *   redeemedReversed– true once a cancellation handed the coins back.
     */
    coins: {
      earned: { type: Number, default: 0 },
      earnedCredited: { type: Boolean, default: false },
      earnedCreditedAt: { type: Date, default: null },
      savingsBase: { type: Number, default: 0 },
      redeemed: { type: Number, default: 0 },
      redeemedValue: { type: Number, default: 0 },
      redeemedReversed: { type: Boolean, default: false },
    },
    deliveryBoy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Delivery",
    },
    /**
     * @deprecated Phase 4 (P4-9). Use the canonical `deliveryBoy` field.
     * All indexes and the workflow state machine reference `deliveryBoy`.
     * The pre('save') and pre('findOneAndUpdate') hooks mirror writes
     * between the two until Phase 7 drops this field. NEW code should
     * read/write `deliveryBoy` only.
     */
    deliveryPartner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Delivery",
    },
    cancelledBy: {
      type: String,
      enum: ["customer", "seller", "admin", "system"],
    },
    cancelReason: String,
    /** Customer's post-delivery rating of the rider — one per order, feeds the rider's aggregate rating on the Delivery model. */
    riderRating: {
      stars: { type: Number, min: 1, max: 5 },
      comment: { type: String, trim: true, maxlength: 500 },
      ratedAt: Date,
    },
    deviceType: {
      type: String,
      enum: ["Mobile", "Desktop", "Tablet"],
      default: "Mobile",
    },
    trafficSource: {
      type: String,
      enum: ["Direct", "Search", "Social", "Referral"],
      default: "Direct",
    },
    expiresAt: {
      type: Date,
    },
    acceptedAt: {
      type: Date,
    },
    deliveredAt: {
      type: Date,
    },
    delivered_at: {
      type: Date,
      default: null,
    },
    return_eligible_until: {
      type: Date,
      default: null,
    },
    return_request_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ReturnRequest",
      default: null,
    },
    skippedBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Delivery",
      },
    ],
    /**
     * A rider backing out AFTER accepting (not the same as rejecting an
     * unaccepted broadcast — see `skippedBy`). The order itself isn't
     * cancelled: it drops back into DELIVERY_SEARCH for reassignment. Every
     * entry here also feeds the rider's strike count on the Delivery model.
     */
    riderCancellations: [
      {
        deliveryBoy: { type: mongoose.Schema.Types.ObjectId, ref: "Delivery" },
        reason: { type: String, trim: true, maxlength: 500 },
        at: { type: Date, default: Date.now },
      },
    ],
    returnStatus: {
      type: String,
      enum: [
        "none",
        "return_requested",
        "return_approved",
        "return_rejected",
        "return_pickup_assigned",
        "return_in_transit",
        "return_drop_pending",
        "returned",
        "qc_passed",
        "qc_failed",
        "refund_completed",
      ],
      default: "none",
    },
    returnRequestedAt: {
      type: Date,
    },
    returnEligibleAt: {
      type: Date,
    },
    returnWindowExpiresAt: {
      type: Date,
    },
    returnDeadline: {
      type: Date,
    },
    returnReason: {
      type: String,
    },
    returnReasonDetail: {
      type: String,
    },
    returnConditionAssurance: {
      type: Boolean,
      default: false,
    },
    returnImages: [{ type: String }],
    returnItems: [
      {
        product: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Product",
          required: true,
        },
        name: String,
        quantity: {
          type: Number,
          required: true,
          min: 1,
        },
        price: {
          type: Number,
          required: true,
        },
        variantSlot: String,
        itemIndex: {
          type: Number,
        },
        status: {
          type: String,
          enum: ["requested", "approved", "rejected", "returned"],
          default: "requested",
        },
      },
    ],
    returnRejectedReason: {
      type: String,
    },
    returnDeliveryBoy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Delivery",
    },
    // Return-pickup assignment workflow (mirrors deliverySearch*). Only
    // populated while `returnStatus === "return_pickup_assigned"` and the
    // pickup is in the broadcast / radius-expansion phase.
    returnSearchExpiresAt: Date,
    returnSearchMeta: {
      radiusMeters: { type: Number, default: 5000 },
      attempt: { type: Number, default: 1 },
      lastBroadcastAt: Date,
    },
    returnDeliveryCommission: {
      type: Number,
      default: 0,
    },
    returnRefundAmount: {
      type: Number,
      default: 0,
    },
    returnPickedAt: {
      type: Date,
    },
    returnDeliveredBackAt: {
      type: Date,
    },
    returnQcStatus: {
      type: String,
      enum: ["passed", "failed"],
    },
    returnQcAt: {
      type: Date,
    },
    returnQcBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
    },
    returnQcNote: {
      type: String,
    },
    returnPickupImages: [{ type: String }],
    returnPickupCondition: {
      type: String,
      enum: ["good", "damaged", "suspicious"],
    },
    returnPickupConditionNote: { type: String },
    returnDropVerifiedAt: { type: Date },
    returnDropVerifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Delivery",
    },
    refundIssuedAt: { type: Date },
    sellerPayoutReleasedAt: { type: Date },
    deliveryProofImages: [{ type: String }],
    otpValidatedAt: {
      type: Date,
    },
    otpValidationLocation: {
      lat: Number,
      lng: Number,
    },
    // Athreya Express: OTP the rider collects from the sender at the pickup
    // point, before the parcel leaves for the drop address.
    pickupOtpVerifiedAt: {
      type: Date,
    },
    pickupOtpValidationLocation: {
      lat: Number,
      lng: Number,
    },
    shopBillImage: {
      type: String,
      default: "",
    },
    orderType: {
      type: String,
      enum: ["regular", "custom_pickup", "whatsapp_order"],
      default: "regular",
    },
    parcelDetails: {
      type: String,
    },
    parcelImage: {
      type: String,
    },
    pickupType: {
      type: String,
      enum: ["pay_and_collect", "prepaid"],
    },
    billAmount: {
      type: Number,
      default: 0,
    },

    /* ===============================
       ATHREYA EXPRESS
       Set on orderType === "custom_pickup". These orders skip seller
       approval and broadcast straight to riders near `pickupAddress`.
    ================================ */
    expressService: {
      type: String,
      enum: [
        "home_to_home",
        "shop_to_home",
        "cargo_to_home",
        "rider_delivery",
        "whatsapp",
      ],
    },
    /* Shop to Home bookings from a listed shop: the shop must accept (ringing
       Accept/Reject + push) before riders are searched. Other express orders
       still go straight to riders. */
    requiresSellerAcceptance: {
      type: Boolean,
      default: false,
    },
    pickupAddress: {
      name: { type: String },
      phone: { type: String },
      address: { type: String },
      city: { type: String },
      landmark: { type: String },
      location: {
        lat: { type: Number },
        lng: { type: Number },
      },
    },
    expressMeta: {
      shopName: { type: String },
      shopLocality: { type: String },
      cargoPointName: { type: String },
      lrNumber: { type: String },
      originCity: { type: String },
      senderContact: { type: String },
      taskType: { type: String },
      instructions: { type: String },
      timing: { type: String, enum: ["instant", "scheduled"] },
      scheduledAt: { type: Date },
      parcelCategory: { type: String },
      parcelWeight: { type: String },
      senderName: { type: String },
      senderPhone: { type: String },
      receiverName: { type: String },
      receiverPhone: { type: String },
      // Items + weight (home_to_home, shop_to_home, cargo_to_home) and
      // estimated trip distance in km (rider_delivery).
      weight: { type: String },
      itemsCount: { type: String },
      distanceKm: { type: String },
    },
    /**
     * Fare breakdown frozen at placement from the admin-managed Athreya Express
     * fare table, so a later price change never rewrites what this customer
     * was quoted and charged.
     */
    expressFare: {
      baseFare: { type: Number },
      distanceFare: { type: Number },
      extraKm: { type: Number },
      weightBand: { type: String },
      weightSurcharge: { type: Number },
      serviceFee: { type: Number },
      nightCharge: { type: Number },
      surgeAmount: { type: Number },
      minimumFareTopUp: { type: Number },
      total: { type: Number },
      distanceKm: { type: Number },
    },
  },
  { timestamps: true },
);

orderSchema.index({ status: 1, seller: 1, deliveryBoy: 1, createdAt: -1 });
orderSchema.index({ customer: 1, status: 1, createdAt: -1 });
orderSchema.index({ status: 1, expiresAt: 1 });
orderSchema.index({ seller: 1, returnStatus: 1, returnRequestedAt: -1 });
orderSchema.index({ workflowStatus: 1, sellerPendingExpiresAt: 1 });
orderSchema.index({ workflowStatus: 1, deliverySearchExpiresAt: 1 });
orderSchema.index({ returnStatus: 1, returnSearchExpiresAt: 1 });
orderSchema.index({ deliveryBoy: 1, workflowStatus: 1 });
orderSchema.index({ paymentMode: 1, paymentStatus: 1, createdAt: -1 });
orderSchema.index({ orderStatus: 1, "settlementStatus.overall": 1, createdAt: -1 });
orderSchema.index({ seller: 1, "settlementStatus.sellerPayout": 1, status: 1 });
orderSchema.index({ deliveryBoy: 1, "settlementStatus.riderPayout": 1, status: 1 });
orderSchema.index(
  { customer: 1, "placement.idempotencyKey": 1, createdAt: -1 },
  {
    partialFilterExpression: {
      "placement.idempotencyKey": { $type: "string" },
    },
  },
);
orderSchema.index({ "stockReservation.status": 1, "stockReservation.expiresAt": 1 });
orderSchema.index({ checkoutGroupId: 1, createdAt: -1 });
orderSchema.index({ checkoutGroupId: 1, checkoutGroupIndex: 1 });
orderSchema.index(
  { orderType: 1, expressService: 1, createdAt: -1 },
  { partialFilterExpression: { orderType: "custom_pickup" } },
);
orderSchema.index(
  { "placement.idempotencyKeyExpiry": 1 },
  { 
    expireAfterSeconds: 0,
    partialFilterExpression: { "placement.idempotencyKeyExpiry": { $type: "date" } }
  }
);

orderSchema.pre('save', function(next) {
  if (!this.orderStatus) {
    this.orderStatus = this.status || "pending";
  }
  if (!this.status && this.orderStatus) {
    this.status = this.orderStatus;
  }
  if (this.status === "delivered" || this.orderStatus === "delivered" || this.workflowStatus === "DELIVERED") {
    if (!this.delivered_at) {
      this.delivered_at = new Date();
    }
    if (!this.deliveredAt) {
      this.deliveredAt = this.delivered_at;
    }
    this.return_eligible_until = new Date(this.delivered_at.getTime() + 2 * 60 * 60 * 1000);
  }
  if (!this.paymentMode) {
    const method = String(this.payment?.method || "").toLowerCase();
    this.paymentMode = method === "online" ? "ONLINE" : "COD";
  }
  if (!this.paymentStatus) {
    const paymentStatusLegacy = String(this.payment?.status || "").toLowerCase();
    if (this.paymentMode === "ONLINE") {
      this.paymentStatus = paymentStatusLegacy === "completed" ? "PAID" : "CREATED";
    } else {
      this.paymentStatus = paymentStatusLegacy === "completed" ? "CASH_COLLECTED" : "PENDING_CASH_COLLECTION";
    }
  }
  if (!this.settlementStatus?.overall) {
    this.settlementStatus = {
      ...(this.settlementStatus || {}),
      overall: this.settlementStatus?.overall || "PENDING",
      sellerPayout: this.settlementStatus?.sellerPayout || "PENDING",
      riderPayout: this.settlementStatus?.riderPayout || "PENDING",
      adminEarningCredited: Boolean(this.settlementStatus?.adminEarningCredited),
      reconciledAt: this.settlementStatus?.reconciledAt || null,
    };
  }
  if (!this.deliveryPartner && this.deliveryBoy) {
    this.deliveryPartner = this.deliveryBoy;
  }
  if (!this.deliveryBoy && this.deliveryPartner) {
    this.deliveryBoy = this.deliveryPartner;
  }
  if (!this.customer) {
    const error = new Error('Order must have a valid customer reference');
    error.name = 'ValidationError';
    return next(error);
  }
  next();
});

// Phase 4 P4-1: keep legacy mirror fields in sync on every findOneAndUpdate.
//
// The Order document has two parallel representations:
//   - Canonical: `paymentStatus`, `orderStatus`, `paymentMode`
//   - Legacy:    `payment.status`, `payment.method`, `status`
//
// The `pre('save')` hook below handles document-style saves, but a direct
// `Order.findOneAndUpdate({_id}, { $set: { paymentStatus: "PAID" }})` would
// previously leave `payment.status: "pending"` — drift accumulates.
//
// This hook normalises ANY findOneAndUpdate / updateOne / updateMany that
// hits the schema with a $set on a canonical field. It NEVER overrides an
// explicit legacy-field write — if the caller already supplied both, we
// respect their intent.
const PAYMENT_STATUS_TO_LEGACY = {
  PAID: "completed",
  CASH_COLLECTED: "completed",
  COD_RECONCILED: "completed",
  REFUNDED: "refunded",
  FAILED: "failed",
};

function deriveLegacyPaymentStatus(canonical) {
  return PAYMENT_STATUS_TO_LEGACY[canonical] || "pending";
}

function mirrorCanonicalToLegacy(update) {
  if (!update || typeof update !== "object") return;
  const set = update.$set || update;
  if (!set || typeof set !== "object") return;

  // status ↔ orderStatus mirror (both are user-facing).
  if (set.status && set.orderStatus == null) {
    set.orderStatus = set.status;
  }
  if (set.orderStatus && set.status == null) {
    set.status = set.orderStatus;
  }

  if (set.status === "delivered" || set.orderStatus === "delivered" || set.workflowStatus === "DELIVERED") {
    if (set.delivered_at == null) {
      const now = new Date();
      set.delivered_at = now;
      set.deliveredAt = now;
      set.return_eligible_until = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    }
  }

  // paymentStatus → payment.status (legacy nested doc).
  if (set.paymentStatus && set["payment.status"] == null) {
    set["payment.status"] = deriveLegacyPaymentStatus(set.paymentStatus);
  }

  // paymentMode → payment.method (legacy nested doc). The legacy enum
  // values are "cash" / "online" / "wallet"; we never derive "wallet"
  // automatically (it is set explicitly by the wallet-payment flow).
  if (set.paymentMode && set["payment.method"] == null) {
    set["payment.method"] = set.paymentMode === "ONLINE" ? "online" : "cash";
  }

  // deliveryBoy ↔ deliveryPartner mirror (Phase 4 P4-9 prep).
  if (set.deliveryBoy && set.deliveryPartner == null) {
    set.deliveryPartner = set.deliveryBoy;
  }
  if (set.deliveryPartner && set.deliveryBoy == null) {
    set.deliveryBoy = set.deliveryPartner;
  }

  // Re-attach if we were mutating a $set wrapper.
  if (update.$set) update.$set = set;
}

orderSchema.pre('findOneAndUpdate', function(next) {
  const update = this.getUpdate() || {};
  if (update.$unset && update.$unset.customer) {
    const error = new Error('Cannot unset customer field from order');
    error.name = 'ValidationError';
    return next(error);
  }
  if (update.$set && update.$set.customer === null) {
    const error = new Error('Cannot set customer field to null');
    error.name = 'ValidationError';
    return next(error);
  }
  mirrorCanonicalToLegacy(update);
  next();
});

// Phase 4 P4-1: same mirror for updateOne / updateMany.
function preUpdateMirror(next) {
  const update = this.getUpdate() || {};
  mirrorCanonicalToLegacy(update);
  next();
}
orderSchema.pre('updateOne', preUpdateMirror);
orderSchema.pre('updateMany', preUpdateMirror);

export default mongoose.model("Order", orderSchema);
