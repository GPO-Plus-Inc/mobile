// QA F1 (#34): a location send in flight at sign-out or account deletion that then fails must not
// write the old user's batches back to storage after the wipe. locationBatchBuffer uses the same
// epoch guard as useOfflineSync / useJobs: isLocalWipeInProgress() || epoch !== getSessionEpoch().
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({ cacheDirectory: "file:///c/", documentDirectory: "file:///d/", deleteAsync: jest.fn(async () => {}) }));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));

import fs from "fs";
import path from "path";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { LOCATION_BATCHES_KEY, loadLocationBatches, sendLocationPoints } from "../src/utils/locationBatchBuffer";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";
import { beginLocalWipe, endLocalWipe } from "../src/utils/wipeGate";
import { useAuthStore } from "../src/utils/auth/store";

const A = { user_id: "uA", org_id: "org1" };
const pt = () => ({ latitude: 36.1, longitude: -115.1, timestamp: new Date().toISOString() });
const abortError = () => Object.assign(new Error("Aborted"), { name: "AbortError" });

// Each failure class as the buffer's send() sees it from v1.call.
const FAILURES = {
  network: (settle) => settle.reject(new Error("Network request failed")),
  timeout: (settle) => settle.reject(abortError()), // v1.call aborts after 8 s and rethrows
  "5xx": (settle) => settle.resolve({ ok: false, status: 503, data: { error: "Service Unavailable" } }),
  "429": (settle) => settle.resolve({ ok: false, status: 429, retryAfter: 30, data: { errorCode: "RATE_LIMITED" } }),
};

function pendingApi() {
  const settles = [];
  const api = {
    postLocationBatch: jest.fn(() => new Promise((resolve, reject) => settles.push({ resolve, reject }))),
  };
  return { api, settles };
}
async function waitForCalls(api, n) {
  for (let i = 0; i < 50 && api.postLocationBatch.mock.calls.length < n; i++) await Promise.resolve();
  expect(api.postLocationBatch).toHaveBeenCalledTimes(n);
}

let warn;
beforeEach(async () => {
  jest.clearAllMocks();
  endLocalWipe();
  await AsyncStorage.clear();
  useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { endLocalWipe(); warn.mockRestore(); });

describe.each(Object.keys(FAILURES))("in flight, then %s", (kind) => {
  test("control: with no sign-out the failed batch is kept for retry (same key)", async () => {
    const { api, settles } = pendingApi();
    const p = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    FAILURES[kind](settles[0]);
    await p;
    const list = await loadLocationBatches();
    expect(list).toHaveLength(1);
    expect(list[0].key).toBe(api.postLocationBatch.mock.calls[0][1].idempotencyKey);
  });
  test("sign-out during the request: nothing is written back after the wipe", async () => {
    const { api, settles } = pendingApi();
    const p = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    await clearUserDataOnSignOut(); // bumps the session epoch, clears the buffer
    useAuthStore.setState({ user: null, isAuthenticated: false });
    FAILURES[kind](settles[0]);
    await p;
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
  test("account deletion during the request: nothing is written back after the wipe", async () => {
    const { api, settles } = pendingApi();
    const p = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    beginLocalWipe(); // first step of wipeLocalData
    await AsyncStorage.clear(); // its asyncStorage step
    FAILURES[kind](settles[0]);
    await p;
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
});

describe("guard details", () => {
  test("signed out mid-run: later saved batches are not sent", async () => {
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([
      { key: "prism-old-000001", owner: A, points: [pt()], attempts: 1, nextAttemptAt: 0, createdAt: Date.now() },
    ]));
    const { api, settles } = pendingApi();
    const p = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    await clearUserDataOnSignOut();
    settles[0].resolve({ ok: true, status: 202, data: { accepted: 1 } });
    await p;
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
  test("while a deletion wipe is in progress nothing is saved, even before the first send", async () => {
    beginLocalWipe();
    const { api } = pendingApi();
    await sendLocationPoints([pt()], { api, owner: A });
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
  test("wipeLocalData opens the wipe gate before any step, so the guard sees it", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/utils/wipeLocalData.js"), "utf8");
    const body = src.slice(src.indexOf("export async function wipeLocalData"));
    expect(body.indexOf("beginLocalWipe()")).toBeGreaterThan(-1);
    expect(body.indexOf("beginLocalWipe()")).toBeLessThan(body.indexOf("WIPE_STEPS"));
  });
});
