// Bryan, Dec 7: "Yes, send location while the app is open, even with no all-the-time permission and no
// active job." The hook mounted with jobId null (tabs layout) sends foreground samples through the same
// owner-bound buffer and /v1/location-batches. Backgrounding stops it unless the "Always" grant exists.
// Clock-in gating, the 401 / NOT_CLOCKED_IN / 403 stops, the fix2 owner guard and D10 stay as they were.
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
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })), // foreground only
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
}));

import React from "react";
import fs from "fs";
import path from "path";
import renderer, { act } from "react-test-renderer";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { v1 } from "../src/api/v1";
import { LOCATION_BATCHES_KEY, loadLocationBatches } from "../src/utils/locationBatchBuffer";
import { subscribeLocationStop } from "../src/utils/locationStop";
import { useLocationTracking, __resetForegroundSenderForTests } from "../src/hooks/useLocationTracking";
import { useAuthStore } from "../src/utils/auth/store";
import { bumpSessionEpoch } from "../src/utils/sessionReset";
import { getRoleCapabilities } from "../src/utils/roleCapabilities";

const SAMPLED = Date.UTC(2026, 11, 7, 18, 0, 0);
const sample = (n = 0) => ({ coords: { latitude: 36 + n / 1e4, longitude: -115, accuracy: 5 }, timestamp: SAMPLED + n * 1000 });
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

let watches; // every watch the hooks started: { cb, remove }
let appListeners;
const lastWatch = () => watches[watches.length - 1];
const emitOn = async (w, n) => { await act(async () => { w.cb(sample(n)); await flush(); }); };
const setAppState = async (next) => {
  AppState.currentState = next;
  await act(async () => { appListeners.forEach((l) => l(next)); await flush(); });
};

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

let post;
let savedCurrentState;
beforeAll(() => { savedCurrentState = AppState.currentState; });
afterAll(() => { AppState.currentState = savedCurrentState; });
beforeEach(async () => {
  jest.clearAllMocks();
  __resetForegroundSenderForTests();
  watches = [];
  appListeners = [];
  AppState.currentState = "active";
  AppState.addEventListener.mockImplementation((type, cb) => {
    if (type === "change") appListeners.push(cb);
    return { remove: jest.fn(() => { appListeners = appListeners.filter((l) => l !== cb); }) };
  });
  Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "denied" }));
  Location.watchPositionAsync.mockImplementation(async (_opts, cb) => {
    const w = { cb, remove: jest.fn() };
    watches.push(w);
    return w;
  });
  await AsyncStorage.clear();
  useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
  post = jest.spyOn(v1, "postLocationBatch");
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("foreground-only permission, no job", () => {
  test("a foreground sample is sent through the buffer on /v1/location-batches, with no jobId", async () => {
    post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
    const { ref, unmount } = await mount(null, true);
    expect(watches).toHaveLength(1);
    expect(Location.startLocationUpdatesAsync).not.toHaveBeenCalled(); // no "Always" grant: no bg task
    expect(ref.v.backgroundActive).toBe(false);
    await emitOn(lastWatch(), 1);
    expect(post).toHaveBeenCalledTimes(1);
    const [points, opts] = post.mock.calls[0];
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ latitude: sample(1).coords.latitude, longitude: -115, batteryMode: "high", timestamp: new Date(SAMPLED + 1000).toISOString() });
    expect(points[0].jobId == null).toBe(true);
    expect(typeof opts.idempotencyKey).toBe("string");
    expect(await loadLocationBatches()).toEqual([]);
    unmount();
  });

  test("a failed job-less send is saved owner bound with its Idempotency-Key", async () => {
    post.mockRejectedValueOnce(new Error("Network request failed"));
    const { unmount } = await mount(null, true);
    await emitOn(lastWatch(), 1);
    const saved = await loadLocationBatches();
    expect(saved).toHaveLength(1);
    expect(saved[0].owner).toMatchObject({ user_id: "uA", org_id: "org1" });
    expect(post.mock.calls[0][1].idempotencyKey).toBe(saved[0].key);
    unmount();
  });

  test("battery modes are unchanged: Low Battery Mode samples at Balanced 120 s / 50 m and sends batteryMode 'low'", async () => {
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ manualControlEnabled: false, privacyModeEnabled: false, lowBatteryMode: true }));
    post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
    const { unmount } = await mount(null, true);
    expect(Location.watchPositionAsync.mock.calls[0][0]).toEqual({ accuracy: 3, timeInterval: 120000, distanceInterval: 50 });
    await emitOn(lastWatch(), 1);
    expect(post.mock.calls[0][0][0].batteryMode).toBe("low");
    unmount();
  });

  test("two mounted hooks (tabs layout + Settings) send each job-less point once, not twice", async () => {
    post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
    const a = await mount(null, true);
    const b = await mount(null, true);
    expect(watches).toHaveLength(2);
    await emitOn(watches[0], 1);
    await emitOn(watches[1], 1);
    expect(post).toHaveBeenCalledTimes(1);
    // the sender hook stops: the other one takes over
    await a.setEnabled(false);
    await emitOn(watches[1], 2);
    expect(post).toHaveBeenCalledTimes(2);
    a.unmount();
    b.unmount();
  });
});

describe("backgrounding", () => {
  test("going to the background removes the watch and sends nothing; coming back resumes sending", async () => {
    post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
    const { ref, unmount } = await mount(null, true);
    const first = lastWatch();
    await emitOn(first, 1);
    expect(post).toHaveBeenCalledTimes(1);

    await setAppState("background");
    expect(first.remove).toHaveBeenCalled();
    expect(ref.v.isTracking).toBe(false);
    expect(ref.v.trackingState).toBe("paused");
    expect(watches).toHaveLength(1); // not restarted while in the background
    await emitOn(first, 2); // a late callback from the removed watch
    expect(post).toHaveBeenCalledTimes(1);

    await setAppState("active");
    expect(watches).toHaveLength(2);
    expect(ref.v.isTracking).toBe(true);
    await emitOn(lastWatch(), 3);
    expect(post).toHaveBeenCalledTimes(2);
    unmount();
  });

  test("'inactive' (iOS permission sheet, app switcher) does not stop tracking", async () => {
    const { ref, unmount } = await mount(null, true);
    await setAppState("inactive");
    expect(lastWatch().remove).not.toHaveBeenCalled();
    expect(ref.v.isTracking).toBe(true);
    unmount();
  });

  test("a manual (Settings, Manual Control on) start is paused in the background and resumed in the foreground", async () => {
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ manualControlEnabled: true, privacyModeEnabled: false, lowBatteryMode: false }));
    post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
    const { ref, unmount } = await mount(null, false);
    await act(async () => { await ref.v.startTracking(); await flush(); });
    expect(watches).toHaveLength(1);
    await setAppState("background");
    expect(watches[0].remove).toHaveBeenCalled();
    await setAppState("active");
    expect(watches).toHaveLength(2);
    await emitOn(lastWatch(), 1);
    expect(post).toHaveBeenCalledTimes(1);
    unmount();
  });

  test("a start while the app is in the background (foreground-only) starts no watch", async () => {
    AppState.currentState = "background";
    const { ref, unmount } = await mount(null, true);
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(ref.v.trackingState).toBe("paused");
    await setAppState("active");
    expect(watches).toHaveLength(1);
    unmount();
  });

  test("clocking out while in the background: coming back starts nothing", async () => {
    const { setEnabled, unmount } = await mount(null, true);
    await setAppState("background");
    await setEnabled(false);
    await setAppState("active");
    expect(watches).toHaveLength(1);
    unmount();
  });

  test("with the 'Always' grant: backgrounding changes nothing and the foreground watch does not double-send job-less points", async () => {
    Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "granted" }));
    post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
    const { ref, unmount } = await mount(null, true);
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    expect(ref.v.backgroundActive).toBe(true);
    await emitOn(lastWatch(), 1);
    expect(post).not.toHaveBeenCalled(); // the background task delivers these
    await setAppState("background");
    expect(lastWatch().remove).not.toHaveBeenCalled();
    expect(Location.stopLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(ref.v.isTracking).toBe(true);
    unmount();
  });

  test("a job-bound watch still sends as before (and is paused in the background without the grant)", async () => {
    post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
    const { unmount } = await mount("job-1", true);
    await emitOn(lastWatch(), 1);
    expect(post.mock.calls[0][0][0].jobId).toBe("job-1");
    await setAppState("background");
    expect(lastWatch().remove).toHaveBeenCalled();
    await setAppState("active");
    await emitOn(lastWatch(), 2);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][0][0].jobId).toBe("job-1");
    unmount();
  });
});

describe("clock-in gating and stops", () => {
  test("not clocked in (tracking disabled): no watch, nothing sent", async () => {
    const { unmount } = await mount(null, false);
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    await setAppState("background");
    await setAppState("active");
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    unmount();
  });

  test("NOT_CLOCKED_IN on a job-less send stops tracking; coming back to the foreground does not restart it", async () => {
    post.mockResolvedValue({ ok: false, status: 409, data: { errorCode: "NOT_CLOCKED_IN" } });
    const heard = [];
    const unsub = subscribeLocationStop((r) => heard.push(r));
    const { ref, unmount } = await mount(null, true);
    await emitOn(lastWatch(), 1);
    expect(heard).toEqual(["not_clocked_in"]);
    expect(lastWatch().remove).toHaveBeenCalled();
    expect(ref.v.isTracking).toBe(false);
    await setAppState("background");
    await setAppState("active");
    expect(watches).toHaveLength(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(await loadLocationBatches()).toEqual([]);
    unsub();
    unmount();
  });

  test("401 and 403 on a job-less send stop tracking too", async () => {
    for (const [res, reason] of [
      [{ ok: false, status: 401, data: {} }, "unauthorized"],
      [{ ok: false, status: 403, data: { errorCode: "FORBIDDEN" } }, "forbidden"],
    ]) {
      await AsyncStorage.clear();
      post.mockReset();
      post.mockResolvedValue(res);
      const heard = [];
      const unsub = subscribeLocationStop((r) => heard.push(r));
      const { unmount } = await mount(null, true);
      await emitOn(lastWatch(), 1);
      expect(heard).toEqual([reason]);
      expect(lastWatch().remove).toHaveBeenCalled();
      unsub();
      unmount();
    }
  });
});

describe("fix2 owner guard", () => {
  test("another user's saved batch is dropped unsent when a job-less point goes out", async () => {
    const theirs = { key: "k-theirs-0001", owner: { user_id: "uB", org_id: "org2" }, points: [sample(9)], attempts: 0, nextAttemptAt: 0, createdAt: Date.now() };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([theirs]));
    post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
    const { unmount } = await mount(null, true);
    await emitOn(lastWatch(), 1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls.every((c) => c[1].idempotencyKey !== "k-theirs-0001")).toBe(true);
    expect(await loadLocationBatches()).toEqual([]);
    unmount();
  });

  test("a job-less send that fails after a sign-out saves nothing", async () => {
    let rejectSend;
    post.mockImplementation(() => new Promise((_res, rej) => { rejectSend = rej; }));
    const { unmount } = await mount(null, true);
    await act(async () => { lastWatch().cb(sample(1)); await flush(); });
    expect(post).toHaveBeenCalledTimes(1);
    bumpSessionEpoch();
    useAuthStore.setState({ user: null, isAuthenticated: false });
    await AsyncStorage.clear();
    await act(async () => { rejectSend(new Error("Network request failed")); await flush(); });
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
    unmount();
  });
});

describe("D10 stays as it is (unencrypted location points approved for stage only; server-side gate)", () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

  test("the app still sends only to /v1/location-batches through the shared client (no new route, host or env switch)", () => {
    const hook = read("src/hooks/useLocationTracking.js");
    expect(hook).not.toMatch(/v1\.postLocation(Batch)?\b/);
    expect(hook).not.toMatch(/https?:\/\//);
    expect(hook).not.toMatch(/["'`]\/v1\//); // no route literal (comments may name it)
    expect(hook).not.toMatch(/getApiEnvironment|EXPO_PUBLIC_|API_ENV|isStage|isProd/);
    expect(hook).toMatch(/sendLocationPoints\(\[locationData\], \{ api: v1 \}\)/);
  });

  test("the tabs gate is unchanged: clocked in AND gpsTracking; office and legacy roles never track", () => {
    const layout = read("src/app/(tabs)/_layout.jsx");
    expect(layout).toMatch(/useLocationTracking\(null, isClockedIn && caps\.gpsTracking\)/);
    for (const role of ["Dispatch Manager", "Billing Manager", "Sales Manager", "Office Dispatcher", "unknown"]) {
      expect(getRoleCapabilities(role).gpsTracking).toBe(false);
    }
    expect(getRoleCapabilities("Technician").gpsTracking).toBe(true);
  });

  test("a job-less point carries only the contract fields (no extra data beyond what D10 covers)", async () => {
    post.mockResolvedValue({ ok: true, status: 202, data: { accepted: 1 } });
    const { unmount } = await mount(null, true);
    await emitOn(lastWatch(), 1);
    const sent = post.mock.calls[0][0][0];
    expect(Object.keys(sent).filter((k) => sent[k] != null).sort()).toEqual(["accuracy", "batteryMode", "latitude", "longitude", "timestamp"]);
    unmount();
  });
});
