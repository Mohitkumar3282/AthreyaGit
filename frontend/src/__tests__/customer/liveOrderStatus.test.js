import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const get = jest.fn();
jest.unstable_mockModule("../../core/api/axios", () => ({ default: { get } }));
const { getWithDedupe, clearAllCache } = await import("../../core/api/dedupe");
const { computeCustomerEta } = await import("../../shared/utils/eta");

describe("order page never shows an old status", () => {
  beforeEach(() => {
    clearAllCache();
    get.mockReset();
  });

  test("ttl 0 asks the server every time", async () => {
    get.mockResolvedValueOnce("SELLER_PENDING").mockResolvedValueOnce("DELIVERY_ASSIGNED");
    expect(await getWithDedupe("/o/1", {}, { ttl: 0 })).toBe("SELLER_PENDING");
    expect(await getWithDedupe("/o/1", {}, { ttl: 0 })).toBe("DELIVERY_ASSIGNED");
  });

  test("without a ttl the answer is still reused", async () => {
    get.mockResolvedValue("x");
    await getWithDedupe("/shops");
    await getWithDedupe("/shops");
    expect(get).toHaveBeenCalledTimes(1);
  });
});

test("rider standing at the door shows 1 min, not the checkout estimate", () => {
  const here = { lat: 22.725, lng: 75.865 };
  const eta = computeCustomerEta({
    phase: "delivery",
    rider: here,
    drop: here,
    quote: { quotedAt: new Date().toISOString(), minMinutes: 10, maxMinutes: 15 },
  });
  expect(eta.arrivingInText).toBe("1 min");
});
