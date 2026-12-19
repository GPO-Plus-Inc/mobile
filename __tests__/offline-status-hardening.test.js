// PM-35: offline status queue pre-flag hardening.
// Security #64 L-A (clock set back / no too_old re-send), N-A (fail closed on an unreadable index),
// N-B (backup index), and PR #73 Security L-1 (no_inventory_required kept with a queued completion).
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
import * as SecureStore from "expo-secure-store";
import {
  enqueueStatusAction, readStatusQueue, replayStatusQueue, wipeStatusQueues, statusQueueKey,
  STATUS_QUEUE_MAX_AGE_MS, STATUS_QUEUE_EXPIRED, STATUS_QUEUE_CLOCK_ROLLBACK_MARGIN_MS,
} from "@/utils/statusQueue";
import { createV1Api } from "@/api/v1";
import { OFFLINE_STATUS_QUEUE_ENABLED } from "@/utils/featureLocks";

const A = { user_id: "uA", org_id: "o1" };
const A2 = { user_id: "uA", org_id: "o2" };
const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;
const INDEX = "prism_status_queue_index";
const BAK = "prism_status_queue_index_bak";
let clock;
const now = () => clock;
const ok = { ok: true, status: 200, data: {} };
const windowReject = (code) => ({
  ok: false,
  status: 400,
  data: { error: "x", errorCode: "VALIDATION_ERROR", errorDetails: [{ code, path: "occurredAt" }] },
});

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

beforeEach(() => {
  SecureStore.__mem.clear();
  clock = Date.parse("2026-12-12T12:00:00Z");
});

const enq = (jobId, status, extra = {}) => enqueueStatusAction({ owner: A, jobId, status, now: clock, ...extra });

test("flag stays OFF by default", () => expect(OFFLINE_STATUS_QUEUE_ENABLED).toBe(false));

describe("Security #64 L-A: a device clock set back can't dodge the 72 h cap", () => {
  it("clock set back after the tap (tap now in the device's future by more than 2 min): never sent, expired", async () => {
    const s = await enq("j1", "completed");
    clock -= 5 * 24 * HOUR; // clock rolled back 5 days; real age is small, but the clock can't be trusted
    const x = api();
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(0);
    expect(r.issues.map((i) => [i.id, i.code])).toEqual([[s.key, STATUS_QUEUE_EXPIRED]]);
    expect(await readStatusQueue(A)).toEqual([]);
  });

  it("a tap up to 2 min ahead of now (normal small skew) is still sent with its occurredAt", async () => {
    await enq("j1", "in_progress");
    clock -= STATUS_QUEUE_CLOCK_ROLLBACK_MARGIN_MS;
    const x = api();
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
    expect(x.calls[0].occurredAt).toBeDefined();
  });

  it("high-water mark: a later tap records the time seen, so a later rollback to near the tap still expires the old action", async () => {
    const s = await enq("j1", "in_progress");
    clock += 73 * HOUR;
    const j2 = await enq("j2", "in_progress"); // raises the mark to 73 h after j1's tap; no replay in between
    // clock set back to 1 min before j1's tap (inside the 2 min margin, so the future check alone wouldn't catch j1)
    clock -= 73 * HOUR + MIN;
    const x = api();
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls.map((c) => c.jobId)).toEqual([]);
    expect(r.issues.find((i) => i.id === s.key).code).toBe(STATUS_QUEUE_EXPIRED);
    // j2's own tap is now far in the device's future too: also expired (fail closed)
    expect(r.issues.find((i) => i.id === j2.key).code).toBe(STATUS_QUEUE_EXPIRED);
  });

  it("high-water mark never moves back when the clock does", async () => {
    await enq("j1", "in_progress");
    clock += 10 * HOUR;
    await replayStatusQueue({ api: api(() => ({ ok: false, status: 0, data: {} })), session: A, now });
    const hw = JSON.parse(SecureStore.__mem.get(statusQueueKey(A))).h;
    expect(hw).toBe(clock);
    clock -= 9 * HOUR; // back to 1 h after the tap
    await enq("j2", "in_progress");
    expect(JSON.parse(SecureStore.__mem.get(statusQueueKey(A))).h).toBe(hw);
    const x = api();
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls.map((c) => c.jobId)).toEqual(["j1", "j2"]); // both young by the mark: sent
    expect(JSON.parse(SecureStore.__mem.get(statusQueueKey(A)) || "{}").h).toBeUndefined(); // queue emptied
  });

  it("normal case unchanged: 71 h with the clock right is sent; exactly 72 h is sent", async () => {
    await enq("j1", "in_progress");
    clock += 71 * HOUR;
    const x = api();
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
    await enq("j2", "in_progress");
    clock += STATUS_QUEUE_MAX_AGE_MS;
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(2);
  });

  it("server too_old: NOT re-sent without occurredAt; dropped with the redo issue; the job's later actions stop", async () => {
    const s = await enq("j1", "in_progress");
    await enq("j1", "completed");
    await enq("j2", "in_progress");
    const x = api((j) => (j === "j1" ? windowReject("too_old") : ok));
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls.map((c) => c.jobId)).toEqual(["j1", "j2"]);
    expect(x.calls.every((c) => "occurredAt" in c)).toBe(true);
    expect(r.issues.map((i) => [i.jobId, i.code])).toEqual([["j1", STATUS_QUEUE_EXPIRED], ["j1", "STATUS_QUEUE_STOPPED"]]);
    expect(r.issues[0].id).toBe(s.key);
    expect(r.notes).toEqual([]);
    expect(await readStatusQueue(A)).toEqual([]);
  });

  it("server too_old in the nested error.details shape is also final", async () => {
    await enq("j1", "completed");
    const x = api(() => ({ ok: false, status: 400, data: { error: { code: "VALIDATION_ERROR", details: [{ code: "too_old", path: ["occurredAt"] }] } } }));
    const r = await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
    expect(r.issues.map((i) => i.code)).toEqual([STATUS_QUEUE_EXPIRED]);
  });

  it("clock set back BEFORE the tap: local checks can't see it, the server's too_old is final (no bypass)", async () => {
    await enq("j1", "completed");
    const x = api(() => windowReject("too_old"));
    await replayStatusQueue({ api: x, session: A, now });
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(1);
    expect("occurredAt" in x.calls[0]).toBe(true);
  });
});

describe("Security #64 N-A: an unreadable queue index fails closed", () => {
  const unreadable = [
    ["invalid JSON", "{not json"],
    ["a JSON object", JSON.stringify({ k: 1 })],
    ["a JSON string", JSON.stringify("prism_status_queue_x")],
    ['JSON null', 'null'],
    ["a JSON number", "42"],
  ];
  it.each(unreadable)("%s: enqueue rejects, writes no queue value and leaves the index as it was", async (_l, raw) => {
    SecureStore.__mem.set(INDEX, raw);
    await expect(enq("j1", "in_progress")).rejects.toThrow();
    expect(SecureStore.__mem.has(statusQueueKey(A))).toBe(false);
    expect(SecureStore.__mem.get(INDEX)).toBe(raw);
    expect(SecureStore.__mem.has(BAK)).toBe(false);
  });

  it("an unreadable index never overwrites existing queues of other owners", async () => {
    await enq("j1", "in_progress");
    const before = SecureStore.__mem.get(statusQueueKey(A));
    SecureStore.__mem.set(INDEX, "[broken");
    await expect(enqueueStatusAction({ owner: A2, jobId: "j2", status: "completed", now: clock })).rejects.toThrow();
    expect(SecureStore.__mem.has(statusQueueKey(A2))).toBe(false);
    expect(SecureStore.__mem.get(statusQueueKey(A))).toBe(before);
    expect(SecureStore.__mem.get(INDEX)).toBe("[broken");
  });

  it("an index read that throws (storage fault) fails closed too", async () => {
    const st = {
      getItem: async (k) => { if (k === INDEX) throw new Error("keystore"); return SecureStore.__mem.has(k) ? SecureStore.__mem.get(k) : null; },
      setItem: async (k, v) => { SecureStore.__mem.set(k, v); },
      removeItem: async (k) => { SecureStore.__mem.delete(k); },
    };
    await expect(enqueueStatusAction({ owner: A, jobId: "j1", status: "in_progress", now: clock, storage: st })).rejects.toThrow();
    expect(SecureStore.__mem.size).toBe(0);
  });
});

describe("Security #64 N-B: backup index", () => {
  it("the backup mirrors the primary index", async () => {
    await enq("j1", "in_progress");
    await enqueueStatusAction({ owner: A2, jobId: "j2", status: "completed", now: clock });
    expect(JSON.parse(SecureStore.__mem.get(BAK))).toEqual([statusQueueKey(A), statusQueueKey(A2)]);
    expect(SecureStore.__mem.get(BAK)).toBe(SecureStore.__mem.get(INDEX));
  });

  it("a corrupted primary index: the wipe still finds and deletes every queue through the backup", async () => {
    await enq("j1", "in_progress");
    await enqueueStatusAction({ owner: A2, jobId: "j2", status: "completed", now: clock });
    SecureStore.__mem.set("prism.v1.accessToken", "tok");
    SecureStore.__mem.set(INDEX, "{corrupt");
    await wipeStatusQueues();
    expect([...SecureStore.__mem.keys()]).toEqual(["prism.v1.accessToken"]);
  });

  it("a corrupted backup: the wipe still uses the primary", async () => {
    await enq("j1", "in_progress");
    SecureStore.__mem.set(BAK, "{corrupt");
    await wipeStatusQueues();
    expect(SecureStore.__mem.size).toBe(0);
  });

  it("if the backup write fails, the queue value is not written (backup stays ahead of the value)", async () => {
    const st = {
      getItem: async (k) => (SecureStore.__mem.has(k) ? SecureStore.__mem.get(k) : null),
      setItem: async (k, v) => { if (k === BAK) throw new Error("disk"); SecureStore.__mem.set(k, v); },
      removeItem: async (k) => { SecureStore.__mem.delete(k); },
    };
    await expect(enqueueStatusAction({ owner: A, jobId: "j1", status: "in_progress", now: clock, storage: st })).rejects.toThrow();
    expect(SecureStore.__mem.has(statusQueueKey(A))).toBe(false);
  });
});

describe("PR #73 Security L-1: no_inventory_required kept with a queued completion", () => {
  it("stored only for a completion with strict true; replayed on /complete with occurredAt", async () => {
    const c = await enq("507f1f77bcf86cd799439011", "completed", { noInventoryRequired: true });
    expect(c.noInventoryRequired).toBe(true);
    expect((await readStatusQueue(A))[0].noInventoryRequired).toBe(true);
    const seen = [];
    const v1 = createV1Api(async (path, init) => {
      seen.push({ path, body: JSON.parse(init.body) });
      return { ok: true, status: 200, text: async () => "{}", headers: { get: () => null } };
    });
    await replayStatusQueue({ api: v1, session: A, now });
    expect(seen).toEqual([{ path: "/v1/jobs/507f1f77bcf86cd799439011/complete", body: { occurredAt: c.occurredAt, no_inventory_required: true } }]);
  });

  it.each([["the string 'true'", "true"], [1, 1], ["false", false], ["undefined", undefined]])("%s is not stored", async (_l, v) => {
    await enq("j1", "completed", { noInventoryRequired: v });
    expect((await readStatusQueue(A))[0].noInventoryRequired).toBeUndefined();
    expect(JSON.parse(SecureStore.__mem.get(statusQueueKey(A))).a[0].i).toBeUndefined();
  });

  it("a non-completion never stores it", async () => {
    await enq("j1", "in_progress", { noInventoryRequired: true });
    expect((await readStatusQueue(A))[0].noInventoryRequired).toBeUndefined();
  });

  it("a completion without the override replays exactly as before (no no_inventory_required key)", async () => {
    await enq("j1", "completed");
    const x = api();
    await replayStatusQueue({ api: x, session: A, now });
    expect("no_inventory_required" in x.calls[0]).toBe(false);
  });

  it("kept across a retryable failure and on the one in_future re-send without occurredAt", async () => {
    await enq("j1", "completed", { noInventoryRequired: true });
    let n = 0;
    const x = api(() => { n += 1; return n === 1 ? { ok: false, status: 503, data: {} } : n === 2 ? windowReject("in_future") : ok; });
    await replayStatusQueue({ api: x, session: A, now });
    expect((await readStatusQueue(A))[0].noInventoryRequired).toBe(true);
    await replayStatusQueue({ api: x, session: A, now });
    expect(x.calls).toHaveLength(3);
    expect(x.calls[2].no_inventory_required).toBe(true);
    expect("occurredAt" in x.calls[2]).toBe(false);
  });

  it("replayJobStatus sends no_inventory_required only for strict true", async () => {
    const seen = [];
    const v1 = createV1Api(async (path, init) => {
      seen.push(JSON.parse(init.body));
      return { ok: true, status: 200, text: async () => "{}", headers: { get: () => null } };
    });
    await v1.replayJobStatus("j1", { status: "completed", no_inventory_required: "true" });
    await v1.replayJobStatus("j1", { status: "completed", no_inventory_required: true });
    expect(seen).toEqual([{}, { no_inventory_required: true }]);
  });
});
