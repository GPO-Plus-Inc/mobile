// Security / QA L1: readDeletionMarker is tri-state (present / absent / unreadable). An unreadable marker
// rejects (it is NOT "absent"), so sign-out keeps the data it cannot prove is safe to drop.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const mockSecure = new Map();
let mockFailReads = false;
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async (k) => { if (mockFailReads) throw new Error("keychain locked"); return mockSecure.has(k) ? mockSecure.get(k) : null; }),
  setItemAsync: jest.fn(async (k, v) => { mockSecure.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecure.delete(k); }),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  PENDING_DELETION_KEY, readDeletionMarker, readDeletionMarkerSafe, markDeletionStarted,
  resolvePendingDeletion, recordWipeFailures,
} from "../src/utils/pendingDeletion";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";
import { queryClient } from "../src/utils/queryClient";

beforeEach(async () => { mockSecure.clear(); mockFailReads = false; await AsyncStorage.clear(); });
afterEach(() => queryClient.clear());

describe("readDeletionMarker", () => {
  test("absent -> null", async () => {
    expect(await readDeletionMarker()).toBeNull();
    expect(await readDeletionMarkerSafe()).toEqual({ state: "absent", marker: null });
  });
  test("present -> the marker", async () => {
    await markDeletionStarted();
    const m = await readDeletionMarker();
    expect(m).toMatchObject({ failedSteps: [] });
    expect((await readDeletionMarkerSafe()).state).toBe("present");
  });
  test("malformed stored value is still PRESENT (a marker exists), never absent", async () => {
    mockSecure.set(PENDING_DELETION_KEY, "{not json");
    expect(await readDeletionMarker()).toEqual({ startedAt: null, failedSteps: [] });
    mockSecure.set(PENDING_DELETION_KEY, "7");
    expect((await readDeletionMarkerSafe()).state).toBe("present");
  });
  test("unreadable (SecureStore throws) -> rejects, safe variant says unreadable", async () => {
    mockFailReads = true;
    await expect(readDeletionMarker()).rejects.toThrow("keychain locked");
    expect(await readDeletionMarkerSafe()).toEqual({ state: "unreadable", marker: null });
  });
});

describe("callers handle the unreadable state", () => {
  test("sign-out cleanup keeps the queue and caches when the marker cannot be read", async () => {
    await AsyncStorage.setItem("offlineSync_pendingOperations", JSON.stringify([{ id: "1" }]));
    await AsyncStorage.setItem("jobs:v2:u1:o1:none:technician:today", "{}");
    mockFailReads = true;
    const r = await clearUserDataOnSignOut();
    expect(r.held).toBe(true);
    mockFailReads = false;
    expect(await AsyncStorage.getItem("offlineSync_pendingOperations")).not.toBeNull();
    expect(await AsyncStorage.getItem("jobs:v2:u1:o1:none:technician:today")).not.toBeNull();
  });
  test("sign-out cleanup still clears when the marker is readable and absent", async () => {
    await AsyncStorage.setItem("offlineSync_pendingOperations", JSON.stringify([{ id: "1" }]));
    const r = await clearUserDataOnSignOut();
    expect(r.held).toBe(false);
    expect(await AsyncStorage.getItem("offlineSync_pendingOperations")).toBeNull();
  });
  test("resolvePendingDeletion with an unreadable marker does nothing destructive", async () => {
    mockFailReads = true;
    const wipe = jest.fn();
    const probeRefresh = jest.fn(async () => ({ ok: false, status: 401 }));
    expect(await resolvePendingDeletion({ probeRefresh, wipe })).toEqual({ action: "unknown" });
    expect(wipe).not.toHaveBeenCalled();
    expect(probeRefresh).not.toHaveBeenCalled();
  });
  test("markDeletionStarted and recordWipeFailures still write when the old marker is unreadable", async () => {
    mockFailReads = true;
    await expect(markDeletionStarted()).resolves.toMatchObject({ failedSteps: [] });
    await expect(recordWipeFailures(["asyncStorage"])).resolves.toBeUndefined();
    mockFailReads = false;
    expect((await readDeletionMarker()).failedSteps).toEqual(["asyncStorage"]);
  });
});
