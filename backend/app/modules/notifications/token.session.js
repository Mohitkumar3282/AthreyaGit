import { NOTIFICATION_ROLES } from "./notification.constants.js";

/** Seller and rider logins last 7 days (see their auth controllers). */
const LOGIN_DAYS = 7;

const LOGIN_REQUIRED_ROLES = new Set([
  NOTIFICATION_ROLES.SELLER,
  NOTIFICATION_ROLES.DELIVERY,
  NOTIFICATION_ROLES.DELIVERY_BOY,
]);

export const needsLogin = (role) => LOGIN_REQUIRED_ROLES.has(role);

/**
 * Switch off this account's phones saved before `loginExpiresAt` existed: we
 * cannot tell whether they are still logged in, and logged-out ones kept
 * ringing. Called once the account has a phone with a known login. A phone
 * that is in fact logged in saves itself again when its app is opened.
 */
export async function retireUntrackedTokens(PushToken, { userId, role }) {
  if (!needsLogin(role) || !userId) return;
  await PushToken.updateMany(
    { userId, role, isActive: true, loginExpiresAt: null },
    { $set: { isActive: false, invalidReason: "LOGIN_UNKNOWN", invalidatedAt: new Date() } },
  );
}

/**
 * Extra PushToken filter: only phones whose seller / rider login is still
 * valid. A phone can only save its token while logged in, so once that login
 * has expired the phone is logged out, even if it never told the server.
 * Tokens saved before `loginExpiresAt` existed use the day they were saved.
 * Customers and admins are not limited.
 */
export function loggedInTokenFilter(role, now = Date.now()) {
  if (!LOGIN_REQUIRED_ROLES.has(role)) return {};
  return {
    $or: [
      { loginExpiresAt: { $gt: new Date(now) } },
      {
        loginExpiresAt: null,
        lastUsedAt: { $gt: new Date(now - LOGIN_DAYS * 24 * 60 * 60 * 1000) },
      },
    ],
  };
}
