import {
  NOTIFICATION_EVENTS,
  NOTIFICATION_ROLES,
  ROLE_TO_RECIPIENT_MODEL,
} from "./notification.constants.js";

function normalizeId(value) {
  if (!value) return null;
  if (typeof value === "object" && value._id) {
    return String(value._id);
  }
  return String(value);
}

function normalizeIdList(value) {
  if (Array.isArray(value)) {
    return value.map(normalizeId).filter(Boolean);
  }
  const single = normalizeId(value);
  return single ? [single] : [];
}

/** "New Order" -> "New Order: Home to Home" when the order type is known. */
function withOrderType(title, payload) {
  const label = String(payload?.orderTypeLabel || "").trim();
  return label ? `${title}: ${label}` : title;
}

function truncateText(text, maxLen = 140) {
  const value = String(text || "").trim();
  if (!value) return "";
  if (value.length <= maxLen) return value;
  return `${value.slice(0, Math.max(0, maxLen - 3))}...`;
}

const LIVE_SITE_URL = "https://athreyadelivery.com";

function isLocalAddress(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url);
}

/**
 * Website address put in notification links. A phone can never open
 * "localhost", so if FRONTEND_URL is missing or still the development value,
 * the live site is used: otherwise tapping an alert opened a dead page instead
 * of the order's Accept / Reject pop-up.
 */
export function getFrontendBaseUrl() {
  const usable = [process.env.FRONTEND_URL, process.env.WEB_APP_URL]
    .map((url) => String(url || "").trim().replace(/\/+$/, ""))
    .find((url) => url && !isLocalAddress(url));
  return usable || LIVE_SITE_URL;
}

function buildOrderLink(orderId, role) {
  const id = String(orderId || "").trim();
  const baseUrl = getFrontendBaseUrl();
  if (role === NOTIFICATION_ROLES.SELLER) return `${baseUrl}/seller/orders`;
  if (role === NOTIFICATION_ROLES.ADMIN) return `${baseUrl}/admin/orders/all`;
  if (role === NOTIFICATION_ROLES.DELIVERY) {
    return id ? `${baseUrl}/delivery/order-details/${encodeURIComponent(id)}` : `${baseUrl}/delivery/dashboard`;
  }
  if (!id) return `${baseUrl}/orders`;
  return `${baseUrl}/orders/${encodeURIComponent(id)}`;
}

function buildCustomerSupportLink(ticketId) {
  const baseUrl = getFrontendBaseUrl();
  const id = String(ticketId || "").trim();
  return id ? `${baseUrl}/support?ticketId=${encodeURIComponent(id)}` : `${baseUrl}/support`;
}

function buildAdminSupportLink(ticketId) {
  const baseUrl = getFrontendBaseUrl();
  const id = String(ticketId || "").trim();
  return id
    ? `${baseUrl}/admin/support-tickets?ticketId=${encodeURIComponent(id)}`
    : `${baseUrl}/admin/support-tickets`;
}

function buildAdminProductReviewLink() {
  return `${getFrontendBaseUrl()}/admin/products?approvalStatus=pending`;
}

function buildSellerInventoryLink(productId) {
  const baseUrl = getFrontendBaseUrl();
  const id = String(productId || "").trim();
  return id
    ? `${baseUrl}/seller/inventory?productId=${encodeURIComponent(id)}`
    : `${baseUrl}/seller/inventory`;
}

const rupees = (amount) =>
  `₹${Math.abs(Number(amount) || 0).toLocaleString("en-IN")}`;

/** Wording of the rider's money alerts (cash deposit, payment, withdrawal). */
function riderPaymentText(payload = {}) {
  const amount = rupees(payload.amount);
  const reason = String(payload.reason || "").trim();
  if (payload.kind === "cash") {
    return {
      title: "Cash Settled",
      body: `Admin has collected ${amount} cash from you. Your balance is updated.`,
    };
  }
  if (payload.kind === "withdrawal") {
    const status = String(payload.status || "").toLowerCase();
    if (status === "settled") {
      return { title: "Withdrawal Paid", body: `Your withdrawal of ${amount} has been paid.` };
    }
    if (status === "failed") {
      return {
        title: "Withdrawal Rejected",
        body: `Your withdrawal of ${amount} was not approved.${reason ? ` ${reason}` : ""}`,
      };
    }
    return { title: "Withdrawal Processing", body: `Your withdrawal of ${amount} is being processed.` };
  }
  return { title: "Payment Settled", body: `Your payment of ${amount} has been settled.` };
}

/** The page of the rider app where this alert's action is. */
function buildRiderLink(eventType, payload, orderId) {
  const app = `${getFrontendBaseUrl()}/delivery`;
  switch (eventType) {
    // Not accepted yet: the dashboard shows the Accept / Reject pop-up.
    case NOTIFICATION_EVENTS.NEW_DELIVERY_BROADCAST:
      return orderId ? `${app}/dashboard?offer=${encodeURIComponent(orderId)}` : `${app}/dashboard`;
    case NOTIFICATION_EVENTS.NEW_RETURN_BROADCAST:
      return orderId
        ? `${app}/dashboard?offer=${encodeURIComponent(orderId)}&kind=return`
        : `${app}/dashboard`;
    // Tasks a shop gave to one rider are accepted on the tasks page.
    case NOTIFICATION_EVENTS.RETURN_PICKUP_ASSIGNED:
      return payload.taskId ? `${app}/return-tasks` : buildOrderLink(orderId, NOTIFICATION_ROLES.DELIVERY);
    case NOTIFICATION_EVENTS.CANCELLATION_PICKUP_ASSIGNED:
      return `${app}/return-tasks?type=cancellation`;
    case NOTIFICATION_EVENTS.DELIVERY_UNASSIGNED:
      return `${app}/dashboard`;
    default:
      return buildOrderLink(orderId, NOTIFICATION_ROLES.DELIVERY);
  }
}

function eventDefinition(eventType) {
  switch (eventType) {
    case NOTIFICATION_EVENTS.ORDER_PLACED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Order Placed",
        body: () => "Your order has been placed successfully.",
      };
    case NOTIFICATION_EVENTS.PAYMENT_SUCCESS:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Payment Successful",
        body: () => "Payment received for your order.",
      };
    case NOTIFICATION_EVENTS.ORDER_CONFIRMED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Order Confirmed",
        body: () => "Seller has confirmed your order.",
      };
    case NOTIFICATION_EVENTS.ORDER_PACKED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Order Packed",
        body: () => "Your order is packed and ready.",
      };
    case NOTIFICATION_EVENTS.OUT_FOR_DELIVERY:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Out For Delivery",
        body: () => "Your order is on the way.",
      };
    case NOTIFICATION_EVENTS.ORDER_DELIVERED:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.CUSTOMER,
            recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
            title: () => "Order Delivered",
            body: () => "Your order has been delivered.",
          },
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => normalizeIdList(payload.sellerId),
            title: () => "Order Delivered ✅",
            body: (payload) =>
              payload.orderId
                ? `Order #${payload.orderId} has been delivered to the customer.`
                : "Your order has been delivered to the customer.",
          },
          {
            role: NOTIFICATION_ROLES.DELIVERY,
            recipientIds: (payload) => normalizeIdList(payload.deliveryId),
            title: () => "Delivery Completed! 🏁",
            body: (payload) =>
              payload.orderId
                ? `You have successfully delivered order #${payload.orderId}.`
                : "Delivery completed successfully.",
          },
        ],
      };
    case NOTIFICATION_EVENTS.ORDER_CANCELLED:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.CUSTOMER,
            recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
            title: () => "Order Cancelled",
            body: (payload) => payload.customerMessage || "Your order has been cancelled.",
          },
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => normalizeIdList(payload.sellerId || payload.sellerIds),
            title: () => "Order Cancelled",
            body: (payload) =>
              payload.sellerMessage ||
              (payload.orderId
                ? `Order #${payload.orderId} has been cancelled.`
                : "An order has been cancelled."),
          },
          {
            // The rider already on this order — so it doesn't just vanish
            // from their screen without a word.
            role: NOTIFICATION_ROLES.DELIVERY,
            recipientIds: (payload) => normalizeIdList(payload.deliveryId),
            title: () => "Order Cancelled",
            body: (payload) =>
              payload.orderId
                ? `Order #${payload.orderId} was cancelled. You don't need to pick it up or deliver it.`
                : "An order you accepted was cancelled.",
          },
        ],
      };
    case NOTIFICATION_EVENTS.REFUND_INITIATED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Refund Initiated",
        body: () => "Refund has been initiated for your order.",
      };
    case NOTIFICATION_EVENTS.REFUND_COMPLETED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) => normalizeIdList(payload.userId || payload.customerId),
        title: () => "Refund Completed",
        body: () => "Refund has been completed.",
      };
    case NOTIFICATION_EVENTS.NEW_ORDER:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) =>
          normalizeIdList(payload.sellerId || payload.sellerIds),
        title: (payload) => withOrderType("New Order", payload),
        body: (payload) =>
          payload.orderId
            ? `New order #${payload.orderId} received.`
            : "You have received a new order.",
      };
    case NOTIFICATION_EVENTS.DELIVERY_ASSIGNED:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: (payload) => withOrderType("Delivery Assigned", payload),
        body: (payload) =>
          payload.orderId
            ? `You have been assigned order #${payload.orderId}.`
            : "A new delivery has been assigned to you.",
      };
    case NOTIFICATION_EVENTS.NEW_DELIVERY_BROADCAST:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryIds),
        title: (payload) => withOrderType("New Delivery Request", payload),
        body: (payload) =>
          payload.orderId
            ? `New order #${payload.orderId} is available nearby.`
            : "A new delivery request is available nearby.",
      };
    case NOTIFICATION_EVENTS.ORDER_READY:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: () => "Order Ready",
        body: (payload) =>
          payload.orderId
            ? `Order #${payload.orderId} is ready for pickup.`
            : "An order is ready for pickup.",
      };
    // ── Return Workflow Events ──────────────────────────────────────────────
    case NOTIFICATION_EVENTS.RETURN_REQUESTED:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: () => "Return Request Received",
        body: (payload) =>
          payload.orderId
            ? `Customer has requested a return for order #${payload.orderId}.`
            : "A new return request has been received.",
      };
    case NOTIFICATION_EVENTS.RETURN_APPROVED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "Return Approved ✅",
        body: (payload) =>
          payload.orderId
            ? `Your return request for order #${payload.orderId} has been approved. A delivery partner will collect the product.`
            : "Your return request has been approved.",
      };
    case NOTIFICATION_EVENTS.RETURN_REJECTED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "Return Request Rejected",
        body: (payload) =>
          `Your return request for order #${payload.orderId || ""} was rejected.${
            payload.data?.reason ? " Reason: " + payload.data.reason : ""
          }`,
      };
    case NOTIFICATION_EVENTS.NEW_RETURN_BROADCAST:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryIds),
        title: () => "New Return Pickup Task 📦",
        body: (payload) =>
          payload.orderId
            ? `Return pickup for order #${payload.orderId} is available nearby.`
            : "A new return pickup task is available nearby.",
      };
    case NOTIFICATION_EVENTS.RETURN_PICKUP_ASSIGNED:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: () => "Return Pickup Assigned",
        body: (payload) =>
          `Return pickup for order #${payload.orderId || ""}.${
            payload.data?.commission
              ? " Commission: ₹" + payload.data.commission + "."
              : ""
          } Check app for details.`,
      };
    case NOTIFICATION_EVENTS.CANCELLATION_PICKUP_ASSIGNED:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: () => "Cancelled Order Pickup Assigned",
        body: (payload) =>
          `Collect the cancelled order${payload.orderId ? ` #${payload.orderId}` : ""} from the customer and return it to the shop. Open the app to accept.`,
      };
    case NOTIFICATION_EVENTS.DELIVERY_UNASSIGNED:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: (payload) =>
          payload.kind === "return"
            ? "Return Pickup Removed"
            : payload.kind === "cancellation"
              ? "Cancelled Order Pickup Removed"
              : "Order Removed",
        body: (payload) => {
          const order = payload.orderId ? `Order #${payload.orderId}` : "This task";
          return payload.reason === "timeout"
            ? `${order} was taken back because it was not accepted in time.`
            : `${order} was given to another delivery partner. You don't need to go.`;
        },
      };
    case NOTIFICATION_EVENTS.DELIVERY_PAYMENT_UPDATED:
      return {
        role: NOTIFICATION_ROLES.DELIVERY,
        recipientIds: (payload) => normalizeIdList(payload.deliveryId),
        title: (payload) => riderPaymentText(payload).title,
        body: (payload) => riderPaymentText(payload).body,
      };
    case NOTIFICATION_EVENTS.RETURN_PICKUP_OTP:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "Your Return Pickup OTP 🔐",
        body: (payload) =>
          payload.data?.otp
            ? `Your return pickup OTP is ${payload.data.otp}. Share this with the delivery partner. Valid for 10 mins.`
            : "Your return pickup OTP has been sent.",
      };
    case NOTIFICATION_EVENTS.PICKUP_OTP:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "Your Pickup OTP 🔐",
        body: (payload) =>
          payload.data?.otp
            ? `Your pickup OTP for order #${payload.orderId} is ${payload.data.otp}. Share it with the delivery partner only when they collect your parcel.`
            : "Your pickup OTP has been generated. Open the app to view it.",
      };
    case NOTIFICATION_EVENTS.DELIVERY_OTP:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "Your Delivery OTP 🔐",
        body: (payload) =>
          payload.data?.otp
            ? `Your delivery partner is nearby. Delivery OTP for order #${payload.orderId} is ${payload.data.otp}. Share it only when you receive your order.`
            : "Your delivery OTP has been generated. Open the app to view it.",
      };
    case NOTIFICATION_EVENTS.CANCELLATION_PICKUP_OTP:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "Your Cancellation Pickup OTP 🔐",
        body: (payload) =>
          payload.data?.otp
            ? `Your cancellation pickup OTP for order #${payload.orderId} is ${payload.data.otp}. Share it with the delivery partner when they collect the item.`
            : "Your cancellation pickup OTP has been generated. Open the app to view it.",
      };
    case NOTIFICATION_EVENTS.CANCELLATION_DROP_OTP:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: () => "Cancellation Drop OTP 🔐",
        body: (payload) =>
          payload.data?.otp
            ? `Cancellation drop OTP for order #${payload.orderId}: ${payload.data.otp}. Share with the delivery partner to confirm receipt.`
            : "A cancellation drop OTP has been generated.",
      };
    case NOTIFICATION_EVENTS.RETURN_DROP_OTP:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: () => "Return Drop OTP 🔐",
        body: (payload) =>
          payload.data?.otp
            ? `Return drop OTP for order #${payload.orderId}: ${payload.data.otp}. Share with delivery partner.`
            : "A return drop OTP has been generated.",
      };
    case NOTIFICATION_EVENTS.RETURN_COMPLETED:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: () => "Product Returned to Store",
        body: (payload) =>
          `Product for order #${payload.orderId || ""} has been returned. Admin QC is pending.`,
      };
    case NOTIFICATION_EVENTS.RETURN_QC_PASSED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "QC Passed — Refund Initiated 💸",
        body: (payload) =>
          `Quality check passed for order #${payload.orderId || ""}. Refund of ₹${
            payload.data?.refundAmount || 0
          } credited to your wallet.`,
      };
    case NOTIFICATION_EVENTS.RETURN_QC_FAILED:
      return {
        role: NOTIFICATION_ROLES.CUSTOMER,
        recipientIds: (payload) =>
          normalizeIdList(payload.customerId || payload.userId),
        title: () => "QC Failed — No Refund",
        body: (payload) =>
          `Quality check failed for order #${payload.orderId || ""}. No refund will be issued.${
            payload.data?.note ? " Note: " + payload.data.note : ""
          }`,
      };
    case NOTIFICATION_EVENTS.SUPPORT_TICKET_MESSAGE:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.ADMIN,
            recipientIds: (payload) => {
              const fromRole = String(payload.fromRole || "").toLowerCase();
              if (fromRole === "admin") return [];
              return normalizeIdList(payload.adminIds);
            },
            title: (payload) => {
              const name = String(payload.userName || "Customer").trim() || "Customer";
              return `Support message from ${name}`;
            },
            body: (payload) => truncateText(payload.messageText || "New message"),
          },
          {
            role: NOTIFICATION_ROLES.CUSTOMER,
            recipientIds: (payload) => {
              const fromRole = String(payload.fromRole || "").toLowerCase();
              const recipientRole = String(payload.recipientRole || payload.userType || "customer").toLowerCase();
              if (fromRole !== "admin" || !["customer", "user"].includes(recipientRole)) return [];
              return normalizeIdList(payload.userId || payload.customerId);
            },
            title: () => "Support reply",
            body: (payload) => truncateText(payload.messageText || "New message"),
          },
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => String(payload.fromRole || "").toLowerCase() === "admin" && String(payload.recipientRole || payload.userType || "").toLowerCase() === "seller" ? normalizeIdList(payload.userId) : [],
            title: () => "Support reply",
            body: (payload) => truncateText(payload.messageText || "New message"),
          },
          {
            role: NOTIFICATION_ROLES.DELIVERY,
            recipientIds: (payload) => ["delivery", "delivery_boy", "rider"].includes(String(payload.recipientRole || payload.userType || "").toLowerCase()) && String(payload.fromRole || "").toLowerCase() === "admin" ? normalizeIdList(payload.userId) : [],
            title: () => "Support reply",
            body: (payload) => truncateText(payload.messageText || "New message"),
          },
        ],
      };
    case NOTIFICATION_EVENTS.LOW_STOCK_ALERT:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: (payload) => {
          const productName = String(payload.productName || "Product").trim() || "Product";
          return `${productName} is running low`;
        },
        body: (payload) => {
          const variantName = String(payload.variantName || "").trim();
          const currentStock = Number(payload.currentStock || 0);
          const itemLabel = variantName ? `${variantName}` : "this item";
          return `Only ${currentStock} left for ${itemLabel}. Restock soon.`;
        },
      };
    case NOTIFICATION_EVENTS.PRODUCT_SUBMITTED_FOR_REVIEW:
      return {
        multi: true,
        definitions: [
          {
            role: NOTIFICATION_ROLES.ADMIN,
            recipientIds: (payload) => normalizeIdList(payload.adminIds),
            title: () => "Product Waiting for Review",
            body: (payload) => `${payload.productName || "A product"} was submitted for review.`,
          },
          {
            role: NOTIFICATION_ROLES.SELLER,
            recipientIds: (payload) => normalizeIdList(payload.sellerId),
            title: () => "Product Submitted for Review",
            body: (payload) => `${payload.productName || "Your product"} is waiting for admin review.`,
          },
        ],
      };
    case NOTIFICATION_EVENTS.PRODUCT_REVIEWED:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: (payload) => String(payload.approvalStatus).toLowerCase() === "approved" ? "Product Approved" : "Product Needs Changes",
        body: (payload) => {
          const note = String(payload.approvalNote || "").trim();
          return String(payload.approvalStatus).toLowerCase() === "approved"
            ? `${payload.productName || "Your product"} has been approved and is ready to sell.`
            : `${payload.productName || "Your product"} was not approved.${note ? ` Admin note: ${note}` : " Update it and submit it for review again."}`;
        },
      };
    case NOTIFICATION_EVENTS.SELLER_APPLICATION_SUBMITTED:
      return {
        role: NOTIFICATION_ROLES.ADMIN,
        recipientIds: (payload) => normalizeIdList(payload.adminIds),
        title: () => "Seller Application Waiting for Review",
        body: (payload) => `${payload.sellerName || "A seller"} submitted an application for ${payload.shopName || "a store"}.`,
      };
    case NOTIFICATION_EVENTS.SELLER_APPLICATION_REVIEWED:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: (payload) => String(payload.applicationStatus).toLowerCase() === "approved" ? "Seller Application Approved" : "Seller Application Needs Changes",
        body: (payload) => String(payload.applicationStatus).toLowerCase() === "approved"
          ? "Your seller application has been approved. You can now access your seller dashboard."
          : `Your seller application was not approved.${payload.reason ? ` Admin note: ${payload.reason}` : " Please contact support for details."}`,
      };
    case NOTIFICATION_EVENTS.SELLER_WITHDRAWAL_UPDATED:
      return {
        role: NOTIFICATION_ROLES.SELLER,
        recipientIds: (payload) => normalizeIdList(payload.sellerId),
        title: (payload) => `Withdrawal ${String(payload.status || "updated").toLowerCase()}`,
        body: (payload) => `Your withdrawal of ₹${Number(payload.amount || 0).toLocaleString("en-IN")} is ${String(payload.status || "updated").toLowerCase()}.${payload.reason ? ` ${payload.reason}` : ""}`,
      };
    default:
      return null;
  }
}

function eventData(eventType, payload = {}, role) {
  if (eventType === NOTIFICATION_EVENTS.LOW_STOCK_ALERT) {
    const productId = String(payload.productId || "").trim() || undefined;
    return {
      eventType,
      productId,
      currentStock: Number(payload.currentStock || 0),
      threshold: Number(payload.threshold || 0),
      variantSku: String(payload.variantSku || "").trim() || undefined,
      variantName: String(payload.variantName || "").trim() || undefined,
      imageUrl: String(payload.imageUrl || "").trim() || undefined,
      link: buildSellerInventoryLink(productId),
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.SUPPORT_TICKET_MESSAGE) {
    const ticketId = String(payload.ticketId || "").trim() || undefined;
    const link =
      role === NOTIFICATION_ROLES.ADMIN
        ? buildAdminSupportLink(ticketId)
        : role === NOTIFICATION_ROLES.SELLER
          ? `${getFrontendBaseUrl()}/seller/profile?ticketId=${encodeURIComponent(ticketId || "")}`
          : role === NOTIFICATION_ROLES.DELIVERY
            ? `${getFrontendBaseUrl()}/delivery/profile/help-support?ticketId=${encodeURIComponent(ticketId || "")}`
            : buildCustomerSupportLink(ticketId);

    return {
      eventType,
      ticketId,
      link,
      ...(payload.data || {}),
    };
  }

  if ([NOTIFICATION_EVENTS.PRODUCT_SUBMITTED_FOR_REVIEW, NOTIFICATION_EVENTS.PRODUCT_REVIEWED].includes(eventType)) {
    const productId = String(payload.productId || "").trim() || undefined;
    const baseUrl = getFrontendBaseUrl();
    return {
      eventType,
      productId,
      approvalStatus: payload.approvalStatus,
      approvalNote: payload.approvalNote || "",
      link: role === NOTIFICATION_ROLES.ADMIN
        ? buildAdminProductReviewLink()
        : productId
          ? `${baseUrl}/seller/products?productId=${encodeURIComponent(productId)}`
          : `${baseUrl}/seller/products`,
      ...(payload.data || {}),
    };
  }

  if ([NOTIFICATION_EVENTS.SELLER_APPLICATION_SUBMITTED, NOTIFICATION_EVENTS.SELLER_APPLICATION_REVIEWED].includes(eventType)) {
    const baseUrl = getFrontendBaseUrl();
    return {
      eventType,
      applicationStatus: payload.applicationStatus,
      link: role === NOTIFICATION_ROLES.ADMIN
        ? `${baseUrl}/admin/sellers/pending`
        : `${baseUrl}/seller/pending-approval`,
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.SELLER_WITHDRAWAL_UPDATED) {
    return {
      eventType,
      transactionId: String(payload.transactionId || "").trim() || undefined,
      status: payload.status,
      link: `${getFrontendBaseUrl()}/seller/withdrawals`,
      ...(payload.data || {}),
    };
  }

  if (eventType === NOTIFICATION_EVENTS.DELIVERY_PAYMENT_UPDATED) {
    const page =
      payload.kind === "cash" ? "cod-cash" : payload.kind === "withdrawal" ? "profile/withdrawals" : "earnings";
    return {
      eventType,
      transactionId: String(payload.transactionId || "").trim() || undefined,
      status: payload.status,
      link: `${getFrontendBaseUrl()}/delivery/${page}`,
      ...(payload.data || {}),
    };
  }

  const orderId = String(payload.orderId || "").trim() || undefined;
  const checkoutGroupId = String(payload.checkoutGroupId || "").trim() || undefined;
  const isSellerReturn = role === NOTIFICATION_ROLES.SELLER && [
    NOTIFICATION_EVENTS.RETURN_REQUESTED,
    NOTIFICATION_EVENTS.RETURN_DROP_OTP,
    NOTIFICATION_EVENTS.RETURN_COMPLETED,
  ].includes(eventType);
  return {
    eventType,
    orderId,
    orderTypeLabel: payload.orderTypeLabel || undefined,
    checkoutGroupId,
    link: isSellerReturn
      ? `${getFrontendBaseUrl()}/seller/returns`
      : role === NOTIFICATION_ROLES.DELIVERY
        ? buildRiderLink(eventType, payload, orderId)
        // New order for the shop: open its Accept / Decline pop-up.
        : eventType === NOTIFICATION_EVENTS.NEW_ORDER && role === NOTIFICATION_ROLES.SELLER && orderId
          ? `${getFrontendBaseUrl()}/seller/orders?offer=${encodeURIComponent(orderId)}`
          : buildOrderLink(orderId, role),
    ...(payload.data || {}),
  };
}

export function buildNotification(eventType, payload = {}) {
  const result = eventDefinition(eventType);
  if (!result) return [];

  const definitions = result.multi ? result.definitions : [result];
  const notifications = [];

  for (const def of definitions) {
    const recipientIds = def.recipientIds(payload);
    if (!recipientIds.length) continue;

    const role = def.role;
    const title = def.title(payload);
    const body = def.body(payload);
    const data = eventData(eventType, payload, role);

    recipientIds.forEach((recipientId) => {
      notifications.push({
        userId: recipientId,
        role,
        recipient: recipientId,
        recipientModel: ROLE_TO_RECIPIENT_MODEL[role],
        type: eventType,
        title,
        body,
        message: body,
        data,
        channel: "push",
        provider: "fcm",
      });
    });
  }

  return notifications;
}

export default {
  buildNotification,
};
