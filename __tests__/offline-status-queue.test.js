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
  STATUS_QUEUE_MAX_AGE_MS, STATUS_QUEUE_EXPIRED, STATUS_SAVED_AT_SERVER_TIME,
} from "@/utils/statusQueue";
import { readSyncIssues, syncIssueMessage, syncNoteMessage, isSyncNote, __resetQueueStoreForTests } from "@/api/offlineQueueStore";
import { beginLocalWipe, endLocalWipe } from "@/utils/wipeGate";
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
    const y = api((j) => (j === "j1" ? { ok: false, status: 429, data: {}, retryAfter: 30 } : ok));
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
  // Security #64 L-A: too_old no longer gets the re-send (see the L-A tests below); only in_future does.
  it.each(["in_future"])("%s: re-sent once, same key, occurredAt absent; then done", async (code) => {
    const s = await enq("j1", "in_progress");
    // under the local 72 h cap: the server's clock disagrees with the phone's (skew)
    const x = api((j, body, n) => (n === 1 ? windowReject(code) : ok));
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(2);
    expect(x.calls[0]).toEqual({ jobId: "j1", status: "in_progress", occurredAt: s.occurredAt, key: s.key });
    expect(x.calls[1]).toEqual({ jobId: "j1", status: "in_progress", key: s.key });
    expect("occurredAt" in x.calls[1]).toBe(false);
    expect(r.done).toHaveLength(1);
    expect(r.issues).toEqual([]);
    expect(await readStatusQueue(A)).toEqual([]);
    // one fixed, non-alarming note for this action (Security I-r2-2 pattern)
    expect(r.notes.map((n) => [n.id, n.code, n.kind])).toEqual([[s.key, STATUS_SAVED_AT_SERVER_TIME, "note"]]);
    const shown = await readSyncIssues(A);
    expect(shown).toHaveLength(1);
    expect(isSyncNote(shown[0])).toBe(true);
    expect(syncNoteMessage(shown[0].code)).toBe("Synced. This change was saved at the time it reached the server.");
    expect(JSON.stringify(shown)).not.toMatch(/occurredAt|message|error/);
  });
  it("no note when the first send (with occurredAt) is accepted", async () => {
    await enq("j1", "in_progress");
    const r = await replayStatusQueue({ api: api(), session: A, now });
    expect(r.notes).toEqual([]);
    expect(await readSyncIssues(A)).toEqual([]);
  });
  it("the note is shown once per action, even if recorded again", async () => {
    const s = await enq("j1", "in_progress");
    const x = api((j, b, n) => (n === 1 ? windowReject("in_future") : ok));
    const r = await replayStatusQueue({ api: x, session: A, now });
    const { recordSyncIssues } = require("@/api/offlineQueueStore");
    await recordSyncIssues(r.notes);
    expect((await readSyncIssues(A)).filter((i) => i.id === s.key)).toHaveLength(1);
  });
  it("never loops: a second window rejection is not re-sent again; the job stops with an issue", async () => {
    await enq("j1", "in_progress");
    await enq("j1", "completed");
    const x = api(() => windowReject("in_future"));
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
    expect(stored).toEqual([{ jobId: "j1", status: "completed", key: s.key, occurredAt: s.occurredAt, noOccurredAt: true, serverRetries: 1 }]);
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(3);
    expect(x.calls.slice(1).every((c) => !("occurredAt" in c) && c.key === s.key)).toBe(true);
    expect(r.notes).toEqual([]); // that re-send was refused: no "synced" note
    expect(r.issues.map((i) => i.code)).toEqual(["VALIDATION_ERROR"]);
    expect(await readStatusQueue(A)).toEqual([]);
  });
  it("a 409 on the re-send is still never retried (condition 5)", async () => {
    await enq("j1", "in_progress");
    await enq("j1", "assigned");
    const x = api((j, b, n) => (n === 1 ? windowReject("in_future") : { ok: false, status: 409, data: { errorCode: "JOB_CHANGED" } }));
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
    const x = api(() => { bumpSessionEpoch(); return windowReject("in_future"); });
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
  });
  it("occurredAt is full ISO 8601 with Z", async () => {
    const s = await enq("j1", "in_progress");
    expect(s.occurredAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});

describe("L-3: 72 h local maximum age by tap time", () => {
  it("older than 72 h: never sent, dropped, fixed redo message; the job's later actions stop; other jobs go on", async () => {
    const old = await enq("j1", "in_progress");
    clock += 60 * HOUR;
    await enq("j2", "in_progress");
    clock += 13 * HOUR; // j1 is now 73 h old, j2 13 h
    await enq("j1", "completed");
    const x = api();
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls.map((c) => c.jobId + ":" + c.status)).toEqual(["j2:in_progress"]);
    expect(r.issues.map((i) => [i.jobId, i.code])).toEqual([["j1", STATUS_QUEUE_EXPIRED], ["j1", "STATUS_QUEUE_STOPPED"]]);
    expect(r.issues[0].id).toBe(old.key);
    expect(syncIssueMessage(STATUS_QUEUE_EXPIRED)).toBe("A status change from more than 3 days ago couldn't sync. Please redo it.");
    expect(await readStatusQueue(A)).toEqual([]);
    expect((await readSyncIssues(A)).map((i) => i.code).sort()).toEqual([STATUS_QUEUE_EXPIRED, "STATUS_QUEUE_STOPPED"].sort());
  });
  it("exactly 72 h is still sent; an unreadable tap time is not", async () => {
    await enq("j1", "in_progress");
    clock += STATUS_QUEUE_MAX_AGE_MS;
    const x = api();
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
    SecureStore.__mem.set(statusQueueKey(A), JSON.stringify({ u: "uA", o: "o1", r: null, a: [{ j: "j9", s: "in_progress", k: uuidv4(), t: "not a date" }] }));
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
    expect(r.issues.map((i) => i.code)).toEqual([STATUS_QUEUE_EXPIRED]);
  });
  it("a marked (no occurredAt) action is still capped by its tap time", async () => {
    const s = await enq("j1", "completed");
    const x = api((j, b, n) => (n === 1 ? windowReject("in_future") : { ok: false, status: 503, data: {} }));
    await replayStatusQueue({ api: x, session: A, now });
    expect((await readStatusQueue(A))[0].noOccurredAt).toBe(true);
    clock += STATUS_QUEUE_MAX_AGE_MS + 1;
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(2);
    expect(r.issues.map((i) => [i.id, i.code])).toEqual([[s.key, STATUS_QUEUE_EXPIRED]]);
  });
});

describe("N-1: Retry-After on 429 only", () => {
  it.each([[503, null], [500, null], [408, null], [0, null], [429, 60000]])("status %s with Retry-After 60 -> %s", async (status, expected) => {
    await enq("j1", "in_progress");
    const r = await replayStatusQueue({ api: api(() => ({ ok: false, status, data: {}, retryAfter: 60 })), session: A, now });
    expect(r.retryAfterMs).toBe(expected);
    expect(r.held).toBe(1);
  });
  it("429 Retry-After is capped at 15 min", async () => {
    await enq("j1", "in_progress");
    const r = await replayStatusQueue({ api: api(() => ({ ok: false, status: 429, data: {}, retryAfter: 86400 })), session: A, now });
    expect(r.retryAfterMs).toBe(15 * 60 * 1000);
  });
});

describe("L-1 / L-2 / N-3 (M2, M7): storage and session guards", () => {
  function spyStorage({ failIndexWrite = false, onRead } = {}) {
    const log = [];
    return {
      log,
      getItem: async (k) => { if (onRead) onRead(k); return SecureStore.__mem.has(k) ? SecureStore.__mem.get(k) : null; },
      setItem: async (k, v) => {
        log.push(k);
        if (failIndexWrite && k === "prism_status_queue_index") throw new Error("disk");
        SecureStore.__mem.set(k, v);
      },
      removeItem: async (k) => { SecureStore.__mem.delete(k); },
    };
  }
  it("L-1: the index entry is written before the queue value", async () => {
    const st = spyStorage();
    await enqueueStatusAction({ owner: A, jobId: "j1", status: "in_progress", now: clock, storage: st });
    // N-B: the backup index is written between the primary index and the queue value.
    expect(st.log).toEqual(["prism_status_queue_index", "prism_status_queue_index_bak", statusQueueKey(A)]);
    expect(JSON.parse(SecureStore.__mem.get("prism_status_queue_index"))).toEqual([statusQueueKey(A)]);
  });
  it("L-1: if the index write fails, the queue value is never written (so the wipe can't miss it)", async () => {
    const st = spyStorage({ failIndexWrite: true });
    await expect(enqueueStatusAction({ owner: A, jobId: "j1", status: "in_progress", now: clock, storage: st })).rejects.toThrow();
    expect(SecureStore.__mem.has(statusQueueKey(A))).toBe(false);
  });
  it("L-1: an unreadable index fails closed (nothing queued) and the wipe still clears it", async () => {
    SecureStore.__mem.set("prism_status_queue_index", "{not json");
    await expect(enq("j1", "in_progress")).rejects.toThrow();
    expect(SecureStore.__mem.has(statusQueueKey(A))).toBe(false);
    await wipeStatusQueues();
    expect(SecureStore.__mem.has("prism_status_queue_index")).toBe(false);
    await enq("j1", "in_progress");
    expect(await readStatusQueue(A)).toHaveLength(1);
  });
  it("L-1: the wipe removes every listed queue key and only prism_status_queue_ keys", async () => {
    await enq("j1", "in_progress", A);
    await enq("j2", "in_progress", A2);
    SecureStore.__mem.set("prism.v1.accessToken", "tok");
    SecureStore.__mem.set("prism_status_queue_index", JSON.stringify([statusQueueKey(A), statusQueueKey(A2), "prism.v1.accessToken"]));
    await wipeStatusQueues();
    expect([...SecureStore.__mem.keys()]).toEqual(["prism.v1.accessToken"]);
  });
  it("L-2 / M7: a session change during enqueue's read writes nothing", async () => {
    let bumped = false;
    const st = spyStorage({ onRead: (k) => { if (!bumped && k === statusQueueKey(A)) { bumped = true; bumpSessionEpoch(); } } });
    await expect(enqueueStatusAction({ owner: A, jobId: "j1", status: "in_progress", now: clock, storage: st })).rejects.toThrow("Session changed");
    expect(st.log).toEqual([]);
    expect(SecureStore.__mem.size).toBe(0);
  });
  it("M7: no enqueue while a wipe is running, or after a session change before the lock", async () => {
    beginLocalWipe();
    let reads = 0;
    const st = spyStorage({ onRead: () => { reads += 1; } });
    try {
      await expect(enqueueStatusAction({ owner: A, jobId: "j1", status: "in_progress", now: clock, storage: st })).rejects.toThrow("Session changed");
    } finally {
      endLocalWipe();
    }
    expect(reads).toBe(0); // refused before touching storage at all
    const { withQueueLock } = require("@/api/offlineQueueStore");
    let release;
    const held = withQueueLock(() => new Promise((res) => { release = res; }));
    for (let i = 0; i < 20 && !release; i++) await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 20 && !release; i++) await new Promise((r) => setTimeout(r, 0));
    const p = enq("j1", "in_progress");
    bumpSessionEpoch();
    release();
    await held;
    await expect(p).rejects.toThrow("Session changed");
    expect(SecureStore.__mem.size).toBe(0);
  });
  it("M2: the org is part of the storage key; one user's two orgs never share or overwrite a queue", async () => {
    expect(statusQueueKey(A)).not.toBe(statusQueueKey(A2));
    expect(statusQueueKey(A)).not.toBe(statusQueueKey({ user_id: "uA", org_id: null }));
    await enq("j1", "in_progress", A);
    await enq("j2", "completed", A2);
    expect((await readStatusQueue(A)).map((a) => a.jobId)).toEqual(["j1"]);
    expect((await readStatusQueue(A2)).map((a) => a.jobId)).toEqual(["j2"]);
  });
});

describe("QA #61: M-1 Pause, L-2 5xx cap, L-3 403", () => {
  const { STATUS_QUEUE_MAX_SERVER_RETRIES } = require("@/utils/statusQueue");
  it("M-1: Pause ('scheduled', what the job screen sends) queues and replays as PUT {status: scheduled}", async () => {
    const seen = [];
    const v1 = createV1Api(async (path, init) => {
      seen.push({ path, method: init.method, body: JSON.parse(init.body) });
      return { ok: true, status: 200, text: async () => "{}", headers: { get: () => null } };
    });
    const p = await enq("507f1f77bcf86cd799439011", "scheduled");
    expect(pendingStatusLabel([p], "507f1f77bcf86cd799439011")).toBe("Pause waiting to sync");
    const r = await replayStatusQueue({ api: v1, session: A, now });
    expect(r.done).toHaveLength(1);
    expect(seen).toEqual([{ path: "/v1/jobs/507f1f77bcf86cd799439011", method: "PUT", body: { status: "scheduled", occurredAt: p.occurredAt } }]);
  });
  it("L-2: 5xx retries are counted, stored, and capped; then the action is given up with a fixed issue", async () => {
    expect(STATUS_QUEUE_MAX_SERVER_RETRIES).toBe(12);
    await enq("j1", "in_progress");
    await enq("j1", "completed");
    const x = api(() => ({ ok: false, status: 503, data: {} }));
    for (let i = 1; i < STATUS_QUEUE_MAX_SERVER_RETRIES; i++) {
      const r = await replayStatusQueue({ api: x, session: A, now });
      expect(r.held).toBe(2);
      expect((await readStatusQueue(A))[0].serverRetries).toBe(i);
    }
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(STATUS_QUEUE_MAX_SERVER_RETRIES);
    expect(r.issues.map((i) => i.code)).toEqual(["max_attempts", "STATUS_QUEUE_STOPPED"]);
    expect(syncIssueMessage("max_attempts", 503)).toBe("This change couldn't be synced after several tries.");
    expect(await readStatusQueue(A)).toEqual([]);
  });
  it("L-2: network errors, 408, 429 and IDEMPOTENCY_IN_PROGRESS never count toward the cap", async () => {
    await enq("j1", "in_progress");
    const answers = [{ ok: false, status: 0, data: {} }, { ok: false, status: 408, data: {} }, { ok: false, status: 429, data: {} }, { ok: false, status: 409, data: { errorCode: "IDEMPOTENCY_IN_PROGRESS" } }];
    for (let i = 0; i < 20; i++) {
      await replayStatusQueue({ api: api(() => answers[i % 4]), session: A, now });
    }
    const left = await readStatusQueue(A);
    expect(left).toHaveLength(1);
    expect(left[0].serverRetries).toBeUndefined();
  });
  it("L-3: 403 drops that action with the fixed FORBIDDEN text, stops that job only; other jobs go on", async () => {
    await enq("j1", "in_progress");
    await enq("j2", "in_progress");
    await enq("j1", "scheduled");
    const x = api((j) => (j === "j1" ? { ok: false, status: 403, data: { errorCode: "FORBIDDEN", error: "SERVER TEXT" } } : ok));
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls.map((c) => c.jobId)).toEqual(["j1", "j2"]);
    expect(r.done.map((d) => d.jobId)).toEqual(["j2"]);
    expect(r.issues.map((i) => [i.jobId, i.code])).toEqual([["j1", "FORBIDDEN"], ["j1", "STATUS_QUEUE_STOPPED"]]);
    expect(syncIssueMessage("FORBIDDEN", 403)).toBe("You no longer have permission to make this change.");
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
        ? JSON.stringify({ success: false, error: { code: "VALIDATION_ERROR", message: "SERVER TEXT", details: [{ code: "in_future", path: "occurredAt" }] } })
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
