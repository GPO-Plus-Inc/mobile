// Security/QA M1: queued work from an older app version (no owner binding) is dropped, never silently:
// one non-blocking notice, shown once, no PII; plus a dev-only count-only log.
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
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { useAuthStore } from "../src/utils/auth/store";
import { queryClient } from "../src/utils/queryClient";
import {
  LEGACY_QUEUE_NOTICE_KEY, LEGACY_QUEUE_NOTICE_TEXT, armLegacyQueueNotice, readLegacyQueueNotice, dismissLegacyQueueNotice,
} from "../src/api/offlineStorage";

const CACHE = "file:///data/user/0/app/cache/";
const USER_A = { id: "uA", organizationId: "org1", role: "technician" };
const USER_B = { id: "uB", organizationId: "org1", role: "technician" };
const QUEUE_KEY = "offlineSync_pendingOperations";
const mutatingCalls = () =>
  ["postLocationBatch", "timerAction", "createActivity", "presignUpload", "createAttachment", "createSignature"]
    .reduce((n, k) => n + v1[k].mock.calls.length, 0);

let ref, tree, warn;
function H() { ref.current = useOfflineSync(); return null; }
async function mountHook() { ref = {}; await act(async () => { tree = renderer.create(<H />); }); }
async function unmountHook() { if (tree) act(() => tree.unmount()); tree = null; }
const signInAs = (user) => useAuthStore.setState({ isReady: true, isAuthenticated: true, user });
const stored = async () => JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || "[]");

beforeEach(async () => {
  jest.clearAllMocks();
  mockSecure.clear();
  await AsyncStorage.clear();
  queryClient.clear();
  v1.headMe.mockImplementation(async () => ({ status: 200 }));
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => { await unmountHook(); warn.mockRestore(); });

const ownerless = (id, extra = {}) => ({
  id, type: "location_update", data: { latitude: 1, longitude: 2, jobId: "secret-job-123" },
  idempotencyKey: `k-${id}`, attempts: 0, ...extra,
});
const NOTICE = "Some offline changes from an older app version couldn't be synced and were cleared.";

describe("M1 notice text and flag", () => {
  test("exact text, no PII", () => {
    expect(LEGACY_QUEUE_NOTICE_TEXT).toBe(NOTICE);
  });
  test("armed once -> pending; dismiss -> shown; never pending again", async () => {
    expect(await readLegacyQueueNotice()).toBeNull();
    await armLegacyQueueNotice();
    expect(await AsyncStorage.getItem(LEGACY_QUEUE_NOTICE_KEY)).toBe("pending");
    expect(await readLegacyQueueNotice()).toBe(NOTICE);
    await dismissLegacyQueueNotice();
    expect(await readLegacyQueueNotice()).toBeNull();
    await armLegacyQueueNotice();
    expect(await AsyncStorage.getItem(LEGACY_QUEUE_NOTICE_KEY)).toBe("shown");
    expect(await readLegacyQueueNotice()).toBeNull();
  });
  test("a broken store never throws", async () => {
    const bad = { getItem: async () => { throw new Error("x"); }, setItem: async () => { throw new Error("x"); } };
    await expect(armLegacyQueueNotice(bad)).resolves.toBeUndefined();
    await expect(readLegacyQueueNotice(bad)).resolves.toBeNull();
    await expect(dismissLegacyQueueNotice(bad)).resolves.toBeUndefined();
  });
});

describe("M1 end to end through the sync hook", () => {
  test("ownerless queued work and its photo are dropped with a one-time notice and a dev-only count log", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([
      ownerless("a"),
      { ...ownerless("b"), type: "photo_upload", data: { jobId: "secret-job-123", uri: `${CACHE}ImageManipulator/old.jpg`, purpose: "before" } },
    ]));
    signInAs(USER_A);
    await mountHook();
    await act(async () => { await ref.current.syncWhenOnline(); });

    expect(mutatingCalls()).toBe(0); // nothing replays
    expect(await stored()).toEqual([]);
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(`${CACHE}ImageManipulator/old.jpg`, { idempotent: true });
    expect(ref.current.syncNotice).toBe(NOTICE);
    expect(ref.current.syncError).toBeNull(); // not an error, not blocking
    expect(await AsyncStorage.getItem(LEGACY_QUEUE_NOTICE_KEY)).toBe("pending");

    // dev-only log: count only, no ids / types / job ids
    const devLines = log.mock.calls.map((c) => c.join(" ")).filter((l) => l.includes("ownerless"));
    expect(devLines).toHaveLength(1);
    expect(devLines[0]).toMatch(/dropped 2 ownerless/);
    expect(devLines[0]).not.toMatch(/secret-job-123|location_update|photo_upload|uA/);
    log.mockRestore();
  });

  test("the pending notice is shown on a later mount and dismissing it stores the flag; later drops stay silent", async () => {
    await armLegacyQueueNotice();
    signInAs(USER_A);
    await mountHook();
    await act(async () => {});
    expect(ref.current.syncNotice).toBe(NOTICE);
    await act(async () => { await ref.current.dismissSyncNotice(); });
    expect(ref.current.syncNotice).toBeNull();
    await unmountHook();
    await mountHook();
    await act(async () => {});
    expect(ref.current.syncNotice).toBeNull();
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([ownerless("c")]));
    await unmountHook();
    await mountHook();
    await act(async () => { await ref.current.syncWhenOnline(); });
    expect(await stored()).toEqual([]);
    expect(ref.current.syncNotice).toBeNull();
  });

  test("another user's owned ops are dropped without the legacy notice", async () => {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([
      ownerless("d", { owner: { user_id: "uOther", org_id: "org1" } }),
    ]));
    signInAs(USER_A);
    await mountHook();
    await act(async () => { await ref.current.syncWhenOnline(); });
    expect(await stored()).toEqual([]);
    expect(mutatingCalls()).toBe(0);
    expect(ref.current.syncNotice).toBeNull();
    expect(await AsyncStorage.getItem(LEGACY_QUEUE_NOTICE_KEY)).toBeNull();
  });

  test("ops owned by the signed-in user are not touched and give no notice", async () => {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([
      ownerless("e", { owner: { user_id: "uA", org_id: "org1" } }),
    ]));
    signInAs(USER_A);
    await mountHook();
    await act(async () => { await ref.current.syncWhenOnline(); });
    expect(mutatingCalls()).toBe(1);
    expect(ref.current.syncNotice).toBeNull();
  });
});
