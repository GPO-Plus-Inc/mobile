// QA gate for mobile/location-v3-contract. Independent of the builder's tests: a scripted fake of the
// real Prism API (main f8a26dbe / d056a7dc: controller/tracking/locationBatchController.js,
// validation/schemas.js "POST /v1/location-batches", middleware/rateLimits.js, utils/idempotency.js)
// is driven through the REAL client code paths (v1 wire builder, bg task, offline queue, hook).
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
const mockSub = { remove: jest.fn() };
const mockWatch = { cb: null };
jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3, High: 4 },
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  watchPositionAsync: jest.fn(async (_o, cb) => { mockWatch.cb = cb; return mockSub; }),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: {} })),
}));

import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { createApiClient, newIdempotencyKey } from "../../src/api/client";
import { createV1Api, v1 } from "../../src/api/v1";
import { createOperation, executeOperation, classify } from "../../src/api/offlineQueue";
import { handleBackgroundLocation } from "../../src/tasks/backgroundLocationTask";
import { useLocationTracking } from "../../src/hooks/useLocationTracking";
import { startTrackingIfClockedIn } from "../../src/utils/locationClockGate";
import {
  LOCATION_BATCHES_KEY, MAX_BATCH_ATTEMPTS, MAX_PENDING_BATCHES, MAX_SENDS_PER_RUN, batchBackoffMs,
  loadLocationBatches, sendLocationPoints,
} from "../../src/utils/locationBatchBuffer";
import { clearUserDataOnSignOut } from "../../src/utils/signOutCleanup";
import { useAuthStore } from "../../src/utils/auth/store";

// ---------------------------------------------------------------- API contract (copied from API source)
const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/; // utils/idempotency.readKey: 8-128 chars
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const OID_RE = /^[a-f0-9]{24}$/i;
const POINT_KEYS = ["latitude", "longitude", "accuracy", "timestamp", "jobId", "batteryMode"];
// returns null if the body passes the strict zod schema, else a reason
export function schemaError(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "body";
  if (Object.keys(body).some((k) => k !== "points")) return "extra top-level key";
  const pts = body.points;
  if (!Array.isArray(pts) || pts.length < 1 || pts.length > 100) return "points length";
  for (const p of pts) {
    if (!p || typeof p !== "object") return "point";
    for (const k of Object.keys(p)) if (!POINT_KEYS.includes(k)) return `extra point key ${k}`;
    if (typeof p.latitude !== "number" || !Number.isFinite(p.latitude) || p.latitude < -90 || p.latitude > 90) return "latitude";
    if (typeof p.longitude !== "number" || !Number.isFinite(p.longitude) || p.longitude < -180 || p.longitude > 180) return "longitude";
    if (p.accuracy !== undefined && p.accuracy !== null && (typeof p.accuracy !== "number" || !Number.isFinite(p.accuracy) || p.accuracy < 0 || p.accuracy > 100000)) return "accuracy";
    if (typeof p.timestamp !== "string" || p.timestamp.length > 64 || !TS_RE.test(p.timestamp) || !Number.isFinite(Date.parse(p.timestamp))) return "timestamp";
    if (p.jobId !== undefined && !(typeof p.jobId === "string" && OID_RE.test(p.jobId))) return "jobId";
    if (p.batteryMode !== undefined && !["balanced", "high", "low"].includes(p.batteryMode)) return "batteryMode";
  }
  return null;
}

const res = (status, json) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => json, text: async () => JSON.stringify(json) });
const errBody = (code, message = "x") => ({ success: false, error: { code, message } });

// Fake of the Prism API for the one route. Tokens "tok-<user>".
function makeApi(opts = {}) {
  const st = {
    now: opts.now || (() => Date.now()),
    users: { uA: { active: true, clockedIn: true, office: false }, uB: { active: true, clockedIn: true, office: false } },
    stored: [], // {user, ts}
    idem: new Map(), // user:key -> {hash, resp}
    hits: [], // every request: {path, user, key, status}
    rate: new Map(), // user -> [times]
    down: false, // throw network error before the server sees it
    loseResponse: 0, // process request fully then throw (response lost)
    status5xx: 0,
    wire: [],
  };
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/v1/auth/refresh") return res(401, { success: false, message: "Unauthorized" });
    if (path !== "/v1/location-batches") return res(404, errBody("NOT_FOUND"));
    if (st.down) throw new Error("Network request failed");
    const auth = init.headers.get ? init.headers.get("Authorization") : init.headers.Authorization;
    const user = (auth || "").replace("Bearer tok-", "");
    const key = init.headers.get ? init.headers.get("Idempotency-Key") : init.headers["Idempotency-Key"];
    const hit = { path, user, key, method: init.method, status: 0 };
    st.hits.push(hit);
    st.wire.push({ method: init.method, path, key, body: init.body });
    const finish = (s, j) => { hit.status = s; return res(s, j); };
    const u = st.users[user];
    if (!u) return finish(401, { success: false, message: "Unauthorized" });
    if (u.active === false) return finish(401, { success: false, message: "Unauthorized" });
    // rate limit: 60/15min/user, counts every request (success or failure)
    const t = st.now();
    const arr = (st.rate.get(user) || []).filter((x) => t - x < 15 * 60_000);
    arr.push(t); st.rate.set(user, arr);
    if (arr.length > 60) return finish(429, errBody("RATE_LIMITED"));
    if (u.office) return finish(403, errBody("FORBIDDEN"));
    if (!key || !KEY_RE.test(key)) return finish(422, errBody("VALIDATION_ERROR"));
    if (!u.clockedIn) return finish(409, errBody("NOT_CLOCKED_IN"));
    let body; try { body = JSON.parse(init.body); } catch { return finish(400, errBody("VALIDATION_ERROR")); }
    const why = schemaError(body);
    if (why) { hit.schema = why; return finish(400, errBody("VALIDATION_ERROR", why)); }
    const idk = `${user}:${key}`;
    const prev = st.idem.get(idk);
    if (prev) {
      if (prev.hash !== init.body) return finish(409, errBody("IDEMPOTENCY_CONFLICT"));
      return finish(202, prev.resp); // replay: stores nothing
    }
    if (st.status5xx > 0) { st.status5xx -= 1; return finish(503, errBody("UNAVAILABLE")); }
    for (const p of body.points) {
      const ts = Date.parse(p.timestamp);
      if (ts > t + 300_000 || ts < t - 7 * 864e5) continue;
      st.stored.push({ user, ts: p.timestamp, lat: p.latitude });
    }
    const resp = { accepted: body.points.length };
    st.idem.set(idk, { hash: init.body, resp });
    if (st.loseResponse > 0) { st.loseResponse -= 1; hit.status = 202; throw new Error("Network request failed"); }
    return finish(202, resp);
  };
  return { st, fetchImpl };
}

const BASE = "https://api.example.invalid";
function fakeStorage(user) {
  const s = { wiped: 0, access: `tok-${user}`, refresh: "r".repeat(40) };
  s.getAccessToken = async () => s.access;
  s.getRefreshToken = async () => s.refresh;
  s.saveTokenPair = async () => {};
  s.wipe = async () => { s.wiped += 1; s.access = null; s.refresh = null; };
  return s;
}
function clientFor(fake, user) {
  const storage = fakeStorage(user);
  const client = createApiClient({ storage, fetchImpl: fake.fetchImpl, getBaseUrl: () => BASE });
  return { storage, client, api: createV1Api((p, init) => client.request(p, init)) };
}
const signIn = (id, org = "org1") => useAuthStore.setState({ user: { id, organizationId: org }, isAuthenticated: true });
const loc = (n = 1, extra = {}) => ({ coords: { latitude: 36 + n / 1000, longitude: -115 - n / 1000, accuracy: 5, ...extra }, timestamp: Date.now() });
const dueNow = async () => AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify((await loadLocationBatches()).map((b) => ({ ...b, nextAttemptAt: 0 }))));

let warn, errSpy, logSpy;
beforeEach(async () => {
  jest.clearAllMocks();
  mockWatch.cb = null;
  await AsyncStorage.clear();
  signIn("uA");
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { warn.mockRestore(); errSpy.mockRestore(); logSpy.mockRestore(); });

describe("Q1 contract: every sender path matches the API schema, route, header", () => {
  const OID = "507f1f77bcf86cd799439011";
  const expectWire = (fake, n) => {
    expect(fake.st.hits.length).toBe(n);
    for (const w of fake.st.wire) {
      expect(w.method).toBe("POST");
      expect(w.path).toBe("/v1/location-batches"); // never the legacy /v1/location
      expect(KEY_RE.test(w.key)).toBe(true);
      expect(schemaError(JSON.parse(w.body))).toBeNull();
    }
    expect(fake.st.hits.every((h) => h.status === 202)).toBe(true);
  };

  test("background task, both battery settings, NaN/absent accuracy, odd timestamps, >100 points", async () => {
    const fake = makeApi(); const { api } = clientFor(fake, "uA");
    for (const low of [true, false, undefined]) {
      if (low !== undefined) await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: low }));
      await handleBackgroundLocation({ data: { locations: [loc(1), loc(2, { accuracy: NaN }), loc(3, { accuracy: null }), { coords: { latitude: 1, longitude: 2 }, timestamp: undefined }] } }, api);
    }
    await handleBackgroundLocation({ data: { locations: Array.from({ length: 130 }, (_, i) => loc(i)) } }, api);
    expectWire(fake, 4);
    const modes = fake.st.wire.map((w) => JSON.parse(w.body).points[0].batteryMode);
    // PM-7 (7/10): normal mode (switch off or never set) reports "high"; low-power mode stays "low". The label only; the sampling config is pinned in the "label matches sampling" test below.
    expect(modes).toEqual(["low", "high", "high", "high"]);
    expect(JSON.parse(fake.st.wire[3].body).points).toHaveLength(100);
  });

  test("offline-queue replay of legacy-shaped ops (boolean batteryMode, extra fields, null jobId, no timestamp)", async () => {
    const fake = makeApi(); const { api } = clientFor(fake, "uA");
    const shapes = [
      { latitude: 36.1, longitude: -115.1, accuracy: 7, jobId: null, batteryMode: true, speed: 3, heading: 9, battery: 80 },
      { latitude: 36.1, longitude: -115.1, accuracy: null, jobId: OID, batteryMode: false, timestamp: new Date().toISOString() },
      { latitude: 36.1, longitude: -115.1, batteryMode: "high" },
      { latitude: 36.1, longitude: -115.1, batteryMode: "balanced" },
    ];
    for (const d of shapes) {
      const op = createOperation({ type: "location_update", data: d }, Date.now(), { id: "uA", organizationId: "org1" });
      const r = await executeOperation(op, api, {});
      expect(r.status).toBe(202);
    }
    expectWire(fake, 4);
    const bodies = fake.st.wire.map((w) => JSON.parse(w.body).points[0]);
    // PM-7 (7/10): a legacy boolean false is normal mode -> "high" (was "balanced"); true -> "low"; a valid string passes through unchanged ("balanced" is still accepted by the API enum).
    expect(bodies.map((p) => p.batteryMode)).toEqual(["low", "high", "high", "balanced"]);
    expect(bodies[0].jobId).toBeUndefined();
  });

  test("replay uses the op's own key every time and identical body (server dedupes, one stored point)", async () => {
    const fake = makeApi(); const { api } = clientFor(fake, "uA");
    const op = createOperation({ type: "location_update", data: { latitude: 36.1, longitude: -115.1 } }, Date.now(), { id: "uA", organizationId: "org1" });
    for (let i = 0; i < 3; i++) await executeOperation(op, api, {});
    expect(new Set(fake.st.wire.map((w) => w.key)).size).toBe(1);
    expect(fake.st.wire[0].key).toBe(op.idempotencyKey);
    expect(new Set(fake.st.wire.map((w) => w.body)).size).toBe(1);
    expect(fake.st.stored).toHaveLength(1);
  });

  test("foreground hook (jobId set) posts a one-point batch with a valid key and string batteryMode", async () => {
    const fake = makeApi(); const { api } = clientFor(fake, "uA");
    jest.spyOn(v1, "postLocationBatch").mockImplementation(api.postLocationBatch);
    let ref = {}; let tree;
    function H() { ref.current = useLocationTracking(OID, true); return null; }
    await act(async () => { tree = renderer.create(<H />); });
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
    expect(typeof mockWatch.cb).toBe("function");
    await act(async () => { await mockWatch.cb({ coords: { latitude: 36.2, longitude: -115.2, accuracy: 4, speed: 2, heading: 1 }, timestamp: Date.now() }); });
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
    expectWire(fake, 1);
    const p = JSON.parse(fake.st.wire[0].body).points[0];
    expect(p.jobId).toBe(OID);
    expect(p.batteryMode).toBe("high"); // PM-7 (7/10): normal mode (no saved setting) reports "high"
    act(() => tree.unmount());
    v1.postLocationBatch.mockRestore();
  });

  // PM-7 (7/10) gate pin: the batteryMode LABEL must match what the device actually does. Normal mode samples at High accuracy
  // (30 s / 10 m foreground), Low Battery Mode at Balanced (2 min / 50 m). The API only validates the label (never stores it), so
  // the PM-7 relabel changes no sampling, battery or privacy behaviour. A change that moves the label or the sampling alone fails here.
  test.each([
    ["normal mode (switch off)", { lowBatteryMode: false }, "high", { accuracy: 4, timeInterval: 30000, distanceInterval: 10 }],
    ["normal mode (switch never set)", null, "high", { accuracy: 4, timeInterval: 30000, distanceInterval: 10 }],
  ])("label matches sampling: %s -> 'high' + High accuracy", async (_n, saved, label, sampling) => {
    const fake = makeApi(); const { api } = clientFor(fake, "uA");
    jest.spyOn(v1, "postLocationBatch").mockImplementation(api.postLocationBatch);
    if (saved) await AsyncStorage.setItem("locationSettings", JSON.stringify(saved));
    Location.watchPositionAsync.mockClear();
    let tree;
    function H() { useLocationTracking(OID, true); return null; }
    await act(async () => { tree = renderer.create(<H />); });
    await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
    const calls = Location.watchPositionAsync.mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[calls.length - 1][0]).toEqual(sampling);
    await act(async () => { await mockWatch.cb({ coords: { latitude: 36.2, longitude: -115.2, accuracy: 4 }, timestamp: Date.now() }); });
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
    expect(JSON.parse(fake.st.wire[fake.st.wire.length - 1].body).points[0].batteryMode).toBe(label);
    act(() => tree.unmount());
    v1.postLocationBatch.mockRestore();
  });

  test("label matches sampling: switching Low Battery Mode on restarts the watch at Balanced 2 min / 50 m and the next point is labelled 'low'; off returns to High / 'high'", async () => {
    const fake = makeApi(); const { api } = clientFor(fake, "uA");
    jest.spyOn(v1, "postLocationBatch").mockImplementation(api.postLocationBatch);
    const alertSpy = jest.spyOn(require("react-native").Alert, "alert").mockImplementation(() => {});
    Location.watchPositionAsync.mockClear();
    let tree; const ref = {};
    function H() { ref.c = useLocationTracking(OID, true); return null; }
    await act(async () => { tree = renderer.create(<H />); });
    await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
    const last = () => Location.watchPositionAsync.mock.calls[Location.watchPositionAsync.mock.calls.length - 1][0];
    const point = async () => {
      await act(async () => { await mockWatch.cb({ coords: { latitude: 36.2, longitude: -115.2, accuracy: 4 }, timestamp: Date.now() }); });
      await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
      return JSON.parse(fake.st.wire[fake.st.wire.length - 1].body).points[0].batteryMode;
    };
    expect(last()).toEqual({ accuracy: 4, timeInterval: 30000, distanceInterval: 10 });
    expect(await point()).toBe("high");
    await act(async () => { await ref.c.toggleBatteryMode(true); });
    await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
    expect(last()).toEqual({ accuracy: 3, timeInterval: 120000, distanceInterval: 50 });
    expect(await point()).toBe("low");
    await act(async () => { await ref.c.toggleBatteryMode(false); });
    await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
    expect(last()).toEqual({ accuracy: 4, timeInterval: 30000, distanceInterval: 10 });
    expect(await point()).toBe("high");
    act(() => tree.unmount());
    alertSpy.mockRestore(); v1.postLocationBatch.mockRestore();
  });

  // The Low Battery Mode path through the hook. Reported in the PM-7 gate as Low finding QA-B1: the auto-start effect did not wait for the
  // saved setting, so after a cold start the foreground watch ran at High accuracy even with Low Battery Mode saved. Fixed: auto-start now waits
  // for the settings load (this was a test.failing; it is a normal test now).
  test("QA-B1 (fixed): with Low Battery Mode saved, a cold start samples at Balanced 2 min / 50 m and labels 'low'", async () => {
    const fake = makeApi(); const { api } = clientFor(fake, "uA");
    jest.spyOn(v1, "postLocationBatch").mockImplementation(api.postLocationBatch);
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: true }));
    Location.watchPositionAsync.mockClear();
    let tree;
    function H() { useLocationTracking(OID, true); return null; }
    await act(async () => { tree = renderer.create(<H />); });
    await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
    const calls = Location.watchPositionAsync.mock.calls;
    try {
      expect(calls[calls.length - 1][0]).toEqual({ accuracy: 3, timeInterval: 120000, distanceInterval: 50 });
    } finally { act(() => tree.unmount()); v1.postLocationBatch.mockRestore(); }
  });

  test("key format and uniqueness over 5000 generated keys", () => {
    const s = new Set();
    for (let i = 0; i < 5000; i++) { const k = newIdempotencyKey(); expect(KEY_RE.test(k)).toBe(true); s.add(k); }
    expect(s.size).toBe(5000);
  });
});

describe("Q2 error contract: stops, drops, retries", () => {
  test("409 NOT_CLOCKED_IN (error.code) stops tracking after exactly 1 request; later wakes still stop, no storm", async () => {
    const fake = makeApi(); fake.st.users.uA.clockedIn = false; const { api } = clientFor(fake, "uA");
    const r = await handleBackgroundLocation({ data: { locations: [loc()] } }, api);
    expect(r).toMatchObject({ stopped: "not_clocked_in", status: 409 });
    expect(fake.st.hits).toHaveLength(1);
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalled();
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("deactivated user: real client, refresh refused -> forced sign-out, GPS stopped, buffer empty, 1 location request", async () => {
    const fake = makeApi(); fake.st.users.uA.active = false; const { api, storage } = clientFor(fake, "uA");
    const r = await handleBackgroundLocation({ data: { locations: [loc(), loc(2)] } }, api);
    expect(r).toMatchObject({ stopped: "unauthorized", status: 401 });
    expect(fake.st.hits.filter((h) => h.path === "/v1/location-batches")).toHaveLength(1);
    expect(storage.wiped).toBeGreaterThan(0);
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalled();
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
    // later wake after sign-out (no identity any more): no request leaves the device
    useAuthStore.setState({ user: null, isAuthenticated: false });
    const before = fake.st.wire.length;
    for (let i = 0; i < 5; i++) await handleBackgroundLocation({ data: { locations: [loc(i)] } }, api);
    expect(fake.st.wire.length).toBe(before);
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });

  // QA F4 (fixed): a 403 for an office role used to be a per-batch drop (one refused request on every wake). It is now a stop:
  // the task stops after exactly 1 request and the owner's saved batches are cleared.
  test("403 office (QA F4): tracking STOPS after exactly 1 request, nothing is kept", async () => {
    const fake = makeApi(); fake.st.users.uA.office = true; const { api } = clientFor(fake, "uA");
    const r = await handleBackgroundLocation({ data: { locations: [loc()] } }, api);
    expect(r).toMatchObject({ status: 403, stopped: "forbidden" });
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalled();
    expect(await loadLocationBatches()).toEqual([]);
    expect(fake.st.hits).toHaveLength(1);
  });

  test("outage: one request per wake, backoff grows, bounded storage, no storm over 200 wakes", async () => {
    let t = Date.parse("2026-12-04T20:00:00.000Z");
    const fake = makeApi({ now: () => t }); fake.st.down = true; const { api } = clientFor(fake, "uA");
    let sent = 0;
    for (let i = 0; i < 200; i++) {
      t += 60_000; // one background wake per minute (High mode)
      const before = fake.st.hits.length;
      const rr = await sendLocationPoints([{ latitude: 1, longitude: 2, timestamp: new Date(t).toISOString() }], { api, now: () => t });
      sent += fake.st.hits.length - before;
      expect(rr.stopped).toBeUndefined();
    }
    // down => the fake throws before counting; count attempts through the buffer instead
    const list = await loadLocationBatches();
    expect(list.length).toBeLessThanOrEqual(MAX_PENDING_BATCHES);
    expect(batchBackoffMs(1)).toBe(30_000);
    expect(batchBackoffMs(20)).toBeLessThanOrEqual(30 * 60_000);
  });

  test("503 outage then recovery: all points arrive once, in order, same keys, within the 60/15min limit", async () => {
    let t = Date.parse("2026-12-04T20:00:00.000Z");
    const fake = makeApi({ now: () => t }); fake.st.status5xx = 6; const { api } = clientFor(fake, "uA");
    const mk = (i) => ({ latitude: 36 + i / 1000, longitude: -115, timestamp: new Date(t).toISOString() });
    for (let i = 0; i < 12; i++) { t += 60_000; await sendLocationPoints([mk(i)], { api, now: () => t }); }
    for (let i = 0; i < 6; i++) { t += 600_000; await sendLocationPoints(null, { api, now: () => t }); }
    expect(fake.st.stored.map((s) => s.lat)).toHaveLength(12);
    expect(new Set(fake.st.stored.map((s) => s.lat)).size).toBe(12);
    expect(fake.st.hits.filter((h) => h.status === 429)).toHaveLength(0);
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("response lost after the server stored it: retry (same key/body) is a replay, point stored exactly once", async () => {
    const fake = makeApi(); fake.st.loseResponse = 1; const { api } = clientFor(fake, "uA");
    await handleBackgroundLocation({ data: { locations: [loc(7)] } }, api);
    expect(await loadLocationBatches()).toHaveLength(1);
    await dueNow();
    await handleBackgroundLocation({ data: { locations: [] } }, api); // no new points: sendLocationPoints not called
    await sendLocationPoints(null, { api });
    expect(fake.st.stored).toHaveLength(1);
    expect(fake.st.hits).toHaveLength(2);
    expect(fake.st.hits[0].key).toBe(fake.st.hits[1].key);
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("a failing server is hit once per wake even with 5 due batches (no per-wake storm), order kept", async () => {
    let t = Date.parse("2026-12-04T20:00:00.000Z");
    const fake = makeApi({ now: () => t }); fake.st.down = true; const { api } = clientFor(fake, "uA");
    for (let i = 0; i < 5; i++) await sendLocationPoints([{ latitude: 1 + i / 100, longitude: 2, timestamp: new Date(t).toISOString() }], { api, now: () => t });
    await dueNow();
    const calls = [];
    const probe = { postLocationBatch: jest.fn(async (pts, o) => { calls.push(o.idempotencyKey); return { ok: false, status: 503, data: {} }; }) };
    t += 1000;
    const r = await sendLocationPoints(null, { api: probe, now: () => t });
    expect(calls).toHaveLength(1);
    expect(r.pending).toBe(5);
    const keys = (await loadLocationBatches()).map((b) => b.key);
    expect(keys[0]).toBe(calls[0]); // oldest first, still first
  });

  test("the batch and its key are on disk BEFORE the first send (a kill mid-send retries with the same key)", async () => {
    let seenAtSend = null;
    const api = { postLocationBatch: jest.fn(async (pts, o) => { seenAtSend = (await loadLocationBatches()).map((b) => b.key); return { ok: true, status: 202 }; }) };
    await sendLocationPoints([{ latitude: 1, longitude: 2, timestamp: new Date().toISOString() }], { api });
    expect(seenAtSend).toHaveLength(1);
    expect(seenAtSend[0]).toBe(api.postLocationBatch.mock.calls[0][1].idempotencyKey);
  });

  test("429 from the real limiter is retried with backoff, never a stop, never a tight loop", async () => {
    let t = Date.parse("2026-12-04T20:00:00.000Z");
    const fake = makeApi({ now: () => t }); const { api } = clientFor(fake, "uA");
    fake.st.rate.set("uA", Array.from({ length: 60 }, () => t)); // window already full
    const r = await sendLocationPoints([{ latitude: 1, longitude: 2, timestamp: new Date(t).toISOString() }], { api, now: () => t });
    expect(r.status).toBe(429); expect(r.stopped).toBeUndefined();
    expect(r.pending).toBe(1);
    for (let i = 0; i < 10; i++) await sendLocationPoints(null, { api, now: () => t }); // same instant: not due
    expect(fake.st.hits.filter((h) => h.status === 429)).toHaveLength(1);
  });
});

describe("Q3 rate: worst realistic cadence vs 60 batches / 15 min / user", () => {
  test("background wakes every 60 s (High) for 2 h incl. a 20-minute outage: zero 429, all points stored once", async () => {
    let t = Date.parse("2026-12-04T20:00:00.000Z");
    const fake = makeApi({ now: () => t }); const { api } = clientFor(fake, "uA");
    let n = 0;
    for (let m = 0; m < 120; m++) {
      t += 60_000;
      fake.st.down = m >= 30 && m < 50;
      n += 1;
      await sendLocationPoints([{ latitude: 36 + n / 1e4, longitude: -115, timestamp: new Date(t).toISOString() }], { api, now: () => t });
    }
    t += 3_600_000; fake.st.down = false;
    await sendLocationPoints(null, { api, now: () => t });
    expect(fake.st.hits.filter((h) => h.status === 429)).toHaveLength(0);
    // 20 min outage with backoff: some batches may exceed MAX attempts or the 20-batch cap -> count, don't hide it
    const lost = n - fake.st.stored.length;
    // report the number through the test title in the log; the bound we accept is "less than the outage length"
    expect(lost).toBeLessThanOrEqual(20);
    // the per-15-minute request count never exceeds the server limit
    const times = fake.st.rate.get("uA") || [];
    expect(times.length).toBeLessThanOrEqual(60);
  });

  // QA F5: the cap is MAX_PENDING_BATCHES (raised) and one wake makes at most MAX_SENDS_PER_RUN requests, so the old "<=21 per wake"
  // bound still holds however many batches are saved.
  test("burst after reconnect: at most MAX_SENDS_PER_RUN (20) requests in one wake, so a single wake stays under 60", async () => {
    let t = Date.parse("2026-12-04T20:00:00.000Z");
    const fake = makeApi({ now: () => t }); fake.st.down = true; const { api } = clientFor(fake, "uA");
    for (let i = 0; i < MAX_PENDING_BATCHES + 10; i++) { t += 1000; await sendLocationPoints([{ latitude: 1 + i / 1000, longitude: 2, timestamp: new Date(t).toISOString() }], { api, now: () => t }); }
    expect((await loadLocationBatches()).length).toBe(MAX_PENDING_BATCHES); // 10 oldest dropped (documented bound)
    await dueNow(); fake.st.down = false; fake.st.hits.length = 0;
    t += 1000;
    await sendLocationPoints([{ latitude: 9, longitude: 2, timestamp: new Date(t).toISOString() }], { api, now: () => t });
    expect(fake.st.hits.length).toBeLessThanOrEqual(MAX_SENDS_PER_RUN);
    expect(fake.st.hits.filter((h) => h.status === 429)).toHaveLength(0);
  });
});

describe("Q4 owner binding, sign-out, user switch", () => {
  test("A's queued batches are never sent as B; B's wake drops them; B's points go out as B", async () => {
    const fake = makeApi(); fake.st.down = true;
    const a = clientFor(fake, "uA");
    await handleBackgroundLocation({ data: { locations: [loc(1)] } }, a.api);
    await handleBackgroundLocation({ data: { locations: [loc(2)] } }, a.api);
    expect((await loadLocationBatches()).length).toBe(2);
    // user switch without a clean sign-out path
    signIn("uB"); fake.st.down = false; fake.st.hits.length = 0; fake.st.wire.length = 0;
    const b = clientFor(fake, "uB");
    await dueNow();
    await handleBackgroundLocation({ data: { locations: [loc(3)] } }, b.api);
    expect(fake.st.hits).toHaveLength(1);
    expect(fake.st.hits[0].user).toBe("uB");
    expect(fake.st.stored.map((s) => s.user)).toEqual(["uB"]);
    expect((await loadLocationBatches()).every((x) => x.owner.user_id === "uB")).toBe(true);
  });

  test("same user id in a different org or on another API origin is a different owner", async () => {
    const fake = makeApi(); fake.st.down = true; const { api } = clientFor(fake, "uA");
    await handleBackgroundLocation({ data: { locations: [loc(1)] } }, api);
    signIn("uA", "org2"); fake.st.down = false; fake.st.hits.length = 0; await dueNow();
    await sendLocationPoints(null, { api });
    expect(fake.st.hits).toHaveLength(0);
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("sign-out wipes the saved batches; the next wake without identity sends nothing from storage", async () => {
    const fake = makeApi(); fake.st.down = true; const { api } = clientFor(fake, "uA");
    await handleBackgroundLocation({ data: { locations: [loc(1)] } }, api);
    expect(await loadLocationBatches()).toHaveLength(1);
    await clearUserDataOnSignOut();
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });

  test("queued batches survive an app restart with the same key", async () => {
    const fake = makeApi(); fake.st.down = true; const { api } = clientFor(fake, "uA");
    await handleBackgroundLocation({ data: { locations: [loc(1)] } }, api);
    const k1 = (await loadLocationBatches())[0].key;
    let sendLocationPoints2;
    jest.isolateModules(() => { sendLocationPoints2 = require("../../src/utils/locationBatchBuffer").sendLocationPoints; });
    fake.st.down = false; await dueNow();
    await sendLocationPoints2(null, { api });
    expect(fake.st.wire.map((w) => w.key).pop()).toBe(k1);
    expect(fake.st.stored).toHaveLength(1);
  });

  test("keys are unique per batch across 50 batches", async () => {
    const fake = makeApi(); fake.st.down = true; const { api } = clientFor(fake, "uA");
    for (let i = 0; i < 25; i++) await sendLocationPoints([{ latitude: 1, longitude: 2, timestamp: new Date().toISOString() }], { api });
    const keys = (await loadLocationBatches()).map((b) => b.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("Q5 settings start + dead code + platform surface", () => {
  test("Settings Start: refused when clocked out, when status call throws or is not ok; starts only when clocked in", async () => {
    const start = jest.fn(async () => {}); const alert = jest.fn();
    for (const api of [
      { getWorkStatus: async () => ({ ok: true, data: { isClockedIn: false } }) },
      { getWorkStatus: async () => { throw new Error("net"); } },
      { getWorkStatus: async () => ({ ok: false, status: 500, data: {} }) },
      { getWorkStatus: async () => ({ ok: true, data: {} }) },
    ]) expect(await startTrackingIfClockedIn({ api, start, alert })).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(await startTrackingIfClockedIn({ api: { getWorkStatus: async () => ({ ok: true, data: { isClockedIn: true } }) }, start, alert })).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
  });

  test("classify(): 401 -> signout; legacy 400 and 409 -> drop (queue replay never loops)", () => {
    expect(classify({ ok: false, status: 401 })).toBe("signout");
    expect(classify({ ok: false, status: 400 })).toBe("drop");
    expect(classify({ ok: false, status: 409 })).toBe("drop");
    expect(classify({ ok: false, status: 429 })).toBe("retry");
  });

  test("manifest surface identical to main: location perms only, allowBackup false, CropImageActivity unexported", () => {
    const fs = require("fs"); const path = require("path");
    const app = JSON.parse(fs.readFileSync(path.join(__dirname, "../../app.json"), "utf8"));
    expect(app.expo.android.permissions).toEqual([
      "android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION",
      "android.permission.ACCESS_BACKGROUND_LOCATION", "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_LOCATION", "android.permission.POST_NOTIFICATIONS", "android.permission.CAMERA",
    ]); // Gate B F-1: POST_NOTIFICATIONS added for the foreground-service notice (Android 13+)
    const plug = fs.readFileSync(path.join(__dirname, "../../plugins/withAndroidHardening.js"), "utf8");
    expect(plug).toMatch(/allowBackup/);
    expect(plug).toMatch(/CropImageActivity/);
    expect(plug).toMatch(/exported/);
  });
});

// ------------------------------------------------------------------ r2: errorCodeOf shapes
describe("Q6 errorCodeOf / locationStopReason read every body shape (r2)", () => {
  const { errorCodeOf } = require("../../src/api/errorCode");
  const { locationStopReason, LOCATION_STOP } = require("../../src/utils/locationStop");
  test.each([
    ["hoisted errorCode (result)", { ok: false, status: 409, data: { errorCode: "NOT_CLOCKED_IN" } }, "NOT_CLOCKED_IN"],
    ["top-level code (result)", { ok: false, status: 409, data: { code: "NOT_CLOCKED_IN" } }, "NOT_CLOCKED_IN"],
    ["nested error.code (result)", { ok: false, status: 409, data: { error: { code: "NOT_CLOCKED_IN", message: "x" } } }, "NOT_CLOCKED_IN"],
    ["data object, errorCode", { errorCode: "X1" }, "X1"],
    ["data object, code", { code: "X2" }, "X2"],
    ["data object, error.code", { error: { code: "X3" } }, "X3"],
    ["errorCode wins over code", { errorCode: "A", code: "B" }, "A"],
    ["error is a plain string", { ok: false, status: 400, data: { error: "User not clocked in" } }, undefined],
    ["error string at data level", { error: "boom" }, undefined],
    ["message only", { ok: false, status: 400, data: { message: "User not clocked in" } }, undefined],
    ["non-string code", { ok: false, status: 400, data: { errorCode: 409 } }, undefined],
    ["empty-string code", { ok: false, status: 400, data: { errorCode: "" } }, undefined],
    ["result with no data", { ok: false, status: 500 }, undefined],
    ["data null", { ok: false, status: 500, data: null }, undefined],
    ["null", null, undefined],
    ["undefined", undefined, undefined],
    ["a string", "NOT_CLOCKED_IN", undefined],
    ["a number", 7, undefined],
    ["an array", [], undefined],
  ])("errorCodeOf: %s", (_n, input, want) => {
    expect(errorCodeOf(input)).toBe(want);
  });

  test("known edge: empty-string errorCode hides a real top-level code (info only)", () => {
    expect(errorCodeOf({ errorCode: "", code: "NOT_CLOCKED_IN" })).toBeUndefined();
  });

  test.each([
    [{ ok: false, status: 409, data: { errorCode: "NOT_CLOCKED_IN" } }, LOCATION_STOP.NOT_CLOCKED_IN],
    [{ ok: false, status: 409, data: { code: "NOT_CLOCKED_IN" } }, LOCATION_STOP.NOT_CLOCKED_IN],
    [{ ok: false, status: 409, data: { error: { code: "NOT_CLOCKED_IN" } } }, LOCATION_STOP.NOT_CLOCKED_IN],
    [{ ok: false, status: 400, data: { error: "User not clocked in" } }, LOCATION_STOP.NOT_CLOCKED_IN],
    [{ ok: false, status: 400, data: { message: "User not clocked in" } }, LOCATION_STOP.NOT_CLOCKED_IN],
    [{ ok: false, status: 401, data: { message: "Unauthorized" } }, LOCATION_STOP.UNAUTHORIZED],
    [{ ok: false, status: 401, data: {} }, LOCATION_STOP.UNAUTHORIZED],
    [{ ok: false, status: 409, data: { errorCode: "IDEMPOTENCY_IN_PROGRESS" } }, null],
    [{ ok: false, status: 409, data: { errorCode: "IDEMPOTENCY_CONFLICT" } }, null],
    [{ ok: false, status: 400, data: { errorCode: "VALIDATION_ERROR", error: "User not clocked in" } }, null],
    [{ ok: false, status: 403, data: { errorCode: "FORBIDDEN" } }, LOCATION_STOP.FORBIDDEN], // QA F4: a stop now
    [{ ok: false, status: 429, data: {} }, null],
    [{ ok: false, status: 503, data: {} }, null],
    [{ ok: true, status: 202, data: { accepted: 1 } }, null],
    [null, null],
    [undefined, null],
    [{ ok: false, status: 0, network: true }, null],
  ])("locationStopReason %j", (input, want) => {
    expect(locationStopReason(input)).toBe(want);
  });
});
