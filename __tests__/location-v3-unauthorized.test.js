// Contract #44 v3 (API 49bb3290): POST /v1/location-batches re-checks the user is Active at
// write time and answers 401 { success:false, message:"Unauthorized" } when they are not
// (deactivated, PendingDeletion); the auth middleware and /v1/auth/refresh refuse such a user
// too. On that 401 the app must stop GPS, clear the user's queued location work, go through
// the existing sign-out path, and never retry.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///data/user/0/app/cache/",
  documentDirectory: "file:///data/user/0/app/files/",
  deleteAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("expo-task-manager", () => {
  const reg = (global.__bgTasksV3 = global.__bgTasksV3 || new Map());
  return {
    defineTask: jest.fn((name, fn) => { reg.set(name, fn); }),
    isTaskDefined: jest.fn(() => true),
  };
});
const mockSub = { remove: jest.fn() };
jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3, High: 4 },
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  watchPositionAsync: jest.fn(async () => mockSub),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: {} })),
}));

import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { createApiClient } from "../src/api/client";
import { createV1Api } from "../src/api/v1";
import { createOperation } from "../src/api/offlineQueue";
import { handleBackgroundLocation } from "../src/tasks/backgroundLocationTask";
import { useLocationTracking } from "../src/hooks/useLocationTracking";
import { LOCATION_STOP, locationStopReason, stopLocationForRefusal, subscribeLocationStop } from "../src/utils/locationStop";
import { BACKGROUND_LOCATION_TASK } from "../src/constants/location";

const BASE = "https://api.example.invalid";
const QUEUE_KEY = "offlineSync_pendingOperations";
const OWNER = { id: "uA", organizationId: "org1" };
const loc = () => ({ coords: { latitude: 36.1, longitude: -115.1, accuracy: 5 }, timestamp: Date.now() });

function fakeStorage() {
  const s = { wiped: 0, access: "a".repeat(40), refresh: "r".repeat(40) };
  s.getAccessToken = async () => s.access;
  s.getRefreshToken = async () => s.refresh;
  s.saveTokenPair = async ({ accessToken, refreshToken }) => { s.access = accessToken; s.refresh = refreshToken; };
  s.wipe = async () => { s.wiped += 1; s.access = null; s.refresh = null; };
  return s;
}
const res = (status, json) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => json, text: async () => JSON.stringify(json) });

let warn, errSpy;
beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { warn.mockRestore(); errSpy.mockRestore(); });

describe("locationStopReason", () => {
  test("401 stops; ok, 5xx, 429, network-ish and other 4xx do not (yet)", () => {
    expect(locationStopReason({ ok: false, status: 401, data: {} })).toBe(LOCATION_STOP.UNAUTHORIZED);
    expect(locationStopReason({ ok: true, status: 202 })).toBeNull();
    expect(locationStopReason({ ok: false, status: 503 })).toBeNull();
    expect(locationStopReason({ ok: false, status: 429 })).toBeNull();
    expect(locationStopReason(null)).toBeNull();
  });
});

describe("background task on 401", () => {
  test("stops the background task, tells listeners, and is not retried", async () => {
    const heard = [];
    const unsub = subscribeLocationStop((r) => heard.push(r));
    const api = { postLocationBatch: jest.fn(async () => ({ ok: false, status: 401, data: { error: "Sign in required", errorCode: "UNAUTHENTICATED" } })) };
    const r = await handleBackgroundLocation({ data: { locations: [loc()] } }, api);
    unsub();
    expect(r).toMatchObject({ sent: 0, status: 401, stopped: "unauthorized" });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledWith(BACKGROUND_LOCATION_TASK);
    expect(heard).toEqual(["unauthorized"]);
    expect(warn.mock.calls.join(" ")).not.toMatch(/36\.1|115\.1/);
  });

  test("end to end with the real client: deactivated user -> refresh refused -> forced sign-out, queue cleared, no retry", async () => {
    // A location op queued by this user (the queued location work at this point).
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([
      createOperation({ type: "location_update", data: { latitude: 1, longitude: 2, timestamp: new Date().toISOString() } }, Date.now(), OWNER),
    ]));
    const seen = [];
    const fetchImpl = jest.fn(async (url) => {
      const path = new URL(url).pathname;
      seen.push(path);
      if (path === "/v1/location-batches") return res(401, { success: false, message: "Unauthorized" });
      if (path === "/v1/auth/refresh") return res(401, { success: false, message: "Unauthorized" });
      return res(200, { success: true });
    });
    const storage = fakeStorage();
    const client = createApiClient({ storage, fetchImpl, getBaseUrl: () => BASE });
    const api = createV1Api((p, init) => client.request(p, init));
    const heard = [];
    const unsub = subscribeLocationStop((r) => heard.push(r));

    const r = await handleBackgroundLocation({ data: { locations: [loc()] } }, api);
    expect(r).toMatchObject({ status: 401, stopped: "unauthorized" });
    expect(seen.filter((p) => p === "/v1/location-batches")).toHaveLength(1);
    expect(seen).toContain("/v1/auth/refresh");
    expect(storage.wiped).toBeGreaterThan(0); // forceSignOut wiped the session
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledWith(BACKGROUND_LOCATION_TASK);
    expect(JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || "[]")).toEqual([]); // queued location work cleared
    expect(heard).toEqual(["unauthorized"]);

    // Another background tick after sign-out: nothing reaches the network, still a stop.
    const before = seen.length;
    const r2 = await handleBackgroundLocation({ data: { locations: [loc()] } }, api);
    expect(seen.length).toBe(before);
    expect(r2).toMatchObject({ status: 401, stopped: "unauthorized" });
    unsub();
  });
});

describe("foreground hook on a server stop", () => {
  let ref, tree;
  function H({ enabled }) { ref.current = useLocationTracking(null, enabled); return null; }
  const flush = async () => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); }); };
  afterEach(() => { if (tree) act(() => tree.unmount()); tree = null; });

  test("drops the watch, says why, and does not auto-restart until tracking is switched off and on", async () => {
    ref = {};
    await act(async () => { tree = renderer.create(<H enabled />); });
    await flush();
    expect(ref.current.isTracking).toBe(true);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);

    await act(async () => { await stopLocationForRefusal(LOCATION_STOP.UNAUTHORIZED); });
    await flush();
    expect(mockSub.remove).toHaveBeenCalled();
    expect(ref.current.isTracking).toBe(false);
    expect(ref.current.error).toMatch(/Sign in again/);

    // still enabled: no restart loop
    await act(async () => { tree.update(<H enabled />); });
    await flush();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);

    // switched off and on (sign in / clock in again): starts once more
    await act(async () => { tree.update(<H enabled={false} />); });
    await flush();
    await act(async () => { tree.update(<H enabled />); });
    await flush();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(2);
    expect(ref.current.isTracking).toBe(true);
  });
});
