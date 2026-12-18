import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const RIDER = "6afd91711e57a35fb77cd434";
const SITE = "https://athreyadelivery.com";

const claimed = new Set();
const deliverNow = jest.fn();
const queueAdd = jest.fn();
const emitted = jest.fn();
const transactions = { findById: jest.fn(), find: jest.fn(), updateMany: jest.fn(), findByIdAndUpdate: jest.fn() };

jest.unstable_mockModule("../app/modules/notifications/notification.model.js", () => ({
  default: { create: jest.fn(async (doc) => ({ ...doc, _id: "n1" })), updateOne: jest.fn() },
}));
jest.unstable_mockModule("../app/modules/notifications/preference.model.js", () => ({
  default: { findOneAndUpdate: () => ({ lean: async () => ({ orderUpdates: true, deliveryUpdates: true }) }) },
}));
jest.unstable_mockModule("../app/modules/notifications/notification.worker.js", () => ({
  deliverNotificationById: deliverNow,
}));
jest.unstable_mockModule("../app/modules/notifications/notification.queue.js", () => ({
  notificationQueue: { add: queueAdd },
  NOTIFICATION_JOB_NAMES: { SEND: "send", DEAD_LETTER: "dead" },
}));
jest.unstable_mockModule("../app/config/redis.js", () => ({
  getRedisClient: () => ({
    set: async (key) => (claimed.has(key) ? null : (claimed.add(key), "OK")),
  }),
  isRedisEnabled: () => true,
}));
jest.unstable_mockModule("../app/services/logger.js", () => ({
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule("../app/modules/notifications/notification.emitter.js", () => ({
  emitNotificationEvent: emitted,
  default: { emitNotificationEvent: emitted },
}));
jest.unstable_mockModule("../app/models/transaction.js", () => ({ default: transactions }));

const { notify } = await import("../app/modules/notifications/notification.service.js");
const { buildNotification } = await import("../app/modules/notifications/notification.builder.js");
const wallet = await import("../app/services/admin/walletAdminService.js");

const build = (event, payload) => {
  const rows = buildNotification(event, { orderId: "ORD-1", deliveryId: RIDER, deliveryIds: [RIDER], ...payload });
  return rows.filter((r) => r.role === "delivery");
};

beforeEach(() => {
  claimed.clear();
  jest.clearAllMocks();
  process.env.FRONTEND_URL = SITE;
});

describe("rider alerts: text and the page they open", () => {
  test.each([
    ["NEW_DELIVERY_BROADCAST", {}, "New Delivery Request", "/delivery/dashboard?offer=ORD-1"],
    ["DELIVERY_ASSIGNED", {}, "Delivery Assigned", "/delivery/order-details/ORD-1"],
    ["ORDER_READY", {}, "Order Ready", "/delivery/order-details/ORD-1"],
    ["ORDER_CANCELLED", {}, "Order Cancelled", "/delivery/order-details/ORD-1"],
    ["ORDER_DELIVERED", {}, "Delivery Completed", "/delivery/order-details/ORD-1"],
    ["NEW_RETURN_BROADCAST", {}, "New Return Pickup", "/delivery/dashboard?offer=ORD-1&kind=return"],
    ["RETURN_PICKUP_ASSIGNED", {}, "Return Pickup Assigned", "/delivery/order-details/ORD-1"],
    ["RETURN_PICKUP_ASSIGNED", { taskId: "t1" }, "Return Pickup Assigned", "/delivery/return-tasks"],
    ["CANCELLATION_PICKUP_ASSIGNED", { taskId: "t1" }, "Cancelled Order Pickup Assigned", "/delivery/return-tasks?type=cancellation"],
    ["DELIVERY_UNASSIGNED", { kind: "order" }, "Order Removed", "/delivery/dashboard"],
    ["DELIVERY_PAYMENT_UPDATED", { kind: "cash", amount: 500 }, "Cash Settled", "/delivery/cod-cash"],
    ["DELIVERY_PAYMENT_UPDATED", { kind: "payment", amount: 80 }, "Payment Settled", "/delivery/earnings"],
    ["DELIVERY_PAYMENT_UPDATED", { kind: "withdrawal", status: "Failed", amount: -300 }, "Withdrawal Rejected", "/delivery/profile/withdrawals"],
    ["SUPPORT_TICKET_MESSAGE", { fromRole: "admin", recipientRole: "delivery", userId: RIDER, ticketId: "t9" }, "Support reply", "/delivery/profile/help-support?ticketId=t9"],
  ])("%s %j", (event, payload, title, path) => {
    const rows = build(event, payload);
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe(RIDER);
    expect(rows[0].title).toContain(title);
    expect(rows[0].body).toBeTruthy();
    expect(rows[0].data.link).toBe(`${SITE}${path}`);
  });

  test("a withdrawal shows a positive amount and the admin's reason", () => {
    const [row] = build("DELIVERY_PAYMENT_UPDATED", { kind: "withdrawal", status: "Failed", amount: -1300, reason: "Wrong bank details" });
    expect(row.body).toBe("Your withdrawal of ₹1,300 was not approved. Wrong bank details");
  });

  test("new rider events never reach shops or customers", () => {
    for (const event of ["CANCELLATION_PICKUP_ASSIGNED", "DELIVERY_UNASSIGNED", "DELIVERY_PAYMENT_UPDATED"]) {
      const rows = buildNotification(event, { orderId: "ORD-1", deliveryId: RIDER, sellerId: RIDER, customerId: RIDER });
      expect(rows.map((r) => r.role)).toEqual(["delivery"]);
    }
  });

  test("the shop's new-order link is unchanged", () => {
    const [row] = buildNotification("NEW_ORDER", { orderId: "ORD-1", sellerId: RIDER });
    expect(row.data.link).toBe(`${SITE}/seller/orders?offer=ORD-1`);
  });
});

describe("rider alerts: sending", () => {
  test.each(["ORDER_CANCELLED", "ORDER_READY", "ORDER_DELIVERED", "DELIVERY_UNASSIGNED", "CANCELLATION_PICKUP_ASSIGNED", "NEW_RETURN_BROADCAST", "DELIVERY_PAYMENT_UPDATED"])(
    "%s goes out at once, not through the queue",
    async (event) => {
      await notify(event, { orderId: "ORD-1", deliveryId: RIDER, deliveryIds: [RIDER] });
      expect(deliverNow).toHaveBeenCalledTimes(1);
      expect(queueAdd).not.toHaveBeenCalled();
    },
  );

  test("the customer's copy of a cancellation still uses the queue", async () => {
    await notify("ORDER_CANCELLED", { orderId: "ORD-1", customerId: "6afd91711e57a35fb77cd435" });
    expect(deliverNow).not.toHaveBeenCalled();
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });

  test("the same order given to the same rider again alerts again", async () => {
    const at = (m) => ({ orderId: "ORD-1", deliveryId: RIDER, assignedAt: new Date(2026, 11, 18, 10, m) });
    await notify("DELIVERY_ASSIGNED", at(1));
    await notify("DELIVERY_ASSIGNED", at(1));
    await notify("DELIVERY_ASSIGNED", at(9));
    expect(deliverNow).toHaveBeenCalledTimes(2);
  });

  test("every return search round alerts again", async () => {
    for (const m of [1, 1, 2]) {
      await notify("NEW_RETURN_BROADCAST", { orderId: "ORD-1", deliveryIds: [RIDER], searchDeadline: new Date(2026, 11, 18, 10, m) });
    }
    expect(deliverNow).toHaveBeenCalledTimes(2);
  });
});

describe("rider money updates", () => {
  const tx = (extra) => ({ _id: "tx1", user: { _id: RIDER }, userModel: "Delivery", type: "Withdrawal", amount: -300, save: jest.fn(), ...extra });

  test("admin changes a rider's withdrawal", async () => {
    transactions.findById.mockReturnValue({ populate: async () => tx() });
    await wallet.updateWithdrawalStatusById({ id: "tx1", status: "Failed", reason: "Wrong bank" });
    expect(emitted).toHaveBeenCalledWith("DELIVERY_PAYMENT_UPDATED", expect.objectContaining({ kind: "withdrawal", deliveryId: RIDER, status: "Failed", reason: "Wrong bank" }));
  });

  test("a shop's withdrawal does not alert a rider", async () => {
    transactions.findById.mockReturnValue({ populate: async () => tx({ userModel: "Seller" }) });
    await wallet.updateWithdrawalStatusById({ id: "tx1", status: "Settled" });
    expect(emitted).not.toHaveBeenCalled();
  });

  test("settle all tells each rider", async () => {
    transactions.find.mockReturnValue({ select: () => ({ lean: async () => [
      { _id: "a", user: "r1", type: "Incentive", amount: 50 },
      { _id: "b", user: "r2", type: "Withdrawal", amount: -90 },
    ] }) });
    transactions.updateMany.mockResolvedValue({ modifiedCount: 2 });
    expect(await wallet.bulkSettleDeliveryTransactions()).toEqual({ modifiedCount: 2 });
    expect(emitted.mock.calls.map(([, p]) => [p.deliveryId, p.kind, p.status])).toEqual([
      ["r1", "payment", "Settled"], ["r2", "withdrawal", "Settled"],
    ]);
  });
});
