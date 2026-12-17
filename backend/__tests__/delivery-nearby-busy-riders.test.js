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
});
