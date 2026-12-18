import { beforeEach, describe, expect, test } from "@jest/globals";
import { getStoredAuthToken, removeAuthToken, saveAuthToken } from "../../core/utils/authStorage.js";
import { ensureStorageSchema } from "../../core/utils/storage.js";

/** Browser storage that refuses to save more than `limit` characters. */
class FakeStorage {
  constructor(limit) { this.map = new Map(); this.limit = limit; }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  removeItem(k) { this.map.delete(k); }
  setItem(k, v) {
    let used = 0;
    for (const [a, b] of this.map) if (a !== k) used += a.length + b.length;
    if (used + k.length + v.length > this.limit) {
      const error = new Error("full"); error.name = "QuotaExceededError"; throw error;
    }
    this.map.set(k, v);
  }
}
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const TOKEN = `${b64({ alg: "HS256" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 1000 })}.sig`;
const KEY = "auth_delivery";
const setup = (local, session = 5000) => {
  globalThis.window = { localStorage: new FakeStorage(local), sessionStorage: new FakeStorage(session) };
};

describe("saving a login", () => {
  beforeEach(() => { setup(1000); removeAuthToken(KEY); });

  test("normally goes to localStorage only", () => {
    saveAuthToken(KEY, TOKEN);
    expect(window.localStorage.getItem(KEY)).toBe(TOKEN);
    expect(window.sessionStorage.length).toBe(0);
  });

  test("full of saved translations: they make room for the login", () => {
    window.localStorage.setItem("athreya_tr_en:te:Hello", "x".repeat(950));
    saveAuthToken(KEY, TOKEN);
    expect(window.localStorage.getItem(KEY)).toBe(TOKEN);
  });

  test("full of something else: login still works, other data is untouched", () => {
    window.localStorage.setItem("other_project", "x".repeat(985));
    saveAuthToken(KEY, TOKEN);
    expect(getStoredAuthToken(KEY)).toBe(TOKEN);
    expect(window.localStorage.getItem("other_project")).toHaveLength(985);
    removeAuthToken(KEY);
    expect(getStoredAuthToken(KEY)).toBeNull();
  });

  test("full storage: a page reload keeps the login", () => {
    window.localStorage.setItem("other_project", "x".repeat(985));
    ensureStorageSchema();
    saveAuthToken(KEY, TOKEN);
    ensureStorageSchema();
    expect(getStoredAuthToken(KEY)).toBe(TOKEN);
  });

  test("nothing can be saved at all: login works until reload", () => {
    setup(0, 0);
    saveAuthToken(KEY, TOKEN);
    expect(getStoredAuthToken(KEY)).toBe(TOKEN);
  });
});
