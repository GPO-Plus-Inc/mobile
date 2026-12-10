// Contract #44 v3 (API 49bb3290): location is only accepted while clocked in.
//  - POST /v1/location-batches: 409 { success:false, error:{ code:"NOT_CLOCKED_IN" } } (non-retryable)
//  - legacy POST /v1/location: 400 { success:false, message:"User not clocked in" } (no code)
// The app sends location only while clocked in (gpsTracking + clock-in), treats either refusal as
// stop-tracking (never retried), and uses location-batches instead of the legacy route.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));

import fs from "fs";
import path from "path";
import * as Location from "expo-location";
import { createV1Api } from "../src/api/v1";
import { createOperation, processQueue } from "../src/api/offlineQueue";
import { handleBackgroundLocation } from "../src/tasks/backgroundLocationTask";
import { LOCATION_STOP, locationStopReason, subscribeLocationStop } from "../src/utils/locationStop";
import { startTrackingIfClockedIn } from "../src/utils/locationClockGate";
import { queryClient } from "../src/utils/queryClient";

const OWNER = { user_id: "uA", org_id: "org1" };
const NOT_CLOCKED_IN = { success: false, error: { code: "NOT_CLOCKED_IN", message: "Clock in before sending location." } };
const LEGACY_REFUSAL = { success: false, message: "User not clocked in" };

function fakeRequest(responder) {
  const calls = [];
  const request = async (p, init = {}) => {
    calls.push({ path: p, method: init.method, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined });
    const { status, json } = responder(p);
    return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  return { request, calls };
}
const loc = () => ({ coords: { latitude: 1, longitude: 2, accuracy: 3 }, timestamp: Date.now() });

let warn;
beforeEach(() => { jest.clearAllMocks(); warn = jest.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => warn.mockRestore());

describe("refusals read from error.code (normalized to errorCode) and the legacy message", () => {
  test("409 NOT_CLOCKED_IN through the real v1 normalizer", async () => {
    const { request } = fakeRequest(() => ({ status: 409, json: NOT_CLOCKED_IN }));
    const r = await createV1Api(request).postLocationBatch([{ latitude: 1, longitude: 2, timestamp: new Date().toISOString() }], { idempotencyKey: "prism-k-000001" });
    expect(r.data.errorCode).toBe("NOT_CLOCKED_IN");
    expect(locationStopReason(r)).toBe(LOCATION_STOP.NOT_CLOCKED_IN);
  });
  test("legacy 400 'User not clocked in' (no code)", async () => {
    const { request } = fakeRequest(() => ({ status: 400, json: LEGACY_REFUSAL }));
    const r = await createV1Api(request).postLocation({ latitude: 1, longitude: 2 });
    expect(locationStopReason(r)).toBe(LOCATION_STOP.NOT_CLOCKED_IN);
  });
  test("read with errorCodeOf: errorCode, top-level code, or an unhoisted error.code", () => {
    expect(locationStopReason({ ok: false, status: 409, data: { code: "NOT_CLOCKED_IN" } })).toBe(LOCATION_STOP.NOT_CLOCKED_IN);
    expect(locationStopReason({ ok: false, status: 409, data: { error: { code: "NOT_CLOCKED_IN" } } })).toBe(LOCATION_STOP.NOT_CLOCKED_IN);
  });
  test("other answers are not a clock-in stop", () => {
    expect(locationStopReason({ ok: false, status: 400, data: { error: "Invalid request", errorCode: "VALIDATION_ERROR" } })).toBeNull();
    expect(locationStopReason({ ok: false, status: 409, data: { errorCode: "IDEMPOTENCY_CONFLICT" } })).toBeNull();
    // QA F4: 403 is its own stop (role may not send location); see location-forbidden-stop.test.js
    expect(locationStopReason({ ok: false, status: 403, data: { errorCode: "FORBIDDEN" } })).toBe(LOCATION_STOP.FORBIDDEN);
  });
});

describe("background task on NOT_CLOCKED_IN", () => {
  test("stops the task once, refreshes work status, tells listeners, no retry", async () => {
    const inval = jest.spyOn(queryClient, "invalidateQueries").mockImplementation(async () => {});
    const heard = [];
    const unsub = subscribeLocationStop((r) => heard.push(r));
    const { request, calls } = fakeRequest(() => ({ status: 409, json: NOT_CLOCKED_IN }));
    const r = await handleBackgroundLocation({ data: { locations: [loc()] } }, createV1Api(request));
    unsub();
    expect(r).toMatchObject({ sent: 0, status: 409, stopped: "not_clocked_in" });
    // QA F2: with no hydrated profile (headless) the run first asks GET /v1/me for the owner; the location
    // route itself is still called exactly once.
    const location = calls.filter((c) => c.path === "/v1/location-batches");
    expect(location).toHaveLength(1);
    expect(calls.filter((c) => c.path !== "/v1/location-batches").map((c) => c.path)).toEqual(["/v1/me"]);
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    expect(inval).toHaveBeenCalledWith({ queryKey: ["work-status"] });
    expect(heard).toEqual(["not_clocked_in"]);
    inval.mockRestore();
  });
});

describe("queued location ops replay on location-batches", () => {
  const deps = { now: () => Date.now() };
  test("a queued point replays as a one-point batch with the op's key and its queued time", async () => {
    const op = createOperation({ type: "location_update", data: { latitude: 1, longitude: 2, jobId: "507f1f77bcf86cd799439011", batteryMode: false } }, 1_764_000_000_000, OWNER);
    const { request, calls } = fakeRequest(() => ({ status: 202, json: { accepted: 1 } }));
    const r = await processQueue({ ops: [op], api: createV1Api(request), deps, session: OWNER });
    expect(r.done).toHaveLength(1);
    expect(calls[0].path).toBe("/v1/location-batches");
    expect(calls[0].headers["Idempotency-Key"]).toBe(op.idempotencyKey);
    expect(calls[0].body).toEqual({ points: [{ latitude: 1, longitude: 2, jobId: "507f1f77bcf86cd799439011", batteryMode: "high", timestamp: op.timestamp }] });
  });
  test("NOT_CLOCKED_IN and the legacy refusal drop the op (never retried)", async () => {
    for (const [status, json] of [[409, NOT_CLOCKED_IN], [400, LEGACY_REFUSAL]]) {
      const op = createOperation({ type: "location_update", data: { latitude: 1, longitude: 2 } }, Date.now(), OWNER);
      const { request } = fakeRequest(() => ({ status, json }));
      const r = await processQueue({ ops: [op], api: createV1Api(request), deps, session: OWNER });
      expect(r.remaining).toHaveLength(0);
      expect(r.dropped).toHaveLength(1);
    }
  });
});

describe("only while clocked in", () => {
  test("Settings manual start is refused while clocked out", async () => {
    const start = jest.fn(async () => {});
    const alert = jest.fn();
    expect(await startTrackingIfClockedIn({ api: { getWorkStatus: async () => ({ ok: true, data: { isClockedIn: false } }) }, start, alert })).toBe(false);
    expect(await startTrackingIfClockedIn({ api: { getWorkStatus: async () => ({ ok: false, status: 503, data: {} }) }, start, alert })).toBe(false);
    expect(await startTrackingIfClockedIn({ api: { getWorkStatus: async () => { throw new Error("net"); } }, start, alert })).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(3);
    expect(await startTrackingIfClockedIn({ api: { getWorkStatus: async () => ({ ok: true, data: { isClockedIn: true } }) }, start, alert })).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
  });
  const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  test("automatic tracking is gated on clock-in and the gpsTracking capability", () => {
    expect(read("src/app/(tabs)/_layout.jsx")).toMatch(/useLocationTracking\(null, isClockedIn && caps\.gpsTracking\)/);
    expect(read("src/app/(tabs)/settings.jsx")).toMatch(/startTrackingIfClockedIn\(/);
  });
  test("nothing in the app posts to the legacy /v1/location any more", () => {
    const root = path.join(__dirname, "..", "src");
    const hits = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(jsx?|tsx?)$/.test(e.name) && /\.postLocation\(/.test(fs.readFileSync(p, "utf8"))) hits.push(path.relative(root, p)); } };
    walk(root);
    expect(hits).toEqual([]);
  });
});
