// Security/QA: wipe scope (normal+forced sign-out env-scoped, deletion wipes both) and same-environment
// user hand-off isolation (tokens, queue, job caches, photos).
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
      postLocation: jest.fn(ok),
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
import { createSecureStoreAdapter, WIPE_KEYS, ACCESS_KEY, REFRESH_KEY } from "../src/api/tokenStorage";
import { jobCacheKey } from "../src/api/offlineStorage";
import { wipeLocalData } from "../src/utils/wipeLocalData";
import { endLocalWipe } from "../src/utils/wipeGate";
import {
  STAGE_TOGGLE_FLAG, STAGE_TOGGLE_FLAG_VALUE, resetApiEnvironmentForTests, setApiEnvironment,
} from "../src/api/environments";

const CACHE = "file:///data/user/0/app/cache/";
const USER_A = { id: "uA", organizationId: "org1", role: "technician" };
const USER_B = { id: "uB", organizationId: "org1", role: "technician" };
const QUEUE_KEY = "offlineSync_pendingOperations";
const mutatingCalls = () =>
  ["postLocation", "timerAction", "createActivity", "presignUpload", "createAttachment", "createSignature"]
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

const PROD = "https://api.prismplus.ai";
const STAGE = "https://stage-api.prismplus.ai";
const STAGE_ACCESS = `${ACCESS_KEY}.stage`;
const STAGE_REFRESH = `${REFRESH_KEY}.stage`;
const prevToggle = process.env[STAGE_TOGGLE_FLAG];

const okFetch = () => jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "{}" }));
const makeClient = (baseUrl) =>
  createApiClient({ storage: createSecureStoreAdapter(), getBaseUrl: () => baseUrl, fetchImpl: okFetch() });
const seedBothEnvs = () => {
  mockSecure.set(ACCESS_KEY, "prod-a"); mockSecure.set(REFRESH_KEY, "prod-r");
  mockSecure.set(STAGE_ACCESS, "stage-a"); mockSecure.set(STAGE_REFRESH, "stage-r");
};

beforeEach(() => { endLocalWipe(); process.env[STAGE_TOGGLE_FLAG] = STAGE_TOGGLE_FLAG_VALUE; });
afterEach(() => {
  resetApiEnvironmentForTests();
  if (prevToggle === undefined) delete process.env[STAGE_TOGGLE_FLAG]; else process.env[STAGE_TOGGLE_FLAG] = prevToggle;
});

describe("wipe scope (Security ruling)", () => {
  test("(b) signing out of stage leaves the production session intact (normal sign-out)", async () => {
    seedBothEnvs();
    setApiEnvironment("stage");
    await act(async () => { await makeClient(STAGE).logout(); });
    expect(mockSecure.has(STAGE_ACCESS)).toBe(false);
    expect(mockSecure.has(STAGE_REFRESH)).toBe(false);
    expect(mockSecure.get(ACCESS_KEY)).toBe("prod-a");
    expect(mockSecure.get(REFRESH_KEY)).toBe("prod-r");
  });

  test("(b) forced sign-out on stage leaves production intact too, and the reverse", async () => {
    seedBothEnvs();
    setApiEnvironment("stage");
    await act(async () => { await makeClient(STAGE).forceSignOut().catch(() => {}); });
    expect(mockSecure.has(STAGE_ACCESS)).toBe(false);
    expect(mockSecure.get(ACCESS_KEY)).toBe("prod-a");
    seedBothEnvs();
    setApiEnvironment("production");
    await act(async () => { await makeClient(PROD).logout(); });
    expect(mockSecure.has(ACCESS_KEY)).toBe(false);
    expect(mockSecure.get(STAGE_ACCESS)).toBe("stage-a");
    expect(mockSecure.get(STAGE_REFRESH)).toBe("stage-r");
  });

  test("(a) a completed account deletion clears BOTH environments' token keys (active env = stage, then production)", async () => {
    for (const env of ["stage", "production"]) {
      seedBothEnvs();
      mockSecure.set("unrelated", "keep");
      setApiEnvironment(env);
      const r = await wipeLocalData();
      expect(r.steps.secureStoreTokens).toBe("ok");
      for (const k of [ACCESS_KEY, REFRESH_KEY, STAGE_ACCESS, STAGE_REFRESH]) expect(mockSecure.has(k)).toBe(false);
      expect(WIPE_KEYS).toEqual(expect.arrayContaining([ACCESS_KEY, REFRESH_KEY, STAGE_ACCESS, STAGE_REFRESH]));
      expect(mockSecure.get("unrelated")).toBe("keep");
    }
  });
});

describe("a different user signing in on the same environment never sees the previous user's data", () => {
  const origin = PROD;
  test("tokens, queue, job caches and queued photos of A are gone when B signs in", async () => {
    v1.headMe.mockImplementation(async () => ({ status: 503 })); // offline while A queues
    mockSecure.set(ACCESS_KEY, "A-access"); mockSecure.set(REFRESH_KEY, "A-refresh");
    signInAs(USER_A);
    await mountHook();
    await act(async () => {
      await ref.current.queueOperation({ type: "location_update", data: { latitude: 1, longitude: 2, jobId: "j1" } });
      await ref.current.queuePhotoUpload({ jobId: "j1", uri: `${CACHE}ImageManipulator/a.jpg`, purpose: "before" });
    });
    const aKey = jobCacheKey({ userId: "uA", orgId: "org1", origin, role: "technician" });
    await AsyncStorage.setItem(aKey, JSON.stringify({ jobs: [{ customer: "Acme" }] }));
    await AsyncStorage.setItem("offlineSync_cachedData_jobs", JSON.stringify({ data: [{ customer: "Acme" }] }));
    expect(await stored()).toHaveLength(2);

    await act(async () => { await makeClient(origin).logout(); });

    // B signs in on the SAME environment
    await unmountHook();
    useAuthStore.getState().clearAuth();
    const adapter = createSecureStoreAdapter();
    expect(await adapter.getAccessToken()).toBeNull();
    expect(await adapter.getRefreshToken()).toBeNull();
    expect(await adapter.hasRefreshToken()).toBe(false);
    await adapter.saveTokenPair({ accessToken: "B-access", refreshToken: "B-refresh" });
    signInAs(USER_B);
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await mountHook();
    await act(async () => { await ref.current.syncWhenOnline(); });

    expect(await adapter.getAccessToken()).toBe("B-access");
    expect([...mockSecure.values()].some((v) => String(v).startsWith("A-"))).toBe(false);
    expect(await stored()).toEqual([]);
    expect(ref.current.pendingCount).toBe(0);
    expect(mutatingCalls()).toBe(0); // A's ops never replay under B
    expect(await AsyncStorage.getItem(aKey)).toBeNull();
    expect(await AsyncStorage.getItem(jobCacheKey({ userId: "uB", orgId: "org1", origin, role: "technician" }))).toBeNull();
    expect(await AsyncStorage.getItem("offlineSync_cachedData_jobs")).toBeNull();
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(`${CACHE}ImageManipulator/a.jpg`, { idempotent: true });
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.filter((k) => k.includes("uA"))).toEqual([]);
  });
});
