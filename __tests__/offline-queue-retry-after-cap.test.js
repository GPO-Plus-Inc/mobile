// Security #58 L-1: the Retry-After hold is capped (MAX_RETRY_AFTER_MS = 15 min) and always finite, at least the backoff.
// Security #58 N-1: --error-on-fail is checked by behaviour, not only by the script string.
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { createV1Api } from "../src/api/v1";
import {
  createOperation, processQueue, backoffMs, retryAfterMs, retryHoldMs, MAX_RETRY_AFTER_MS,
} from "../__fixtures__/ownedQueue";

const CAP = 15 * 60 * 1000;
const NOW = 1_700_000_000_000; // whole second, so HTTP-dates are exact
const date = (ms) => new Date(ms).toUTCString();

describe("L-1: retryAfterMs clamps every Retry-After shape", () => {
  test("the cap is a named 15-minute constant", () => {
    expect(MAX_RETRY_AFTER_MS).toBe(CAP);
  });
  test.each([
    ["seconds string", "90", 90_000],
    ["seconds number", 90, 90_000],
    ["HTTP-date 2 min ahead", date(NOW + 120_000), 120_000],
    ["exactly the cap", String(CAP / 1000), CAP],
    ["one day in seconds", "86400", CAP],
    ["86400000 seconds", "86400000", CAP],
    ["Infinity number", Infinity, CAP],
    ["Infinity string", "Infinity", CAP],
    ["1e308 number", 1e308, CAP],
    ["1e308 string", "1e308", CAP],
    ["far-future HTTP-date", "Fri, 31 Dec 9999 23:59:59 GMT", CAP],
    ["negative number", -5, 0],
    ["negative string", "-5", 0],
    ["-Infinity", -Infinity, 0],
    ["NaN number", NaN, 0],
    ["NaN string", "NaN", 0],
    ["garbage", "soon-ish", 0],
    ["past HTTP-date", date(NOW - 60_000), 0],
    ["empty", "", 0],
    ["null", null, 0],
    ["undefined", undefined, 0],
    ["object", { a: 1 }, 0],
  ])("%s", (_name, value, expected) => {
    const ms = retryAfterMs(value, NOW);
    expect(Number.isFinite(ms)).toBe(true);
    expect(ms).toBe(expected);
  });
  test("retryHoldMs is always finite, at least the backoff and at most the cap", () => {
    const values = ["90", Infinity, "Infinity", 1e308, "1e308", -5, NaN, "garbage", date(NOW - 1000),
      "Fri, 31 Dec 9999 23:59:59 GMT", null, undefined, "86400000"];
    for (let n = 1; n < 12; n++) {
      for (const v of values) {
        const h = retryHoldMs(n, 429, v, NOW);
        expect(Number.isFinite(h)).toBe(true);
        expect(h).toBeGreaterThanOrEqual(backoffMs(n));
        expect(h).toBeLessThanOrEqual(CAP);
      }
      expect(retryHoldMs(n, 503, "600", NOW)).toBe(backoffMs(n)); // Retry-After only counts on 429 (unchanged)
    }
  });
});

describe("L-1: the queue hold survives bad Retry-After values end to end", () => {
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

  test.each([
    ["1e308", CAP], ["86400000", CAP], ["Fri, 31 Dec 9999 23:59:59 GMT", CAP],
    ["Infinity", null], ["-5", null], ["NaN", null], ["garbage", null], ["Thu, 01 Jan 1970 00:00:10 GMT", null],
  ])("Retry-After %s: every op held, finite, survives JSON, within [backoff, cap]", async (header, exact) => {
    const ops = [op("j1", 1), op("j2", 2), op(null, 3)];
    const { api, calls } = server(() => ({ status: 429, headers: { "Retry-After": header } }));
    const r = await processQueue({ ops, api, deps });
    expect(calls).toHaveLength(1);
    expect(r.dropped).toEqual([]);
    expect(r.remaining.map((o) => o.idempotencyKey)).toEqual(ops.map((o) => o.idempotencyKey));
    const stored = JSON.parse(JSON.stringify(r.remaining));
    for (const o of stored) {
      expect(Number.isFinite(o.nextAttemptAt)).toBe(true);
      const wait = o.nextAttemptAt - clock;
      expect(wait).toBeGreaterThanOrEqual(backoffMs(1));
      expect(wait).toBeLessThanOrEqual(CAP);
      if (exact != null) expect(wait).toBe(exact);
    }
    // Nothing goes out while held; everything is due once the hold ends.
    const again = await processQueue({ ops: stored, api, deps });
    expect(calls).toHaveLength(1);
    expect(again.remaining).toHaveLength(3);
  });

  test("a huge Retry-After holds for exactly the cap, then the same key goes first", async () => {
    let limited = true;
    const ops = [op("j1", 1), op("j2", 2)];
    const { api, calls } = server(() => (limited ? { status: 429, headers: { "Retry-After": "1e308" } } : {}));
    const first = await processQueue({ ops, api, deps });
    clock += CAP - 1;
    await processQueue({ ops: first.remaining, api, deps });
    expect(calls).toHaveLength(1);
    clock += 1;
    limited = false;
    const done = await processQueue({ ops: first.remaining, api, deps });
    expect(calls.slice(1).map((c) => c.key)).toEqual(ops.map((o) => o.idempotencyKey));
    expect(done.remaining).toEqual([]);
  });

  test("a later op's own far-future time (e.g. stored by an older uncapped build) is clamped to the cap when held", async () => {
    const stale = { ...op("j2", 2), nextAttemptAt: clock + 365 * 24 * 3600 * 1000 };
    const bad = { ...op("j3", 3), nextAttemptAt: Infinity };
    const { api } = server(() => ({ status: 429, headers: { "Retry-After": "10" } }));
    const r = await processQueue({ ops: [op("j1", 1), stale, bad], api, deps });
    expect(r.remaining[1].nextAttemptAt).toBe(clock + CAP);
    expect(r.remaining[2].nextAttemptAt).toBe(clock + 10_000);
  });

  test("a stored hold beyond the cap is treated as stale and sent; a hold within the cap still waits", async () => {
    const stale = { ...op("j1", 1), nextAttemptAt: clock + CAP + 1 };
    const held = { ...op("j2", 2), nextAttemptAt: clock + CAP };
    const { api, calls } = server(() => ({}));
    const r = await processQueue({ ops: [stale, held], api, deps });
    expect(calls.map((c) => c.key)).toEqual([stale.idempotencyKey]);
    expect(r.remaining.map((o) => o.idempotencyKey)).toEqual([held.idempotencyKey]);
  });
});

describe("N-1: patch-package --error-on-fail fails on a patch that does not apply", () => {
  const ROOT = path.join(__dirname, "..");
  const BIN = path.join(ROOT, "node_modules/patch-package/index.js");
  let dir;
  function fixture(patchFrom) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pp-c1-"));
    fs.mkdirSync(path.join(dir, "node_modules/fakepkg"), { recursive: true });
    fs.mkdirSync(path.join(dir, "patches"));
    fs.writeFileSync(path.join(dir, "package.json"), '{"name":"t","version":"1.0.0"}');
    fs.writeFileSync(path.join(dir, "node_modules/fakepkg/package.json"), '{"name":"fakepkg","version":"1.0.0"}');
    fs.writeFileSync(path.join(dir, "node_modules/fakepkg/index.js"), "hello\n");
    fs.writeFileSync(path.join(dir, "patches/fakepkg+1.0.0.patch"), [
      "diff --git a/node_modules/fakepkg/index.js b/node_modules/fakepkg/index.js",
      "--- a/node_modules/fakepkg/index.js",
      "+++ b/node_modules/fakepkg/index.js",
      "@@ -1 +1 @@",
      "-" + patchFrom,
      "+patched",
      "",
    ].join("\n"));
  }
  // Like a local install: patch-package already exits 1 by default when NODE_ENV=test (jest) or on CI, so neutralise both.
  const env = { ...process.env, NODE_ENV: "development", PATCH_PACKAGE_INTEGRATION_TEST: "1" };
  const run = (args) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, env, encoding: "utf8", timeout: 20_000 });
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = null; });

  test("the postinstall flags fail on a non-applying patch (plain patch-package would not)", () => {
    const args = require(path.join(ROOT, "package.json")).scripts.postinstall.split(" ").slice(1);
    expect(args).toEqual(["--error-on-fail"]);
    fixture("does not match");
    expect(run(args).status).not.toBe(0);
    expect(run([]).status).toBe(0);
  }, 60_000); // spawns node twice; slow when the box is busy
  test("the same flags succeed and patch the file when the patch applies", () => {
    fixture("hello");
    expect(run(["--error-on-fail"]).status).toBe(0);
    expect(fs.readFileSync(path.join(dir, "node_modules/fakepkg/index.js"), "utf8")).toBe("patched\n");
  }, 60_000);
});
