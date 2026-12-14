// Offline status queue (Start / Pause / Complete), Security ruling Dec 12 2026, conditions 1-7.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => {
  const mem = new Map();
  return {
    __mem: mem,
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: "w",
    getItemAsync: jest.fn(async (k) => (mem.has(k) ? mem.get(k) : null)),
    setItemAsync: jest.fn(async (k, v) => { mem.set(k, v); }),
    deleteItemAsync: jest.fn(async (k) => { mem.delete(k); }),
  };
});
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import {
  enqueueStatusAction, readStatusQueue, replayStatusQueue, wipeStatusQueues, uuidv4, UUID_V4_RE,
  STATUS_QUEUE_MAX_ITEMS, StatusQueueFullError, JOB_CHANGED_OFFLINE, statusQueueKey, isOccurredAtWindowRejection,
} from "@/utils/statusQueue";
import { readSyncIssues, syncIssueMessage, __resetQueueStoreForTests } from "@/api/offlineQueueStore";
import { bumpSessionEpoch } from "@/utils/sessionReset";
import { createV1Api } from "@/api/v1";
import { pendingStatusLabel } from "@/hooks/usePendingStatusActions";
import { OFFLINE_STATUS_QUEUE_ENABLED } from "@/utils/featureLocks";

const A = { user_id: "uA", org_id: "o1" };
const B = { user_id: "uB", org_id: "o1" };
const A2 = { user_id: "uA", org_id: "o2" };
let clock;
const now = () => clock;
const ok = { ok: true, status: 200, data: {} };

function api(answers = () => ok) {
  const calls = [];
  return {
    calls,
    replayJobStatus: jest.fn(async (jobId, body, opts) => {
      calls.push({ jobId, ...body, key: opts.idempotencyKey });
      return answers(jobId, body, calls.length);
    }),
  };
}

beforeEach(async () => {
  SecureStore.__mem.clear();
  await AsyncStorage.clear();
  __resetQueueStoreForTests();
  clock = Date.parse("2026-12-12T12:00:00Z");
});

const enq = (jobId, status, owner = A) => enqueueStatusAction({ owner, jobId, status, now: clock });

test("flag stays OFF by default", () => expect(OFFLINE_STATUS_QUEUE_ENABLED).toBe(false));

describe("1. one UUIDv4 key per tap, stored, reused on every retry", () => {
  it("makes a v4 key at tap time and resends it unchanged", async () => {
    expect(uuidv4()).toMatch(UUID_V4_RE);
    const a = await enq("j1", "in_progress");
    const b = await enq("j2", "in_progress");
    expect(a.key).toMatch(UUID_V4_RE);
    expect(a.key).not.toBe(b.key);
    let fail = true;
    const x = api(() => (fail ? { ok: false, status: 503, data: {} } : ok));
    await replayStatusQueue({ api: x, session: A, now });
    fail = false;
    await replayStatusQueue({ api: x, session: A, now });
    await replayStatusQueue({ api: x, session: A, now });
    const j1 = x.calls.filter((c) => c.jobId === "j1");
    expect(j1).toHaveLength(2);
    expect(new Set(j1.map((c) => c.key))).toEqual(new Set([a.key]));
  });
});

describe("2. owner, wipe, epoch, encrypted minimal storage", () => {
  it("stores only jobId, status, key and occurredAt in SecureStore (not AsyncStorage)", async () => {
    await enq("j1", "completed");
    const raw = SecureStore.__mem.get(statusQueueKey(A));
    const v = JSON.parse(raw);
    expect(Object.keys(v.a[0]).sort()).toEqual(["j", "k", "s", "t"]);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    expect(SecureStore.setItemAsync.mock.calls[0][2]).toEqual({ keychainAccessible: "w" });
  });
  it("another user or org never sees or replays it", async () => {
    await enq("j1", "in_progress");
    expect(await readStatusQueue(B)).toEqual([]);
    expect(await readStatusQueue(A2)).toEqual([]);
    const x = api();
    await replayStatusQueue({ api: x, session: B, now });
    expect(x.calls).toEqual([]);
    expect(await readStatusQueue(A)).toHaveLength(1);
  });
  it("a stored value whose owner does not match is ignored", async () => {
    SecureStore.__mem.set(statusQueueKey(A), JSON.stringify({ u: "uB", o: "o1", a: [{ j: "j1", s: "in_progress", k: uuidv4(), t: new Date(clock).toISOString() }] }));
    expect(await readStatusQueue(A)).toEqual([]);
  });
  it("sign-out wipes every owner's queue", async () => {
    await enq("j1", "in_progress", A);
    await enq("j2", "in_progress", B);
    expect(await wipeStatusQueues()).toBe(2);
    expect(await readStatusQueue(A)).toEqual([]);
    expect(await readStatusQueue(B)).toEqual([]);
  });
  it("a session change during replay writes nothing back and sends nothing more", async () => {
    await enq("j1", "in_progress");
    await enq("j2", "in_progress");
    const x = api(() => { bumpSessionEpoch(); return ok; });
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
    expect(await readStatusQueue(A)).toHaveLength(2); // untouched; the sign-out wipe removes it
  });
  it("is capped", async () => {
    for (let i = 0; i < STATUS_QUEUE_MAX_ITEMS; i++) await enq("j" + i, "in_progress");
    await expect(enq("jx", "in_progress")).rejects.toBeInstanceOf(StatusQueueFullError);
  });
  it("refuses anything but Start / Pause / Complete, and needs a session", async () => {
    await expect(enq("j1", "cancelled")).rejects.toThrow();
    await expect(enqueueStatusAction({ owner: null, jobId: "j1", status: "in_progress" })).rejects.toThrow();
  });
});

describe("3. FIFO per job, oldest first, one in flight", () => {
  it("sends in order and stops everything newer after a retryable answer", async () => {
    await enq("j1", "in_progress");
    await enq("j2", "in_progress");
    await enq("j1", "assigned");
    let inFlight = 0;
    let max = 0;
    const x = { calls: [], replayJobStatus: async (jobId, body) => { inFlight++; max = Math.max(max, inFlight); await Promise.resolve(); inFlight--; x.calls.push(jobId + ":" + body.status); return ok; } };
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toEqual(["j1:in_progress", "j2:in_progress", "j1:assigned"]);
    expect(max).toBe(1);
    await enq("j1", "completed");
    await enq("j2", "assigned");
    const y = api((j) => (j === "j1" ? { ok: false, status: 503, data: {}, retryAfter: 30 } : ok));
    const r = await replayStatusQueue({ api: y, session: A, now });
    expect(y.calls.map((c) => c.jobId)).toEqual(["j1"]);
    expect(r.retryAfterMs).toBe(30000);
    expect((await readStatusQueue(A)).map((a) => a.jobId)).toEqual(["j1", "j2"]);
  });
  it("a non-retryable answer stops that job's queue; other jobs go on", async () => {
    await enq("j1", "in_progress");
    await enq("j1", "completed");
    await enq("j2", "in_progress");
    const x = api((j) => (j === "j1" ? { ok: false, status: 403, data: { errorCode: "FORBIDDEN" } } : ok));
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls.map((c) => c.jobId + ":" + c.status)).toEqual(["j1:in_progress", "j2:in_progress"]);
    expect(r.issues.map((i) => i.code)).toEqual(["FORBIDDEN", "STATUS_QUEUE_STOPPED"]);
    expect(await readStatusQueue(A)).toEqual([]);
  });
  it("waits for a job's general-queue work (a Complete never beats its photos)", async () => {
    await enq("j1", "completed");
    const x = api();
    await replayStatusQueue({ api: x, session: A, now, deferJobIds: new Set(["j1"]) });
    expect(x.calls).toEqual([]);
    expect(await readStatusQueue(A)).toHaveLength(1);
  });
});

describe("4. the cached role is never trusted", () => {
  it("replay never reads a role; the server decides", async () => {
    await enq("j1", "in_progress");
    const x = api();
    await replayStatusQueue({ api: x, session: { ...A, role: "Sales Manager" }, now });
    expect(x.calls).toHaveLength(1);
    expect(Object.keys(x.calls[0]).sort()).toEqual(["jobId", "key", "occurredAt", "status"]);
  });
});

describe("5. stale-state 409", () => {
  it.each(["JOB_CONFLICT", "JOB_CHANGED", "JOB_CANCELLED", "INVALID_STATUS_TRANSITION", "ASSIGNMENT_CHANGED"])(
    "%s: never retried; the action and the rest of the job are dropped with a fixed message",
    async (code) => {
      await enq("j1", "in_progress");
      await enq("j1", "completed");
      const x = api(() => ({ ok: false, status: 409, data: { errorCode: code, error: "SERVER TEXT" } }));
      const r = await replayStatusQueue({ api: x, session: A, now });
      expect(x.calls).toHaveLength(1);
      expect(r.issues.map((i) => i.code)).toEqual([JOB_CHANGED_OFFLINE, JOB_CHANGED_OFFLINE]);
      expect(await readStatusQueue(A)).toEqual([]);
      const shown = await readSyncIssues(A);
      expect(shown).toHaveLength(2);
      expect(syncIssueMessage(shown[0].code, 409)).toBe("This job changed while you were offline, so your status change wasn't applied. Open the job to see its current status.");
      expect(JSON.stringify(shown)).not.toContain("SERVER TEXT");
      await replayStatusQueue({ api: x, session: A, now });
      expect(x.calls).toHaveLength(1);
    },
  );
  it("409 IDEMPOTENCY_IN_PROGRESS is the one 409 that waits and retries", async () => {
    await enq("j1", "in_progress");
    const x = api(() => ({ ok: false, status: 409, data: { errorCode: "IDEMPOTENCY_IN_PROGRESS" } }));
    await replayStatusQueue({ api: x, session: A, now });
    expect(await readStatusQueue(A)).toHaveLength(1);
  });
  it("a re-send to a closed job that answers 200 counts as done", async () => {
    await enq("j1", "completed");
    const r = await replayStatusQueue({ api: api(() => ok), session: A, now });
    expect(r.done).toHaveLength(1);
    expect(await readStatusQueue(A)).toEqual([]);
  });
});

const HOUR = 60 * 60 * 1000;
const windowReject = (code) => ({
  ok: false,
  status: 400,
  data: { error: "x", errorCode: "VALIDATION_ERROR", errorDetails: [{ code, path: "occurredAt" }] },
});

describe("6. API #120 L-1: too_old / in_future -> one re-send without occurredAt", () => {
  it.each(["too_old", "in_future"])("%s: re-sent once, same key, occurredAt absent; then done", async (code) => {
    const s = await enq("j1", "in_progress");
    clock += code === "too_old" ? 73 * HOUR : 0;
    const x = api((j, body, n) => (n === 1 ? windowReject(code) : ok));
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(2);
    expect(x.calls[0]).toEqual({ jobId: "j1", status: "in_progress", occurredAt: s.occurredAt, key: s.key });
    expect(x.calls[1]).toEqual({ jobId: "j1", status: "in_progress", key: s.key });
    expect("occurredAt" in x.calls[1]).toBe(false);
    expect(r.done).toHaveLength(1);
    expect(r.issues).toEqual([]);
    expect(await readStatusQueue(A)).toEqual([]);
  });
  it("an over-72h action is sent (no client-side expiry); the server decides", async () => {
    await enq("j1", "completed");
    clock += 30 * 24 * HOUR;
    const x = api();
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
    expect(r.done).toHaveLength(1);
  });
  it("never loops: a second window rejection is not re-sent again; the job stops with an issue", async () => {
    await enq("j1", "in_progress");
    await enq("j1", "completed");
    const x = api(() => windowReject("too_old"));
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(2);
    expect(r.issues.map((i) => i.code)).toEqual(["VALIDATION_ERROR", "STATUS_QUEUE_STOPPED"]);
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(2);
    expect(await readStatusQueue(A)).toEqual([]);
  });
  it("the mark survives a retryable answer on the re-send: later passes never send occurredAt or fall back again", async () => {
    const s = await enq("j1", "completed");
    let n = 0;
    const x = api(() => {
      n += 1;
      if (n === 1) return windowReject("in_future");
      if (n === 2) return { ok: false, status: 503, data: {} };
      return n === 3 ? windowReject("in_future") : ok;
    });
    await replayStatusQueue({ api: x, session: A, now });
    const stored = await readStatusQueue(A);
    expect(stored).toEqual([{ jobId: "j1", status: "completed", key: s.key, occurredAt: s.occurredAt, noOccurredAt: true }]);
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(3);
    expect(x.calls.slice(1).every((c) => !("occurredAt" in c) && c.key === s.key)).toBe(true);
    expect(r.issues.map((i) => i.code)).toEqual(["VALIDATION_ERROR"]);
    expect(await readStatusQueue(A)).toEqual([]);
  });
  it("a 409 on the re-send is still never retried (condition 5)", async () => {
    await enq("j1", "in_progress");
    await enq("j1", "assigned");
    const x = api((j, b, n) => (n === 1 ? windowReject("too_old") : { ok: false, status: 409, data: { errorCode: "JOB_CHANGED" } }));
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(2);
    expect(r.issues.map((i) => i.code)).toEqual([JOB_CHANGED_OFFLINE, JOB_CHANGED_OFFLINE]);
  });
  it("other 400s (invalid_date, other paths, no details) are not re-sent", async () => {
    expect(isOccurredAtWindowRejection(windowReject("invalid_date"))).toBe(false);
    expect(isOccurredAtWindowRejection({ ok: false, status: 400, data: { errorDetails: [{ code: "too_old", path: "status" }] } })).toBe(false);
    expect(isOccurredAtWindowRejection({ ok: false, status: 400, data: {} })).toBe(false);
    expect(isOccurredAtWindowRejection({ ...windowReject("too_old"), status: 422 })).toBe(false);
    expect(isOccurredAtWindowRejection({ ok: false, status: 400, data: { error: { code: "VALIDATION_ERROR", details: [{ code: "in_future", path: ["occurredAt"] }] } } })).toBe(true);
    await enq("j1", "in_progress");
    const x = api(() => windowReject("invalid_date"));
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
  });
  it("a session change before the re-send: nothing is re-sent", async () => {
    await enq("j1", "in_progress");
    const x = api(() => { bumpSessionEpoch(); return windowReject("too_old"); });
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
  });
  it("occurredAt is full ISO 8601 with Z", async () => {
    const s = await enq("j1", "in_progress");
    expect(s.occurredAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});

describe("secure random source", () => {
  it("no CSPRNG: nothing is queued (never Math.random)", async () => {
    const sr = require("@/utils/secureRandom");
    const spy = jest.spyOn(sr, "secureRandomBytes").mockImplementation(() => {
      throw new sr.CsprngUnavailableError();
    });
    const rnd = jest.spyOn(Math, "random");
    try {
      await expect(enq("j1", "in_progress")).rejects.toMatchObject({ code: "CSPRNG_UNAVAILABLE" });
      expect(await readStatusQueue(A)).toEqual([]);
      expect(rnd).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      rnd.mockRestore();
    }
  });
});

describe("7. device time only as occurredAt", () => {
  it("the wire body is {status, occurredAt} on PUT and {occurredAt} on /complete, with the stored key", async () => {
    const seen = [];
    const v1 = createV1Api(async (path, init) => {
      seen.push({ path, method: init.method, body: JSON.parse(init.body), key: init.headers["Idempotency-Key"] });
      return { ok: true, status: 200, text: async () => "{}", headers: { get: () => null } };
    });
    const s = await enq("507f1f77bcf86cd799439011", "in_progress");
    const c = await enq("507f1f77bcf86cd799439011", "completed");
    await replayStatusQueue({ api: v1, session: A, now });
    expect(seen).toEqual([
      { path: "/v1/jobs/507f1f77bcf86cd799439011", method: "PUT", body: { status: "in_progress", occurredAt: s.occurredAt }, key: s.key },
      { path: "/v1/jobs/507f1f77bcf86cd799439011/complete", method: "POST", body: { occurredAt: c.occurredAt }, key: c.key },
    ]);
    expect(JSON.stringify(seen)).not.toMatch(/completedAt|cancelledAt|actual_start|actual_end/);
  });
  it("the #120 re-send body has no occurredAt key at all (PUT {status}, /complete {})", async () => {
    const seen = [];
    const v1 = createV1Api(async (path, init) => {
      seen.push({ path, body: JSON.parse(init.body), key: init.headers["Idempotency-Key"] });
      const n = seen.length;
      const text = n % 2 === 1
        ? JSON.stringify({ success: false, error: { code: "VALIDATION_ERROR", message: "SERVER TEXT", details: [{ code: "too_old", path: "occurredAt" }] } })
        : "{}";
      return { ok: n % 2 === 0, status: n % 2 === 0 ? 200 : 400, text: async () => text, headers: { get: () => null } };
    });
    const s = await enq("507f1f77bcf86cd799439011", "in_progress");
    const c = await enq("507f1f77bcf86cd799439011", "completed");
    const r = await replayStatusQueue({ api: v1, session: A, now });
    expect(seen.map((x) => [x.path.endsWith("/complete") ? "complete" : "put", x.body, x.key])).toEqual([
      ["put", { status: "in_progress", occurredAt: s.occurredAt }, s.key],
      ["put", { status: "in_progress" }, s.key],
      ["complete", { occurredAt: c.occurredAt }, c.key],
      ["complete", {}, c.key],
    ]);
    expect(r.done).toHaveLength(2);
    expect(r.issues).toEqual([]);
  });
});

describe("401 and pending label", () => {
  it("401 stops the replay and keeps the queue for the sign-out wipe", async () => {
    await enq("j1", "in_progress");
    const r = await replayStatusQueue({ api: api(() => ({ ok: false, status: 401, data: {} })), session: A, now });
    expect(r.signedOut).toBe(true);
    expect(await readStatusQueue(A)).toHaveLength(1);
  });
  it("labels the latest queued action of a job", () => {
    const items = [{ jobId: "j1", status: "in_progress" }, { jobId: "j1", status: "assigned" }];
    expect(pendingStatusLabel(items, "j1")).toBe("Pause waiting to sync");
    expect(pendingStatusLabel(items, "j2")).toBeNull();
  });
});
