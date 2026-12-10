// QA F3: the foreground path (the hook with a jobId) saves a failed send through the same owner-bound buffer
// as the background task, instead of losing it. fix2 guards stay: nothing is saved after a sign-out, and
// another user's batch is never sent.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3, High: 4 },
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })), // foreground only
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
}));

import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { v1 } from "../src/api/v1";
import { LOCATION_BATCHES_KEY, loadLocationBatches } from "../src/utils/locationBatchBuffer";
import { subscribeLocationStop } from "../src/utils/locationStop";
import { useLocationTracking } from "../src/hooks/useLocationTracking";
import { useAuthStore } from "../src/utils/auth/store";
import { bumpSessionEpoch } from "../src/utils/sessionReset";

const SAMPLED = Date.UTC(2026, 11, 7, 12, 30, 0);
const sample = (n = 0) => ({ coords: { latitude: 36 + n / 1e4, longitude: -115, accuracy: 5 }, timestamp: SAMPLED + n * 1000 });
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

let onSample;
async function mountHook() {
  Location.watchPositionAsync.mockImplementation(async (_opts, cb) => { onSample = cb; return { remove: jest.fn() }; });
  const ref = {};
  function H() { ref.v = useLocationTracking("job-1", true); return null; }
  let tree;
  await act(async () => { tree = renderer.create(<H />); });
  await act(async () => { await flush(); });
  expect(onSample).toBeDefined();
  return { ref, unmount: () => act(() => tree.unmount()) };
}
const emit = async (n) => { await act(async () => { onSample(sample(n)); await flush(); }); };

let post;
beforeEach(async () => {
  jest.clearAllMocks();
  onSample = undefined;
  await AsyncStorage.clear();
  useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
  post = jest.spyOn(v1, "postLocationBatch");
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test("a successful foreground send leaves nothing saved and carries the sampled time and the contract batteryMode", async () => {
  post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
  const { unmount } = await mountHook();
  await emit(1);
  expect(post).toHaveBeenCalledTimes(1);
  const [points, opts] = post.mock.calls[0];
  expect(points).toHaveLength(1);
  expect(points[0]).toMatchObject({ latitude: sample(1).coords.latitude, batteryMode: "high", timestamp: new Date(SAMPLED + 1000).toISOString() });
  expect(typeof opts.idempotencyKey).toBe("string");
  expect(await loadLocationBatches()).toEqual([]);
  unmount();
});

test("a failed foreground send is SAVED (owner bound, its Idempotency-Key kept) and waits behind its backoff", async () => {
  post.mockRejectedValueOnce(new Error("Network request failed"));
  post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
  const { unmount } = await mountHook();
  await emit(1);
  let saved = await loadLocationBatches();
  expect(saved).toHaveLength(1);
  expect(saved[0].owner).toMatchObject({ user_id: "uA", org_id: "org1" });
  expect(saved[0].points[0].latitude).toBe(sample(1).coords.latitude);
  const key = saved[0].key;
  expect(post.mock.calls[0][1].idempotencyKey).toBe(key);

  // not due yet (backoff): the next sample is sent, the saved batch waits with its key
  await emit(2);
  saved = await loadLocationBatches();
  expect(saved.map((b) => b.key)).toEqual([key]);
  expect(post).toHaveBeenCalledTimes(2);
  unmount();
});

test("503 and 429 are kept for retry; a 400 is dropped (cannot succeed)", async () => {
  post.mockResolvedValueOnce({ ok: false, status: 503, data: {} });
  const { unmount } = await mountHook();
  await emit(1);
  expect(await loadLocationBatches()).toHaveLength(1);
  await AsyncStorage.clear();
  post.mockResolvedValueOnce({ ok: false, status: 429, data: {} });
  await emit(2);
  expect(await loadLocationBatches()).toHaveLength(1);
  await AsyncStorage.clear();
  post.mockResolvedValueOnce({ ok: false, status: 400, data: { errorCode: "VALIDATION_ERROR" } });
  await emit(3);
  expect(await loadLocationBatches()).toEqual([]);
  unmount();
});

test("a stop answer (401, NOT_CLOCKED_IN, 403) stops tracking, clears the owner's batches and tells listeners", async () => {
  for (const [res, reason] of [
    [{ ok: false, status: 401, data: {} }, "unauthorized"],
    [{ ok: false, status: 409, data: { errorCode: "NOT_CLOCKED_IN" } }, "not_clocked_in"],
    [{ ok: false, status: 403, data: { errorCode: "FORBIDDEN" } }, "forbidden"],
  ]) {
    await AsyncStorage.clear();
    onSample = undefined;
    post.mockReset();
    post.mockResolvedValue(res);
    const heard = [];
    const unsub = subscribeLocationStop((r) => heard.push(r));
    const { unmount } = await mountHook();
    await emit(1);
    unsub();
    expect(heard).toEqual([reason]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(await loadLocationBatches()).toEqual([]);
    unmount();
  }
});

test("fix2: a send that fails AFTER a sign-out saves nothing (no re-save of the old user's point)", async () => {
  let rejectSend;
  post.mockImplementation(() => new Promise((_res, rej) => { rejectSend = rej; }));
  const { unmount } = await mountHook();
  await act(async () => { onSample(sample(1)); await flush(); });
  expect(post).toHaveBeenCalledTimes(1);
  // sign out while the request is in flight
  bumpSessionEpoch();
  useAuthStore.setState({ user: null, isAuthenticated: false });
  await AsyncStorage.clear();
  await act(async () => { rejectSend(new Error("Network request failed")); await flush(); });
  expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  unmount();
});

test("fix2: a saved batch of another user is dropped unsent when this user's sample goes out", async () => {
  const theirs = { key: "k-theirs-0001", owner: { user_id: "uB", org_id: "org2" }, points: [sample(9)], attempts: 0, nextAttemptAt: 0, createdAt: Date.now() };
  await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([theirs]));
  post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
  const { unmount } = await mountHook();
  await emit(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls.every((c) => c[1].idempotencyKey !== "k-theirs-0001")).toBe(true);
  expect(await loadLocationBatches()).toEqual([]);
  unmount();
});

test("the hook no longer calls postLocationBatch without the buffer (no unsaved send path)", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "../src/hooks/useLocationTracking.js"), "utf8");
  expect(src).not.toMatch(/v1\.postLocationBatch/);
  expect(src).toMatch(/sendLocationPoints/);
});
