jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("@/utils/queryClient", () => ({ queryClient: { clear: jest.fn() } }));
jest.mock("@/api/offlineStorage", () => ({ clearOfflineStorage: jest.fn(async () => {}), clearJobCaches: jest.fn(async () => {}) }));
jest.mock("@/utils/pendingDeletion", () => ({ isDeletionAttemptInFlight: jest.fn(() => false), readDeletionMarker: jest.fn(async () => null) }));
jest.mock("@/utils/wipeLocalData", () => ({ deleteQueuedFiles: jest.fn(async () => {}) }));
jest.mock("@/utils/locationBatchBuffer", () => ({ clearLocationBatches: jest.fn(async () => {}) }));
jest.mock("@/utils/locationDisclosureAck", () => ({ clearLocationDisclosureAck: jest.fn(async () => {}) }));
// Security review of mobile #54 (r2): L-1 CSPRNG source (global crypto, then expo-crypto, never Math.random),
// I-2 held clock attempt cleared on sign-out, I-3 one server-time retry on 422 DEVICE_TIME_OUT_OF_WINDOW.
import fs from "fs";
import path from "path";
import { createV1Api, CSPRNG_UNAVAILABLE } from "../src/api/v1";
import { createClockAttempts, runClockAction, clockAttempts, CLOCK_ERROR_MESSAGES } from "../src/utils/clockAttempt";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function fakeServer(responder = () => ({})) {
  const calls = [];
  const request = async (p, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const call = { path: p, headers: init.headers || {}, body };
    calls.push(call);
    const r = responder(call, calls.length) || {};
    if (r.throw) throw r.throw;
    const { status = 200, json = { success: true, attendance: { status: "clocked_in" } } } = r;
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}
const fail = (status, code) => ({ status, json: { success: false, code, message: "RAW SERVER TEXT", error: { code, message: "RAW SERVER TEXT" } } });

const cryptoDesc = Object.getOwnPropertyDescriptor(globalThis, "crypto");
function withoutGlobalCrypto() {
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
}
// Each test loads v1 / clockAttempt fresh so its own expo-crypto mock is the one required.
function fresh(expoFactory) {
  let mods;
  jest.isolateModules(() => {
    jest.doMock("expo-crypto", expoFactory);
    mods = { v1: require("../src/api/v1"), clock: require("../src/utils/clockAttempt") };
  });
  return mods;
}
afterEach(() => {
  if (cryptoDesc) Object.defineProperty(globalThis, "crypto", cryptoDesc);
  jest.dontMock("expo-crypto");
  jest.resetModules(); // the lazy require("expo-crypto") is cached per registry: each test gets its own mock
  jest.restoreAllMocks();
});

describe("#54 L-1: CSPRNG source", () => {
  it("uses globalThis.crypto first when it exists (expo-crypto is not touched)", () => {
    const expo = { randomUUID: jest.fn(() => "11111111-1111-4111-8111-111111111111"), getRandomValues: jest.fn() };
    const { v1 } = fresh(() => expo);
    expect(v1.newDeletionIdempotencyKey()).toMatch(UUID);
    expect(expo.randomUUID).not.toHaveBeenCalled();
  });

  it("falls back to expo-crypto randomUUID when the global crypto is missing (Hermes)", () => {
    withoutGlobalCrypto();
    const { v1 } = fresh(() => ({ randomUUID: () => "22222222-2222-4222-8222-222222222222", getRandomValues: jest.fn() }));
    expect(v1.newDeletionIdempotencyKey()).toBe("22222222-2222-4222-8222-222222222222");
  });

  it("falls back to expo-crypto getRandomValues (v4 UUID) and never calls Math.random", () => {
    withoutGlobalCrypto();
    const rnd = jest.spyOn(Math, "random");
    const nodeCrypto = require("crypto");
    const { v1 } = fresh(() => ({ getRandomValues: (a) => nodeCrypto.randomFillSync(a) }));
    const a = v1.newDeletionIdempotencyKey();
    const b = v1.newDeletionIdempotencyKey();
    expect(a).toMatch(UUID);
    expect(b).not.toBe(a);
    expect(rnd).not.toHaveBeenCalled();
  });

  it("no secure source: throws CSPRNG_UNAVAILABLE (no Math.random)", () => {
    withoutGlobalCrypto();
    const rnd = jest.spyOn(Math, "random");
    const { v1 } = fresh(() => { throw new Error("Cannot find native module 'ExpoCrypto'"); });
    let err;
    try { v1.newDeletionIdempotencyKey(); } catch (e) { err = e; }
    expect(err && err.code).toBe(CSPRNG_UNAVAILABLE);
    expect(rnd).not.toHaveBeenCalled();
  });

  it("no secure source: the clock tap fails with a fixed message and nothing is sent", async () => {
    withoutGlobalCrypto();
    const { clock } = fresh(() => ({}));
    const { api, calls } = fakeServer();
    const err = await clock.runClockAction(api, "clock_in", clock.createClockAttempts()).catch((e) => e);
    expect(err).toMatchObject({ code: "CSPRNG_UNAVAILABLE", retryable: false, message: CLOCK_ERROR_MESSAGES.CSPRNG_UNAVAILABLE });
    expect(err.message).not.toMatch(/CSPRNG|crypto/i);
    expect(calls).toHaveLength(0);
  });

  it("account deletion catches the throw and shows a fixed message", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/app/account/delete.jsx"), "utf8");
    expect(src).toMatch(/keyRef\.current = newDeletionIdempotencyKey\(\);\s*\} catch \{[\s\S]{0,200}ACCOUNT_DELETION_MESSAGES\.generic/);
  });

  it("expo-crypto is a dependency at the SDK 54 version and needs no app.json plugin", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));
    const bundled = JSON.parse(fs.readFileSync(require.resolve("expo/bundledNativeModules.json"), "utf8"));
    expect(pkg.dependencies["expo-crypto"]).toBe(bundled["expo-crypto"]);
    const app = fs.readFileSync(path.join(__dirname, "../app.json"), "utf8");
    expect(app).not.toMatch(/expo-crypto/);
  });
});

describe("#54 I-2: held clock attempt cleared on sign-out", () => {
  it("clearUserDataOnSignOut forgets the key and tap time", async () => {
    const { api } = fakeServer(() => ({ throw: new Error("offline") }));
    await runClockAction(api, "clock_in").catch(() => {});
    expect(clockAttempts.peek()).toMatchObject({ action: "clock_in", deviceTime: expect.any(String) });
    await clearUserDataOnSignOut();
    expect(clockAttempts.peek()).toBeNull();
  });
});

describe("#54 I-3: one server-time retry on DEVICE_TIME_OUT_OF_WINDOW", () => {
  it("retries once with a NEW key and no deviceTime, and succeeds without a clock message", async () => {
    const { api, calls } = fakeServer((c, n) => (n === 1 ? fail(422, "DEVICE_TIME_OUT_OF_WINDOW") : {}));
    const attempts = createClockAttempts();
    const data = await runClockAction(api, "clock_in", attempts);
    expect(data.success).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].body.deviceTime).toEqual(expect.any(String));
    expect(calls[1].headers["Idempotency-Key"]).toMatch(UUID);
    expect(calls[1].headers["Idempotency-Key"]).not.toBe(calls[0].headers["Idempotency-Key"]);
    expect(calls[1].body).toBeUndefined();
    expect(attempts.peek()).toBeNull();
  });

  it("a second failure is not retried again and uses the normal fixed strings", async () => {
    const { api, calls } = fakeServer((c, n) => (n === 1 ? fail(422, "DEVICE_TIME_OUT_OF_WINDOW") : fail(409, "ALREADY_CLOCKED_IN")));
    const err = await runClockAction(api, "clock_in", createClockAttempts()).catch((e) => e);
    expect(calls).toHaveLength(2);
    expect(err).toMatchObject({ message: CLOCK_ERROR_MESSAGES.ALREADY_CLOCKED_IN, retryable: false });
  });

  it("never loops: OUT_OF_WINDOW twice = exactly 2 sends, no fix-your-clock wording", async () => {
    const { api, calls } = fakeServer(() => fail(422, "DEVICE_TIME_OUT_OF_WINDOW"));
    const attempts = createClockAttempts();
    const err = await runClockAction(api, "clock_out", attempts).catch((e) => e);
    expect(calls).toHaveLength(2);
    expect(err.message).toBe(CLOCK_ERROR_MESSAGES.DEVICE_TIME_OUT_OF_WINDOW);
    expect(err.message).not.toMatch(/clock|date and time/i);
    expect(attempts.peek()).toBeNull();
  });

  it("a network failure on the server-time retry keeps that key (no deviceTime) for the next retry", async () => {
    const { api, calls } = fakeServer((c, n) => (n === 1 ? fail(422, "DEVICE_TIME_OUT_OF_WINDOW") : n === 2 ? { throw: new Error("offline") } : {}));
    const attempts = createClockAttempts();
    await expect(runClockAction(api, "clock_in", attempts)).rejects.toMatchObject({ retryable: true });
    await runClockAction(api, "clock_in", attempts);
    expect(calls).toHaveLength(3);
    expect(calls[2].headers["Idempotency-Key"]).toBe(calls[1].headers["Idempotency-Key"]);
    expect(calls[2].body).toBeUndefined();
  });

  it("other 422 codes are not retried", async () => {
    const { api, calls } = fakeServer(() => fail(422, "DEVICE_TIME_INVALID"));
    await runClockAction(api, "clock_in", createClockAttempts()).catch(() => {});
    expect(calls).toHaveLength(1);
  });
});
