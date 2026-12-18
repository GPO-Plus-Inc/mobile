jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const mockSecureStore = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockSecureStore.has(k) ? mockSecureStore.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecureStore.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecureStore.delete(k); }),
}));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///data/user/0/app/cache/",
  documentDirectory: "file:///data/user/0/app/files/",
  deleteAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import * as FileSystem from "expo-file-system/legacy";
import { tokenStorage } from "../src/api/tokenStorage";
import { apiClient } from "../src/api";
import { queryClient } from "../src/utils/queryClient";
import { useAuthStore } from "../src/utils/auth/store";
import * as crash from "../src/utils/crashReporting";
import { wipeLocalData, collectQueuedFileUris, WIPE_STEPS } from "../src/utils/wipeLocalData";
import { BACKGROUND_LOCATION_TASK } from "../src/constants/location";

const CACHE = "file:///data/user/0/app/cache/";
const queue = [
  { id: "1", type: "photo_upload", data: { jobId: "j", uri: `${CACHE}ImageManipulator/a.jpg` } },
  { id: "2", type: "photo_upload", data: { jobId: "j", uri: `${CACHE}ImageManipulator/b.jpg` } },
  { id: "3", type: "photo_upload", data: { jobId: "j", uri: "content://media/external/images/1" } },
  { id: "4", type: "photo_upload", data: { jobId: "j", uri: "file:///storage/emulated/0/DCIM/Camera/mine.jpg" } },
  { id: "5", type: "signature_upload", data: { jobId: "j", dataUrl: "data:image/png;base64,AAAA" } },
  { id: "6", type: "api_call", endpoint: "/v1/x", data: {} },
];

let spies;
beforeEach(async () => {
  jest.clearAllMocks();
  mockSecureStore.clear();
  await AsyncStorage.clear();
  await AsyncStorage.multiSet([
    ["offlineSync_pendingOperations", JSON.stringify(queue)],
    ["offlineSync_lastSyncTime", "t"],
    ["offlineSync_cachedData_jobs", "{}"],
    ["jobs:v2:u1:technician:today", "{}"],
    ["locationSettings", "{}"],
    ["showBreakHistory", "1"],
    ["OFFLINE_MODE", "1"],
    ["branding:v1", "{}"],
    ["hasSeenOnboarding", "1"],
  ]);
  queryClient.setQueryData(["jobs"], [{ id: 1 }]);
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1" }, auth: { user: { id: "u1" } } });
  Location.hasStartedLocationUpdatesAsync.mockResolvedValue(true);
  Location.stopLocationUpdatesAsync.mockResolvedValue();
  FileSystem.deleteAsync.mockResolvedValue();
  spies = {
    wipeTokens: jest.spyOn(tokenStorage, "wipe").mockResolvedValue(),
    wipeSession: jest.spyOn(apiClient, "wipeSession").mockResolvedValue(),
    crashUser: jest.spyOn(crash, "setCrashUser"),
    crumbs: jest.spyOn(crash, "clearCrashBreadcrumbs"),
  };
});
afterEach(() => {
  jest.restoreAllMocks();
  queryClient.clear(); // drop gc timers so jest can exit
});

describe("wipeLocalData: everything is cleared", () => {
  it("stops background location, deletes queued temp files, clears tokens, storage, cache, auth and Sentry user", async () => {
    const r = await wipeLocalData();
    expect(r.ok).toBe(true);
    expect(r.failed).toEqual([]);
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledWith(BACKGROUND_LOCATION_TASK);
    expect(BACKGROUND_LOCATION_TASK).toBe("background-location-task");
    expect(spies.wipeTokens).toHaveBeenCalledTimes(1);
    expect(spies.wipeSession).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    const s = useAuthStore.getState();
    expect([s.isAuthenticated, s.user, s.auth]).toEqual([false, null, null]);
    expect(spies.crashUser).toHaveBeenCalledWith(null);
    expect(spies.crumbs).toHaveBeenCalled();
  });
  it("deletes only the app's own temp files referenced by the queue (not gallery or content URIs)", async () => {
    await wipeLocalData();
    const deleted = FileSystem.deleteAsync.mock.calls.map((c) => c[0]).sort();
    // Security L-1 (signature sync r2): the signatures cache folder is also removed.
    expect(deleted).toEqual([`${CACHE}ImageManipulator/a.jpg`, `${CACHE}ImageManipulator/b.jpg`, `${CACHE}signatures/`].sort());
    for (const c of FileSystem.deleteAsync.mock.calls) expect(c[1]).toEqual({ idempotent: true });
  });
  it("collectQueuedFileUris de-duplicates and ignores junk", () => {
    const dirs = [CACHE, null, ""];
    expect(collectQueuedFileUris([{ data: { uri: `${CACHE}x.jpg` } }, { data: { uri: `${CACHE}x.jpg` } }, { data: {} }, null, { data: { uri: 5 } }], dirs)).toEqual([`${CACHE}x.jpg`]);
    expect(collectQueuedFileUris("nope", dirs)).toEqual([]);
    expect(collectQueuedFileUris([{ data: { uri: `${CACHE}x.jpg` } }], [])).toEqual([]);
  });
  it("skips stopping location when no task is running", async () => {
    Location.hasStartedLocationUpdatesAsync.mockResolvedValue(false);
    const r = await wipeLocalData();
    expect(Location.stopLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
  });
  it("runs the steps in order, ending with the auth store and Sentry", () => {
    expect(WIPE_STEPS.map(([n]) => n)).toEqual([
      "backgroundLocation", "queuedFiles", "secureStoreTokens", "apiSession",
      "asyncStorage", "queryCache", "authStore", "sentryUser", "sentryBreadcrumbs",
    ]);
  });
});

describe("wipeLocalData: best-effort on partial failure", () => {
  it("one failing step is reported and every other step still runs", async () => {
    Location.stopLocationUpdatesAsync.mockRejectedValue(new Error("task not found"));
    spies.wipeTokens.mockRejectedValue(new Error("keystore locked"));
    const r = await wipeLocalData();
    expect(r.ok).toBe(false);
    expect(r.failed.sort()).toEqual(["backgroundLocation", "secureStoreTokens"]);
    expect(r.steps.secureStoreTokens).toBe("failed");
    expect(r.steps.asyncStorage).toBe("ok");
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(spies.crashUser).toHaveBeenCalledWith(null);
    expect(spies.wipeSession).toHaveBeenCalled();
  });
  it("a file that cannot be deleted does not stop the other files or the wipe", async () => {
    FileSystem.deleteAsync.mockRejectedValueOnce(new Error("EBUSY"));
    const r = await wipeLocalData();
    // +1: the signatures cache folder (Security L-1, signature sync r2).
    expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(3);
    expect(r.failed).toEqual(["queuedFiles"]);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });
  it("a corrupt queue does not block clearing storage", async () => {
    await AsyncStorage.setItem("offlineSync_pendingOperations", "{not json");
    const r = await wipeLocalData();
    expect(r.failed).toEqual(["queuedFiles"]);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });
  it("if AsyncStorage.clear fails, every key is removed one by one", async () => {
    jest.spyOn(AsyncStorage, "clear").mockRejectedValueOnce(new Error("db locked"));
    const r = await wipeLocalData();
    expect(r.steps.asyncStorage).toBe("ok");
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });
  it("if both clear and the fallback fail, the other steps still run", async () => {
    jest.spyOn(AsyncStorage, "clear").mockRejectedValueOnce(new Error("db locked"));
    jest.spyOn(AsyncStorage, "getAllKeys").mockRejectedValueOnce(new Error("db locked"));
    const r = await wipeLocalData();
    expect(r.failed).toEqual(["asyncStorage"]);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(spies.crashUser).toHaveBeenCalledWith(null);
  });
  it("never rejects, even when every step fails", async () => {
    Location.hasStartedLocationUpdatesAsync.mockRejectedValue(new Error("x"));
    spies.wipeTokens.mockRejectedValue(new Error("x"));
    spies.wipeSession.mockRejectedValue(new Error("x"));
    jest.spyOn(queryClient, "clear").mockImplementation(() => { throw new Error("x"); });
    jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("x"));
    jest.spyOn(AsyncStorage, "clear").mockRejectedValueOnce(new Error("x"));
    jest.spyOn(AsyncStorage, "getAllKeys").mockRejectedValueOnce(new Error("x"));
    spies.crashUser.mockImplementation(() => { throw new Error("x"); });
    spies.crumbs.mockImplementation(() => { throw new Error("x"); });
    useAuthStore.setState({ clearAuth: () => { throw new Error("x"); } });
    await expect(wipeLocalData()).resolves.toMatchObject({ ok: false });
  });
});

describe("collectQueuedFileUris: F2 traversal and encoded dots", () => {
  const dirs = [CACHE, "file:///data/user/0/app/files/"];
  it("rejects '..', encoded %2e%2e, and a URI equal to the root itself", () => {
    expect(collectQueuedFileUris([{ data: { uri: `${CACHE}../../../../../storage/emulated/0/DCIM/mine.jpg` } }], dirs)).toEqual([]);
    expect(collectQueuedFileUris([{ data: { uri: `${CACHE}%2e%2e/%2e%2e/DCIM/mine.jpg` } }], dirs)).toEqual([]);
    expect(collectQueuedFileUris([{ data: { uri: `${CACHE}%2E%2E/secret.jpg` } }], dirs)).toEqual([]);
    expect(collectQueuedFileUris([{ data: { uri: CACHE } }], dirs)).toEqual([]);
    expect(collectQueuedFileUris([{ data: { uri: `${CACHE}` } }], dirs)).toEqual([]);
    expect(collectQueuedFileUris([{ data: { uri: `${CACHE}ImageManipulator/ok.jpg` } }], dirs)).toEqual([`${CACHE}ImageManipulator/ok.jpg`]);
  });
});

describe("wipeLocalData: M2 gate, S6 push token, S5 marker", () => {
  const { isLocalWipeInProgress, endLocalWipe } = require("../src/utils/wipeGate");
  const { PENDING_DELETION_KEY, markDeletionStarted, readDeletionMarker } = require("../src/utils/pendingDeletion");
  const { PUSH_TOKEN_STORAGE_KEY, deleteRegisteredPushToken } = require("../src/utils/pushToken");

  afterEach(() => endLocalWipe());

  it("M2: a hook persistOps/cacheData during the wipe does not rewrite storage", async () => {
    const React = require("react");
    const renderer = require("react-test-renderer");
    const { useOfflineSync } = require("../src/hooks/useOfflineSync");
    let api;
    function Probe() {
      api = useOfflineSync();
      return null;
    }
    let tree;
    await renderer.act(async () => {
      tree = renderer.create(React.createElement(Probe));
    });
    const wipePromise = wipeLocalData();
    await renderer.act(async () => {
      await api.cacheData("jobs", { sneaky: true });
      await api.queueOperation({ type: "api_call", endpoint: "/v1/x", data: {} });
    });
    await wipePromise;
    expect(isLocalWipeInProgress()).toBe(true);
    expect(await AsyncStorage.getItem("offlineSync_pendingOperations")).toBeNull();
    expect(await AsyncStorage.getItem("offlineSync_cachedData_jobs")).toBeNull();
    renderer.act(() => tree.unmount());
    endLocalWipe();
  });

  it("S6: skips the push-token DELETE when none is registered, and calls it before tokens are wiped when one is", async () => {
    const order = [];
    const { v1 } = require("../src/api/v1");
    jest.spyOn(v1, "deletePushToken").mockImplementation(async () => { order.push("push"); });
    spies.wipeTokens.mockImplementation(async () => { order.push("tokens"); });
    await wipeLocalData();
    expect(v1.deletePushToken).not.toHaveBeenCalled();
    await AsyncStorage.setItem(PUSH_TOKEN_STORAGE_KEY, "ExponentPushToken[x]");
    await AsyncStorage.setItem("offlineSync_pendingOperations", JSON.stringify(queue));
    order.length = 0;
    await wipeLocalData();
    expect(order).toEqual(["push", "tokens"]);
    expect(await AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it("S5: keeps the marker with failed step names when secureStoreTokens or asyncStorage fail, otherwise clears it", async () => {
    await markDeletionStarted();
    spies.wipeTokens.mockRejectedValueOnce(new Error("keystore locked"));
    await wipeLocalData();
    const failed = await readDeletionMarker();
    expect(failed.failedSteps).toEqual(expect.arrayContaining(["secureStoreTokens"]));
    spies.wipeTokens.mockResolvedValue();
    await wipeLocalData();
    expect(await readDeletionMarker()).toBeNull();
  });
});
