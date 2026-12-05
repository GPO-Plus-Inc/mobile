// Security F6 (PR #22 review): queue and caches are bound to the session identity
// (user_id + org_id + API origin) and every full wipe clears the query cache, the queue and all job caches.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const mockSecure = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async (k) => (mockSecure.has(k) ? mockSecure.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecure.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecure.delete(k); }),
}));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///c/", documentDirectory: "file:///d/", deleteAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  createOperation, processQueue, ownerFromProfile, ownerMatches, apiOrigin, OWNER_MISMATCH,
} from "../src/api/offlineQueue";
import { jobCacheKey, isJobCacheKey, clearJobCaches } from "../src/api/offlineStorage";
import { createSecureStoreAdapter, WIPE_KEYS, ACCESS_KEY, REFRESH_KEY } from "../src/api/tokenStorage";
import { queryClient } from "../src/utils/queryClient";
import { wipeLocalData } from "../src/utils/wipeLocalData";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";

const PROD = "https://api.prismplus.ai";
const STAGE = "https://stage-api.prismplus.ai";
const U = { user_id: "u1", org_id: "o1" };
const deps = { now: () => 1e6, readBlob: async () => ({ size: 1 }), put: async () => ({ ok: true, status: 200 }) };
const mkApi = () => ({ postLocationBatch: jest.fn(async () => ({ ok: true, status: 200, data: {} })) });
const loc = (owner) => createOperation({ type: "location_update", data: { latitude: 1, longitude: 2, jobId: "j" } }, 1e6, owner);

let warn;
beforeEach(async () => {
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  mockSecure.clear();
  await AsyncStorage.clear();
});
afterEach(() => { warn.mockRestore(); queryClient.clear(); });

describe("(a) owner binding includes the API origin", () => {
  test("apiOrigin canonicalises a base URL and is null when unusable", () => {
    expect(apiOrigin(() => "https://API.prismplus.ai/v1/")).toBe(PROD);
    expect(apiOrigin(() => STAGE)).toBe(STAGE);
    expect(apiOrigin(() => { throw new Error("unset"); })).toBeNull();
    expect(apiOrigin(() => "not a url")).toBeNull();
    expect(apiOrigin(undefined)).toBeNull();
  });

  test("origin is kept on the owner only when present", () => {
    expect(ownerFromProfile({ ...U, origin: PROD })).toEqual({ ...U, origin: PROD });
    expect(ownerFromProfile(U)).toEqual(U);
    expect(ownerMatches({ ...U, origin: PROD }, { ...U, origin: PROD })).toBe(true);
    expect(ownerMatches({ ...U, origin: PROD }, { ...U, origin: STAGE })).toBe(false);
    expect(ownerMatches(U, { ...U, origin: PROD })).toBe(false); // op without origin, session with one
    expect(ownerMatches({ ...U, origin: PROD }, U)).toBe(false);
    expect(ownerMatches(U, U)).toBe(true);
  });

  test("an op queued under stage is dropped, never sent, under a prod session (same user and org)", async () => {
    const api = mkApi();
    const stageOp = loc({ ...U, origin: STAGE });
    const prodOp = loc({ ...U, origin: PROD });
    const r = await processQueue({ ops: [stageOp, prodOp], api, deps, session: { ...U, origin: PROD } });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(r.done).toHaveLength(1);
    expect(r.dropped).toHaveLength(1);
    expect(r.dropped[0].reason).toBe(OWNER_MISMATCH);
    expect(r.dropped[0].op.id).toBe(stageOp.id);
  });

  test("a different org for the same user id is dropped too", async () => {
    const api = mkApi();
    const r = await processQueue({ ops: [loc({ ...U, org_id: "o2", origin: PROD })], api, deps, session: { ...U, origin: PROD } });
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(r.dropped).toHaveLength(1);
  });

  test("a legacy op with no origin is dropped when the session has one", async () => {
    const api = mkApi();
    const r = await processQueue({ ops: [loc(U)], api, deps, session: { ...U, origin: PROD } });
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(r.dropped).toHaveLength(1);
  });
});

describe("(a) job caches are bound to the session identity", () => {
  test("key differs by user, org, origin and role; always under the clearable prefix", () => {
    const base = { userId: "u1", orgId: "o1", origin: PROD, role: "technician" };
    const keys = [
      jobCacheKey(base),
      jobCacheKey({ ...base, userId: "u2" }),
      jobCacheKey({ ...base, orgId: "o2" }),
      jobCacheKey({ ...base, origin: STAGE }),
      jobCacheKey({ ...base, role: "dsd" }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(isJobCacheKey(k)).toBe(true);
    expect(jobCacheKey({})).toBe("jobs:v2:anon:none:none:unknown:today");
  });

  test("encoding keeps separators in values from colliding", () => {
    expect(jobCacheKey({ userId: "a:b", orgId: "c" })).not.toBe(jobCacheKey({ userId: "a", orgId: "b:c" }));
  });
});

describe("(b) every full wipe clears the query cache, the queue and every job cache", () => {
  async function seed() {
    await AsyncStorage.multiSet([
      ["offlineSync_pendingOperations", JSON.stringify([loc({ ...U, origin: PROD })])],
      ["offlineSync_lastSyncTime", "t"],
      ["offlineSync_cachedData_jobs", "{}"],
      [jobCacheKey({ userId: "u1", orgId: "o1", origin: PROD, role: "technician" }), "{}"],
      [jobCacheKey({ userId: "u2", orgId: "o9", origin: STAGE, role: "dsd" }), "{}"],
      ["jobs:v2:u1:technician:today", "{}"], // pre-F6 key shape
    ]);
    queryClient.setQueryData(["jobs", "u1", "technician", "today"], [{ id: 1 }]);
  }
  const leftovers = async () => (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith("offlineSync_") || isJobCacheKey(k));

  test("account-deletion wipe (wipeLocalData)", async () => {
    await seed();
    const r = await wipeLocalData();
    expect(r.ok).toBe(true);
    expect(await leftovers()).toEqual([]);
    expect(queryClient.getQueryData(["jobs", "u1", "technician", "today"])).toBeUndefined();
  });

  test("sign-out cleanup (normal and forced both run it)", async () => {
    await seed();
    const r = await clearUserDataOnSignOut();
    expect(r.failed).toEqual([]);
    expect(await leftovers()).toEqual([]);
    expect(queryClient.getQueryData(["jobs", "u1", "technician", "today"])).toBeUndefined();
  });

  test("clearJobCaches removes both old and new key shapes and nothing else", async () => {
    await seed();
    await AsyncStorage.setItem("locationSettings", "{}");
    const removed = await clearJobCaches();
    expect(removed).toHaveLength(3);
    expect(await AsyncStorage.getItem("locationSettings")).toBe("{}");
  });
});

describe("token wipe: both environments on a full wipe, extendable", () => {
  const STAGE_ACCESS = `${ACCESS_KEY}.stage`;
  const STAGE_REFRESH = `${REFRESH_KEY}.stage`;
  const mkStore = (seed, failOn) => {
    const store = new Map(seed);
    return {
      store,
      api: {
        getItemAsync: async (k) => store.get(k) ?? null,
        setItemAsync: async (k, v) => { store.set(k, v); },
        deleteItemAsync: async (k) => { if (k === failOn) throw new Error("boom"); store.delete(k); },
      },
    };
  };
  const seed = () => [[ACCESS_KEY, "a"], [REFRESH_KEY, "r"], [STAGE_ACCESS, "sa"], [STAGE_REFRESH, "sr"], ["extra.token", "x"], ["keep", "k"]];

  test("WIPE_KEYS is the pinned list: production (legacy) and stage pairs", () => {
    expect([...WIPE_KEYS].sort()).toEqual([ACCESS_KEY, REFRESH_KEY, STAGE_ACCESS, STAGE_REFRESH].sort());
  });

  test("plain wipe (sign-out) deletes only the active environment's pair", async () => {
    const { store, api } = mkStore(seed());
    await createSecureStoreAdapter(api).wipe();
    expect([...store.keys()].sort()).toEqual([STAGE_ACCESS, STAGE_REFRESH, "extra.token", "keep"].sort());
  });

  test("wipe({ allEnvironments: true }) deletes BOTH environments' pairs and nothing else", async () => {
    const { store, api } = mkStore(seed());
    await createSecureStoreAdapter(api).wipe({ allEnvironments: true });
    expect([...store.keys()].sort()).toEqual(["extra.token", "keep"]);
  });

  test("extraWipeKeys are deleted too", async () => {
    const { store, api } = mkStore(seed());
    await createSecureStoreAdapter(api, { extraWipeKeys: ["extra.token"] }).wipe({ allEnvironments: true });
    expect([...store.keys()]).toEqual(["keep"]);
  });

  test("a failing key does not stop the others and is rethrown", async () => {
    const { store, api } = mkStore(seed(), STAGE_ACCESS);
    await expect(createSecureStoreAdapter(api).wipe({ allEnvironments: true })).rejects.toThrow("boom");
    expect(store.has(ACCESS_KEY) || store.has(REFRESH_KEY) || store.has(STAGE_REFRESH)).toBe(false);
  });

  test("wipeLocalData (account deletion) removes both environments' tokens from SecureStore", async () => {
    for (const [k, v] of seed()) mockSecure.set(k, v);
    const r = await wipeLocalData();
    expect(r.steps.secureStoreTokens).toBe("ok");
    for (const k of WIPE_KEYS) expect(mockSecure.has(k)).toBe(false);
    expect(mockSecure.has("keep")).toBe(true);
  });
});
