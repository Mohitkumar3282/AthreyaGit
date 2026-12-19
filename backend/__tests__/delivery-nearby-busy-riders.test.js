import { jest } from "@jest/globals";

let riders = [];
let activeCounts = [];
const query = () => {
  const q = { select: () => q, limit: () => q, lean: async () => riders };
  return q;
};

jest.unstable_mockModule("../app/models/delivery.js", () => ({
  default: { find: jest.fn(query) },
}));
jest.unstable_mockModule("../app/models/seller.js", () => ({
  default: {
    findById: () => ({
      select: () => ({
        lean: async () => ({
          location: { coordinates: [80.15, 17.25] },
          serviceRadius: 5,
        }),
      }),
    }),
  },
}));
jest.unstable_mockModule("../app/models/order.js", () => ({
  default: { aggregate: jest.fn(async () => activeCounts) },
}));

const alerted = [];
jest.unstable_mockModule("../app/models/notification.js", () => ({
  default: { distinct: async () => [], insertMany: async () => [] },
}));
jest.unstable_mockModule("../app/modules/notifications/notification.emitter.js", () => ({
  emitNotificationEvent: (_type, payload) => alerted.push(payload),
}));
const { emitDeliveryBroadcastNearLocation: nearPickup } = await import(
  "../app/services/orderSocketEmitter.js"
);

const {
  getDeliveryPartnerIdsWithinRadius: near,
  getDeliveryPartnerIdsWithinSellerRadius: nearShop,
} = await import("../app/services/deliveryNearbyService.js");

const id = (n) => String(n).padStart(24, "0");
const rider = (n, { minutesAgo = 1, lat = 17.25 } = {}) => ({
  _id: id(n),
  location: { coordinates: [80.15, lat] },
  lastLocationAt: new Date(Date.now() - minutesAgo * 60 * 1000),
});
const busy = (n, count = 11) => ({ _id: id(n), count });
const search = (opts) => near(17.25, 80.15, 5, opts);

beforeEach(() => {
  riders = [];
  activeCounts = [];
});

describe("which riders are alerted about a new order", () => {
  test("a busy rider is alerted when they are the only one nearby", async () => {
    riders = [rider(1)];
    activeCounts = [busy(1)];
    expect(await search()).toEqual([id(1)]);
    expect(await nearShop("seller")).toEqual([id(1)]);
  });

  test("a busy rider is left out while a free rider is active", async () => {
    riders = [rider(1), rider(2, { lat: 17.26 })];
    activeCounts = [busy(1)];
    expect(await search()).toEqual([id(2)]);
  });

  test("a free rider who stopped working does not block busy riders, and comes first", async () => {
    riders = [rider(1), rider(2, { lat: 17.26, minutesAgo: 21 * 60 })];
    activeCounts = [busy(1)];
    expect(await search()).toEqual([id(2), id(1)]);
  });

  test("riders out of range or who skipped the order are never alerted", async () => {
    riders = [rider(1, { lat: 22.7 }), rider(2)];
    activeCounts = [busy(1), busy(2)];
    expect(await search({ excludeIds: [id(2)] })).toEqual([]);
  });

  // 0.072 deg of latitude is about 8 km, 0.108 deg about 12 km.
  test("riders up to 10 km from a shop get its order, even if the shop's radius is 5 km", async () => {
    riders = [rider(1, { lat: 17.25 + 0.072 }), rider(2, { lat: 17.25 + 0.108 })];
    expect(await nearShop("seller")).toEqual([id(1)]);
  });

  test("riders up to 10 km from a Home to Home pickup get it on the first try", async () => {
    riders = [rider(1, { lat: 17.25 + 0.072 }), rider(2, { lat: 17.25 + 0.108 })];
    await nearPickup({ lat: 17.25, lng: 80.15 }, { orderId: "H1", radiusMeters: 5000 });
    expect(alerted.at(-1)?.deliveryIds).toEqual([id(1)]);
  });

  // 0.0915 deg is 10.17 km: the rider's app was closed at home overnight, the
  // rider stood at the pickup, and the first alert came a minute late.
  test("a rider whose saved position is old is alerted on the first try, not only when the area widens", async () => {
    riders = [
      rider(1, { lat: 17.25 + 0.0915, minutesAgo: 10 * 60 }),
      rider(2, { lat: 17.25 + 0.0915 }),
      rider(3, { lat: 17.25 + 0.27, minutesAgo: 10 * 60 }), // 30 km: too far
    ];
    await nearPickup({ lat: 17.25, lng: 80.15 }, { orderId: "H2", radiusMeters: 10000 });
    expect(alerted.at(-1)?.deliveryIds).toEqual([id(1)]);
    expect(await nearShop("seller")).toEqual([id(1)]);
  });

  test("the database search reaches far enough to find those riders", async () => {
    const { default: Delivery } = await import("../app/models/delivery.js");
    Delivery.find.mockClear();
    await near(17.25, 80.15, 10);
    expect(Delivery.find.mock.calls[0][0].location.$near.$maxDistance).toBe(22500);
    await near(17.25, 80.15, 40);
    expect(Delivery.find.mock.calls.at(-2)[0].location.$near.$maxDistance).toBe(40000);
  });
});
