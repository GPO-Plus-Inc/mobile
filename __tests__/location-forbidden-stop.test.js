// QA F4: a 403 on the location routes (an office role that may not send location) STOPS tracking and clears the
// owner's saved batches, instead of dropping one batch and sending another refused batch on the next wake.
// The fix2 owner / epoch guards still hold: a stop never touches another user's batches.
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
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
}));

import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { LOCATION_BATCHES_KEY, loadLocationBatches, sendLocationPoints } from "../src/utils/locationBatchBuffer";
import { LOCATION_STOP, locationStopReason, stopLocationForRefusal, subscribeLocationStop } from "../src/utils/locationStop";
import { handleBackgroundLocation } from "../src/tasks/backgroundLocationTask";
import { useLocationTracking } from "../src/hooks/useLocationTracking";
import { useAuthStore } from "../src/utils/auth/store";
import { bumpSessionEpoch } from "../src/utils/sessionReset";

const A = { user_id: "uA", org_id: "org1" };
const B = { user_id: "uB", org_id: "org2" };
const pt = (n = 0) => ({ latitude: 36 + n / 1e4, longitude: -115, timestamp: new Date(Date.UTC(2026, 11, 7, 12, 0, n)).toISOString() });
const forbidden = (data = { success: false, error: { code: "FORBIDDEN", message: "x" } }) => ({ ok: false, status: 403, data });

let warn;
beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("locationStopReason", () => {
  test("any 403 is a forbidden stop, whatever its body", () => {
    for (const data of [{ errorCode: "FORBIDDEN" }, { error: { code: "INSUFFICIENT_PERMISSIONS" } }, {}, undefined, { message: "nope" }]) {
      expect(locationStopReason({ ok: false, status: 403, data })).toBe(LOCATION_STOP.FORBIDDEN);
    }
  });
  test("401 stays unauthorized, NOT_CLOCKED_IN stays its own reason, and transient answers are not stops", () => {
    expect(locationStopReason({ ok: false, status: 401, data: {} })).toBe(LOCATION_STOP.UNAUTHORIZED);
    expect(locationStopReason({ ok: false, status: 409, data: { errorCode: "NOT_CLOCKED_IN" } })).toBe(LOCATION_STOP.NOT_CLOCKED_IN);
    for (const status of [400, 404, 408, 422, 429, 500, 503, 0]) {
      expect(locationStopReason({ ok: false, status, data: {} })).toBeNull();
    }
    expect(locationStopReason({ ok: true, status: 202, data: {} })).toBeNull();
  });
});

describe("the buffer", () => {
  test("a 403 stops: one request, stopped=forbidden, the owner's saved batches are cleared, the owner's later batches are not sent", async () => {
    const api = { postLocationBatch: jest.fn(async () => forbidden()) };
    const r = await sendLocationPoints([pt(1)], { api, owner: A });
    expect(r).toMatchObject({ sent: 0, status: 403, stopped: "forbidden" });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("older saved batches of the owner are cleared too, and another user's batches are never touched or sent (fix2 owner guard)", async () => {
    const mine = { key: "k-mine-00001", owner: A, points: [pt(1)], attempts: 3, nextAttemptAt: 0, createdAt: Date.now() };
    const theirs = { key: "k-theirs-0001", owner: B, points: [pt(2)], attempts: 0, nextAttemptAt: 0, createdAt: Date.now() };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([mine, theirs]));
    const api = { postLocationBatch: jest.fn(async () => forbidden()) };
    const r = await sendLocationPoints([pt(3)], { api, owner: A });
    expect(r.stopped).toBe("forbidden");
    // B's batch was dropped unsent by the owner filter at the start of the run (existing behaviour), never sent.
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    for (const call of api.postLocationBatch.mock.calls) expect(call[1].idempotencyKey).not.toBe("k-theirs-0001");
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("the stop is skipped when the session changed during the send: nothing is written", async () => {
    let release;
    const api = { postLocationBatch: jest.fn(() => new Promise((res) => { release = res; })) };
    const p = sendLocationPoints([pt(1)], { api, owner: A });
    for (let i = 0; i < 40 && api.postLocationBatch.mock.calls.length < 1; i++) await Promise.resolve();
    bumpSessionEpoch(); // signed out / wiped while the request was in flight
    await AsyncStorage.clear();
    release(forbidden());
    const r = await p;
    expect(r.stopped).toBe("forbidden"); // the verdict is still reported so tracking stops
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull(); // but no write after the wipe
  });

  test("a stored batch hitting 403 on a later wake stops and clears too", async () => {
    let status = 503;
    const api = { postLocationBatch: jest.fn(async () => (status === 403 ? forbidden() : { ok: false, status: 503, data: {} })) };
    let t = 1_000_000;
    await sendLocationPoints([pt(1)], { api, owner: A, now: () => t });
    expect((await loadLocationBatches()).length).toBe(1);
    status = 403; t += 31_000;
    const r = await sendLocationPoints(null, { api, owner: A, now: () => t });
    expect(r.stopped).toBe("forbidden");
    expect(await loadLocationBatches()).toEqual([]);
  });
});

describe("the background task", () => {
  test("403: the task is stopped once, listeners hear 'forbidden', and the result says stopped", async () => {
    const api = { postLocationBatch: jest.fn(async () => forbidden()) };
    const heard = [];
    const unsub = subscribeLocationStop((r) => heard.push(r));
    const r = await handleBackgroundLocation({ data: { locations: [{ coords: { latitude: 1, longitude: 2 }, timestamp: Date.now() }] } }, api);
    unsub();
    expect(r).toMatchObject({ status: 403, stopped: "forbidden" });
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    expect(heard).toEqual(["forbidden"]);
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(await loadLocationBatches()).toEqual([]);
  });
});

describe("the foreground hook", () => {
  test("a forbidden stop removes the watch, says why, and does not auto-restart", async () => {
    const remove = jest.fn();
    Location.watchPositionAsync.mockResolvedValue({ remove });
    const ref = {};
    function H() { ref.v = useLocationTracking(null, true); return null; }
    let tree;
    await act(async () => { tree = renderer.create(<H />); });
    await act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); });
    expect(ref.v.isTracking).toBe(true);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    await act(async () => { await stopLocationForRefusal(LOCATION_STOP.FORBIDDEN, { stopBackground: async () => {} }); for (let i = 0; i < 40; i++) await Promise.resolve(); });
    expect(remove).toHaveBeenCalled();
    expect(ref.v.isTracking).toBe(false);
    expect(ref.v.error).toMatch(/role does not share location/);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1); // never restarted
    act(() => tree.unmount());
  });
});
