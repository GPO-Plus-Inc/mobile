// Security F3: background location task is registered at module scope with expo-task-manager;
// a failed background start cleans up the foreground watch and never loops forever.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

// The registry lives on global so it exists when the task module is imported (imports run first).
jest.mock("expo-task-manager", () => {
  const reg = (global.__bgTasks = global.__bgTasks || new Map());
  return {
    defineTask: jest.fn((name, fn) => { reg.set(name, fn); }),
    isTaskDefined: jest.fn((name) => reg.has(name)),
  };
});
const mockDefined = global.__bgTasks;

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
jest.mock("../src/api/v1", () => ({
  ...jest.requireActual("../src/api/v1"),
  v1: { postLocation: jest.fn(async () => ({ ok: true })), postLocationBatch: jest.fn(async () => ({ ok: true, status: 202 })) },
}));

import React from "react";
import renderer, { act } from "react-test-renderer";
import fs from "fs";
import path from "path";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { v1 } from "../src/api/v1";
import { BACKGROUND_LOCATION_TASK } from "../src/constants/location";
import { MAX_START_ATTEMPTS, startBackoffMs, hasGivenUp } from "../src/utils/locationRetry";
import { useLocationTracking } from "../src/hooks/useLocationTracking";
import { handleBackgroundLocation, toPoints } from "../src/tasks/backgroundLocationTask";

let ref, tree, errSpy;
function H({ enabled }) { ref.current = useLocationTracking(null, enabled); return null; }
async function mount(enabled) {
  ref = {};
  await act(async () => { tree = renderer.create(<H enabled={enabled} />); });
}
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockSub.remove.mockClear();
  Location.startLocationUpdatesAsync.mockImplementation(async () => {});
  Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "granted" }));
  mockDefined.clear();
  mockDefined.set(BACKGROUND_LOCATION_TASK, () => {}); // as registered at app start
  errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  if (tree) act(() => tree.unmount());
  tree = null;
  errSpy.mockRestore();
  jest.useRealTimers();
});

describe("task registration (module scope)", () => {
  test("the background task is defined at module scope, under the shared task name", () => {
    mockDefined.clear();
    TaskManager.defineTask.mockClear();
    jest.isolateModules(() => { require("../src/tasks/backgroundLocationTask"); });
    expect(TaskManager.defineTask).toHaveBeenCalledWith(BACKGROUND_LOCATION_TASK, expect.any(Function));
    expect(TaskManager.isTaskDefined(BACKGROUND_LOCATION_TASK)).toBe(true);
  });
  test("defineTask is not called from a component, hook or effect", () => {
    const root = path.join(__dirname, "..", "src");
    const hits = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(jsx?|tsx?)$/.test(e.name) && /defineTask\(/.test(fs.readFileSync(p, "utf8"))) hits.push(path.relative(root, p)); } };
    walk(root);
    expect(hits).toEqual(["tasks/backgroundLocationTask.js"]);
    const entry = fs.readFileSync(path.join(__dirname, "../index.tsx"), "utf8");
    expect(entry).toMatch(/import '\.\/src\/tasks\/backgroundLocationTask'/);
  });
  test("expo-task-manager is a dependency and the expo-location plugin enables the Android foreground service", () => {
    const pkg = require("../package.json");
    expect(pkg.dependencies["expo-task-manager"]).toBeTruthy();
    const app = require("../app.json").expo;
    const loc = app.plugins.find((p) => Array.isArray(p) && p[0] === "expo-location")[1];
    expect(loc).toMatchObject({ isAndroidBackgroundLocationEnabled: true, isAndroidForegroundServiceEnabled: true, isIosBackgroundLocationEnabled: true });
    expect(app.android.permissions).toEqual(expect.arrayContaining(["android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_LOCATION", "android.permission.ACCESS_BACKGROUND_LOCATION"]));
    // no unneeded iOS "fetch" background mode via the task-manager plugin
    expect(app.plugins.some((p) => (Array.isArray(p) ? p[0] : p) === "expo-task-manager")).toBe(false);
    expect(app.ios.infoPlist.UIBackgroundModes).toEqual(["location"]);
  });
});

describe("task body", () => {
  const loc = (lat, lng, ts = 1_700_000_000_000) => ({ coords: { latitude: lat, longitude: lng, accuracy: 9 }, timestamp: ts });
  test("posts the points as one batch with an idempotency key", async () => {
    const r = await handleBackgroundLocation({ data: { locations: [loc(1, 2), loc(3, 4)] } });
    expect(r.sent).toBe(2);
    const [points, opts] = v1.postLocationBatch.mock.calls[0];
    expect(points).toHaveLength(2);
    expect(points[0]).toMatchObject({ latitude: 1, longitude: 2, accuracy: 9, timestamp: "2023-11-14T22:13:20.000Z" });
    expect(opts.idempotencyKey).toBeTruthy();
  });
  test("task error, no points, bad points: nothing is sent", async () => {
    expect((await handleBackgroundLocation({ error: { code: 7 } })).error).toBe(true);
    await handleBackgroundLocation({ data: { locations: [] } });
    await handleBackgroundLocation({ data: { locations: [{ coords: { latitude: NaN, longitude: 1 } }, null] } });
    await handleBackgroundLocation({});
    expect(v1.postLocationBatch).not.toHaveBeenCalled();
  });
  test("caps a batch at 100 points", () => {
    expect(toPoints(Array.from({ length: 150 }, (_, i) => loc(i, i)))).toHaveLength(100);
  });
  test("a rejected or failed batch is dropped, never thrown, and logs no coordinates", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    v1.postLocationBatch.mockResolvedValueOnce({ ok: false, status: 409 });
    expect((await handleBackgroundLocation({ data: { locations: [loc(36.1699, -115.1398)] } })).status).toBe(409);
    v1.postLocationBatch.mockRejectedValueOnce(new Error("net 36.1699"));
    expect((await handleBackgroundLocation({ data: { locations: [loc(36.1699, -115.1398)] } })).network).toBe(true);
    expect(warn.mock.calls.join(" ")).not.toMatch(/36\.1699|115\.1398/);
    warn.mockRestore();
  });
});

describe("start, failure cleanup and bounded retry", () => {
  test("a successful start runs the foreground watch and the background task (with an Android foreground service)", async () => {
    await mount(true);
    await flush();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    const [name, opts] = Location.startLocationUpdatesAsync.mock.calls[0];
    expect(name).toBe(BACKGROUND_LOCATION_TASK);
    expect(opts.foregroundService).toMatchObject({ notificationTitle: expect.any(String), notificationBody: expect.any(String) });
    expect(ref.current).toMatchObject({ isTracking: true, trackingState: "tracking", backgroundActive: true, startFailures: 0 });
  });

  test("background start fails: the foreground watch is removed, state is retrying, nothing leaks", async () => {
    Location.startLocationUpdatesAsync.mockRejectedValue(new Error("Task 'background-location-task' not found"));
    await mount(true);
    await flush();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    expect(mockSub.remove).toHaveBeenCalledTimes(1);
    expect(ref.current).toMatchObject({ isTracking: false, trackingState: "retrying", startFailures: 1, backgroundActive: false });
    expect(ref.current.retryAt).toBeGreaterThan(Date.now());
    expect(ref.current.error).toMatch(/Retrying/);
    // no immediate re-start loop
    await flush();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
  });

  test("retries back off and stop after MAX_START_ATTEMPTS: every watch is removed, state is failed, no endless loop", async () => {
    Location.startLocationUpdatesAsync.mockRejectedValue(new Error("nope"));
    await mount(true);
    await flush();
    for (let n = 1; n < MAX_START_ATTEMPTS; n++) {
      await act(async () => { jest.advanceTimersByTime(startBackoffMs(n) - 1); });
      expect(Location.watchPositionAsync).toHaveBeenCalledTimes(n); // not before the backoff
      await act(async () => { jest.advanceTimersByTime(2); });
      await flush();
      expect(Location.watchPositionAsync).toHaveBeenCalledTimes(n + 1);
    }
    expect(ref.current).toMatchObject({ trackingState: "failed", startFailures: MAX_START_ATTEMPTS, isTracking: false });
    expect(ref.current.error).toMatch(/could not start/i);
    expect(mockSub.remove).toHaveBeenCalledTimes(MAX_START_ATTEMPTS);
    // a long time later: still no more attempts
    await act(async () => { jest.advanceTimersByTime(60 * 60_000); });
    await flush();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(MAX_START_ATTEMPTS);
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(MAX_START_ATTEMPTS);
  });

  test("retryTracking() clears the failure count and tries again", async () => {
    Location.startLocationUpdatesAsync.mockRejectedValue(new Error("nope"));
    await mount(true);
    await flush();
    for (let n = 1; n < MAX_START_ATTEMPTS; n++) {
      await act(async () => { jest.advanceTimersByTime(startBackoffMs(n) + 1); });
      await flush();
    }
    expect(ref.current.trackingState).toBe("failed");
    Location.startLocationUpdatesAsync.mockImplementation(async () => {});
    await act(async () => { await ref.current.retryTracking(); });
    await flush();
    expect(ref.current).toMatchObject({ isTracking: true, trackingState: "tracking", startFailures: 0 });
  });

  test("clocking out resets the failure state and cancels a pending retry", async () => {
    Location.startLocationUpdatesAsync.mockRejectedValue(new Error("nope"));
    await mount(true);
    await flush();
    expect(ref.current.trackingState).toBe("retrying");
    await act(async () => { tree.update(<H enabled={false} />); });
    await flush();
    expect(ref.current).toMatchObject({ trackingState: "idle", startFailures: 0, retryAt: null });
    await act(async () => { jest.advanceTimersByTime(10 * 60_000); });
    await flush();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
  });

  test("the task is undefined: a failed start, not a crash, and the watch is cleaned up", async () => {
    mockDefined.clear();
    await mount(true);
    await flush();
    expect(Location.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(mockSub.remove).toHaveBeenCalledTimes(1);
    expect(ref.current.trackingState).toBe("retrying");
  });

  test("without the Always grant, tracking runs in the foreground only (no background start attempted)", async () => {
    Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "denied" }));
    await mount(true);
    await flush();
    expect(Location.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(ref.current).toMatchObject({ isTracking: true, trackingState: "tracking", backgroundActive: false });
  });

  test("clock-out stops the foreground watch and the background task", async () => {
    await mount(true);
    await flush();
    await act(async () => { tree.update(<H enabled={false} />); });
    await flush();
    expect(mockSub.remove).toHaveBeenCalledTimes(1);
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledWith(BACKGROUND_LOCATION_TASK);
    expect(ref.current).toMatchObject({ isTracking: false, trackingState: "idle", backgroundActive: false });
  });

  test("unmount stops both and cancels a pending retry timer", async () => {
    await mount(true);
    await flush();
    act(() => tree.unmount());
    tree = null;
    await flush();
    expect(mockSub.remove).toHaveBeenCalledTimes(1);
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledWith(BACKGROUND_LOCATION_TASK);
  });

  test("a manual start (no auto control) that fails reports failed with no retry timer", async () => {
    Location.startLocationUpdatesAsync.mockRejectedValue(new Error("nope"));
    await mount(false);
    await act(async () => { await ref.current.startTracking(); });
    expect(mockSub.remove).toHaveBeenCalledTimes(1);
    expect(ref.current).toMatchObject({ isTracking: false, trackingState: "failed", retryAt: null });
    await act(async () => { jest.advanceTimersByTime(10 * 60_000); });
    await flush();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
  });
});

describe("retry policy", () => {
  test("backoff doubles from 15 s and is capped", () => {
    expect([1, 2, 3, 4, 10].map(startBackoffMs)).toEqual([15000, 30000, 60000, 120000, 300000]);
    expect(hasGivenUp(MAX_START_ATTEMPTS - 1)).toBe(false);
    expect(hasGivenUp(MAX_START_ATTEMPTS)).toBe(true);
  });
});
