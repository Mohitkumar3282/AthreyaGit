import { jest } from "@jest/globals";

jest.unstable_mockModule("../app/services/cacheService.js", () => ({
  buildKey: () => "k",
  getOrSet: async (_k, fn) => fn(),
  getTTL: () => 1,
}));

const { filterV2OrdersByRadius } = await import("../app/services/orderQueryService.js");

// Rider at [lng, lat]. 0.072 deg of latitude is about 8 km, 0.108 deg about 12 km.
const riderAt = [80.15, 17.25];
const shopOrder = (id, dLat) => ({
  orderId: id,
  deliverySearchMeta: { radiusMeters: 5000 },
  seller: { location: { coordinates: [80.15, 17.25 + dLat] }, serviceRadius: 5 },
});
const homeOrder = (id, dLat) => ({
  orderId: id,
  orderType: "custom_pickup",
  deliverySearchMeta: { radiusMeters: 5000 },
  pickupAddress: { location: { lat: 17.25 + dLat, lng: 80.15 } },
});

test("the rider's order list shows orders up to 10 km away, like the alert", () => {
  const list = filterV2OrdersByRadius(
    [shopOrder("S8", 0.072), shopOrder("S12", 0.108), homeOrder("H8", 0.072), homeOrder("H12", 0.108)],
    riderAt,
  );
  expect(list.map((o) => o.orderId)).toEqual(["S8", "H8"]);
});

test("an order the rider was alerted about stays in the list, whatever the distance", () => {
  const list = filterV2OrdersByRadius([shopOrder("S12", 0.108), homeOrder("H12", 0.108)], riderAt, ["H12"]);
  expect(list.map((o) => o.orderId)).toEqual(["H12"]);
});
