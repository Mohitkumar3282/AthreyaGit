import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

const send = jest.fn(async ({ tokens }) => ({
  successCount: tokens.length,
  failureCount: 0,
  responses: tokens.map(() => ({ success: true })),
}));
jest.unstable_mockModule("firebase-admin", () => ({ default: { messaging: () => ({ sendEachForMulticast: send }) } }));
jest.unstable_mockModule("../app/config/firebaseAdmin.js", () => ({ getFirebaseAdminApp: () => ({}) }));
const { sendFCM } = await import("../app/modules/notifications/firebase.service.js");

const sent = async (eventType) => {
  await sendFCM(["phone"], { title: "T", body: "B", type: eventType, data: { eventType, orderId: "ORD-1", link: "https://athreyadelivery.com/x" } });
  return send.mock.calls.at(-1)[0];
};
beforeEach(() => send.mockClear());
afterEach(() => delete process.env.RIDER_APP_RINGTONE_FIXED);

describe("rider push does not crash rider app 1.0.3", () => {
  test.each([
    ["NEW_DELIVERY_BROADCAST", "DELIVERY_REQUEST"],
    ["DELIVERY_ASSIGNED", "DELIVERY_ASSIGNMENT"],
  ])("%s is sent as %s", async (event, name) => {
    const message = await sent(event);
    expect(message.data).toMatchObject({ eventType: name, orderId: "ORD-1", link: "https://athreyadelivery.com/x" });
    expect(JSON.stringify(message)).not.toContain(event);
  });

  test("a new request keeps top priority", async () => {
    expect((await sent("NEW_DELIVERY_BROADCAST")).android.notification.notificationPriority).toBe("PRIORITY_MAX");
  });

  test.each(["NEW_ORDER", "ORDER_PLACED", "ORDER_CANCELLED"])("%s is unchanged", async (event) => {
    expect((await sent(event)).data.eventType).toBe(event);
  });

  test("the real names return once the app is fixed", async () => {
    process.env.RIDER_APP_RINGTONE_FIXED = "true";
    expect((await sent("NEW_DELIVERY_BROADCAST")).data.eventType).toBe("NEW_DELIVERY_BROADCAST");
  });
});
