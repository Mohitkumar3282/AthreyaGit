import axios from "axios";
import logger from "./logger.js";
import { buildMessage, toIndianNumber } from "../utils/smsHelpers.js";

const SMS_INDIA_SUCCESS_CODE = "000";

// Newer SMS India Hub path. Templates added in recent panels only match here.
const SEND_SMS_PATH = "/api/mt/SendSMS";

/**
 * SMS_INDIA_HUB_URL may be the full address, or only a host such as the
 * Cloudflare relay (https://sms-relay.NAME.workers.dev). A bare host gets the
 * SendSMS path, so the relay never answers "Not found".
 */
function resolveSmsUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) return "http://cloud.smsindiahub.in/vendorsms/pushsms.aspx";
  try {
    const parsed = new URL(value);
    if (parsed.pathname === "/" || parsed.pathname === "") {
      parsed.pathname = SEND_SMS_PATH;
      return parsed.toString();
    }
  } catch {
    /* not a full URL: use it as it is */
  }
  return value;
}

function getSmsIndiaConfig() {
  return {
    apiKey: String(process.env.SMS_INDIA_HUB_API_KEY || "").trim(),
    senderId: String(process.env.SMS_INDIA_HUB_SENDER_ID || "").trim(),
    dltTemplateId: String(process.env.SMS_INDIA_HUB_DLT_TEMPLATE_ID || "").trim(),
    gatewayId: String(process.env.SMS_INDIA_HUB_GWID || "2").trim(),
    peId: String(process.env.SMS_INDIA_HUB_PE_ID || "").trim(),
    // Used only by the newer /api/mt/SendSMS endpoint.
    channel: String(process.env.SMS_INDIA_HUB_CHANNEL || "2").trim(),
    route: String(process.env.SMS_INDIA_HUB_ROUTE || "1").trim(),
    url: resolveSmsUrl(process.env.SMS_INDIA_HUB_URL),
    // Through the Cloudflare relay a send can take longer. Never retried
    // automatically: the customer could get two messages.
    timeoutMs: parseInt(process.env.SMS_INDIA_HUB_TIMEOUT_MS || "15000", 10),
  };
}

function isSendSmsApi(url) {
  return /\/api\/mt\/sendsms/i.test(String(url || ""));
}

function strictQueryString(params) {
  return Object.entries(params)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

function normalizeProviderPayload(payload) {
  return typeof payload === "string" ? payload : JSON.stringify(payload || {});
}

function parseSmsIndiaResponse(payload) {
  const raw = normalizeProviderPayload(payload);
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();

  // "Failed#..." is always a refusal, whatever digits it contains.
  if (lower.startsWith("failed")) {
    const failedCode = trimmed.match(/\b(\d{3})\b/)?.[1];
    return { code: failedCode && failedCode !== SMS_INDIA_SUCCESS_CODE ? failedCode : null, raw };
  }

  const directCode = trimmed.slice(0, 3);
  if (/^\d{3}$/.test(directCode)) {
    return { code: directCode, raw };
  }

  const xmlStatusMatch = trimmed.match(/<status>\s*([^<]+)\s*<\/status>/i);
  if (xmlStatusMatch) {
    const statusValue = String(xmlStatusMatch[1] || "").trim();
    if (/^\d{3}$/.test(statusValue)) {
      return { code: statusValue, raw };
    }
    if (["success", "ok", "done", "submitted"].includes(statusValue.toLowerCase())) {
      return { code: SMS_INDIA_SUCCESS_CODE, raw };
    }
  }

  const jsonStatusMatch = trimmed.match(
    /"status"\s*:\s*"?(success|ok|done|submitted|000)"?/i,
  );
  if (jsonStatusMatch) {
    return { code: SMS_INDIA_SUCCESS_CODE, raw };
  }

  const matched = trimmed.match(/\b(\d{3})\b/);
  if (matched) {
    return { code: matched[1], raw };
  }

  if (
    lower === "success" ||
    lower === "ok" ||
    lower === "done" ||
    lower.startsWith("success#") ||
    lower.startsWith("done#") ||
    lower.includes("message submitted")
  ) {
    return { code: SMS_INDIA_SUCCESS_CODE, raw };
  }

  return { code: null, raw };
}

function providerSnippet(raw) {
  return String(raw || "").replace(/\s+/g, " ").trim().slice(0, 180);
}

function mapSmsIndiaError(code) {
  const messages = {
    "001": "SMS India HUB configuration issue",
    "006": "SMS India HUB DLT template mismatch",
    "007": "SMS India HUB API key is invalid",
    "021": "SMS India HUB credits exhausted",
  };
  const error = new Error(messages[code] || "SMS India HUB request failed");
  error.isKnownProviderCode = Boolean(messages[code]);
  error.statusCode = code === "001" || code === "006" || code === "007" ? 500 : 502;
  error.providerCode = code;
  return error;
}

async function dispatchSmsIndiaHub({
  phone,
  text,
  dltTemplateId,
  peId,
  senderId,
  errorLabel = "SMS",
}) {
  const config = getSmsIndiaConfig();
  const effectiveSenderId = String(senderId ?? config.senderId ?? "").trim();
  const effectiveDltTemplateId = String(dltTemplateId ?? "").trim();
  const effectivePeId = String(peId ?? config.peId ?? "").trim();
  const requiredConfig = {
    apiKey: config.apiKey,
    senderId: effectiveSenderId,
    url: config.url,
  };
  const missing = Object.entries(requiredConfig)
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length > 0) {
    const error = new Error(`Missing SMS India HUB config: ${missing.join(", ")}`);
    error.statusCode = 500;
    throw error;
  }

  // Newer SMS India Hub API (/api/mt/SendSMS). Templates added in recent panels
  // are only matched through this endpoint; the legacy pushsms.aspx returns 006.
  let response;
  try {
    response = isSendSmsApi(config.url)
      ? await axios.get(config.url, {
          params: {
            APIKey: config.apiKey,
            senderid: effectiveSenderId,
            channel: config.channel,
            DCS: "0",
            flashsms: "0",
            number: toIndianNumber(phone),
            text,
            route: config.route,
            ...(effectiveDltTemplateId ? { dlttemplateid: effectiveDltTemplateId } : {}),
            ...(effectivePeId ? { EntityId: effectivePeId } : {}),
          },
          // Encode spaces as %20 (axios defaults to '+').
          paramsSerializer: { serialize: strictQueryString },
          timeout: config.timeoutMs,
        })
      : await axios.get(config.url, {
          params: {
            APIKey: config.apiKey,
            msisdn: toIndianNumber(phone),
            sid: effectiveSenderId,
            msg: text,
            fl: "0",
            gwid: config.gatewayId,
            ...(effectiveDltTemplateId
              ? {
                  DLT_TE_ID: effectiveDltTemplateId,
                  TE_ID: effectiveDltTemplateId,
                }
              : {}),
            ...(effectivePeId
              ? {
                  PE_ID: effectivePeId,
                  EntityId: effectivePeId,
                }
              : {}),
          },
          timeout: config.timeoutMs,
        });
  } catch (httpError) {
    // The provider could not be reached or answered with an HTTP error
    // (e.g. 404 when its gateway host is down). Don't leak axios' raw
    // "Request failed with status code 404" to the user — log the real
    // cause and return a clear, retryable message.
    logger.error("SMS India Hub request failed", {
      scope: "sms",
      label: errorLabel,
      url: config.url,
      httpStatus: httpError.response?.status || null,
      code: httpError.code || null,
      error: httpError.message,
    });
    const error = new Error(
      `We couldn't send the ${errorLabel} right now — the SMS service is unavailable. Please try again in a few minutes.`,
    );
    error.statusCode = 503;
    error.code = "SMS_PROVIDER_UNAVAILABLE";
    error.providerHttpStatus = httpError.response?.status || null;
    throw error;
  }

  const body = response.data;
  const inlineErrorCode = body && typeof body === "object" ? body.ErrorCode : null;
  const { code: providerCode, raw } = parseSmsIndiaResponse(body);
  const effectiveCode = inlineErrorCode || providerCode;

  if (effectiveCode !== SMS_INDIA_SUCCESS_CODE) {
    const error = mapSmsIndiaError(effectiveCode);
    if (!error.isKnownProviderCode && raw) {
      error.message = `${error.message}: ${providerSnippet(raw)}`;
    }
    error.providerRaw = raw;
    throw error;
  }

  return {
    provider: "sms_india_hub",
    providerCode,
    rawResponse: body,
  };
}

export async function sendSmsIndiaHubOtp({ phone, otp, message }) {
  const config = getSmsIndiaConfig();
  return dispatchSmsIndiaHub({
    phone,
    text: message || buildMessage(otp),
    dltTemplateId: config.dltTemplateId,
    peId: config.peId,
    senderId: config.senderId,
    errorLabel: "OTP SMS",
  });
}

export async function sendSmsIndiaHubMessage({
  phone,
  message,
  dltTemplateId = "",
  peId,
  senderId,
}) {
  return dispatchSmsIndiaHub({
    phone,
    text: String(message || "").trim(),
    // Never silently fall back to the OTP template ID — DLT rejects non-OTP
    // content sent under the OTP template with provider code 006.
    dltTemplateId: String(dltTemplateId || "").trim(),
    peId,
    senderId,
    errorLabel: "alert SMS",
  });
}

export const __testables = {
  getSmsIndiaConfig,
  resolveSmsUrl,
  mapSmsIndiaError,
  parseSmsIndiaResponse,
};
