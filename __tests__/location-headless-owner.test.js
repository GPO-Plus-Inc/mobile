// QA F2: a headless wake (app killed, auth store has no profile) used to send once and never buffer. The run now
// verifies the owner through GET /v1/me with the same session the send uses, so its batches are saved and
// retried. Offline, the batch is saved under the last verified owner (a small hint) and NOTHING is sent. The
// fix2 guards stay: the queue never crosses users, and nothing is written after a sign-out or wipe.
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

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  LOCATION_BATCHES_KEY,
  LOCATION_OWNER_HINT_KEY,
  loadLocationBatches,
  sendLocationPoints,
} from "../src/utils/locationBatchBuffer";
import { handleBackgroundLocation } from "../src/tasks/backgroundLocationTask";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";
import { bumpSessionEpoch } from "../src/utils/sessionReset";
import { useAuthStore } from "../src/utils/auth/store";

const ORIGIN = "https://api.prismplus.ai";
const prevBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = ORIGIN; });
afterAll(() => { if (prevBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = prevBase; });

const pt = (n = 0) => ({ latitude: 36 + n / 1e4, longitude: -115, timestamp: new Date(Date.UTC(2026, 11, 7, 12, 0, n)).toISOString() });
const ME = (id, org) => ({ ok: true, status: 200, data: { id, name: "Secret Name", email: "x@example.com", organization_id: org, role: "technician" } });
const OK = { ok: true, status: 202, data: { accepted: 1 } };

// A scripted API: me() answers (or throws), post() answers (or throws).
function makeApi({ me, post }) {
  const log = [];
  const api = {
    call: jest.fn(async (path) => {
      log.push(["GET", path]);
      const r = typeof me === "function" ? me() : me;
      if (r instanceof Error) throw r;
      return r;
    }),
    postLocationBatch: jest.fn(async (points, o) => {
      log.push(["POST", o.idempotencyKey]);
      const r = typeof post === "function" ? post(points, o) : post;
      if (r instanceof Error) throw r;
      return r;
    }),
  };
  return { api, log };
}
const NET = () => new Error("Network request failed");
const owners = async () => (await loadLocationBatches()).map((b) => `${b.owner.user_id}/${b.owner.org_id}`);

let T;
const now = () => T;
beforeEach(async () => {
  T = Date.parse("2026-12-07T12:00:00.000Z");
  jest.clearAllMocks();
  await AsyncStorage.clear();
  useAuthStore.setState({ user: null, isAuthenticated: false }); // headless: nothing hydrated
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("headless, online", () => {
  test("a failed send is SAVED under the /v1/me owner and retried with the same key on the next wake", async () => {
    const { api, log } = makeApi({ me: ME("uA", "org1"), post: { ok: false, status: 503, data: {} } });
    const r1 = await sendLocationPoints([pt(1)], { api, now });
    expect(r1.pending).toBe(1);
    expect(await owners()).toEqual(["uA/org1"]);
    const key = (await loadLocationBatches())[0].key;
    expect(log).toEqual([["GET", "/v1/me"], ["POST", key]]);

    log.length = 0;
    T += 31_000;
    api.postLocationBatch.mockImplementation(async (_p, o) => { log.push(["POST", o.idempotencyKey]); return OK; });
    const r2 = await sendLocationPoints(null, { api, now });
    expect(r2.sent).toBe(1);
    expect(log).toEqual([["GET", "/v1/me"], ["POST", key]]); // same key, one /v1/me per wake
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("one /v1/me per wake, none when there is nothing to send, none when the store has the profile", async () => {
    const { api } = makeApi({ me: ME("uA", "org1"), post: OK });
    await sendLocationPoints(null, { api, now });
    expect(api.call).not.toHaveBeenCalled();
    await sendLocationPoints([pt(1)], { api, now });
    expect(api.call).toHaveBeenCalledTimes(1);
    api.call.mockClear();
    useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
    await sendLocationPoints([pt(2)], { api, now });
    expect(api.call).not.toHaveBeenCalled();
  });

  test("another user's saved batch is dropped UNSENT when /v1/me says the session is someone else", async () => {
    const theirs = { key: "k-uA-0000001", owner: { user_id: "uA", org_id: "org1", origin: ORIGIN }, points: [pt(9)], attempts: 0, nextAttemptAt: 0, createdAt: T };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([theirs]));
    const { api, log } = makeApi({ me: ME("uB", "org2"), post: OK });
    const r = await sendLocationPoints([pt(1)], { api, now });
    expect(r.sent).toBe(1);
    expect(log.filter((l) => l[0] === "POST")).toHaveLength(1);
    expect(log.some((l) => l[1] === "k-uA-0000001")).toBe(false);
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("through the real background task entry point", async () => {
    const { api } = makeApi({ me: ME("uA", "org1"), post: { ok: false, status: 503, data: {} } });
    const r = await handleBackgroundLocation({ data: { locations: [{ coords: { latitude: 1, longitude: 2 }, timestamp: Date.now() }] } }, api);
    expect(r).toMatchObject({ sent: 0, status: 503, pending: 1 });
    expect(await owners()).toEqual(["uA/org1"]);
  });

  test("/v1/me 401: the run stops as unauthorized, sends nothing and saves nothing", async () => {
    const { api } = makeApi({ me: { ok: false, status: 401, data: {} }, post: OK });
    const r = await sendLocationPoints([pt(1)], { api, now });
    expect(r).toMatchObject({ stopped: "unauthorized", status: 401, sent: 0 });
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
});

describe("headless, offline", () => {
  // A run with a hydrated store writes the hint (the normal foreground case).
  const verifyOnce = async (id = "uA", org = "org1") => {
    useAuthStore.setState({ user: { id, organizationId: org }, isAuthenticated: true });
    const { api } = makeApi({ me: ME(id, org), post: OK });
    await sendLocationPoints([pt(0)], { api, now });
    useAuthStore.setState({ user: null, isAuthenticated: false });
  };

  test("the hint holds ids and origin only (no token, no name, no email)", async () => {
    await verifyOnce();
    const raw = await AsyncStorage.getItem(LOCATION_OWNER_HINT_KEY);
    expect(JSON.parse(raw)).toEqual({ user_id: "uA", org_id: "org1", origin: ORIGIN });
    expect(raw).not.toMatch(/token|name|email|Bearer/i);
  });

  test("the point is SAVED under the last verified owner and NOTHING is sent", async () => {
    await verifyOnce();
    const { api, log } = makeApi({ me: NET(), post: OK });
    const r = await sendLocationPoints([pt(1)], { api, now });
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(log).toEqual([["GET", "/v1/me"]]);
    expect(r).toMatchObject({ sent: 0, pending: 1, network: true });
    expect(await owners()).toEqual(["uA/org1"]);
  });

  test("later, with the same owner verified, the saved batch is sent with its saved key", async () => {
    await verifyOnce();
    const off = makeApi({ me: NET(), post: OK });
    await sendLocationPoints([pt(1)], { api: off.api, now });
    const key = (await loadLocationBatches())[0].key;
    const on = makeApi({ me: ME("uA", "org1"), post: OK });
    T += 60_000;
    const r = await sendLocationPoints(null, { api: on.api, now });
    expect(r.sent).toBe(1);
    expect(on.log).toEqual([["GET", "/v1/me"], ["POST", key]]);
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("if the session turned out to be another user, the hinted batch is dropped UNSENT (never sent as them)", async () => {
    await verifyOnce();
    const off = makeApi({ me: NET(), post: OK });
    await sendLocationPoints([pt(1)], { api: off.api, now });
    const key = (await loadLocationBatches())[0].key;
    const on = makeApi({ me: ME("uB", "org2"), post: OK });
    T += 60_000;
    const r = await sendLocationPoints(null, { api: on.api, now });
    expect(r.sent).toBe(0);
    expect(on.log.some((l) => l[1] === key)).toBe(false);
    expect(on.api.postLocationBatch).not.toHaveBeenCalled();
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("another owner's batches already in storage are left alone, not dropped, by an offline save", async () => {
    await verifyOnce();
    const other = { key: "k-other-00001", owner: { user_id: "uZ", org_id: "org9", origin: ORIGIN }, points: [pt(5)], attempts: 0, nextAttemptAt: 0, createdAt: T };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([other]));
    const { api } = makeApi({ me: NET(), post: OK });
    await sendLocationPoints([pt(1)], { api, now });
    expect(await owners()).toEqual(["uZ/org9", "uA/org1"]);
    expect(api.postLocationBatch).not.toHaveBeenCalled();
  });

  test("no hint (never verified, or cleared): offline saves nothing, as before", async () => {
    const { api } = makeApi({ me: NET(), post: NET() });
    const r = await sendLocationPoints([pt(1)], { api, now });
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
    expect(r.network).toBe(true);
  });

  test("a hint from another API origin is never used", async () => {
    await AsyncStorage.setItem(LOCATION_OWNER_HINT_KEY, JSON.stringify({ user_id: "uA", org_id: "org1", origin: "https://stage-api.prismplus.ai" }));
    const { api } = makeApi({ me: NET(), post: NET() });
    await sendLocationPoints([pt(1)], { api, now });
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });

  test("a garbage hint is ignored", async () => {
    await AsyncStorage.setItem(LOCATION_OWNER_HINT_KEY, "{not json");
    const { api } = makeApi({ me: NET(), post: NET() });
    await sendLocationPoints([pt(1)], { api, now });
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });

  test("sign-out cleanup removes the hint together with the batches", async () => {
    await verifyOnce();
    expect(await AsyncStorage.getItem(LOCATION_OWNER_HINT_KEY)).not.toBeNull();
    await clearUserDataOnSignOut();
    expect(await AsyncStorage.getItem(LOCATION_OWNER_HINT_KEY)).toBeNull();
    const { api } = makeApi({ me: NET(), post: NET() });
    await sendLocationPoints([pt(1)], { api, now });
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull(); // nothing to save under
  });
});

describe("fix2 guards on the headless path", () => {
  test("a sign-out while /v1/me is in flight: nothing is sent, nothing is saved", async () => {
    let release;
    const api = {
      call: jest.fn(() => new Promise((res) => { release = res; })),
      postLocationBatch: jest.fn(async () => OK),
    };
    const p = sendLocationPoints([pt(1)], { api, now });
    for (let i = 0; i < 40 && !release; i++) await Promise.resolve();
    bumpSessionEpoch();
    await AsyncStorage.clear();
    release(ME("uA", "org1"));
    await p;
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
    expect(await AsyncStorage.getItem(LOCATION_OWNER_HINT_KEY)).toBeNull();
  });

  test("the auth store gets a DIFFERENT profile while /v1/me is in flight: the run ends without a send or a save", async () => {
    let release;
    const api = {
      call: jest.fn(() => new Promise((res) => { release = res; })),
      postLocationBatch: jest.fn(async () => OK),
    };
    const p = sendLocationPoints([pt(1)], { api, now });
    for (let i = 0; i < 40 && !release; i++) await Promise.resolve();
    useAuthStore.setState({ user: { id: "uB", organizationId: "org2" }, isAuthenticated: true });
    release(ME("uA", "org1"));
    await p;
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });

  test("a session switch to another user DURING the send: the failure is not saved (verified-owner path)", async () => {
    let rejectPost;
    const api = {
      call: jest.fn(async () => ME("uA", "org1")),
      postLocationBatch: jest.fn(() => new Promise((_r, rej) => { rejectPost = rej; })),
    };
    const p = sendLocationPoints([pt(1)], { api, now });
    for (let i = 0; i < 80 && !rejectPost; i++) await Promise.resolve();
    expect(rejectPost).toBeDefined();
    const saved = await loadLocationBatches(); // saved before the first send, as always
    expect(saved).toHaveLength(1);
    useAuthStore.setState({ user: { id: "uB", organizationId: "org2" }, isAuthenticated: true });
    await AsyncStorage.clear();
    rejectPost(NET());
    await p;
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull(); // not re-saved
  });

  test("an explicit owner (including null) is never resolved through /v1/me", async () => {
    const { api } = makeApi({ me: ME("uA", "org1"), post: OK });
    await sendLocationPoints([pt(1)], { api, owner: null, now });
    await sendLocationPoints([pt(2)], { api, owner: { user_id: "uA", org_id: "org1" }, now });
    expect(api.call).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(LOCATION_OWNER_HINT_KEY)).toBeNull();
  });

  test("an api without call() (no way to verify) keeps the old behaviour: sent once, never stored", async () => {
    const api = { postLocationBatch: jest.fn(async () => ({ ok: false, status: 503, data: {} })) };
    await sendLocationPoints([pt(1)], { api, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });
});
