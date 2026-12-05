// Security M1/M2/L1 (#34 fix2): the location batch buffer binds the session at CALL time (owner AND
// epoch), and re-checks owner + epoch + wipe gate at run start and before every save, send and clear.
// A run queued behind a slow send must never write or send the signed-out user's batches (M1), nor
// send them under the next user's token (M2a), and a deletion wipe followed by a re-login must not
// revive a run that started before it (M2b). The queue never crosses users.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({ cacheDirectory: "file:///c/", documentDirectory: "file:///d/", deleteAsync: jest.fn(async () => {}) }));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));

import fs from "fs";
import path from "path";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { LOCATION_BATCHES_KEY, loadLocationBatches, sendLocationPoints } from "../src/utils/locationBatchBuffer";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";
import { beginLocalWipe, endLocalWipe } from "../src/utils/wipeGate";
import { bumpSessionEpoch } from "../src/utils/sessionReset";
import { useAuthStore } from "../src/utils/auth/store";

const A = { user_id: "uA", org_id: "org1" };
const pt = () => ({ latitude: 36.1, longitude: -115.1, timestamp: new Date().toISOString() });
function pendingApi() {
  const settles = [];
  const api = {
    postLocationBatch: jest.fn(() => new Promise((resolve, reject) => settles.push({ resolve, reject }))),
  };
  return { api, settles };
}
async function waitForCalls(api, n) {
  for (let i = 0; i < 50 && api.postLocationBatch.mock.calls.length < n; i++) await Promise.resolve();
  expect(api.postLocationBatch).toHaveBeenCalledTimes(n);
}

let warn;
beforeEach(async () => {
  jest.clearAllMocks();
  endLocalWipe();
  await AsyncStorage.clear();
  useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { endLocalWipe(); warn.mockRestore(); });


const uB = { id: "uB", organizationId: "org2" };
const stored = async () => {
  const raw = await AsyncStorage.getItem(LOCATION_BATCHES_KEY);
  return raw ? JSON.parse(raw).map((b) => b.owner.user_id) : null;
};
const settleTicks = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
const NET = () => new Error("Network request failed");

describe("M1: a run queued behind an in-flight send", () => {
  test("P1: sign-out while queued, then a network failure: nothing is stored and the queued run sends nothing", async () => {
    const { api, settles } = pendingApi();
    const p1 = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    const p2 = sendLocationPoints([pt()], { api, owner: A }); // queued, bound to A + current epoch
    await clearUserDataOnSignOut();
    useAuthStore.setState({ user: null, isAuthenticated: false });
    settles[0].reject(NET());
    await p1;
    await settleTicks();
    await p2;
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1); // the queued run never started its send
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
  test("P1 control: with no sign-out the queued run sends and keeps its batch on failure", async () => {
    const { api, settles } = pendingApi();
    const p1 = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    const p2 = sendLocationPoints([pt()], { api, owner: A });
    settles[0].reject(NET());
    await p1;
    await waitForCalls(api, 2);
    settles[1].reject(NET());
    await p2;
    expect((await loadLocationBatches()).length).toBeGreaterThan(0);
    expect(await stored()).toEqual(expect.arrayContaining(["uA"]));
  });
  test("a run queued while signed out of A that fails after the wipe leaves no batch (epoch bump alone, owner unchanged)", async () => {
    const { api, settles } = pendingApi();
    const p1 = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    const p2 = sendLocationPoints([pt()], { api, owner: A });
    bumpSessionEpoch(); // owner still looks like A in the auth store; the epoch alone must stop it
    await AsyncStorage.clear(); // the wipe
    settles[0].reject(NET());
    await p1;
    await settleTicks();
    await p2;
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
});

describe("M2a: re-login as another user while a run is queued", () => {
  test("P2: A's queued points are never sent with B's session", async () => {
    const { api, settles } = pendingApi();
    const p1 = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    const p2 = sendLocationPoints([pt()], { api, owner: A });
    await clearUserDataOnSignOut();
    useAuthStore.setState({ user: uB, isAuthenticated: true });
    settles[0].reject(NET());
    await p1;
    await settleTicks();
    await p2;
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1); // only the already in-flight one
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
  test("owner switch without any epoch bump (owner check alone): the run stops before the next send and save", async () => {
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([
      { key: "prism-old-000001", owner: A, points: [pt()], attempts: 0, nextAttemptAt: 0, createdAt: Date.now() },
    ]));
    const { api, settles } = pendingApi();
    const p = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    useAuthStore.setState({ user: uB, isAuthenticated: true });
    settles[0].resolve({ ok: true, status: 202, data: {} });
    await p;
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1); // A's second batch is not sent as B
  });
  test("a queued headless (no identity) send is dropped if the session changed before it runs", async () => {
    const { api, settles } = pendingApi();
    const p1 = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    const p2 = sendLocationPoints([pt()], { api, owner: null });
    await clearUserDataOnSignOut();
    useAuthStore.setState({ user: uB, isAuthenticated: true });
    settles[0].resolve({ ok: true, status: 202, data: {} });
    await p1;
    await settleTicks();
    await p2;
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
  });
});

describe("M2b: account deletion wipe, then re-login (the gate ends at sign-in)", () => {
  test("P3: a run in flight during the deletion sends and re-saves nothing as B", async () => {
    const { api, settles } = pendingApi();
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([
      { key: "k-old-000001", owner: A, points: [pt()], attempts: 0, nextAttemptAt: 0, createdAt: Date.now() },
    ]));
    const p = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    beginLocalWipe();
    await AsyncStorage.clear();
    endLocalWipe(); // sign-in as B ends the gate
    useAuthStore.setState({ user: uB, isAuthenticated: true });
    settles[0].resolve({ ok: true, status: 202, data: {} });
    await settleTicks();
    await p;
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
  test("deletion bumps the epoch: even if the same identity is back, the old run stays stale", async () => {
    const { api, settles } = pendingApi();
    const p = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    beginLocalWipe();
    bumpSessionEpoch(); // what wipeLocalData now does right after beginLocalWipe
    await AsyncStorage.clear();
    endLocalWipe();
    settles[0].reject(NET());
    await p;
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
  test("wipeLocalData bumps the session epoch right after opening the gate, before any step", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/utils/wipeLocalData.js"), "utf8");
    const body = src.slice(src.indexOf("export async function wipeLocalData"));
    const bump = body.indexOf("bumpSessionEpoch()");
    expect(bump).toBeGreaterThan(body.indexOf("beginLocalWipe()"));
    expect(bump).toBeLessThan(body.indexOf("WIPE_STEPS"));
    expect(bump).toBeLessThan(body.indexOf("deleteRegisteredPushToken()"));
  });
});

describe("L1: the 401 / 409 clear path uses the same guard", () => {
  test("a stop verdict after the user changed does not touch storage", async () => {
    const { api, settles } = pendingApi();
    const p = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    // B signs in and its own batch is in storage by the time A's request gets its 401.
    useAuthStore.setState({ user: uB, isAuthenticated: true });
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([
      { key: "k-b-0000001", owner: { user_id: "uB", org_id: "org2" }, points: [pt()], attempts: 0, nextAttemptAt: 0, createdAt: Date.now() },
    ]));
    settles[0].resolve({ ok: false, status: 401, data: { errorCode: "UNAUTHORIZED" } });
    const r = await p;
    expect(r.stopped).toBeTruthy();
    expect(await stored()).toEqual(["uB"]); // untouched
  });
  test("control: a stop verdict for the still-signed-in owner clears that owner's batches", async () => {
    const { api, settles } = pendingApi();
    const p = sendLocationPoints([pt()], { api, owner: A });
    await waitForCalls(api, 1);
    settles[0].resolve({ ok: false, status: 401, data: { errorCode: "UNAUTHORIZED" } });
    const r = await p;
    expect(r.stopped).toBeTruthy();
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
});
