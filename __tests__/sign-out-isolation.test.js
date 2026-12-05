// Security F2 end to end: user A queues work, signs out, user B signs in: nothing replays under B,
// and A's cached jobs / queue / queued photo files are gone. Deletion safety is checked too.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const mockSecure = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockSecure.has(k) ? mockSecure.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecure.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecure.delete(k); }),
}));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///data/user/0/app/cache/",
  documentDirectory: "file:///data/user/0/app/files/",
  deleteAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const ok = async () => ({ ok: true, status: 200, data: {} });
  return {
    ...actual,
    v1: {
      headMe: jest.fn(async () => ({ status: 200 })),
      postLocationBatch: jest.fn(ok),
      timerAction: jest.fn(ok),
      createActivity: jest.fn(ok),
      presignUpload: jest.fn(ok),
      createAttachment: jest.fn(ok),
      createSignature: jest.fn(ok),
    },
  };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { v1 } from "../src/api/v1";
import { createApiClient } from "../src/api/client";
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { useAuthStore } from "../src/utils/auth/store";
import { queryClient } from "../src/utils/queryClient";
import { markDeletionStarted, readDeletionMarker } from "../src/utils/pendingDeletion";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";
import { getSessionEpoch } from "../src/utils/sessionReset";

const CACHE = "file:///data/user/0/app/cache/";
const USER_A = { id: "uA", organizationId: "org1", role: "technician" };
const USER_B = { id: "uB", organizationId: "org1", role: "technician" };
const QUEUE_KEY = "offlineSync_pendingOperations";

const mutatingCalls = () =>
  ["postLocationBatch", "timerAction", "createActivity", "presignUpload", "createAttachment", "createSignature"]
    .reduce((n, k) => n + v1[k].mock.calls.length, 0);

function fakeStorage() {
  const s = { wiped: 0, access: "access-token", refresh: "refresh-token" };
  s.getAccessToken = async () => s.access;
  s.getRefreshToken = async () => s.refresh;
  s.wipe = async () => { s.wiped += 1; s.access = null; s.refresh = null; };
  return s;
}
function makeClient(storage, extra = {}) {
  return createApiClient({
    storage,
    getBaseUrl: () => "https://api.example.invalid",
    fetchImpl: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "{}" })),
    ...extra,
  });
}

let ref, tree, warn;
function H() { ref.current = useOfflineSync(); return null; }
async function mountHook() {
  ref = {};
  await act(async () => { tree = renderer.create(<H />); });
}
async function unmountHook() {
  if (tree) act(() => tree.unmount());
  tree = null;
}
const signInAs = (user) => useAuthStore.setState({ isReady: true, isAuthenticated: true, user });
const stored = async () => JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || "[]");

beforeEach(async () => {
  jest.clearAllMocks();
  mockSecure.clear();
  await AsyncStorage.clear();
  queryClient.clear();
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  await unmountHook();
  warn.mockRestore();
});

async function aQueuesWork() {
  signInAs(USER_A);
  await mountHook();
  // offline so nothing sends while queueing
  await act(async () => {
    await ref.current.queueOperation({ type: "location_update", data: { latitude: 1, longitude: 2, jobId: "j1" } });
    await ref.current.queuePhotoUpload({ jobId: "j1", uri: `${CACHE}ImageManipulator/a.jpg`, purpose: "before" });
  });
  await AsyncStorage.setItem("jobs:v2:uA:technician:today", JSON.stringify({ jobs: [{ customer: "Acme" }] }));
  await AsyncStorage.setItem("offlineSync_cachedData_jobs", JSON.stringify({ data: [{ customer: "Acme" }] }));
  await AsyncStorage.setItem("locationSettings", "{}");
  return ref.current;
}

describe("F2: queued ops carry their owner", () => {
  test("every queued op is stamped with the signed-in user and org", async () => {
    v1.headMe.mockImplementation(async () => ({ status: 503 })); // stay offline
    await aQueuesWork();
    const ops = await stored();
    expect(ops).toHaveLength(2);
    for (const op of ops) expect(op.owner).toEqual({ user_id: "uA", org_id: "org1" });
  });
  test("queueing without a signed-in session is refused (no ownerless ops are created)", async () => {
    useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
    await mountHook();
    await expect(ref.current.queueOperation({ type: "location_update", data: { jobId: "j1" } })).rejects.toThrow(/Sign in/);
    expect(await stored()).toEqual([]);
  });
});

describe("F2: normal sign-out", () => {
  test("A queues work, signs out, B signs in: nothing replays under B and A's data is gone", async () => {
    v1.headMe.mockImplementation(async () => ({ status: 503 }));
    await aQueuesWork();
    expect(await stored()).toHaveLength(2);

    const storage = fakeStorage();
    const client = makeClient(storage);
    await act(async () => { await client.logout(); });

    // A's queue, caches and queued photo are gone; unrelated keys stay
    expect(await AsyncStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(await AsyncStorage.getItem("offlineSync_cachedData_jobs")).toBeNull();
    expect(await AsyncStorage.getItem("jobs:v2:uA:technician:today")).toBeNull();
    expect(await AsyncStorage.getItem("locationSettings")).toBe("{}");
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(`${CACHE}ImageManipulator/a.jpg`, { idempotent: true });
    expect(ref.current.pendingCount).toBe(0);
    expect(storage.wiped).toBe(1);

    // B signs in and syncs
    await unmountHook();
    useAuthStore.getState().clearAuth();
    signInAs(USER_B);
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await mountHook();
    await act(async () => { await ref.current.syncWhenOnline(); });
    expect(mutatingCalls()).toBe(0);
    expect(ref.current.pendingCount).toBe(0);
  });

  test("a live hook that was syncing during sign-out does not write A's ops back", async () => {
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    let release;
    v1.postLocationBatch.mockImplementationOnce(() => new Promise((r) => { release = () => r({ ok: false, status: 503, data: {} }); }));
    signInAs(USER_A);
    await mountHook();
    const epochBefore = getSessionEpoch();
    let syncing;
    await act(async () => {
      await ref.current.queueOperation({ type: "location_update", data: { latitude: 1, longitude: 2, jobId: "j1" } });
    });
    await act(async () => { syncing = ref.current.syncWhenOnline(); });
    // sign-out while the request is in flight
    await act(async () => { await makeClient(fakeStorage()).logout(); });
    expect(getSessionEpoch()).toBeGreaterThan(epochBefore);
    await act(async () => { release(); await syncing; });
    expect(await AsyncStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(ref.current.pendingCount).toBe(0);
  });
});

describe("F2: forced sign-out", () => {
  test("clears the queue and job caches (no deletion pending) and the next user replays nothing of A's", async () => {
    v1.headMe.mockImplementation(async () => ({ status: 503 }));
    await aQueuesWork();
    const storage = fakeStorage();
    const client = makeClient(storage);
    await act(async () => { await client.forceSignOut().catch(() => {}); });
    expect(await AsyncStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(await AsyncStorage.getItem("jobs:v2:uA:technician:today")).toBeNull();
    expect(storage.wiped).toBe(1);
    await unmountHook();
    signInAs(USER_B);
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await mountHook();
    await act(async () => { await ref.current.syncWhenOnline(); });
    expect(mutatingCalls()).toBe(0);
  });
});

describe("F2: queue left behind (cleanup skipped or failed) is still not replayed under B", () => {
  const A_OP = { id: "a1", type: "location_update", timestamp: "t", retryCount: 0, nextAttemptAt: 0, progress: {}, idempotencyKey: "key-a-0000001", data: { latitude: 1, longitude: 2, jobId: "j1" }, owner: { user_id: "uA", org_id: "org1" } };
  const LEGACY_OP = { id: "old", type: "photo_upload", timestamp: "t", retryCount: 0, nextAttemptAt: 0, progress: {}, idempotencyKey: "key-old-000001", data: { jobId: "j1", uri: `${CACHE}ImageManipulator/old.jpg` } };
  const B_OP = { ...A_OP, id: "b1", idempotencyKey: "key-b-0000001", owner: { user_id: "uB", org_id: "org1" } };

  test("A's op and an ownerless pre-change op are dropped and logged without PII; their photos are deleted; B's own op replays", async () => {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([A_OP, LEGACY_OP, B_OP]));
    signInAs(USER_B);
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await mountHook();
    await act(async () => { await ref.current.syncWhenOnline(); });
    expect(v1.postLocationBatch).toHaveBeenCalledTimes(1); // only B's
    expect(v1.postLocationBatch.mock.calls[0][1]).toEqual({ idempotencyKey: "key-b-0000001" });
    expect(v1.presignUpload).not.toHaveBeenCalled();
    expect(await stored()).toEqual([]);
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(`${CACHE}ImageManipulator/old.jpg`, { idempotent: true });
    const logs = warn.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logs).toMatch(/dropped 2 queued op/);
    expect(logs).not.toMatch(/uA|uB|org1|key-/);
  });

  test("no session yet: nothing replays and nothing is dropped", async () => {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([A_OP]));
    useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await mountHook();
    await act(async () => { await ref.current.syncWhenOnline(); });
    expect(mutatingCalls()).toBe(0);
    expect(await stored()).toHaveLength(1);
  });
});

describe("F2: account deletion safety (wipe gate, pending marker, M6-1 / S7-1)", () => {
  test("with a pending-deletion marker, sign-out leaves the queue, files and caches for the deletion wipe, and keeps the marker", async () => {
    v1.headMe.mockImplementation(async () => ({ status: 503 }));
    await aQueuesWork();
    await markDeletionStarted();
    await act(async () => { await makeClient(fakeStorage()).logout(); });
    expect(await stored()).toHaveLength(2);
    expect(await AsyncStorage.getItem("jobs:v2:uA:technician:today")).not.toBeNull();
    expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
    expect(await readDeletionMarker()).not.toBeNull();
    expect(ref.current.pendingCount).toBe(2); // memory copy kept too
  });

  test("an in-flight deletion attempt also holds the data", async () => {
    v1.headMe.mockImplementation(async () => ({ status: 503 }));
    await aQueuesWork();
    const { beginDeletionAttempt, endDeletionAttempt } = require("../src/utils/pendingDeletion");
    beginDeletionAttempt();
    try {
      const r = await clearUserDataOnSignOut();
      expect(r.held).toBe(true);
    } finally {
      endDeletionAttempt();
    }
    expect(await stored()).toHaveLength(2);
  });

  test("forced sign-out with a deletion marker keeps the marker and the queue (deferred/pending are not wiped by F2)", async () => {
    v1.headMe.mockImplementation(async () => ({ status: 503 }));
    await aQueuesWork();
    await markDeletionStarted();
    const client = makeClient(fakeStorage());
    const seen = [];
    client.subscribeForcedSignOut((p) => seen.push(p));
    await act(async () => { await client.forceSignOut().catch(() => {}); });
    expect(await readDeletionMarker()).not.toBeNull();
    expect(await stored()).toHaveLength(2);
    expect(seen[0].action).not.toBe("wiped"); // no false wipe (M6-1)
  });

  test("cleanup never blocks sign-out when a step fails, and an injected cleanup that throws is swallowed", async () => {
    const storage = fakeStorage();
    const client = makeClient(storage, { clearUserData: async () => { throw new Error("boom"); } });
    await expect(client.logout()).resolves.toBeUndefined();
    expect(storage.wiped).toBe(1);
  });

  test("a failing AsyncStorage step is reported by name and does not throw", async () => {
    const spy = jest.spyOn(AsyncStorage, "getAllKeys").mockRejectedValue(new Error("disk"));
    try {
      const r = await clearUserDataOnSignOut();
      expect(r.failed).toEqual(expect.arrayContaining(["offlineStorage", "jobCaches"]));
    } finally {
      spy.mockRestore();
    }
  });
});
