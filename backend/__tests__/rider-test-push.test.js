import { jest } from "@jest/globals";

let phones = 1;
let created = [];
const deliver = jest.fn(async () => {});
const notify = jest.fn(async () => ({ notificationIds: ["n1"], enqueued: 1 }));

jest.unstable_mockModule("../app/modules/notifications/token.model.js", () => ({
  default: { countDocuments: async () => phones },
}));
jest.unstable_mockModule("../app/modules/notifications/notification.model.js", () => ({
  default: {
    create: async (doc) => {
      created.push(doc);
      return { ...doc, _id: "n1" };
    },
  },
}));
jest.unstable_mockModule("../app/modules/notifications/notification.worker.js", () => ({
  deliverNotificationById: deliver,
}));
jest.unstable_mockModule("../app/modules/notifications/notification.service.js", () => ({ notify }));

const { testPushNotification } = await import(
  "../app/modules/notifications/notification.controller.js"
);

const call = async (role, body = {}) => {
  const res = {};
  res.status = (c) => ((res.statusCode = c), res);
  res.json = (b) => ((res.body = b), res);
  await testPushNotification({ user: { id: "u1", role }, body }, res);
  return res;
};

beforeEach(() => {
  jest.useFakeTimers();
  phones = 1;
  created = [];
  deliver.mockClear();
  notify.mockClear();
});
afterEach(() => jest.useRealTimers());

test("a rider's test goes to the rider, after the delay", async () => {
  const res = await call("delivery", { delaySeconds: 5 });
  expect(res.statusCode).toBe(200);
  expect(created[0]).toMatchObject({ userId: "u1", role: "delivery", recipientModel: "Delivery" });
  expect(created[0].data.link).toMatch(/\/delivery\/profile$/);
  jest.advanceTimersByTime(4900);
  expect(deliver).not.toHaveBeenCalled();
  jest.advanceTimersByTime(200);
  expect(deliver).toHaveBeenCalledWith("n1");
});

test("the delay cannot be longer than 30 seconds", async () => {
  expect((await call("delivery", { delaySeconds: 9999 })).body.result.delaySeconds).toBe(30);
});

test("no saved phone: says so, sends nothing", async () => {
  phones = 0;
  expect((await call("delivery")).statusCode).toBe(409);
  expect(created).toHaveLength(0);
});

test("customers keep their own test", async () => {
  expect((await call("customer")).statusCode).toBe(200);
  expect(notify).toHaveBeenCalled();
  expect(created).toHaveLength(0);
});
