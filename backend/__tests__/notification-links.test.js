import { afterEach, describe, expect, test } from "@jest/globals";
import { buildNotification } from "../app/modules/notifications/notification.builder.js";
import { NOTIFICATION_EVENTS } from "../app/modules/notifications/notification.constants.js";

const saved = { front: process.env.FRONTEND_URL, web: process.env.WEB_APP_URL };
const restore = (key, value) => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};
afterEach(() => {
  restore("FRONTEND_URL", saved.front);
  restore("WEB_APP_URL", saved.web);
});

const riderLink = () =>
  buildNotification(NOTIFICATION_EVENTS.NEW_DELIVERY_BROADCAST, {
    orderId: "ORD-1",
    deliveryIds: ["6afd91711e57a35fb77cd434"],
  })[0].data.link;

describe("links in phone notifications", () => {
  test.each(["http://localhost:5173", "http://127.0.0.1:5173/", ""])(
    "never point to the developer's computer (%p)",
    (value) => {
      process.env.FRONTEND_URL = value;
      delete process.env.WEB_APP_URL;
      expect(riderLink()).toBe("https://athreyadelivery.com/delivery/dashboard?offer=ORD-1");
    },
  );

  test("use the configured website", () => {
    process.env.FRONTEND_URL = "https://staging.example.com/";
    expect(riderLink()).toBe("https://staging.example.com/delivery/dashboard?offer=ORD-1");
  });
});
