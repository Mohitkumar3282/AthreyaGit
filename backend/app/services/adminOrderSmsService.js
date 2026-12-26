import Setting from "../models/setting.js";
import Admin from "../models/admin.js";
import Customer from "../models/customer.js";
import logger from "./logger.js";
import { sendSmsIndiaHubMessage } from "./smsIndiaHubService.js";
import { normalizeMobile } from "../utils/smsHelpers.js";
import { useRealSMS } from "../utils/otp.js";
import { getOrderTypeLabel } from "../utils/orderTypeLabel.js";

const DEFAULT_TEMPLATE =
  "New {{TYPE}} Order #{{ORDER_ID}}! {{CUSTOMER_NAME}} ({{CUSTOMER_PHONE}}), Rs.{{AMOUNT}} ({{PAYMENT_MODE}}). Check Admin Panel.";

const DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;
const sentOrders = new Map();

function pruneSentOrders(now = Date.now()) {
  if (sentOrders.size < 500) return;
  for (const [key, expiresAt] of sentOrders.entries()) {
    if (expiresAt <= now) sentOrders.delete(key);
  }
}

export function parsePhoneList(raw) {
  if (!raw) return [];
  const parts = Array.isArray(raw) ? raw : String(raw).split(/[,;\s]+/);
  const seen = new Set();
  const phones = [];
  for (const part of parts) {
    const digits = normalizeMobile(part);
    if (digits.length === 10 && !seen.has(digits)) {
      seen.add(digits);
      phones.push(digits);
    }
  }
  return phones;
}

export function resolveAdminSmsRecipients({ settings = null, env = process.env, adminDoc = null } = {}) {
  const candidates = [
    settings?.adminOrderSmsNumber,
    env?.ADMIN_ORDER_SMS_PHONE,
    settings?.supportPhone,
    settings?.whatsappNumber,
    adminDoc?.phone,
  ];
  for (const candidate of candidates) {
    const parsed = parsePhoneList(candidate);
    if (parsed.length > 0) return parsed;
  }
  return [];
}

function sanitizeText(value, maxLen = 30) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function buildAdminOrderSmsMessage(order = {}, customer = null, env = process.env) {
  const template = String(env?.ADMIN_ORDER_SMS_TEMPLATE_TEXT || DEFAULT_TEMPLATE);
  const appName = sanitizeText(env?.APP_NAME || "Athreya", 20);
  const orderId = sanitizeText(order?.orderId || "NEW", 24);
  const typeLabel = sanitizeText(getOrderTypeLabel(order) || "Order", 18);

  const rawName =
    order?.address?.name ||
    order?.expressMeta?.senderName ||
    customer?.name ||
    "Customer";
  const customerName = sanitizeText(rawName, 20) || "Customer";

  const rawPhone =
    normalizeMobile(order?.address?.phone) ||
    normalizeMobile(order?.expressMeta?.senderPhone) ||
    normalizeMobile(customer?.phone) ||
    "N/A";
  const customerPhone = rawPhone || "N/A";

  const rawTotal =
    order?.pricing?.total ??
    order?.paymentBreakdown?.grandTotal ??
    order?.totalAmount ??
    0;
  const amount = Math.max(0, Math.round(Number(rawTotal) || 0));
  const paymentMode =
    String(order?.paymentMode || "COD").toUpperCase() === "ONLINE" ? "ONLINE" : "COD";

  const rendered = template
    .replace(/\{\{ORDER_ID\}\}/g, orderId)
    .replace(/\{\{TYPE\}\}/g, typeLabel)
    .replace(/\{\{CUSTOMER_NAME\}\}/g, customerName)
    .replace(/\{\{CUSTOMER_PHONE\}\}/g, customerPhone)
    .replace(/\{\{AMOUNT\}\}/g, String(amount))
    .replace(/\{\{PAYMENT_MODE\}\}/g, paymentMode)
    .replace(/\{\{APP_NAME\}\}/g, appName);

  // Keep SMS compact (single standard GSM segment when using default template).
  return rendered.slice(0, 160);
}

async function resolveCustomerContact(order) {
  const hasPhone = normalizeMobile(order?.address?.phone).length === 10;
  const hasName = String(order?.address?.name || "").trim().length > 0;
  if (hasPhone && hasName) {
    return { name: order.address.name, phone: order.address.phone };
  }
  const customerId = order?.customer?._id || order?.customer;
  if (!customerId) return null;
  if (typeof order?.customer === "object" && (order.customer.name || order.customer.phone)) {
    return { name: order.customer.name, phone: order.customer.phone };
  }
  try {
    return await Customer.findById(customerId).select("name phone").lean();
  } catch {
    return null;
  }
}

export async function notifyAdminNewOrderSms(order, options = {}) {
  const orderId = String(order?.orderId || "").trim();
  if (!orderId) {
    return { sent: false, reason: "missing_order_id" };
  }

  try {
    // Env-level kill switch.
    if (String(process.env.ADMIN_ORDER_SMS_ENABLED || "").toLowerCase() === "false") {
      return { sent: false, reason: "disabled_by_env" };
    }

    const now = Date.now();
    pruneSentOrders(now);
    const existingExpiry = sentOrders.get(orderId);
    if (!options.skipDedupe && existingExpiry && existingExpiry > now) {
      return { sent: false, reason: "duplicate" };
    }

    const settings = await Setting.findOne({
      $or: [{ tenantId: null }, { tenantId: { $exists: false } }],
    })
      .select("adminOrderSmsEnabled adminOrderSmsNumber supportPhone whatsappNumber")
      .lean();

    if (settings?.adminOrderSmsEnabled === false) {
      return { sent: false, reason: "disabled_by_settings" };
    }

    let adminDoc = null;
    const preRecipients = resolveAdminSmsRecipients({ settings, env: process.env });
    if (preRecipients.length === 0) {
      adminDoc = await Admin.findOne({ phone: { $exists: true, $ne: "" } })
        .select("phone")
        .lean();
    }

    const recipients = resolveAdminSmsRecipients({
      settings,
      env: process.env,
      adminDoc,
    });
    if (recipients.length === 0) {
      logger.warn("Admin order alert SMS skipped: no admin mobile number configured", {
        scope: "adminOrderSms",
        orderId,
      });
      return { sent: false, reason: "no_recipient" };
    }

    const customer = await resolveCustomerContact(order);
    const message = buildAdminOrderSmsMessage(order, customer, process.env);

    // Reserve dedupe key before sending to avoid concurrent double-sends.
    sentOrders.set(orderId, now + DEDUPE_TTL_MS);

    if (!useRealSMS()) {
      logger.info("[Mock] Admin order alert SMS", {
        scope: "adminOrderSms",
        orderId,
        recipients,
        message,
      });
      return { sent: false, mocked: true, recipients, message };
    }

    const dltTemplateId = String(process.env.ADMIN_ORDER_SMS_DLT_TEMPLATE_ID || "").trim();
    const results = [];
    for (const phone of recipients) {
      try {
        await sendSmsIndiaHubMessage({
          phone,
          message,
          dltTemplateId,
        });
        results.push({ phone, ok: true });
      } catch (err) {
        logger.error("Failed to send admin order alert SMS", {
          scope: "adminOrderSms",
          orderId,
          phone: `******${phone.slice(-4)}`,
          providerCode: err?.providerCode || null,
          error: err?.message,
        });
        results.push({ phone, ok: false, error: err?.message });
      }
    }

    const anySent = results.some((r) => r.ok);
    return { sent: anySent, recipients, message, results };
  } catch (error) {
    logger.error("Admin order alert SMS unexpected error", {
      scope: "adminOrderSms",
      orderId,
      error: error?.message,
    });
    return { sent: false, reason: "error", error: error?.message };
  }
}

export const __testables = {
  clearSentCache: () => sentOrders.clear(),
  DEFAULT_TEMPLATE,
};
