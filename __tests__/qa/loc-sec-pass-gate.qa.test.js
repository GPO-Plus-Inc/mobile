// QA gate for mobile PR #38 (location + security pass) @ dc48678b. Test-side only; builder tests untouched.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5 },
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: {} })),
}));

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import {
  LOCATION_BATCHES_KEY, LOCATION_OWNER_HINT_KEY, MAX_BATCH_ATTEMPTS, MAX_PENDING_BATCHES, MAX_PENDING_POINTS, MAX_SENDS_PER_RUN,
  batchBackoffMs, loadLocationBatches, sendLocationPoints,
} from "../../src/utils/locationBatchBuffer";
import { useAuthStore } from "../../src/utils/auth/store";
import { useLocationTracking } from "../../src/hooks/useLocationTracking";
import { isAbsoluteHttpUrl, assertUrlAllowedForEnvironment } from "../../src/api/environments";
import { isSafePdfUrl, openDocumentPdf } from "../../src/utils/openPdf";

const ORIGIN = "https://api.prismplus.ai";
const prevBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const A = { user_id: "uA", org_id: "org1", origin: ORIGIN };
const Z = { user_id: "uZ", org_id: "org9", origin: ORIGIN };
const T0 = Date.parse("2026-12-07T12:00:00.000Z");
const MIN = 60_000;
const pt = (n, t = T0) => ({ latitude: 30 + n / 10000, longitude: -115, timestamp: new Date(t + n * 1000).toISOString() });

let clock;
const now = () => clock;
beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = ORIGIN; });
afterAll(() => { if (prevBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = prevBase; });
beforeEach(async () => {
  clock = T0;
  jest.clearAllMocks();
  await AsyncStorage.clear();
  useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); useAuthStore.setState({ user: null, isAuthenticated: false }); });

const batch = (key, owner, points, extra = {}) => ({ key, owner, points, attempts: 0, nextAttemptAt: 0, createdAt: T0, ...extra });
const stored = async () => JSON.parse((await AsyncStorage.getItem(LOCATION_BATCHES_KEY)) || "[]");

// ---------------------------------------------------------------- F5 limits
describe("F5 limits: values and consistency", () => {
  test("policy values are the four Mobile chose; the attempt budget (~9.5 h) is far inside the 7-day age cap; the point cap is the storage bound", () => {
    expect([MAX_PENDING_BATCHES, MAX_PENDING_POINTS, MAX_BATCH_ATTEMPTS, MAX_SENDS_PER_RUN]).toEqual([120, 1500, 24, 20]);
    let total = 0;
    for (let a = 1; a < MAX_BATCH_ATTEMPTS; a++) total += batchBackoffMs(a);
    expect(total / 3600_000).toBeGreaterThan(9);
    expect(total / 3600_000).toBeLessThan(10);
    expect(total).toBeLessThan(7 * 24 * 3600_000);
  });

  test("the batch cap: 120 one-point wakes (~2 h at 1/min) are all kept; the 121st drops the oldest one, never the newest", async () => {
    const api = { postLocationBatch: jest.fn(async () => { throw new Error("net"); }) };
    for (let i = 0; i < 120; i++) { clock += MIN; await sendLocationPoints([pt(i)], { api, owner: A, now }); }
    expect((await stored()).length).toBe(120);
    clock += MIN;
    const r = await sendLocationPoints([pt(500)], { api, owner: A, now });
    const s = await stored();
    expect(s.length).toBe(120);
    expect(r.droppedOverflow).toBe(1);
    expect(s[0].points[0].latitude).toBeCloseTo(30 + 1 / 10000, 6); // point 0 gone, point 1 is now oldest
    expect(s[s.length - 1].points[0].latitude).toBeCloseTo(30 + 500 / 10000, 6);
  });

  test("the point cap binds before the batch cap for fat batches: 16 x 100-point batches (1600 points) -> the oldest batches go, 1500 points kept", async () => {
    const api = { postLocationBatch: jest.fn(async () => { throw new Error("net"); }) };
    for (let b = 0; b < 16; b++) {
      clock += MIN;
      await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify((await stored()).map((x) => ({ ...x, nextAttemptAt: clock + 1e9 }))));
      await sendLocationPoints(Array.from({ length: 100 }, (_, i) => pt(b * 100 + i)), { api, owner: A, now });
    }
    const s = await stored();
    const points = s.reduce((n, x) => n + x.points.length, 0);
    expect(points).toBeLessThanOrEqual(MAX_PENDING_POINTS);
    expect(points).toBe(1500);
    expect(s.length).toBe(15);
    expect(s[s.length - 1].points[0].latitude).toBeCloseTo(30 + 1500 / 10000, 6); // newest batch kept
  });

  test("a single batch larger than the point cap is still kept (newest is never dropped)", async () => {
    const api = { postLocationBatch: jest.fn(async () => { throw new Error("net"); }) };
    await sendLocationPoints(Array.from({ length: 100 }, (_, i) => pt(i)), { api, owner: A, now });
    expect((await stored()).length).toBe(1);
  });

  test("per-wake request cap: one wake makes at most MAX_SENDS_PER_RUN (20) requests however many batches are due; the rest wait", async () => {
    const api = { postLocationBatch: jest.fn(async () => ({ ok: true, status: 202, data: { accepted: 1 } })) };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(Array.from({ length: 120 }, (_, i) => batch(`k${i}`, A, [pt(i)]))));
    await sendLocationPoints(null, { api, owner: A, now });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(20);
    expect((await stored()).length).toBe(100);
  });

  // Re-pinned by the builder (location-rate-budget, Dec 7) to the fixed behaviour; see __tests__/location-rate-budget.test.js.
  test("[C1 fixed] draining a full 120-batch backlog at 1 wake/min stays within the rolling 15-min client budget (45), under the API's 60 per 15 min per user", async () => {
    const hits = [];
    const api = { postLocationBatch: jest.fn(async () => { hits.push(clock); return { ok: true, status: 202, data: { accepted: 1 } }; }) };
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(Array.from({ length: 120 }, (_, i) => batch(`k${i}`, A, [pt(i)]))));
    for (let w = 0; w < 8; w++) { await sendLocationPoints([pt(1000 + w)], { api, owner: A, now }); clock += MIN; }
    const inWindow = hits.filter((t) => t < T0 + 15 * MIN).length;
    expect(inWindow).toBe(45);
  });

  test("429 (rate limited) is retried with backoff and is NOT a stop; the batch survives and is not counted as a drop", async () => {
    const api = { postLocationBatch: jest.fn(async () => ({ ok: false, status: 429, data: {} })) };
    const r = await sendLocationPoints([pt(1)], { api, owner: A, now });
    expect(r.stopped).toBeUndefined();
    expect((await stored()).length).toBe(1);
    expect((await stored())[0].attempts).toBe(1);
  });

  test("24 failed attempts drop a poison batch; the 7-day age cap drops any batch regardless of attempts", async () => {
    const api = { postLocationBatch: jest.fn(async () => ({ ok: false, status: 503, data: {} })) };
    await sendLocationPoints([pt(1)], { api, owner: A, now });
    for (let i = 1; i < MAX_BATCH_ATTEMPTS + 2; i++) { clock += batchBackoffMs(i) + 1; await sendLocationPoints(null, { api, owner: A, now }); }
    expect(await stored()).toEqual([]);
    await AsyncStorage.clear();
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([batch("old", A, [pt(1)], { createdAt: T0 - 8 * 24 * 3600_000 })]));
    const ok = { postLocationBatch: jest.fn(async () => ({ ok: true, status: 202, data: {} })) };
    await sendLocationPoints([pt(2)], { api: ok, owner: A, now });
    expect((await stored()).map((b) => b.key)).not.toContain("old");
  });
});

// ---------------------------------------------------------------- F2 headless owner
describe("F2 headless owner", () => {
  const headless = () => useAuthStore.setState({ user: null, isAuthenticated: false });
  const net = () => ({ ok: false, status: 0, network: true });

  // Re-pinned by the builder (location-rate-budget, Dec 7) to the fixed behaviour; see __tests__/location-rate-budget.test.js.
  test("offline headless save at the batch cap leaves another owner's batches alone (L-1 fixed)", async () => {
    headless();
    await AsyncStorage.setItem(LOCATION_OWNER_HINT_KEY, JSON.stringify(A));
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(Array.from({ length: MAX_PENDING_BATCHES }, (_, i) => batch(`z${i}`, Z, [pt(i)]))));
    const api = { call: jest.fn(async () => net()), postLocationBatch: jest.fn(async () => net()) };
    const r = await sendLocationPoints([pt(500)], { api, now });
    const s = await stored();
    const zCount = s.filter((b) => b.owner.user_id === "uZ").length;
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(r.droppedOverflow).toBeUndefined();
    expect(zCount).toBe(MAX_PENDING_BATCHES);
  });

  // Re-pinned by the builder (location-rate-budget, Dec 7) to the fixed behaviour; see __tests__/location-rate-budget.test.js.
  test("offline headless save leaves another owner's batch that is older than 7 days alone (L-1 fixed)", async () => {
    headless();
    await AsyncStorage.setItem(LOCATION_OWNER_HINT_KEY, JSON.stringify(A));
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([batch("zold", Z, [pt(1)], { createdAt: T0 - 8 * 24 * 3600_000 })]));
    const api = { call: jest.fn(async () => net()), postLocationBatch: jest.fn(async () => net()) };
    await sendLocationPoints([pt(2)], { api, now });
    expect((await stored()).map((b) => b.key)).toContain("zold");
  });

  test("a headless wake with saved batches but no new points still asks /v1/me once (so it can drain) and sends with the verified owner", async () => {
    headless();
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify([batch("k1", A, [pt(1)])]));
    const api = {
      call: jest.fn(async () => ({ ok: true, status: 200, data: { user: { id: "uA", organization_id: "org1" } } })),
      postLocationBatch: jest.fn(async () => ({ ok: true, status: 202, data: {} })),
    };
    await sendLocationPoints(null, { api, now });
    expect(api.call).toHaveBeenCalledTimes(1);
    expect(api.call.mock.calls[0][0]).toBe("/v1/me");
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(await stored()).toEqual([]);
  });

  test("no saved batches and no new points: no /v1/me at all", async () => {
    headless();
    const api = { call: jest.fn(), postLocationBatch: jest.fn() };
    await sendLocationPoints(null, { api, now });
    expect(api.call).not.toHaveBeenCalled();
  });

  test("the hint is never written with a token or name, and is removed by clearLocationBatches()", async () => {
    const api = {
      call: jest.fn(async () => ({ ok: true, status: 200, data: { user: { id: "uA", organization_id: "org1", name: "Ann", email: "a@x" } } })),
      postLocationBatch: jest.fn(async () => ({ ok: true, status: 202, data: {} })),
    };
    headless();
    await sendLocationPoints([pt(1)], { api, now });
    const hint = await AsyncStorage.getItem(LOCATION_OWNER_HINT_KEY);
    expect(hint).toBeTruthy();
    expect(hint).not.toMatch(/Ann|a@x|token/i);
    const { clearLocationBatches } = require("../../src/utils/locationBatchBuffer");
    await clearLocationBatches();
    expect(await AsyncStorage.getItem(LOCATION_OWNER_HINT_KEY)).toBeNull();
  });
});

// ---------------------------------------------------------------- QA-B1 label
describe("QA-B1: cold start with Low Battery Mode saved also labels the point 'low'", () => {
  test("first foreground sample after a cold start is labelled batteryMode 'low'", async () => {
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: true }));
    let cb;
    Location.watchPositionAsync.mockImplementation(async (_o, c) => { cb = c; return { remove: jest.fn() }; });
    const sent = [];
    const { v1 } = require("../../src/api/v1");
    jest.spyOn(v1, "postLocationBatch").mockImplementation(async (points) => { sent.push(points); return { ok: true, status: 202, data: {} }; });
    let tree;
    function H() { useLocationTracking("job-1", true); return null; }
    await act(async () => { tree = renderer.create(<H />); });
    await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });
    expect(cb).toBeDefined();
    await act(async () => { await cb({ coords: { latitude: 36.2, longitude: -115.2, accuracy: 4 }, timestamp: Date.now() }); });
    await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[sent.length - 1][0].batteryMode).toBe("low");
    act(() => tree.unmount());
  });
});

// ---------------------------------------------------------------- Security L1 / L2
describe("Security L1: stage guard treats every scheme/slash shape as absolute", () => {
  const shapes = ["https:/api.prismplus.ai/v1", "https:api.prismplus.ai/v1", "https:///api.prismplus.ai/v1", "https:\\\\api.prismplus.ai/v1", "HTTPS:/API.prismplus.ai/", "http:/api.prismplus.ai/", "https:////api.prismplus.ai/", "///api.prismplus.ai/", "https:/api.prismplus.ai./", "https:/%61pi.prismplus.ai/"];
  test.each(shapes)("stage refuses %j", (u) => {
    expect(isAbsoluteHttpUrl(u)).toBe(true);
    expect(() => assertUrlAllowedForEnvironment(u, "stage")).toThrow();
  });
  test.each(["/v1/jobs", "v1/jobs", "https:/stage-api.prismplus.ai/v1", "https:/evil.example/", "https://api.prismplus.ai.evil.com/"])("stage allows %j (relative or not production)", (u) => {
    expect(() => assertUrlAllowedForEnvironment(u, "stage")).not.toThrow();
  });
});

describe("Security L2/Info: pdf_url pinned to our API host; no pre-open request", () => {
  const B = "https://stage-api.prismplus.ai";
  const tok = "eyJhIjoxfQ.abcDEF-_123";
  test.each([
    [`${B}/v1/documents/pdf/${tok}`, true], [`${B}/v1/documents/pdf/${tok}?x=1`, true],
    [`${B}/v1/documents/pdf/${tok}#f`, false], [`${B}/v1/documents/pdf/`, false],
    [`http://stage-api.prismplus.ai/v1/documents/pdf/${tok}`, false], [`https://api.prismplus.ai/v1/documents/pdf/${tok}`, false],
    [`${B}:443/v1/documents/pdf/${tok}`, false], [`https://stage-api.prismplus.ai./v1/documents/pdf/${tok}`, false],
    [`https://u@stage-api.prismplus.ai/v1/documents/pdf/${tok}`, false], [`${B}/v1/documents/pdf/../x`, false],
    [`${B}/v1/documents/pdf/%2e%2e`, false], [`${B}/v1/documents/pdf/a/b`, false], [`${B}/v1/documents/pdf/a%2fb`, false],
    [`${B}/v1/uploads/local/${tok}`, false], [`${B}/v1/documents/pdf/..`, false], [`${B}/v1/documents/pdf/%00`, false],
  ])("%s -> %s", (u, ok) => { expect(isSafePdfUrl(u, B)).toBe(ok); });

  test("openDocumentPdf reads the list once, opens once, and makes no fetch of its own", async () => {
    const list = jest.fn(async () => ({ ok: true, data: { reports: [{ id: "r1", pdf_url: `${ORIGIN}/v1/documents/pdf/${tok}` }] } }));
    const open = jest.fn(async () => {});
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("no fetch expected"); });
    const r = await openDocumentPdf({ kind: "service-report", id: "r1", list, open });
    expect(r).toEqual({ ok: true });
    expect(list).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  test("no source file uses headProbe", () => {
    const SRC = path.join(__dirname, "..", "..", "src");
    const files = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|jsx|ts|tsx)$/.test(e.name)) files.push(p); } })(SRC);
    expect(files.filter((f) => /headProbe/.test(fs.readFileSync(f, "utf8")))).toEqual([]);
  });
});
