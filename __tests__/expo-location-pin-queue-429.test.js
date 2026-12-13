// C-1 (Security #57 condition): exact expo-location pin + patch-package --error-on-fail; #57 N-2 fallback warning;
// Security #132 N-2: a 429 stops the offline-queue flush and holds every later op until Retry-After.
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import fs from "fs";
import path from "path";
import { createV1Api } from "../src/api/v1";
import { createOperation, processQueue, backoffMs } from "../__fixtures__/ownedQueue";

const ROOT = path.join(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
const cryptoDesc = Object.getOwnPropertyDescriptor(globalThis, "crypto");

describe("C-1: expo-location is pinned to the version the native patch was written for", () => {
  test("package.json pins 19.0.6 exactly (no ^ or ~) and the patch file names the same version", () => {
    expect(pkg.dependencies["expo-location"]).toBe("19.0.6");
    expect(fs.existsSync(path.join(ROOT, "patches/expo-location+19.0.6.patch"))).toBe(true);
  });
  test("the lock agrees: root dependency 19.0.6 and the resolved package is 19.0.6", () => {
    expect(lock.packages[""].dependencies["expo-location"]).toBe("19.0.6");
    expect(lock.packages["node_modules/expo-location"].version).toBe("19.0.6");
    expect(lock.packages["node_modules/expo-location"].resolved).toMatch(/expo-location-19\.0\.6\.tgz$/);
  });
  test("postinstall fails the install when a patch does not apply", () => {
    expect(pkg.scripts.postinstall).toBe("patch-package --error-on-fail");
    expect(pkg.devDependencies["patch-package"] || pkg.dependencies["patch-package"]).toBeTruthy();
  });
});

describe("#57 N-2: one fixed warning when request keys fall back to time+counter", () => {
  afterEach(() => {
    if (cryptoDesc) Object.defineProperty(globalThis, "crypto", cryptoDesc);
    jest.dontMock("expo-crypto");
    jest.resetModules();
    jest.restoreAllMocks();
  });
  test("no secure source: warns exactly once per process with the fixed text, never the key", () => {
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
    jest.resetModules();
    jest.doMock("expo-crypto", () => ({}));
    let mod;
    jest.isolateModules(() => { mod = require("../src/api/client"); });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const keys = [mod.newIdempotencyKey(), mod.newIdempotencyKey(), mod.newIdempotencyKey()];
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(mod.KEY_FALLBACK_WARNING);
    expect(mod.KEY_FALLBACK_WARNING).toBe("[api] No secure random source: request keys use the time+counter fallback (unique on this device, not random).");
    for (const k of keys) expect(String(warn.mock.calls[0][0])).not.toContain(k.split("-").pop());
  });
  test("secure source present: no warning", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    let mod;
    jest.isolateModules(() => { mod = require("../src/api/client"); });
    mod.newIdempotencyKey();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("Security #132 N-2: offline queue and 429", () => {
  let clock;
  const deps = { now: () => clock, readBlob: async () => ({ size: 2048 }), put: async () => ({ ok: true, status: 200 }) };
  beforeEach(() => { clock = 1_000_000; });
  const op = (jobId, n) => createOperation({ type: "activity_log", data: { jobId, activityType: "note", description: "d" + n } }, clock);
  function server(responder) {
    const calls = [];
    const api = createV1Api(async (p, init = {}) => {
      calls.push({ p, key: init.headers?.["Idempotency-Key"] });
      const { status = 200, headers = {} } = responder(calls.length) || {};
      return { ok: status < 300, status, headers: { get: (h) => headers[h] ?? null }, text: async () => (status < 300 ? "{}" : JSON.stringify({ error: { code: "RATE_LIMITED", message: "x" } })) };
    });
    return { api, calls };
  }

  test("429 with Retry-After seconds: the flush stops, nothing later is sent, all ops kept in order with their keys", async () => {
    const ops = [op("j1", 1), op("j2", 2), op(null, 3), op("j3", 4)];
    const { api, calls } = server((n) => (n === 2 ? { status: 429, headers: { "Retry-After": "90" } } : {}));
    const r = await processQueue({ ops, api, deps });
    expect(calls).toHaveLength(2); // j1 ok, j2 429, then stop
    expect(r.done.map((d) => d.op.idempotencyKey)).toEqual([ops[0].idempotencyKey]);
    expect(r.dropped).toEqual([]);
    expect(r.remaining.map((o) => o.idempotencyKey)).toEqual([ops[1], ops[2], ops[3]].map((o) => o.idempotencyKey));
    for (const o of r.remaining) expect(o.nextAttemptAt).toBe(clock + 90_000);
    expect(r.remaining[0].retryCount).toBe(1); // only the 429'd op counts an attempt
    expect(r.remaining[1].retryCount || 0).toBe(0);
    expect(r.remaining[2].retryCount || 0).toBe(0);
  });

  test("nothing is sent again before Retry-After; after it, the same op and key go first", async () => {
    const ops = [op("j1", 1), op("j2", 2)];
    let rateLimited = true;
    const { api, calls } = server(() => (rateLimited ? { status: 429, headers: { "Retry-After": "30" } } : {}));
    const first = await processQueue({ ops, api, deps });
    expect(calls).toHaveLength(1);
    clock += 29_000;
    const early = await processQueue({ ops: first.remaining, api, deps });
    expect(calls).toHaveLength(1);
    expect(early.remaining).toHaveLength(2);
    clock += 1_000;
    rateLimited = false;
    const later = await processQueue({ ops: early.remaining, api, deps });
    expect(calls.slice(1).map((c) => c.key)).toEqual([ops[0].idempotencyKey, ops[1].idempotencyKey]);
    expect(later.remaining).toEqual([]);
  });

  test("Retry-After as an HTTP-date is honoured", async () => {
    const at = new Date(Date.now() + 120_000).toUTCString();
    const { api } = server(() => ({ status: 429, headers: { "Retry-After": at } }));
    const r = await processQueue({ ops: [op("j1", 1), op("j2", 2)], api, deps });
    const wait = r.remaining[0].nextAttemptAt - clock;
    expect(wait).toBeGreaterThanOrEqual(110_000);
    expect(r.remaining[1].nextAttemptAt).toBe(r.remaining[0].nextAttemptAt);
  });

  test("no Retry-After header: falls back to the backoff for every held op", async () => {
    const { api, calls } = server(() => ({ status: 429 }));
    const r = await processQueue({ ops: [op("j1", 1), op("j2", 2), op("j3", 3)], api, deps });
    expect(calls).toHaveLength(1);
    for (const o of r.remaining) expect(o.nextAttemptAt).toBe(clock + backoffMs(1));
  });

  test("a later op already scheduled after the 429 window keeps its own later time", async () => {
    const late = { ...op("j2", 2), nextAttemptAt: clock + 500_000 };
    const { api } = server(() => ({ status: 429, headers: { "Retry-After": "10" } }));
    const r = await processQueue({ ops: [op("j1", 1), late], api, deps });
    expect(r.remaining[1].nextAttemptAt).toBe(clock + 500_000);
  });

  test("a 5xx still only holds that job (unchanged): other jobs keep flushing", async () => {
    const { api, calls } = server((n) => (n === 1 ? { status: 503 } : {}));
    const r = await processQueue({ ops: [op("j1", 1), op("j2", 2)], api, deps });
    expect(calls).toHaveLength(2);
    expect(r.remaining).toHaveLength(1);
  });
});
