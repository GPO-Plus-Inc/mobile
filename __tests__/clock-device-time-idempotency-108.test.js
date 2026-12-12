jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
// Prism API #108 (offline clock, Prism main 3affcda6, apps/api/docs/offline-clock.md):
// clock-in / clock-out send body deviceTime (the tap time) and an Idempotency-Key header,
// one key per tap, reused on every retry of that tap. Clocked in/out is read from status.
import fs from "fs";
import path from "path";
import { createV1Api } from "../src/api/v1";
import {
  createClockAttempts,
  runClockAction,
  RETRY_WINDOW_MS,
  CLOCK_ERROR_MESSAGES,
  CLOCK_NETWORK_MESSAGE,
} from "../src/utils/clockAttempt";
import {
  clockStateFromAttendance,
  sessionWithAttendance,
  queryClockStatus,
  CLOCK_IN,
  CLOCK_OUT,
  CLOCK_UNKNOWN,
} from "../src/utils/workSession";
import { bumpSessionEpoch } from "../src/utils/sessionReset";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SERVER_KEY = /^[A-Za-z0-9._:-]{8,128}$/; // offline-clock.md:11
const SERVER_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/; // deviceTimePolicy.js:12

function fakeServer(responder = () => ({})) {
  const calls = [];
  const request = async (p, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const call = { path: p, method: init.method || "GET", headers: init.headers || {}, body, at: Date.now() };
    calls.push(call);
    const r = responder(call, calls.length) || {};
    if (r.throw) throw r.throw;
    const { status = 200, json = { success: true, attendance: { status: "clocked_in" } } } = r;
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}
const fail = (status, code) => ({ status, json: { success: false, code, message: "RAW SERVER TEXT", error: { code, message: "RAW SERVER TEXT" } } });

afterEach(() => jest.useRealTimers());

describe("#108 clock-in / clock-out wire format", () => {
  it.each([
    ["clock_in", "/v1/clock-in"],
    ["clock_out", "/v1/clock-out"],
  ])("%s sends the Idempotency-Key header and body deviceTime", async (action, route) => {
    const { api, calls } = fakeServer();
    await runClockAction(api, action, createClockAttempts());
    expect(calls).toHaveLength(1);
    const [c] = calls;
    expect(c.path).toBe(route);
    expect(c.method).toBe("POST");
    expect(c.headers["Idempotency-Key"]).toMatch(UUID);
    expect(c.headers["Idempotency-Key"]).toMatch(SERVER_KEY);
    expect(Object.keys(c.body)).toEqual(["deviceTime"]); // strict body when the flag is on: nothing else
    expect(c.body.deviceTime).toMatch(SERVER_ISO);
  });

  it("lunch and break bodies never carry deviceTime", async () => {
    const { api, calls } = fakeServer();
    await api.workAction("start_lunch", undefined, { deviceTime: "2026-12-12T10:00:00.000Z", idempotencyKey: "k-12345678" });
    expect(calls[0].body).toBeUndefined();
  });

  it("without options workAction is unchanged (fresh key, no body)", async () => {
    const { api, calls } = fakeServer();
    await api.workAction("clock_in");
    expect(calls[0].body).toBeUndefined();
    expect(calls[0].headers["Idempotency-Key"]).toBeTruthy();
  });
});

describe("#108 one key per tap, reused on retries", () => {
  it("a retry after a network failure reuses the same key and deviceTime", async () => {
    const { api, calls } = fakeServer((c, n) => (n === 1 ? { throw: new Error("Network request failed") } : {}));
    const attempts = createClockAttempts();
    await expect(runClockAction(api, "clock_in", attempts)).rejects.toMatchObject({ message: CLOCK_NETWORK_MESSAGE, retryable: true });
    await runClockAction(api, "clock_in", attempts);
    expect(calls).toHaveLength(2);
    expect(calls[1].headers["Idempotency-Key"]).toBe(calls[0].headers["Idempotency-Key"]);
    expect(calls[1].body.deviceTime).toBe(calls[0].body.deviceTime);
    expect(attempts.peek()).toBeNull();
  });

  it.each([[500], [503], [429], [408]])("a %i keeps the key for the retry", async (status) => {
    const { api, calls } = fakeServer((c, n) => (n === 1 ? fail(status, "X") : {}));
    const attempts = createClockAttempts();
    await expect(runClockAction(api, "clock_out", attempts)).rejects.toMatchObject({ retryable: true });
    await runClockAction(api, "clock_out", attempts);
    expect(calls[1].headers["Idempotency-Key"]).toBe(calls[0].headers["Idempotency-Key"]);
    expect(calls[1].body.deviceTime).toBe(calls[0].body.deviceTime);
  });

  it("409 IDEMPOTENCY_IN_PROGRESS keeps the key; other 409s are final", async () => {
    const { api, calls } = fakeServer((c, n) => (n === 1 ? fail(409, "IDEMPOTENCY_IN_PROGRESS") : n === 2 ? fail(409, "ALREADY_CLOCKED_IN") : {}));
    const attempts = createClockAttempts();
    await expect(runClockAction(api, "clock_in", attempts)).rejects.toMatchObject({ retryable: true });
    await expect(runClockAction(api, "clock_in", attempts)).rejects.toMatchObject({ retryable: false, message: CLOCK_ERROR_MESSAGES.ALREADY_CLOCKED_IN });
    await runClockAction(api, "clock_in", attempts);
    const keys = calls.map((c) => c.headers["Idempotency-Key"]);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it("a new tap after success gets a new key and a new tap time", async () => {
    jest.useFakeTimers({ now: new Date("2026-12-12T16:00:00.000Z") });
    const { api, calls } = fakeServer();
    const attempts = createClockAttempts();
    await runClockAction(api, "clock_in", attempts);
    jest.advanceTimersByTime(60_000);
    await runClockAction(api, "clock_in", attempts);
    expect(calls[1].headers["Idempotency-Key"]).not.toBe(calls[0].headers["Idempotency-Key"]);
    expect(calls[1].body.deviceTime).toBe("2026-12-12T16:01:00.000Z");
  });

  it("a tap of the other action, a re-tap after the retry window, or a sign-out starts a new attempt", async () => {
    jest.useFakeTimers({ now: new Date("2026-12-12T16:00:00.000Z") });
    const { api, calls } = fakeServer(() => ({ throw: new Error("offline") }));
    const attempts = createClockAttempts();
    const tap = (a) => runClockAction(api, a, attempts).catch(() => {});
    await tap("clock_in");
    await tap("clock_out");
    jest.advanceTimersByTime(RETRY_WINDOW_MS + 1);
    await tap("clock_out");
    bumpSessionEpoch();
    await tap("clock_out");
    const keys = calls.map((c) => c.headers["Idempotency-Key"]);
    expect(new Set(keys).size).toBe(4);
  });

  it("deviceTime is the tap time, not the send time (fake timers)", async () => {
    jest.useFakeTimers({ now: new Date("2026-12-12T16:00:00.000Z") });
    const { api, calls } = fakeServer((c, n) => (n === 1 ? fail(503, "UNAVAILABLE") : {}));
    const attempts = createClockAttempts();
    await expect(runClockAction(api, "clock_out", attempts)).rejects.toMatchObject({ retryable: true });
    jest.advanceTimersByTime(90_000); // the retry goes out 90 s after the tap
    await runClockAction(api, "clock_out", attempts);
    expect(calls[1].at - calls[0].at).toBe(90_000);
    expect(calls[0].body.deviceTime).toBe("2026-12-12T16:00:00.000Z");
    expect(calls[1].body.deviceTime).toBe("2026-12-12T16:00:00.000Z");
  });
});

describe("#108 errors are fixed strings keyed on the code", () => {
  it.each([
    [422, "DEVICE_TIME_OUT_OF_WINDOW"],
    [422, "DEVICE_TIME_INVALID"],
    [422, "IDEMPOTENCY_CONFLICT"],
    [422, "INVALID_IDEMPOTENCY_KEY"],
    [409, "NOT_CLOCKED_IN"],
    [409, "CLOCK_OUT_BEFORE_CLOCK_IN"],
    [409, "CLOCK_IN_BEFORE_OPEN_ENTRY"],
    [409, "TIME_ENTRY_OVERLAP"],
  ])("%i %s: fixed message, final, key cleared", async (status, code) => {
    const { api } = fakeServer(() => fail(status, code));
    const attempts = createClockAttempts();
    const err = await runClockAction(api, "clock_out", attempts).catch((e) => e);
    expect(err.message).toBe(CLOCK_ERROR_MESSAGES[code]);
    expect(err.message).not.toMatch(/RAW SERVER TEXT/);
    expect(err.retryable).toBe(false);
    expect(attempts.peek()).toBeNull();
  });

  it("an unknown 4xx code still shows a fixed string", async () => {
    const { api } = fakeServer(() => fail(400, "unknown_field"));
    const err = await runClockAction(api, "clock_in", createClockAttempts()).catch((e) => e);
    expect(err.message).toBe("Couldn't clock in. Try again.");
  });
});

describe("#108 clocked in/out comes from status, not clock_out_time", () => {
  const shift2Open = {
    status: "clocked_in",
    clock_in_time: "2026-12-12T15:00:00.000Z",
    clock_out_time: "2026-12-12T19:00:00.000Z", // shift 1's clock-out, still set while shift 2 is open
  };
  const prev = { isClockedIn: false, lunchActive: false, breakActive: false, totalSecondsToday: 14400, lunchSecondsToday: 0, restSecondsToday: 0, breaksToday: [] };

  it("shift 2 open with shift 1's clock_out_time still set shows clocked in", () => {
    expect(clockStateFromAttendance(shift2Open)).toBe(CLOCK_IN);
    const next = sessionWithAttendance(prev, shift2Open);
    expect(next.isClockedIn).toBe(true);
    expect(next.totalSecondsToday).toBe(14400);
    expect(queryClockStatus({ isSuccess: true, isError: false, data: next })).toBe(CLOCK_IN);
  });

  it("clocked_out is out; lunch and break are on the clock; unknown keeps the cached session", () => {
    expect(clockStateFromAttendance({ status: "clocked_out", clock_out_time: null })).toBe(CLOCK_OUT);
    expect(clockStateFromAttendance({ status: "lunch" })).toBe(CLOCK_IN);
    expect(clockStateFromAttendance({ status: "break" })).toBe(CLOCK_IN);
    expect(clockStateFromAttendance({ clock_out_time: null })).toBe(CLOCK_UNKNOWN);
    expect(sessionWithAttendance(prev, undefined)).toBe(prev);
    expect(sessionWithAttendance({ isClockedIn: true, lunchActive: true }, { status: "clocked_out" }).isClockedIn).toBe(false);
  });

  it("the hook applies attendance.status from clock answers and never reads clock_out_time", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/hooks/useWorkStatus.js"), "utf8");
    expect(src).toMatch(/runClockAction\(v1, action\)/);
    expect(src).toMatch(/sessionWithAttendance\(prev, data\?\.attendance\)/);
    for (const f of ["src/hooks/useWorkStatus.js", "src/utils/clockAttempt.js", "src/components/JobsScreen/DashboardCard.jsx"]) {
      const code = fs.readFileSync(path.join(__dirname, "..", f), "utf8").replace(/\/\/.*$/gm, "");
      expect(code).not.toMatch(/clock_out_time/);
    }
  });
});
