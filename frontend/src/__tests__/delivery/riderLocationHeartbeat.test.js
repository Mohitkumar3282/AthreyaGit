import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { startRiderLocationHeartbeat } from "../../modules/delivery/utils/riderLocationHeartbeat.js";

const at = (latitude, longitude, accuracy = 20) => ({ coords: { latitude, longitude, accuracy } });
const tick = (ms) => jest.advanceTimersByTimeAsync(ms);
let visible;
let stop;
let geo;
let post;
let askNative;

const show = () => {
  document.visibilityState = "visible";
  visible();
};
const start = () => {
  stop = startRiderLocationHeartbeat({ geo, askNative, save: jest.fn(), post });
};

beforeEach(() => {
  jest.useFakeTimers({ now: 1_800_000_000_000 });
  globalThis.document = {
    visibilityState: "visible",
    addEventListener: (_type, fn) => { visible = fn; },
    removeEventListener: jest.fn(),
  };
  // A watch that never reports, as happens in the Android app.
  geo = {
    watchPosition: jest.fn(() => 7),
    clearWatch: jest.fn(),
    getCurrentPosition: jest.fn((ok) => ok(at(22.7174, 75.8716))),
  };
  post = jest.fn();
  askNative = jest.fn(async () => ({ lat: 22.72, lng: 75.87, accuracy: 15 }));
});
afterEach(() => {
  stop();
  jest.useRealTimers();
  delete globalThis.document;
});

describe("rider position is sent to the server", () => {
  test("at once when the app opens, without waiting for the GPS watch", () => {
    start();
    expect(post).toHaveBeenCalledWith(22.7174, 75.8716, 20);
  });

  test("again as soon as the app comes back on screen, and never while hidden", async () => {
    start();
    document.visibilityState = "hidden";
    await tick(10 * 60_000);
    expect(post).toHaveBeenCalledTimes(1);
    show();
    expect(post).toHaveBeenCalledTimes(2);
    expect(geo.clearWatch).toHaveBeenCalledWith(7); // a fresh watch replaces the silent one
  });

  test("about once a minute for a phone that is standing still", async () => {
    start();
    await tick(5 * 60_000);
    expect(post.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(post.mock.calls.length).toBeLessThanOrEqual(8);
  });

  test("from the Flutter app when the web view has no position", async () => {
    geo.getCurrentPosition = jest.fn((_ok, fail) => fail({ code: 1 }));
    start();
    await tick(0);
    expect(post).toHaveBeenCalledWith(22.72, 75.87, 15);
  });

  test("keeps trying when no position is available at all", async () => {
    geo.getCurrentPosition = jest.fn((_ok, fail) => fail({ code: 2 }));
    askNative = jest.fn(async () => { throw new Error("timeout"); });
    start();
    await tick(60_000);
    expect(post).not.toHaveBeenCalled();
    expect(geo.getCurrentPosition.mock.calls.length).toBeGreaterThan(2);
  });
});
