import { jest } from "@jest/globals";

/**
 * Problems found by running real Athreya Express orders on a phone (19 Dec 2026).
 */
const emitNotificationEvent = jest.fn();
jest.unstable_mockModule("../app/modules/notifications/notification.emitter.js", () => ({
  emitNotificationEvent,
  default: { emitNotificationEvent },
}));
const realLookup = await import("../app/utils/orderLookup.js");
jest.unstable_mockModule("../app/utils/orderLookup.js", () => ({
  ...realLookup,
  requireCanonicalOrderId: async (id) => id,
  resolveCanonicalOrderId: async (id) => id,
}));

const { default: Order } = await import("../app/models/order.js");
const { default: OrderOtp } = await import("../app/models/orderOtp.js");
const { default: Delivery } = await import("../app/models/delivery.js");
const { default: Seller } = await import("../app/models/seller.js");
const { default: Wallet } = await import("../app/models/wallet.js");
const { addMoney, subtractMoney } = await import("../app/utils/money.js");
const { sellerToNotify } = await import("../app/utils/sellerToNotify.js");
const {
  markArrivedAtStoreAtomic,
  verifyPickupOtpAndConfirm,
  deliveryAcceptAtomic,
  riderCancelAssignmentAtomic,
} = await import("../app/services/orderWorkflowService.js");
const { placeCustomPickupOrder } = await import("../app/controller/orderController.js");

const homeToHome = {
  orderId: "ORD-1",
  orderType: "custom_pickup",
  expressService: "home_to_home",
  requiresSellerAcceptance: false,
  seller: "hi5",
  customer: "cust-1",
  deliveryBoy: "rider-1",
  workflowVersion: 2,
};
const sentEvents = () => emitNotificationEvent.mock.calls.map(([type]) => type);

beforeEach(() => {
  jest.restoreAllMocks();
  emitNotificationEvent.mockClear();
});

describe("money", () => {
  it("subtracts the rider's pay to get the platform earning", () => {
    expect(subtractMoney(41, 21.89)).toBe(19.11);
    expect(subtractMoney(100, 20, 30.5)).toBe(49.5);
    expect(subtractMoney(20, 25)).toBe(-5);
    expect(addMoney(subtractMoney(41, 21.89), 21.89)).toBe(41);
  });
});

describe("which seller hears about an order", () => {
  it.each(["home_to_home", "cargo_to_home", "rider_delivery"])("none for %s", (expressService) => {
    expect(sellerToNotify({ ...homeToHome, expressService })).toBeUndefined();
  });
  it("none for Shop to Home from an unlisted shop", () => {
    expect(sellerToNotify({ ...homeToHome, expressService: "shop_to_home" })).toBeUndefined();
  });
  it("the shop for Shop to Home from a listed shop, old or new", () => {
    const order = { ...homeToHome, expressService: "shop_to_home", seller: "krishna" };
    expect(sellerToNotify({ ...order, requiresSellerAcceptance: true })).toBe("krishna");
    expect(sellerToNotify({ ...order, requiresSellerAcceptance: undefined })).toBe("krishna");
  });
  it("the shop for regular orders", () => {
    expect(sellerToNotify({ orderType: "quick", seller: "s1" })).toBe("s1");
    expect(sellerToNotify({ seller: "s1" })).toBe("s1");
  });
});

describe("customer messages at pickup", () => {
  it("does not say 'Order Packed' when the rider only arrived", async () => {
    jest.spyOn(Order, "findOne").mockResolvedValue({ ...homeToHome, workflowStatus: "DELIVERY_ASSIGNED" });
    jest.spyOn(Order, "findOneAndUpdate").mockResolvedValue({ ...homeToHome, workflowStatus: "PICKUP_READY" });

    await markArrivedAtStoreAtomic("rider-1", "ORD-1", 22.7, 75.8);

    expect(sentEvents()).toEqual([]);
  });

  it("says 'Out for delivery' after the pickup OTP, without alerting the fallback shop", async () => {
    jest.spyOn(Order, "findOne").mockReturnValue({
      populate: async () => ({ ...homeToHome, workflowStatus: "PICKUP_READY" }),
    });
    jest.spyOn(OrderOtp, "findOne").mockReturnValue({
      sort: async () => ({ _id: "otp", attempts: 0, maxAttempts: 3, codeHash: OrderOtp.hashCode("2220") }),
    });
    jest.spyOn(OrderOtp, "updateOne").mockResolvedValue({});
    jest.spyOn(Delivery, "findById").mockReturnValue({ select: async () => null });
    jest.spyOn(Order, "findOneAndUpdate").mockResolvedValue({ ...homeToHome, workflowStatus: "OUT_FOR_DELIVERY" });

    await verifyPickupOtpAndConfirm("rider-1", "ORD-1", "2220");

    expect(sentEvents()).toEqual(["OUT_FOR_DELIVERY"]);
    expect(emitNotificationEvent.mock.calls[0][1]).toMatchObject({ customerId: "cust-1", sellerId: undefined });
  });
});

describe("an order the shop already packed", () => {
  const rider = "507f1f77bcf86cd799439011";
  // "No match" ends the call right after the update: only what it tried to
  // write to the order matters here.
  const savedStatus = async (run) => {
    const update = jest.spyOn(Order, "findOneAndUpdate").mockResolvedValue(null);
    update.mockClear();
    await expect(run()).rejects.toThrow();
    return update.mock.calls[0][1].$set.status;
  };

  it.each([["packed"], ["confirmed"]])("%s stays after the rider taps Arrived", async (status) => {
    jest.spyOn(Order, "findOne").mockResolvedValue({ ...homeToHome, status, workflowStatus: "DELIVERY_ASSIGNED" });
    expect(await savedStatus(() => markArrivedAtStoreAtomic("rider-1", "ORD-1", 22.7, 75.8))).toBe(status);
  });

  it.each([["packed"], ["confirmed"]])("%s stays when a rider accepts or gives it back", async (status) => {
    jest.spyOn(Order, "exists").mockResolvedValue(status === "packed" ? { _id: "1" } : null);
    jest.spyOn(Delivery, "findById").mockReturnValue({ select: () => ({ lean: async () => null }) });
    const nothing = { select: () => ({ lean: async () => null }), lean: async () => null };
    jest.spyOn(Order, "findOne").mockReturnValue(nothing);
    jest.spyOn(Wallet, "findOne").mockReturnValue(nothing);
    expect(await savedStatus(() => deliveryAcceptAtomic(rider, "ORD-1"))).toBe(status);
    expect(await savedStatus(() => riderCancelAssignmentAtomic(rider, "ORD-1", "puncture"))).toBe(status);
  });
});

describe("Shop to Home from a closed shop", () => {
  it("is refused with the shop's message and nothing is saved", async () => {
    jest.spyOn(Seller, "findById").mockReturnValue({
      lean: async () => ({ _id: "s1", shopName: "Krishna", manuallyClosed: true }),
    });
    const save = jest.spyOn(Order.prototype, "save").mockResolvedValue(undefined);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };

    await placeCustomPickupOrder(
      {
        user: { id: "cust-1" },
        body: {
          sellerId: "s1",
          expressService: "shop_to_home",
          parcelDetails: "Sugar",
          paymentMode: "COD",
          address: { location: { lat: 17.78, lng: 80.85 } },
        },
      },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json.mock.calls[0][0].message).toBe("This shop is temporarily closed.");
    expect(save).not.toHaveBeenCalled();
  });
});
