// vc27: Settings > Clear Cache removes only refetchable caches and keeps all unsynced work.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const mockSecure = {};
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (k in mockSecure ? mockSecure[k] : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecure[k] = v; }),
  deleteItemAsync: jest.fn(async (k) => { delete mockSecure[k]; }),
}));
const mockImages = { clearDiskCache: jest.fn(async () => true), clearMemoryCache: jest.fn(async () => true) };
jest.mock("expo-image", () => ({ Image: Object.assign(() => null, mockImages) }));
const mockDeleteFile = jest.fn(async () => {});
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  deleteAsync: (...a) => mockDeleteFile(...a),
  getInfoAsync: jest.fn(async () => ({ exists: true })),
  readDirectoryAsync: jest.fn(async () => []),
}));
const mockHeadMe = jest.fn(async () => ({ status: 200 }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return { ...actual, v1: new Proxy({ headMe: (...a) => mockHeadMe(...a) }, {
    get: (t, k) => (k in t ? t[k] : (...a) => { throw new Error("Unexpected API call: " + String(k)); }),
  }) };
});
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() }, useFocusEffect: () => {} }));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });
jest.mock("../src/utils/useUser", () => ({ useUser: () => ({ data: { id: "u1", name: "Test User", role: "Technician" }, loading: false }) }));
jest.mock("../src/utils/auth/useAuth", () => ({ useAuth: () => ({ signOut: jest.fn() }) }));
jest.mock("../src/utils/useBranding", () => ({ __esModule: true, default: () => ({ accent: null }) }));
jest.mock("../src/hooks/useLocationTracking", () => ({ useLocationTracking: () => ({}) }));
jest.mock("../src/components/LocationControl", () => ({ LocationControl: () => null }));
jest.mock("../src/components/CrashTestPanel", () => ({ CrashTestPanel: () => null }));
jest.mock("../src/components/AppUpdate", () => ({ AppUpdateCard: () => null }));

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, Text, TouchableOpacity } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import SettingsScreen from "../src/app/(tabs)/settings";
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { jobCacheKey } from "../src/api/offlineStorage";
import { jobDetailCacheKey, jobDetailIndexKey } from "../src/utils/jobDetailCache";
import { createOperation } from "../src/api/offlineQueue";
import { currentOwner } from "../src/utils/sessionOwner";
import { useAuthStore } from "../src/utils/auth/store";
import { queryClient } from "../src/utils/queryClient";
import { onServerRefresh } from "../src/utils/syncRefresh";
import { setNetworkReachable, __resetNetworkStateForTests } from "../src/utils/networkState";

const owner = { userId: "u1", orgId: "o1", origin: "https://api.example.invalid" };
const CACHE = {
  "offlineSync_cachedData_jobs": JSON.stringify({ data: [1] }),
  "offlineSync_cachedData_inventory:v2": JSON.stringify({ data: { a: 1 } }),
  [jobCacheKey({ ...owner, role: "technician" })]: JSON.stringify({ jobs: [{ id: "j1" }] }),
  [jobDetailCacheKey(owner, "j1")]: JSON.stringify({ data: { job: { id: "j1" } } }),
  [jobDetailIndexKey(owner)]: JSON.stringify([jobDetailCacheKey(owner, "j1")]),
};

let tree = null;
let alertSpy;
let stopRefresh = null;

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const texts = () => tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join(""));
const button = () => tree.root.findAllByType(TouchableOpacity).find((n) => n.props.testID === "clear-cache");
async function snapshot() {
  const keys = await AsyncStorage.getAllKeys();
  const out = {};
  for (const [k, v] of await AsyncStorage.multiGet(keys)) out[k] = v;
  return out;
}
async function mount(el = <SettingsScreen />) {
  await act(async () => { tree = renderer.create(el); await flush(); });
  await act(async () => { await flush(); });
}
async function seed() {
  const who = currentOwner();
  const ops = [
    { type: "checklist_update", data: { jobId: "j1", item: "c1" } },
    { type: "photo_upload", data: { jobId: "j1", uri: "file:///cache/pending-photo.jpg" } },
    { type: "location_update", data: { latitude: 1, longitude: 2 } },
    { type: "signature_upload", data: { jobId: "j1", uri: "file:///cache/signature-1.png", signatureFileOwned: true } },
  ].map((op, i) => createOperation({ ...op, idempotencyKey: "key-" + i }, 1000 + i, who));
  const kept = {
    // Pretty-printed so a rewrite with equivalent JSON would still fail the comparison.
    offlineSync_pendingOperations: JSON.stringify(ops, null, 2),
    offlineSync_pendingOperations_issues: JSON.stringify([{ id: "issue-1" }]),
    offlineSync_lastSyncTime: "2026-12-01T00:00:00.000Z",
    prism_status_queue_u1: JSON.stringify([{ jobId: "j2", status: "completed", key: "complete-1" }]),
    prism_status_queue_index: JSON.stringify(["u1"]),
    prism_status_queue_index_bak: JSON.stringify(["u1"]),
    "locationBatches:v1": JSON.stringify([{ points: [{ latitude: 1, longitude: 2 }] }]),
    "locationOwnerHint:v1": "u1",
    "locationSendBudget:v1": "{}",
    locationSettings: JSON.stringify({ enabled: true }),
    "vehicleChecklist:drafts:v1": JSON.stringify({ owner: who, drafts: { d1: { groups: {} } } }),
    "vehicleChecklist:photoFiles:v1": JSON.stringify(["file:///cache/vehicle-1.jpg"]),
    "vehicleChecklist:todayCache:v1": JSON.stringify({ data: {} }),
    "prism.v1.accessToken": "test-access",
    "prism.v1.refreshToken": "test-refresh",
    session: JSON.stringify({ user: "u1" }),
    job_draft_j1: JSON.stringify({ notes: "unfinished" }),
    offlineSync_cachedDataLookalike: "keep",
    jobs: "keep",
    "branding:v1": "{}",
    unknown_future_key: "keep",
  };
  await AsyncStorage.multiSet(Object.entries({ ...kept, ...CACHE }));
  return kept;
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockHeadMe.mockImplementation(async () => ({ status: 200 }));
  await AsyncStorage.clear();
  for (const k of Object.keys(mockSecure)) delete mockSecure[k];
  queryClient.clear();
  __resetNetworkStateForTests();
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", organizationId: "o1", name: "Test User", role: "Technician" } });
  Object.assign(mockSecure, {
    "prism.v1.accessToken": "test-access",
    "prism.v1.refreshToken": "test-refresh",
    "prism_status_queue_u1": JSON.stringify([{ jobId: "j2", status: "completed" }]),
  });
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
});

afterEach(async () => {
  if (tree) { const t = tree; tree = null; await act(async () => { t.unmount(); }); }
  if (stopRefresh) { stopRefresh(); stopRefresh = null; }
  queryClient.clear();
  alertSpy.mockRestore();
});

async function pressCacheButton() {
  await act(async () => { button().props.onPress(); await flush(); });
}
async function answer(label) {
  const call = alertSpy.mock.calls.find((c) => c[0] === "Clear cache?");
  expect(call).toBeTruthy();
  const choice = call[2].find((b) => b.text === label);
  expect(choice).toBeTruthy();
  await act(async () => { if (choice.onPress) await choice.onPress(); await flush(); });
}

test("Settings confirms Clear Cache, keeps every non-cache entry byte-for-byte, clears images and pulls fresh data", async () => {
  await mount();
  const kept = await seed();
  const secureBefore = { ...mockSecure };
  const sessionBefore = useAuthStore.getState().user;

  expect(texts()).toContain("Clear Cache");
  expect(texts()).not.toContain("Clear Data");
  expect(button().props.disabled).toBe(false);

  let atRefresh = null;
  // A real active query, so the existing pull refetches mounted data.
  const { QueryObserver } = require("@tanstack/react-query");
  let armed = false;
  const fetchJobs = jest.fn(async () => {
    if (armed) {
      atRefresh = await snapshot();
      const key = jobCacheKey({ ...owner, role: "technician" });
      await AsyncStorage.setItem(key, JSON.stringify({ jobs: [{ id: "fresh" }] }));
    }
    return { jobs: [] };
  });
  const observer = new QueryObserver(queryClient, { queryKey: ["jobs", "vc27"], queryFn: fetchJobs, retry: false, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => {});
  await act(async () => { await flush(); });
  fetchJobs.mockClear();
  armed = true;
  const detailRefresh = jest.fn();
  stopRefresh = onServerRefresh(detailRefresh);

  try {
    await pressCacheButton();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0].slice(0, 2)).toEqual([
      "Clear cache?",
      "This removes saved job and image data from this device and downloads fresh copies. Unsynced work, photos and location updates are kept.",
    ]);
    expect(alertSpy.mock.calls[0][2].map((b) => b.text)).toEqual(["Cancel", "Clear Cache"]);
    // Nothing happens before confirmation.
    for (const k of Object.keys(CACHE)) expect(await AsyncStorage.getItem(k)).toBe(CACHE[k]);

    const remove = jest.spyOn(AsyncStorage, "multiRemove");
    const removeOne = jest.spyOn(AsyncStorage, "removeItem");
    const clearAll = jest.spyOn(AsyncStorage, "clear");
    remove.mockClear(); removeOne.mockClear(); clearAll.mockClear();
    await answer("Clear Cache");

    expect(fetchJobs).toHaveBeenCalledTimes(1);
    expect(detailRefresh).toHaveBeenCalledWith({ reason: "clear-cache" });
    expect(atRefresh).not.toBeNull();
    for (const k of Object.keys(CACHE)) expect(atRefresh).not.toHaveProperty([k]);

    const after = await snapshot();
    for (const [k, v] of Object.entries(kept)) expect(after[k]).toBe(v);
    expect(atRefresh).toEqual(kept);
    expect(remove.mock.calls.flat(2).sort()).toEqual(Object.keys(CACHE).sort());
    expect(removeOne).not.toHaveBeenCalled();
    expect(clearAll).not.toHaveBeenCalled();
    remove.mockRestore(); removeOne.mockRestore(); clearAll.mockRestore();

    expect(mockImages.clearDiskCache).toHaveBeenCalledTimes(1);
    expect(mockImages.clearMemoryCache).toHaveBeenCalledTimes(1);
    expect(mockDeleteFile).not.toHaveBeenCalled();
    expect(mockSecure).toEqual(secureBefore);
    expect(useAuthStore.getState().user).toBe(sessionBefore);
    expect(after[jobCacheKey({ ...owner, role: "technician" })]).toBe(JSON.stringify({ jobs: [{ id: "fresh" }] }));
    expect(texts()).toContain("Cache cleared. Your data is up to date.");

  } finally {
    unsubscribe();
  }
});

async function makeOffline() {
  await act(async () => { setNetworkReachable(false); await flush(); });
}

test("Cancel leaves all stored data and image caches unchanged", async () => {
  await mount();
  await seed();
  const before = await snapshot();
  const refresh = jest.fn();
  stopRefresh = onServerRefresh(refresh);
  await pressCacheButton();
  await answer("Cancel");
  expect(await snapshot()).toEqual(before);
  expect(mockImages.clearDiskCache).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

test("offline: the button is disabled with a reason, and the cache is kept", async () => {
  await mount();
  await seed();
  const before = await snapshot();
  await makeOffline();
  expect(button().props.disabled).toBe(true);
  expect(button().props.accessibilityState).toEqual({ disabled: true });
  expect(texts()).toContain("Connect to the internet to clear the cache.");
  await pressCacheButton();
  expect(alertSpy).not.toHaveBeenCalled();
  expect(await snapshot()).toEqual(before);

  await act(async () => { setNetworkReachable(true); await flush(); });
  expect(button().props.disabled).toBe(false);
  expect(texts()).not.toContain("Connect to the internet to clear the cache.");
});

test("going offline while the confirmation is open deletes nothing", async () => {
  await mount();
  await seed();
  const before = await snapshot();
  await pressCacheButton();
  await makeOffline();
  await answer("Clear Cache");
  expect(await snapshot()).toEqual(before);
  expect(mockImages.clearDiskCache).not.toHaveBeenCalled();
});

test("the hook itself refuses to clear the cache while offline", async () => {
  const ref = {};
  function H() { ref.current = useOfflineSync(); return null; }
  await mount(<H />);
  await seed();
  const before = await snapshot();
  await makeOffline();
  let result;
  await act(async () => { result = await ref.current.clearCachedData(); });
  expect(result).toEqual({ ok: false, code: "OFFLINE" });
  expect(await snapshot()).toEqual(before);
  expect(mockImages.clearDiskCache).not.toHaveBeenCalled();
});

test("failures show fixed messages, never raw errors", async () => {
  await mount();
  await seed();
  const { QueryObserver } = require("@tanstack/react-query");
  let fail = false;
  const observer = new QueryObserver(queryClient, {
    queryKey: ["vc27-fail"],
    queryFn: async () => { if (fail) throw new Error("RAW SERVER MESSAGE"); return 1; },
    retry: false,
    staleTime: Infinity,
  });
  const unsubscribe = observer.subscribe(() => {});
  try {
    await act(async () => { await flush(); });
    fail = true;
    await pressCacheButton();
    await answer("Clear Cache");
    expect(texts()).toContain("Cache cleared, but the latest data couldn't be loaded. Try Sync Now again.");
    expect(texts().join(" ")).not.toContain("RAW SERVER MESSAGE");

    alertSpy.mockClear();
    const spy = jest.spyOn(AsyncStorage, "multiRemove").mockRejectedValueOnce(new Error("RAW STORAGE ERROR"));
    await seed();
    await pressCacheButton();
    await answer("Clear Cache");
    expect(texts()).toContain("Couldn't clear all of the cache. Try again. Unsynced work is kept.");
    expect(texts().join(" ")).not.toContain("RAW STORAGE ERROR");
    spy.mockRestore();
  } finally {
    unsubscribe();
  }
});

test("the Settings scanner section no longer has Clear All Data", async () => {
  await mount();
  expect(texts()).toContain("Ring Scanner");
  expect(texts()).toContain("Connect Scanner");
  expect(texts()).not.toContain("Clear All Data");
});
