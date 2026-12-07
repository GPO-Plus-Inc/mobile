// QA #38 follow-up: C1 (rolling 15-minute send budget per owner + 429 Retry-After pause), L-1 (the offline
// headless save never trims another owner's batches) and L-3 (a callback the OS queued for a removed watch
// sends nothing, job-less and job-bound).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5 },
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: {} })),
}));

import React from "react";
import renderer, { act } from "react-test-renderer";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { v1 } from "../src/api/v1";
import {
  LOCATION_BATCHES_KEY, LOCATION_OWNER_HINT_KEY, MAX_BATCH_ATTEMPTS, MAX_PENDING_BATCHES, MAX_PENDING_POINTS, MAX_SENDS_PER_RUN,
  batchBackoffMs, sendLocationPoints,
} from "../src/utils/locationBatchBuffer";
import {
  LOCATION_SEND_BUDGET_KEY, LOCATION_SEND_BUDGET, LOCATION_SEND_WINDOW_MS, MAX_RETRY_AFTER_MS, retryAfterMsOf,
} from "../src/utils/locationSendBudget";
import { useLocationTracking, __resetForegroundSenderForTests } from "../src/hooks/useLocationTracking";
import { useAuthStore } from "../src/utils/auth/store";
import { bumpSessionEpoch } from "../src/utils/sessionReset";

const ORIGIN = "https://api.prismplus.ai";
const prevBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const A = { user_id: "uA", org_id: "org1", origin: ORIGIN };
const B = { user_id: "uB", org_id: "org1", origin: ORIGIN };
const T0 = Date.parse("2026-12-07T12:00:00.000Z");
const MIN = 60_000;
const pt = (n, t = T0) => ({ latitude: 30 + n / 10000, longitude: -115, timestamp: new Date(t + n * 1000).toISOString() });
const batch = (key, owner, points, extra = {}) => ({ key, owner, points, attempts: 0, nextAttemptAt: 0, createdAt: T0, ...extra });
const stored = async () => JSON.parse((await AsyncStorage.getItem(LOCATION_BATCHES_KEY)) || "[]");
const budget = async () => JSON.parse((await AsyncStorage.getItem(LOCATION_SEND_BUDGET_KEY)) || "{}");
const ok = () => ({ ok: true, status: 202, data: { accepted: 1 } });

let clock;
const now = () => clock;
beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = ORIGIN; });
afterAll(() => { if (prevBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = prevBase; });
beforeEach(async () => {
  clock = T0;
  jest.clearAllMocks();
  await AsyncStorage.clear();
  useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("C1 rolling 15-minute send budget", () => {
  test("the budget is 45 per 15 minutes (15 under the API's 60) and the F5 limits are unchanged", () => {
    expect(LOCATION_SEND_BUDGET).toBe(45);
    expect(LOCATION_SEND_WINDOW_MS).toBe(15 * MIN);
    expect(LOCATION_SEND_BUDGET).toBeLessThan(60);
    expect([MAX_PENDING_BATCHES, MAX_PENDING_POINTS, MAX_BATCH_ATTEMPTS, MAX_SENDS_PER_RUN]).toEqual([120, 1500, 24, 20]);
  });

  test("draining a full 120-batch backlog at 1 wake/min stays at or under 45 requests in every rolling 15 minutes", async () => {
    const hits = [];
    const api = { postLocationBatch: jest.fn(async () => { hits.push(clock); return ok(); }) };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(Array.from({ length: 120 }, (_, i) => batch(`k${i}`, A, [pt(i)]))));
    for (let w = 0; w < 60; w++) { await sendLocationPoints(null, { api, owner: A, now }); clock += MIN; }
    for (const t of hits) {
      const inWindow = hits.filter((h) => h >= t && h < t + 15 * MIN).length;
      expect(inWindow).toBeLessThanOrEqual(LOCATION_SEND_BUDGET);
    }
    expect(hits.length).toBe(120); // everything is still sent, just paced
    expect(await stored()).toEqual([]);
  });

  test("one wake still sends at most MAX_SENDS_PER_RUN (20) requests", async () => {
    const api = { postLocationBatch: jest.fn(async () => ok()) };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(Array.from({ length: 120 }, (_, i) => batch(`k${i}`, A, [pt(i)]))));
    await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(MAX_SENDS_PER_RUN);
  });

  test("the budget is persisted per owner: a new JS run (headless wake / app restart) sees the earlier sends", async () => {
    const api = { postLocationBatch: jest.fn(async () => ok()) };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(Array.from({ length: 120 }, (_, i) => batch(`k${i}`, A, [pt(i)]))));
    for (let w = 0; w < 3; w++) { await sendLocationPoints(null, { api, owner: A, now }); clock += MIN; }
    expect(api.postLocationBatch).toHaveBeenCalledTimes(45);
    // "restart": nothing in memory is reused; only AsyncStorage
    await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(45);
    expect((await stored()).length).toBe(75);
  });

  test("the window rolls: sends older than 15 minutes free budget", async () => {
    const api = { postLocationBatch: jest.fn(async () => ok()) };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(Array.from({ length: 120 }, (_, i) => batch(`k${i}`, A, [pt(i)]))));
    for (let w = 0; w < 3; w++) { await sendLocationPoints(null, { api, owner: A, now }); clock += MIN; }
    expect(api.postLocationBatch).toHaveBeenCalledTimes(45);
    clock = T0 + 15 * MIN + 1; // the first wake's 20 sends left the window
    await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(65);
  });

  test("budgets are separate per owner", async () => {
    const api = { postLocationBatch: jest.fn(async () => ok()) };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(Array.from({ length: 60 }, (_, i) => batch(`a${i}`, A, [pt(i)]))));
    for (let w = 0; w < 3; w++) { await sendLocationPoints(null, { api, owner: A, now }); clock += MIN; }
    expect(api.postLocationBatch).toHaveBeenCalledTimes(45);
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(Array.from({ length: 10 }, (_, i) => batch(`b${i}`, B, [pt(i)]))));
    useAuthStore.setState({ user: { id: "uB", organizationId: "org1" }, isAuthenticated: true });
    await sendLocationPoints(null, { api, owner: B, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(55);
  });

  test("a budget-deferred batch is kept unchanged (no attempt counted, nothing dropped)", async () => {
    const api = { postLocationBatch: jest.fn(async () => ok()) };
    const pre = Array.from({ length: 50 }, (_, i) => batch(`k${i}`, A, [pt(i)]));
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(pre));
    for (let w = 0; w < 3; w++) { await sendLocationPoints(null, { api, owner: A, now }); }
    const r = await sendLocationPoints(null, { api, owner: A, now });
    expect(r.deferred).toBe("budget");
    const s = await stored();
    expect(s.length).toBe(5);
    expect(s.every((b) => b.attempts === 0)).toBe(true);
  });

  test("fix2: a sign-out during the budget read writes no budget record and sends nothing", async () => {
    const api = { postLocationBatch: jest.fn(async () => ok()) };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([batch("k0", A, [pt(0)])]));
    const realGet = AsyncStorage.getItem.getMockImplementation?.() || AsyncStorage.getItem;
    const orig = AsyncStorage.getItem;
    AsyncStorage.getItem = jest.fn(async (k) => {
      if (k === LOCATION_SEND_BUDGET_KEY) bumpSessionEpoch();
      return orig(k);
    });
    try {
      await sendLocationPoints(null, { api, owner: A, now });
    } finally {
      AsyncStorage.getItem = orig;
    }
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(LOCATION_SEND_BUDGET_KEY)).toBeNull();
  });
});

describe("C1 429 Retry-After", () => {
  test("Retry-After in seconds pauses every send of the owner until then; batches are kept, not dropped", async () => {
    const api = { postLocationBatch: jest.fn(async () => ({ ok: false, status: 429, data: {}, retryAfter: 300 })) };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([batch("k0", A, [pt(0)]), batch("k1", A, [pt(1)])]));
    await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect((await stored()).map((b) => b.key)).toEqual(["k0", "k1"]);
    api.postLocationBatch.mockImplementation(async () => ok());
    clock = T0 + 299_000;
    const r = await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(r.deferred).toBe("retry_after");
    clock = T0 + 300_001;
    await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(3);
    expect(await stored()).toEqual([]);
  });

  test("Retry-After as an HTTP-date is honored", async () => {
    const at = new Date(T0 + 120_000).toUTCString();
    const api = { postLocationBatch: jest.fn(async () => ({ ok: false, status: 429, data: {}, retryAfter: at })) };
    await sendLocationPoints([pt(0)], { api, owner: A, now });
    api.postLocationBatch.mockImplementation(async () => ok());
    clock = T0 + 119_000;
    await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    clock = T0 + 121_000;
    await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(2);
  });

  test("a 429 without Retry-After keeps the old backoff behavior", async () => {
    const api = { postLocationBatch: jest.fn(async () => ({ ok: false, status: 429, data: {} })) };
    await sendLocationPoints([pt(0)], { api, owner: A, now });
    const rec = Object.values(await budget());
    expect(rec).toHaveLength(1);
    expect(rec[0].sends).toHaveLength(1); // the 429 attempt counts toward the budget
    expect(rec[0].pausedUntil).toBe(0); // but no Retry-After, so no pause
    api.postLocationBatch.mockImplementation(async () => ok());
    clock = T0 + batchBackoffMs(1) - 1;
    await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    clock = T0 + batchBackoffMs(1) + 1;
    await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(2);
  });

  test("retryAfterMsOf: seconds, numeric string, HTTP-date, raw header; capped at 1 h; only for 429", () => {
    expect(retryAfterMsOf({ status: 429, retryAfter: 30 }, T0)).toBe(30_000);
    expect(retryAfterMsOf({ status: 429, retryAfter: "45" }, T0)).toBe(45_000);
    expect(retryAfterMsOf({ status: 429, retryAfter: new Date(T0 + 90_000).toUTCString() }, T0)).toBe(90_000);
    expect(retryAfterMsOf({ status: 429, headers: { get: () => "10" } }, T0)).toBe(10_000);
    expect(retryAfterMsOf({ status: 429, retryAfter: 999_999 }, T0)).toBe(MAX_RETRY_AFTER_MS);
    expect(retryAfterMsOf({ status: 503, retryAfter: 30 }, T0)).toBeNull();
    expect(retryAfterMsOf({ status: 429 }, T0)).toBeNull();
  });
});

describe("L-1 offline headless save", () => {
  const headless = () => useAuthStore.setState({ user: null, isAuthenticated: false });
  const net = () => ({ ok: false, status: 0, network: true });

  test("at the batch cap, another owner's oldest batches are kept; only the hinted owner's oldest go", async () => {
    headless();
    await AsyncStorage.setItem(LOCATION_OWNER_HINT_KEY, JSON.stringify(A));
    const list = [
      ...Array.from({ length: 10 }, (_, i) => batch(`z${i}`, B, [pt(i)])),
      ...Array.from({ length: MAX_PENDING_BATCHES }, (_, i) => batch(`a${i}`, A, [pt(100 + i)])),
    ];
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(list));
    const api = { call: jest.fn(async () => net()), postLocationBatch: jest.fn(async () => net()) };
    const r = await sendLocationPoints([pt(500)], { api, now });
    const s = await stored();
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(s.filter((b) => b.owner.user_id === "uB").map((b) => b.key)).toEqual(list.slice(0, 10).map((b) => b.key));
    const mine = s.filter((b) => b.owner.user_id === "uA");
    expect(mine.length).toBe(MAX_PENDING_BATCHES);
    expect(mine[0].key).toBe("a1"); // the hinted owner's oldest went
    expect(r.droppedOverflow).toBe(1);
  });

  test("when every stored batch is another owner's, none is trimmed", async () => {
    headless();
    await AsyncStorage.setItem(LOCATION_OWNER_HINT_KEY, JSON.stringify(A));
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(Array.from({ length: MAX_PENDING_BATCHES }, (_, i) => batch(`z${i}`, B, [pt(i)]))));
    const api = { call: jest.fn(async () => net()), postLocationBatch: jest.fn(async () => net()) };
    const r = await sendLocationPoints([pt(500)], { api, now });
    const s = await stored();
    expect(s.filter((b) => b.owner.user_id === "uB").length).toBe(MAX_PENDING_BATCHES);
    expect(s.filter((b) => b.owner.user_id === "uA").length).toBe(1);
    expect(r.droppedOverflow).toBeUndefined();
  });

  test("another owner's batch older than 7 days is left alone by the offline save", async () => {
    headless();
    await AsyncStorage.setItem(LOCATION_OWNER_HINT_KEY, JSON.stringify(A));
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([batch("zold", B, [pt(1)], { createdAt: T0 - 8 * 24 * 3600_000 })]));
    const api = { call: jest.fn(async () => net()), postLocationBatch: jest.fn(async () => net()) };
    await sendLocationPoints([pt(2)], { api, now });
    expect((await stored()).map((b) => b.key)).toContain("zold");
  });
});

// ---------------------------------------------------------------- L-3 hook
describe("L-3 queued callbacks of a removed watch", () => {
  let watches, post;
  const SAMPLED = Date.UTC(2026, 11, 7, 18, 0, 0);
  const sample = (n = 0) => ({ coords: { latitude: 36 + n / 1e4, longitude: -115, accuracy: 5 }, timestamp: SAMPLED + n * 1000 });
  const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
  const lastWatch = () => watches[watches.length - 1];
  const emitOn = async (w, n) => { await act(async () => { w.cb(sample(n)); await flush(); }); };
  let savedState;
  beforeAll(() => { savedState = AppState.currentState; });
  afterAll(() => { AppState.currentState = savedState; });
  beforeEach(() => {
    __resetForegroundSenderForTests();
    watches = [];
    AppState.currentState = "active";
    AppState.addEventListener.mockImplementation(() => ({ remove: jest.fn() }));
    Location.watchPositionAsync.mockImplementation(async (_o, cb) => { const w = { cb, remove: jest.fn() }; watches.push(w); return w; });
    post = jest.spyOn(v1, "postLocationBatch").mockResolvedValue(ok());
  });

  async function mount(jobId, enabled) {
    const ref = {};
    function H({ on }) { ref.v = useLocationTracking(jobId, on); return null; }
    let tree;
    await act(async () => { tree = renderer.create(<H on={enabled} />); });
    await act(async () => { await flush(); });
    return {
      ref,
      setEnabled: async (on) => { await act(async () => { tree.update(<H on={on} />); }); await act(async () => { await flush(); }); },
      unmount: () => act(() => tree.unmount()),
    };
  }

  test("job-less: clock-out removes the watch, and a callback the OS already queued is not sent", async () => {
    const h = await mount(null, true);
    const w = lastWatch();
    await emitOn(w, 1);
    expect(post).toHaveBeenCalledTimes(1);
    await h.setEnabled(false);
    expect(w.remove).toHaveBeenCalled();
    post.mockClear();
    await emitOn(w, 2);
    expect(post).not.toHaveBeenCalled();
    h.unmount();
  });

  test("job-bound: a queued callback after the watch was removed is not sent", async () => {
    const h = await mount("job-1", true);
    const w = lastWatch();
    await emitOn(w, 1);
    expect(post).toHaveBeenCalledTimes(1);
    await h.setEnabled(false);
    post.mockClear();
    await emitOn(w, 2);
    expect(post).not.toHaveBeenCalled();
    h.unmount();
  });

  test("a queued callback after stopTracking (job-bound) is not sent", async () => {
    const h = await mount("job-1", true);
    const w = lastWatch();
    await act(async () => { await h.ref.v.stopTracking(); await flush(); });
    await emitOn(w, 1);
    expect(post).not.toHaveBeenCalled();
    h.unmount();
  });

  test("after a restart, the new watch sends and the old watch's queued callback does not", async () => {
    const h = await mount(null, true);
    const old = lastWatch();
    await h.setEnabled(false);
    await h.setEnabled(true);
    expect(watches.length).toBe(2);
    await emitOn(old, 1);
    expect(post).not.toHaveBeenCalled();
    await emitOn(lastWatch(), 2);
    expect(post).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  test("Settings manual start (trackingEnabled false, Manual Control on) still sends while its watch is live, and not after Stop", async () => {
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ manualControlEnabled: true, privacyModeEnabled: false, lowBatteryMode: false }));
    const h = await mount(null, false);
    await act(async () => { await h.ref.v.startTracking(); await flush(); });
    const w = lastWatch();
    await emitOn(w, 1);
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => { await h.ref.v.stopTracking(); await flush(); });
    await emitOn(w, 2);
    expect(post).toHaveBeenCalledTimes(1);
    h.unmount();
  });
});
