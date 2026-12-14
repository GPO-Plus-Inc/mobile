// Security #61 follow-ups: N-3 mutants M5 / M6 / M10 and N-4, against the real sign-out and deletion wipes.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const mockSecureStore = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockSecureStore.has(k) ? mockSecureStore.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecureStore.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecureStore.delete(k); }),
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

import AsyncStorage from "@react-native-async-storage/async-storage";
import { enqueueStatusAction, readStatusQueue, statusQueueKey } from "../src/utils/statusQueue";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";
import { wipeLocalData } from "../src/utils/wipeLocalData";
import { endLocalWipe } from "../src/utils/wipeGate";
import { bumpSessionEpoch } from "../src/utils/sessionReset";
import {
  mutateStoredOps, readStoredOps, withQueueLock, dismissSyncIssue, recordSyncIssues, SYNC_ISSUES_KEY, __resetQueueStoreForTests,
} from "../src/api/offlineQueueStore";

const A = { user_id: "uA", org_id: "o1" };

beforeEach(async () => {
  mockSecureStore.clear();
  await AsyncStorage.clear();
  __resetQueueStoreForTests();
  try { endLocalWipe(); } catch {}
});

test("M5: sign-out removes the status queue from SecureStore", async () => {
  await enqueueStatusAction({ owner: A, jobId: "j1", status: "in_progress" });
  expect(mockSecureStore.has(statusQueueKey(A))).toBe(true);
  const r = await clearUserDataOnSignOut();
  expect(r.held).toBe(false);
  expect(r.failed).toEqual([]);
  expect(mockSecureStore.has(statusQueueKey(A))).toBe(false);
  expect(await readStatusQueue(A)).toEqual([]);
});

test("M6: the account-deletion wipe removes the status queue from SecureStore", async () => {
  await enqueueStatusAction({ owner: A, jobId: "j1", status: "completed" });
  expect(mockSecureStore.has(statusQueueKey(A))).toBe(true);
  await wipeLocalData();
  try { endLocalWipe(); } catch {}
  expect(mockSecureStore.has(statusQueueKey(A))).toBe(false);
  expect([...mockSecureStore.keys()].filter((k) => k.startsWith("prism_status_queue"))).toEqual([]);
});

test("M10: the general store never writes after a session change during the mutation", async () => {
  await mutateStoredOps(() => [{ id: "a", type: "x", data: {} }]);
  const r = await mutateStoredOps((cur) => {
    bumpSessionEpoch();
    return [...cur, { id: "b", type: "x", data: {} }];
  });
  expect(r).toBeNull();
  expect((await readStoredOps()).map((o) => o.id)).toEqual(["a"]);
});

test("N-4: a dismissal racing a session change rewrites nothing", async () => {
  await recordSyncIssues([{ id: "i1", type: "x", code: "JOB_CHANGED", owner: A }, { id: "i2", type: "x", code: "JOB_CHANGED", owner: A }]);
  let release;
  const held = withQueueLock(() => new Promise((res) => { release = res; }));
  for (let i = 0; i < 20 && !release; i++) await new Promise((r) => setTimeout(r, 0));
  const p = dismissSyncIssue("i1");
  bumpSessionEpoch(); // e.g. sign-out while the dismissal waits for the lock
  release();
  await held;
  expect(await p).toBeNull();
  expect(JSON.parse(await AsyncStorage.getItem(SYNC_ISSUES_KEY)).map((i) => i.id)).toEqual(["i1", "i2"]);
  // same session: the dismissal goes through
  await dismissSyncIssue("i1");
  expect(JSON.parse(await AsyncStorage.getItem(SYNC_ISSUES_KEY)).map((i) => i.id)).toEqual(["i2"]);
});
