import { jest } from "@jest/globals";

let tokens = [];
let riderUpdates = [];

jest.unstable_mockModule("../app/modules/notifications/token.model.js", () => ({
  default: {
    findOneAndDelete: ({ token, role }) => ({
      lean: async () => {
        const i = tokens.findIndex((t) => t.token === token && (!role || t.role === role));
        return i >= 0 ? tokens.splice(i, 1)[0] : null;
      },
    }),
    countDocuments: async (q) =>
      tokens.filter((t) => t.userId === q.userId && t.role === q.role && t.isActive).length,
    deleteMany: async (q) => {
      const before = tokens.length;
      tokens = tokens.filter(
        (t) => !(t.userId === q.userId && t.role === q.role && +t.loginExpiresAt === +q.loginExpiresAt),
      );
      return { deletedCount: before - tokens.length };
    },
    updateMany: async (q, u) => {
      tokens
        .filter((t) => t.userId === q.userId && t.role === q.role && t.isActive && !t.loginExpiresAt)
        .forEach((t) => Object.assign(t, u.$set));
    },
  },
}));
jest.unstable_mockModule("../app/models/delivery.js", () => ({
  default: { updateOne: async (q, u) => riderUpdates.push([q._id, u.$set]) },
}));

const { unregisterPushToken } = await import(
  "../app/modules/notifications/notification.controller.js"
);
const routes = await import("../app/modules/notifications/notification.routes.js");

const call = async (body, user) => {
  const res = { statusCode: 0, body: null };
  res.status = (c) => ((res.statusCode = c), res);
  res.json = (b) => ((res.body = b), res);
  await unregisterPushToken({ body, user }, res);
  return res;
};
const tk = (token, userId, role) => ({ token, userId, role, isActive: true });

beforeEach(() => {
  tokens = [];
  riderUpdates = [];
});

test("logout removes this phone's token, no login needed", async () => {
  tokens = [tk("seller-phone", "s1", "seller"), tk("other-phone", "s1", "seller")];
  const res = await call({ token: "seller-phone" });
  expect(res.statusCode).toBe(200);
  expect(tokens.map((t) => t.token)).toEqual(["other-phone"]);
});

test("the route works without a login (comes before the login check)", () => {
  const stack = routes.pushRouter.stack;
  const unregister = stack.findIndex((l) => l.route?.path === "/unregister");
  const auth = stack.findIndex((l) => !l.route && l.name !== "query");
  expect(unregister).toBeGreaterThanOrEqual(0);
  expect(unregister).toBeLessThan(auth);
});

test("a rider logged out of the last phone goes offline", async () => {
  tokens = [tk("rider-phone", "r1", "delivery")];
  await call({ token: "rider-phone" });
  expect(riderUpdates).toEqual([["r1", { isOnline: false }]]);
});

test("a rider still logged in on another phone stays online", async () => {
  tokens = [tk("rider-phone", "r1", "delivery"), tk("rider-phone-2", "r1", "delivery")];
  await call({ token: "rider-phone" });
  expect(riderUpdates).toEqual([]);
});

test("no token: nothing removed", async () => {
  tokens = [tk("x", "s1", "seller")];
  expect((await call({})).statusCode).toBe(400);
  expect(tokens).toHaveLength(1);
});

test("seller logout keeps the token when that phone is now logged in as a customer", async () => {
  tokens = [tk("phone", "c1", "customer")];
  await call({ token: "phone", role: "seller" });
  expect(tokens).toHaveLength(1);
});

describe("logout when the app does not know its own token", () => {
  const exp = 1798182882;
  const seller = { id: "s1", role: "seller", exp };
  const saved = (token, at) => ({ ...tk(token, "s1", "seller"), loginExpiresAt: new Date(at * 1000) });

  test("the phone saved by this login is removed, another logged-in phone stays", async () => {
    tokens = [saved("this-phone", exp), saved("other-phone", exp + 60)];
    const res = await call({ role: "seller" }, seller);
    expect(res.body.result.deletedTokens).toBe(1);
    expect(tokens.map((t) => t.token)).toEqual(["other-phone"]);
  });

  test("an old phone with an unknown login stops ringing too", async () => {
    tokens = [saved("this-phone", exp), tk("phone-from-14-dec", "s1", "seller")];
    await call({ role: "seller" }, seller);
    expect(tokens.filter((t) => t.isActive)).toEqual([]);
  });

  test("other shops are not touched", async () => {
    tokens = [tk("their-phone", "s2", "seller"), saved("this-phone", exp)];
    await call({ role: "seller" }, seller);
    expect(tokens).toEqual([tk("their-phone", "s2", "seller")]);
  });

  test("a customer login cannot end a seller login", async () => {
    tokens = [saved("this-phone", exp)];
    const res = await call({ role: "seller" }, { id: "s1", role: "customer", exp });
    expect(res.statusCode).toBe(400);
    expect(tokens).toHaveLength(1);
  });

  test("a rider goes offline", async () => {
    tokens = [{ ...tk("rider-phone", "r1", "delivery"), loginExpiresAt: new Date(exp * 1000) }];
    await call({ role: "delivery" }, { id: "r1", role: "delivery", exp });
    expect(tokens).toEqual([]);
    expect(riderUpdates).toEqual([["r1", { isOnline: false }]]);
  });
});
