// QA (Prism QA & Test) #34 fix2: pins Security L1 more tightly than the builder's test, which only has
// the other user's batch in storage (so an unguarded owner-filtered clear is invisible there).
//  L1a: a stop verdict that lands after the session changed must not write storage at all, even when
//       the old owner's batch is still there (kills "outer guard removed").
//  L1b: the session changes while the stop path is reading storage: the re-check before the write
//       must hold (kills "inner re-check removed").
//  L1c: a stop for the still-signed-in owner removes only that owner's batches; another user's batch
//       in storage survives (kills "stop clears every user's batches").
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import { LOCATION_BATCHES_KEY, sendLocationPoints } from "../../src/utils/locationBatchBuffer";
import { endLocalWipe } from "../../src/utils/wipeGate";
import { useAuthStore } from "../../src/utils/auth/store";

const A = { user_id: "uA", org_id: "org1" };
const B = { user_id: "uB", org_id: "org2" };
const pt = () => ({ latitude: 36.1, longitude: -115.1, timestamp: new Date().toISOString() });
const batch = (owner, key) => ({ key, owner, points: [pt()], attempts: 0, nextAttemptAt: 0, createdAt: Date.now() });
const signIn = (o) => useAuthStore.setState({ user: { id: o.user_id, organizationId: o.org_id }, isAuthenticated: true });
const ownersStored = async () => {
  const raw = await AsyncStorage.getItem(LOCATION_BATCHES_KEY);
  return raw ? JSON.parse(raw).map((b) => b.owner.user_id).sort() : null;
};
function pendingApi() {
  const settles = [];
  return { settles, api: { postLocationBatch: jest.fn(() => new Promise((resolve) => settles.push(resolve))) } };
}
const ticks = async (n = 50) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const UNAUTH = { ok: false, status: 401, data: { errorCode: "UNAUTHORIZED" } };
const NOT_CLOCKED = { ok: false, status: 409, data: { error: { code: "NOT_CLOCKED_IN" } } };

let warn;
beforeEach(async () => {
  endLocalWipe();
  await AsyncStorage.clear();
  signIn(A);
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

test("L1a: stale stop (user switched, no sign-out wipe) leaves storage byte-identical, old owner's batch included", async () => {
  const { api, settles } = pendingApi();
  const p = sendLocationPoints([pt()], { api });
  await ticks();
  expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
  signIn(B);
  const snapshot = JSON.stringify([batch(A, "k-a-left0001"), batch(B, "k-b-0000001")]);
  await AsyncStorage.setItem(LOCATION_BATCHES_KEY, snapshot);
  settles[0](UNAUTH);
  const r = await p;
  expect(r.stopped).toBeTruthy();
  expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBe(snapshot);
});

test("L1b: session changes while the stop path reads storage: nothing is written", async () => {
  const { api, settles } = pendingApi();
  let reads = 0;
  let releaseRead;
  const storage = {
    getItem: jest.fn(async (k) => {
      // Re-pinned (location-rate-budget, Dec 7): count only the batch-list reads. The C1 send budget
      // reads its own key (locationSendBudget:v1) before each send; that read is not the stop path's.
      if (k === LOCATION_BATCHES_KEY) reads += 1;
      if (k === LOCATION_BATCHES_KEY && reads === 2) await new Promise((res) => { releaseRead = res; }); // the stop path's read
      return AsyncStorage.getItem(k);
    }),
    setItem: jest.fn((k, v) => AsyncStorage.setItem(k, v)),
    removeItem: jest.fn((k) => AsyncStorage.removeItem(k)),
  };
  const p = sendLocationPoints([pt()], { api, storage });
  await ticks();
  expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
  const writesBefore = storage.setItem.mock.calls.length + storage.removeItem.mock.calls.length;
  settles[0](NOT_CLOCKED);
  await ticks();
  expect(reads).toBe(2);
  signIn(B); // switch while the read is pending
  releaseRead();
  const r = await p;
  expect(r.stopped).toBeTruthy();
  expect(storage.setItem.mock.calls.length + storage.removeItem.mock.calls.length).toBe(writesBefore);
});

test("L1c: stop for the signed-in owner removes only that owner's batches; another user's batch survives", async () => {
  const { api, settles } = pendingApi();
  const p = sendLocationPoints([pt()], { api });
  await ticks();
  expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
  const raw = JSON.parse(await AsyncStorage.getItem(LOCATION_BATCHES_KEY));
  await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([...raw, batch(B, "k-b-0000002")]));
  settles[0](UNAUTH);
  const r = await p;
  expect(r.stopped).toBeTruthy();
  expect(await ownersStored()).toEqual(["uB"]);
});
