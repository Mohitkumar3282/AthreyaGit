import jwt from "jsonwebtoken";

// Customers, sellers and riders stay logged in until they log out
// themselves. The login lasts a year, and every day the app is used the
// server hands it a fresh one (see verifyToken), so an active account
// never reaches the end. Admin logins stay short on purpose.
const LONG_LIVED_ROLES = new Set(["customer", "seller", "delivery"]);
const LONG_LIVED_EXPIRY = process.env.AUTH_TOKEN_EXPIRES_IN || "365d";
const ADMIN_EXPIRY = "7d";
const RENEW_AFTER_SECONDS = 24 * 60 * 60;

export const RENEWED_TOKEN_HEADER = "X-Renewed-Token";

export function signAuthToken(id, role) {
  return jwt.sign({ id, role }, process.env.JWT_SECRET, {
    expiresIn: LONG_LIVED_ROLES.has(role) ? LONG_LIVED_EXPIRY : ADMIN_EXPIRY,
  });
}

/** A fresh login for a verified token issued more than a day ago, else null. */
export function renewAuthTokenIfOld(decoded) {
  if (!decoded?.id || !LONG_LIVED_ROLES.has(decoded.role)) return null;
  const issuedAt = Number(decoded.iat || 0);
  if (Date.now() / 1000 - issuedAt < RENEW_AFTER_SECONDS) return null;
  return signAuthToken(decoded.id, decoded.role);
}
