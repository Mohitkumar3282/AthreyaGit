import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const RIDER = "6afd91711e57a35fb77cd434";
const emitNotificationEvent = jest.fn();
const insertMany = jest.fn().mockResolvedValue([]);
const distinct = jest.fn();
const ridersInRange = jest.fn().mockResolvedValue([RIDER]);

jest.unstable_mockModule("../app/modules/notifications/notification.emitter.js", () => ({
  emitNotificationEvent,
  default: { emitNotificationEvent },
}));
jest.unstable_mockModule("../app/models/notification.js", () => ({
  default: { insertMany, distinct },
}));
jest.unstable_mockModule("../app/services/deliveryNearbyService.js", () => ({
  getDeliveryPartnerIdsWithinSellerRadius: ridersInRange,
  getDeliveryPartnerIdsWithinRadius: ridersInRange,
  getDeliveryPartnerIdsWithinCustomerRadius: ridersInRange,
  riderSearchRadiusKm: () => 10,
}));

const { emitDeliveryBroadcastNearLocation, emitDeliveryBroadcastForSeller } = await import(
  "../app/services/orderSocketEmitter.js"
);

const HOME = { lat: 22.7174, lng: 75.8716 };
const SHOP = "6afd91711e57a35fb77cd499";
const attempt = (n) => ({
  orderId: "ORD-1",
  deliverySearchExpiresAt: new Date(Date.UTC(2026, 11, 18, 6, n)),
  ...(n > 1 ? { retryAttempt: n } : {}),
});

describe.each([
  ["Home to Home", (p) => emitDeliveryBroadcastNearLocation(HOME, p)],
  ["store order", (p) => emitDeliveryBroadcastForSeller(SHOP, p)],
])("%s: rider's phone alert", (_name, broadcast) => {
  beforeEach(() => {
    emitNotificationEvent.mockClear();
    insertMany.mockClear();
  });

  test("is sent on every search attempt, the in-app row only once", async () => {
    await broadcast(attempt(1));
    distinct.mockResolvedValue([RIDER]);
    await broadcast(attempt(2));
    await broadcast(attempt(3));

    expect(emitNotificationEvent).toHaveBeenCalledTimes(3);
    const deadlines = emitNotificationEvent.mock.calls.map(([, p]) => +p.searchDeadline);
    expect(new Set(deadlines).size).toBe(3);
    expect(emitNotificationEvent.mock.calls.every(([, p]) => p.deliveryIds[0] === RIDER)).toBe(true);
    expect(insertMany).toHaveBeenCalledTimes(1);
  });
});
