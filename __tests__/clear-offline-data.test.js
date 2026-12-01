jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return { ...actual, v1: { headMe: jest.fn(async () => ({ status: 200 })) } };
});
import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  CACHED_DATA_PREFIX,
  OFFLINE_STORAGE_KEYS,
  clearOfflineStorage,
  isOfflineStorageKey,
} from "../src/api/offlineStorage";
import { useOfflineSync } from "../src/hooks/useOfflineSync";

const OTHER_KEYS = ["locationSettings", "showBreakHistory", "OFFLINE_MODE", "branding:v1", "jobs:v2:u1:technician:today", "offlineSyncOther"];

async function seed() {
  await AsyncStorage.multiSet([
    [OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS, "[]"],
    [OFFLINE_STORAGE_KEYS.LAST_SYNC_TIME, "2026-12-01T00:00:00.000Z"],
    [`${OFFLINE_STORAGE_KEYS.CACHED_DATA}_jobs`, "{}"],
    [`${OFFLINE_STORAGE_KEYS.CACHED_DATA}_inventory:v2`, "{}"],
    ...OTHER_KEYS.map((k) => [k, "x"]),
  ]);
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe("clearOfflineStorage", () => {
  it("recognizes the base keys and the cachedData_ prefix, nothing else", () => {
    expect(CACHED_DATA_PREFIX).toBe("offlineSync_cachedData_");
    expect(isOfflineStorageKey("offlineSync_pendingOperations")).toBe(true);
    expect(isOfflineStorageKey("offlineSync_cachedData_anything")).toBe(true);
    for (const k of OTHER_KEYS) expect(isOfflineStorageKey(k)).toBe(false);
    expect(isOfflineStorageKey(null)).toBe(false);
  });
  it("removes the queue, last sync time and every cachedData_* key, and keeps other keys", async () => {
    await seed();
    const removed = await clearOfflineStorage();
    expect(removed.sort()).toEqual([
      "offlineSync_cachedData_inventory:v2",
      "offlineSync_cachedData_jobs",
      "offlineSync_lastSyncTime",
      "offlineSync_pendingOperations",
    ]);
    expect((await AsyncStorage.getAllKeys()).sort()).toEqual([...OTHER_KEYS].sort());
  });
  it("is a no-op when nothing is stored", async () => {
    expect(await clearOfflineStorage()).toEqual([]);
  });
});

describe("useOfflineSync.clearOfflineData (bug fix: cachedData_* keys were left behind)", () => {
  it("cacheData writes prefixed keys and clearOfflineData removes them", async () => {
    const ref = {};
    function H() { ref.current = useOfflineSync(); return null; }
    let tree;
    await act(async () => { tree = renderer.create(<H />); });
    await act(async () => {
      await ref.current.cacheData("jobs", [{ id: 1 }]);
      await ref.current.cacheData("inventory:v2", { a: 1 });
    });
    expect(await AsyncStorage.getItem("offlineSync_cachedData_jobs")).not.toBeNull();
    expect(await ref.current.getCachedData("jobs")).toEqual([{ id: 1 }]);
    await AsyncStorage.setItem("locationSettings", "{}");
    await act(async () => { await ref.current.clearOfflineData(); });
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.filter((k) => k.startsWith("offlineSync_"))).toEqual([]);
    expect(keys).toContain("locationSettings");
    expect(await ref.current.getCachedData("jobs")).toBeNull();
    expect(ref.current.pendingCount).toBe(0);
    act(() => tree.unmount());
  });
});
