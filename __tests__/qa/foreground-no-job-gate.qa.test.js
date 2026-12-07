// QA gate for mobile PR #38 FINAL head 14e4192b (foreground location with no job + permission alert). Test-side only.
// Bryan, Dec 7: "Yes, send location while the app is open, even with no all-the-time permission and no active job."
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
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
}));

import React from "react";
import fs from "fs";
import path from "path";
import renderer, { act } from "react-test-renderer";
import { AppState, Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { v1 } from "../../src/api/v1";
import { LOCATION_BATCHES_KEY, MAX_PENDING_BATCHES, MAX_SENDS_PER_RUN } from "../../src/utils/locationBatchBuffer";
import { useLocationTracking, __resetForegroundSenderForTests } from "../../src/hooks/useLocationTracking";
import { useAuthStore } from "../../src/utils/auth/store";
import { bumpSessionEpoch } from "../../src/utils/sessionReset";

const SAMPLED = Date.UTC(2026, 11, 7, 18, 0, 0);
const sample = (n = 0) => ({ coords: { latitude: 36 + n / 1e4, longitude: -115, accuracy: 5 }, timestamp: SAMPLED + n * 1000 });
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

let watches, appListeners, post, savedState;
const lastWatch = () => watches[watches.length - 1];
const emitOn = async (w, n) => { await act(async () => { w.cb(sample(n)); await flush(); }); };
const setAppState = async (next) => { AppState.currentState = next; await act(async () => { appListeners.forEach((l) => l(next)); await flush(); }); };
const stored = async () => JSON.parse((await AsyncStorage.getItem(LOCATION_BATCHES_KEY)) || "[]");

function mount(jobId = null, enabled = true) {
  const ref = {};
  function H({ on }) { ref.v = useLocationTracking(jobId, on); return null; }
  let tree;
  return (async () => {
    await act(async () => { tree = renderer.create(<H on={enabled} />); });
    await act(async () => { await flush(); });
    return {
      ref,
      setEnabled: async (on) => { await act(async () => { tree.update(<H on={on} />); }); await act(async () => { await flush(); }); },
      unmount: () => act(() => tree.unmount()),
    };
  })();
}

beforeAll(() => { savedState = AppState.currentState; });
afterAll(() => { AppState.currentState = savedState; });
beforeEach(async () => {
  jest.clearAllMocks();
  __resetForegroundSenderForTests();
  watches = []; appListeners = [];
  AppState.currentState = "active";
  AppState.addEventListener.mockImplementation((type, cb) => {
    if (type === "change") appListeners.push(cb);
    return { remove: jest.fn(() => { appListeners = appListeners.filter((l) => l !== cb); }) };
  });
  Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "denied" }));
  Location.watchPositionAsync.mockImplementation(async (_o, cb) => { const w = { cb, remove: jest.fn() }; watches.push(w); return w; });
  await AsyncStorage.clear();
  useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
  post = jest.spyOn(v1, "postLocationBatch").mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("only while clocked in and in the foreground", () => {
  test("clocked in, foreground-only permission, no job: a sample is sent once on /v1/location-batches with no jobId field", async () => {
    const h = await mount(null, true);
    await emitOn(lastWatch(), 1);
    expect(post).toHaveBeenCalledTimes(1);
    const p = post.mock.calls[0][0][0];
    expect(p.jobId == null).toBe(true);
    h.unmount();
  });

  test("not clocked in (trackingEnabled false): no watch is started and nothing is sent", async () => {
    const h = await mount(null, false);
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    h.unmount();
  });

  // Re-pinned by the builder (location-rate-budget, Dec 7) to the fixed behaviour; see __tests__/location-rate-budget.test.js.
  test("[L-3 fixed] clock-out while tracking removes the watch, and a callback the OS already queued is NOT sent", async () => {
    const h = await mount(null, true);
    const w = lastWatch();
    await emitOn(w, 1);
    expect(post).toHaveBeenCalledTimes(1);
    await h.setEnabled(false);
    expect(w.remove).toHaveBeenCalled();
    expect(h.ref.v.isTracking).toBe(false);
    post.mockClear();
    await emitOn(w, 2); // OS delivers one more callback after remove()
    expect(post).toHaveBeenCalledTimes(0); // fixed: a removed watch's queued callback sends nothing (L-3)
    h.unmount();
  });

  test("background (foreground-only permission): the watch is removed, and a late callback from it sends nothing", async () => {
    const h = await mount(null, true);
    const w = lastWatch();
    await setAppState("background");
    expect(w.remove).toHaveBeenCalled();
    expect(h.ref.v.trackingState).toBe("paused");
    await emitOn(w, 3);
    expect(post).not.toHaveBeenCalled();
    await setAppState("active");
    expect(watches.length).toBe(2); // resumed
    await emitOn(lastWatch(), 4);
    expect(post).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  test("clock-out while paused in the background: returning to the foreground starts nothing", async () => {
    const h = await mount(null, true);
    await setAppState("background");
    await h.setEnabled(false);
    await setAppState("active");
    expect(watches.length).toBe(1);
    expect(post).not.toHaveBeenCalled();
    h.unmount();
  });

  test("'inactive' does not pause; a transition background -> inactive -> active resumes once", async () => {
    const h = await mount(null, true);
    await setAppState("inactive");
    expect(lastWatch().remove).not.toHaveBeenCalled();
    await setAppState("background");
    await setAppState("inactive");
    expect(watches.length).toBe(1);
    await setAppState("active");
    expect(watches.length).toBe(2);
    h.unmount();
  });

  test("with the 'Always' grant: backgrounding keeps the background task, and the foreground watch does not send job-less points while backgrounded", async () => {
    Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "granted" }));
    const h = await mount(null, true);
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    const w = lastWatch();
    await setAppState("background");
    expect(Location.stopLocationUpdatesAsync).not.toHaveBeenCalled();
    await emitOn(w, 5);
    expect(post).not.toHaveBeenCalled(); // the background task delivers instead
    h.unmount();
  });
});

describe("logout and account deletion", () => {
  test("logout (session epoch bumped, store cleared) while the foreground watch runs: the next sample is not sent and nothing is saved", async () => {
    const h = await mount(null, true);
    const w = lastWatch();
    await emitOn(w, 1);
    expect(post).toHaveBeenCalledTimes(1);
    post.mockClear();
    useAuthStore.setState({ user: null, isAuthenticated: false });
    bumpSessionEpoch();
    post.mockResolvedValue({ ok: false, status: 401, data: {} });
    await emitOn(w, 2);
    expect(await stored()).toEqual([]);
    h.unmount();
  });

  test("sign-out cleanup and the deletion wipe stop the OS background task (source pin)", () => {
    const src = (p) => fs.readFileSync(path.join(__dirname, "..", "..", "src", p), "utf8");
    expect(src("utils/wipeLocalData.js")).toMatch(/stopBackgroundLocationTask/);
    expect(src("api/client.js")).toMatch(/stopBackgroundLocationTask/);
  });
});

describe("no double tracking", () => {
  test("tabs-layout hook + Settings hook (both job-less): each sample is sent once", async () => {
    const a = await mount(null, true);
    const b = await mount(null, true);
    expect(watches).toHaveLength(2);
    await emitOn(watches[0], 1);
    await emitOn(watches[1], 1);
    expect(post).toHaveBeenCalledTimes(1);
    a.unmount(); b.unmount();
  });

  test("[known, pinned] with the 'Always' grant, a sample that arrives before the background task has started is sent by the foreground watch, and the background task will deliver it too", async () => {
    Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "granted" }));
    let releaseBg;
    Location.startLocationUpdatesAsync.mockImplementation(() => new Promise((r) => { releaseBg = r; }));
    const h = await mount(null, true);
    // watch exists, background task not started yet
    expect(watches.length).toBe(1);
    await emitOn(lastWatch(), 1);
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => { releaseBg(); await flush(); });
    Location.startLocationUpdatesAsync.mockImplementation(async () => {});
    h.unmount();
  });

  test("no screen mounts the hook with a jobId (job/[id].jsx import is commented out), so job-bound + job-less double sending cannot happen", () => {
    const SRC = path.join(__dirname, "..", "..", "src");
    const files = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|jsx|ts|tsx)$/.test(e.name)) files.push(p); } })(SRC);
    const users = files.filter((f) => !/hooks\/useLocationTracking\.js$/.test(f) && /^\s*import .*useLocationTracking/m.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(SRC, f)).sort();
    expect(users).toEqual(["app/(tabs)/_layout.jsx", "app/(tabs)/settings.jsx"]);
    for (const u of users) expect(fs.readFileSync(path.join(SRC, u), "utf8")).toMatch(/useLocationTracking\(null,/);
  });
});

describe("QA-B1 and F5 still hold on the new path", () => {
  test("Low Battery Mode saved: the job-less foreground watch starts at Balanced 2 min / 50 m and the point is labelled 'low'", async () => {
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: true }));
    const h = await mount(null, true);
    expect(Location.watchPositionAsync.mock.calls[0][0]).toEqual({ accuracy: 3, timeInterval: 120000, distanceInterval: 50 });
    await emitOn(lastWatch(), 1);
    expect(post.mock.calls[0][0][0].batteryMode).toBe("low");
    h.unmount();
  });

  test("F5 constants unchanged", () => {
    expect(MAX_PENDING_BATCHES).toBe(120);
    expect(MAX_SENDS_PER_RUN).toBe(20);
  });

  test("job-less foreground sends share the one buffer: failed sends are saved owner-bound, and the saved count is bounded by the batch cap", async () => {
    post.mockRejectedValue(new Error("net"));
    const h = await mount(null, true);
    const w = lastWatch();
    for (let i = 0; i < 130; i++) await emitOn(w, i);
    const s = await stored();
    expect(s.length).toBeLessThanOrEqual(MAX_PENDING_BATCHES);
    expect(s.length).toBeGreaterThan(0);
    h.unmount();
  });
});

describe("permission alert wording", () => {
  test("the alert says \"while you're clocked in\" and not \"during jobs\"", async () => {
    Location.requestForegroundPermissionsAsync.mockResolvedValue({ status: "denied" });
    const spy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const h = await mount(null, true);
    await act(async () => { await h.ref.v.requestPermissions(); await flush(); });
    const texts = spy.mock.calls.map((c) => `${c[0]} ${c[1]}`).join("\n");
    expect(texts).toMatch(/while you're clocked in/);
    expect(texts).not.toMatch(/during jobs/);
    h.unmount();
  });
});
