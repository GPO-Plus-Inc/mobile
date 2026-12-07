// Contract #44 v3 (API 49bb3290): location-batch retries are idempotent server-side. The batch
// id is the Idempotency-Key header (required, 8-128 chars); the server replays the first answer
// for the same key + same body, 409 IDEMPOTENCY_CONFLICT for the same key + different body, and
// 409 IDEMPOTENCY_IN_PROGRESS while the first is still running. Each batch must keep one key
// (and an identical body) across all its retries.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///c/",
  documentDirectory: "file:///d/",
  deleteAsync: jest.fn(async () => {}),
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { createV1Api } from "../src/api/v1";
import { handleBackgroundLocation } from "../src/tasks/backgroundLocationTask";
import {
  LOCATION_BATCHES_KEY,
  MAX_BATCH_ATTEMPTS,
  MAX_PENDING_BATCHES,
  batchBackoffMs,
  clearLocationBatches,
  currentLocationOwner,
  loadLocationBatches,
  sendLocationPoints,
} from "../src/utils/locationBatchBuffer";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";
import { useAuthStore } from "../src/utils/auth/store";

const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/; // API utils/idempotency.js
const A = { user_id: "uA", org_id: "org1" };
const B = { user_id: "uB", org_id: "org1" };
const pt = (n) => ({ latitude: n, longitude: n, timestamp: "2026-12-04T20:00:00.000Z" });

// A scripted server that also enforces the API's idempotency rules.
function server(script) {
  const calls = [];
  const seen = new Map(); // key -> body json
  const request = async (path, init = {}) => {
    const key = init.headers["Idempotency-Key"];
    const body = init.body;
    calls.push({ path, key, body: JSON.parse(body) });
    const step = script.shift() || { status: 202 };
    if (step.throw) throw new Error("Network request failed");
    let status = step.status;
    let json = step.json || { accepted: JSON.parse(body).points.length };
    if (seen.has(key) && seen.get(key) !== body) { status = 409; json = { success: false, error: { code: "IDEMPOTENCY_CONFLICT", message: "x" } }; }
    seen.set(key, body);
    return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}

const signInAs = (o) => useAuthStore.setState({ user: { id: o.user_id, organizationId: o.org_id }, isAuthenticated: true });

let clock;
const now = () => clock;
let warn;
beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  clock = Date.parse("2026-12-04T20:00:00.000Z");
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  // Fix2 (Security M1/M2): a run is bound to the signed-in session, so `owner: A` below only sends
  // while A is the signed-in user.
  signInAs(A);
});
afterEach(() => warn.mockRestore());

describe("stable key per batch", () => {
  test("a batch is saved with its key before the first send, and retries reuse key and body", async () => {
    const { api, calls } = server([{ throw: true }, { status: 503 }, { status: 202 }]);
    let r = await sendLocationPoints([pt(1), pt(2)], { api, owner: A, now });
    expect(r).toMatchObject({ sent: 0, network: true, pending: 1 });
    const [saved] = await loadLocationBatches();
    expect(saved.key).toMatch(KEY_RE);
    expect(saved.attempts).toBe(1);

    clock += batchBackoffMs(1);
    r = await sendLocationPoints([], { api, owner: A, now });
    expect(r).toMatchObject({ sent: 0, status: 503, pending: 1 });

    clock += batchBackoffMs(2);
    r = await sendLocationPoints(null, { api, owner: A, now });
    expect(r).toMatchObject({ sent: 2, pending: 0 });

    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => c.key)).size).toBe(1);
    expect(calls.every((c) => c.path === "/v1/location-batches")).toBe(true);
    expect(new Set(calls.map((c) => JSON.stringify(c.body))).size).toBe(1); // identical body
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });

  test("different batches get different keys; a due old batch goes first", async () => {
    const { api, calls } = server([{ status: 500 }, { status: 202 }, { status: 202 }]);
    await sendLocationPoints([pt(1)], { api, owner: A, now });
    clock += batchBackoffMs(1);
    const r = await sendLocationPoints([pt(2)], { api, owner: A, now });
    expect(r.sent).toBe(2);
    expect(calls.map((c) => c.body.points[0].latitude)).toEqual([1, 1, 2]);
    expect(calls[0].key).toBe(calls[1].key);
    expect(calls[2].key).not.toBe(calls[0].key);
  });

  test("not due yet: kept, not sent; a new batch waits behind a failing one", async () => {
    const { api, calls } = server([{ status: 502 }]);
    await sendLocationPoints([pt(1)], { api, owner: A, now });
    const r = await sendLocationPoints([pt(2)], { api, owner: A, now }); // pt(1) not due
    // pt(1) skipped (backoff), pt(2) sent fresh
    expect(calls.map((c) => c.body.points[0].latitude)).toEqual([1, 2]);
    expect(r.pending).toBe(1);
  });

  test("IDEMPOTENCY_IN_PROGRESS is retried with the same key", async () => {
    const { api, calls } = server([{ status: 409, json: { success: false, error: { code: "IDEMPOTENCY_IN_PROGRESS", message: "x" } } }, { status: 202 }]);
    await sendLocationPoints([pt(1)], { api, owner: A, now });
    clock += batchBackoffMs(1);
    const r = await sendLocationPoints([], { api, owner: A, now });
    expect(r.sent).toBe(1);
    expect(calls[0].key).toBe(calls[1].key);
  });
});

describe("bounded", () => {
  test("gives up after MAX_BATCH_ATTEMPTS", async () => {
    const { api, calls } = server(Array.from({ length: MAX_BATCH_ATTEMPTS + 10 }, () => ({ status: 503 })));
    await sendLocationPoints([pt(1)], { api, owner: A, now });
    for (let i = 1; i < MAX_BATCH_ATTEMPTS + 3; i++) {
      clock += batchBackoffMs(i) + 1;
      await sendLocationPoints([], { api, owner: A, now });
    }
    expect(calls).toHaveLength(MAX_BATCH_ATTEMPTS);
    expect(await loadLocationBatches()).toEqual([]);
  });
  test("keeps at most MAX_PENDING_BATCHES (oldest dropped) and drops batches older than 7 days", async () => {
    const { api } = server(Array.from({ length: MAX_PENDING_BATCHES + 20 }, () => ({ throw: true })));
    for (let i = 0; i < MAX_PENDING_BATCHES + 5; i++) {
      clock += 1;
      await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify((await loadLocationBatches()).map((b) => ({ ...b, nextAttemptAt: clock + 1e9 }))));
      await sendLocationPoints([pt(i)], { api, owner: A, now });
    }
    const list = await loadLocationBatches();
    expect(list.length).toBeLessThanOrEqual(MAX_PENDING_BATCHES);
    expect(list.some((b) => b.points[0].latitude === 0)).toBe(false);
    clock += 8 * 24 * 3600 * 1000;
    await sendLocationPoints([], { api, owner: A, now });
    expect(await loadLocationBatches()).toEqual([]);
  });
  test("a non-retryable 4xx drops that batch only", async () => {
    const { api } = server([{ status: 400, json: { success: false, error: { code: "VALIDATION_ERROR", message: "x" } } }, { status: 202 }]);
    await sendLocationPoints([pt(1)], { api, owner: A, now });
    expect(await loadLocationBatches()).toEqual([]);
  });
});

describe("owner binding and stops", () => {
  test("no identity, no queue: sent once with a fresh key, never stored", async () => {
    const { api, calls } = server([{ throw: true }]);
    const r = await sendLocationPoints([pt(1)], { api, owner: null, now });
    expect(r).toMatchObject({ sent: 0, network: true, pending: 0 });
    expect(calls[0].key).toMatch(KEY_RE);
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
  test("another user's saved batches are dropped unsent", async () => {
    const { api, calls } = server([{ throw: true }, { status: 202 }]);
    await sendLocationPoints([pt(1)], { api, owner: A, now });
    clock += batchBackoffMs(1);
    signInAs(B);
    await sendLocationPoints([pt(2)], { api, owner: B, now });
    expect(calls.map((c) => c.body.points[0].latitude)).toEqual([1, 2]);
    expect(await loadLocationBatches()).toEqual([]);
  });
  test.each([
    [401, { success: false, message: "Unauthorized" }, "unauthorized"],
    [409, { success: false, error: { code: "NOT_CLOCKED_IN", message: "Clock in before sending location." } }, "not_clocked_in"],
  ])("%i clears every saved batch of that owner and stops", async (status, json, reason) => {
    const { api, calls } = server([{ throw: true }, { throw: true }, { status, json }]);
    await sendLocationPoints([pt(1)], { api, owner: A, now });
    await sendLocationPoints([pt(2)], { api, owner: A, now }); // pt(1) not due, pt(2) fails
    const others = [{ key: "prism-other-0001", owner: B, points: [pt(9)], attempts: 0, nextAttemptAt: 0, createdAt: clock }];
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([...(await loadLocationBatches()).map((b) => ({ ...b, nextAttemptAt: 0 })), ...others]));
    const r = await sendLocationPoints([], { api, owner: A, now });
    expect(r.stopped).toBe(reason);
    expect(calls).toHaveLength(3);
    expect((await loadLocationBatches()).filter((b) => b.owner.user_id === "uA")).toEqual([]);
  });
  test("the background task: 401 stops the task and clears this owner's batches", async () => {
    useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
    expect(currentLocationOwner()).toMatchObject({ user_id: "uA", org_id: "org1" });
    const { api } = server([{ throw: true }, { status: 401, json: { success: false, message: "Unauthorized" } }]);
    const loc = { coords: { latitude: 1, longitude: 2 }, timestamp: Date.now() };
    expect(await handleBackgroundLocation({ data: { locations: [loc] } }, api)).toMatchObject({ network: true, pending: 1 });
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify((await loadLocationBatches()).map((b) => ({ ...b, nextAttemptAt: 0 }))));
    const r = await handleBackgroundLocation({ data: { locations: [loc] } }, api);
    expect(r).toMatchObject({ status: 401, stopped: "unauthorized" });
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalled();
    expect(await loadLocationBatches()).toEqual([]);
  });
  test("sign-out cleanup clears saved batches", async () => {
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([{ key: "prism-k-00000001", owner: A, points: [pt(1)], createdAt: clock }]));
    await clearUserDataOnSignOut();
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([{ key: "k1aaaaaaaa", owner: A, points: [] }, { key: "k2aaaaaaaa", owner: B, points: [] }]));
    await clearLocationBatches(A);
    expect((await loadLocationBatches()).map((b) => b.key)).toEqual(["k2aaaaaaaa"]);
  });
});
