import sift from "sift";
import { loggedInTokenFilter } from "../app/modules/notifications/token.session.js";

const now = Date.now();
const days = (n) => new Date(now + n * 24 * 60 * 60 * 1000);
const gets = (role, token) => sift(loggedInTokenFilter(role, now))(token);

describe.each(["seller", "delivery"])("order alerts for a %s", (role) => {
  test("login still valid: gets alerts", () => {
    expect(gets(role, { loginExpiresAt: days(1), lastUsedAt: days(-6) })).toBe(true);
  });
  test("login expired: no alerts", () => {
    expect(gets(role, { loginExpiresAt: days(-1), lastUsedAt: days(-1) })).toBe(false);
  });
  test("token saved before this change: alerts for 7 days after it was saved", () => {
    expect(gets(role, { lastUsedAt: days(-6) })).toBe(true);
    expect(gets(role, { lastUsedAt: days(-39) })).toBe(false);
  });
});

test("customers are not limited", () => {
  expect(gets("customer", { lastUsedAt: days(-60) })).toBe(true);
});
