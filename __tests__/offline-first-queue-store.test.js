jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  mutateStoredOps, readStoredOps, mergeAfterReplay, enforceCaps, QueueFullError,
  issuesFromDropped, recordSyncIssues, readSyncIssues, dismissSyncIssue, syncIssueMessage,
  tryBeginReplay, endReplay, __resetQueueStoreForTests, MAX_QUEUE_OPS,
} from "@/api/offlineQueueStore";
import { replayVerdict, processQueue, createOperation, MAX_ATTEMPTS } from "@/api/offlineQueue";
import { beginLocalWipe, endLocalWipe } from "@/utils/wipeGate";
import { bumpSessionEpoch } from "@/utils/sessionReset";
import { setNetworkReachable, getNetworkState, onNetworkChange, reportRequestOutcome, __resetNetworkStateForTests } from "@/utils/networkState";

const owner = { user_id: "u1", org_id: "o1" };
const other = { user_id: "u2", org_id: "o1" };
const op = (id, type = "checklist_update", jobId = "j1") => ({ id, type, data: { jobId }, owner });

beforeEach(async () => { await AsyncStorage.clear(); __resetQueueStoreForTests(); __resetNetworkStateForTests(); });

describe("shared queue store", () => {
  it("serializes concurrent appends from two instances (no lost writes)", async () => {
    await Promise.all([mutateStoredOps((c) => [...c, op("a")]), mutateStoredOps((c) => [...c, op("b")])]);
    expect((await readStoredOps()).map((o) => o.id)).toEqual(["a", "b"]);
  });
  it("merge after replay keeps ops queued during the replay and backoff state", () => {
    const stored = [op("a"), { ...op("b"), retryCount: 0 }, op("c")];
    const out = mergeAfterReplay(stored, [op("a"), op("b")], [{ ...op("b"), retryCount: 1 }]);
    expect(out.map((o) => [o.id, o.retryCount])).toEqual([["b", 1], ["c", undefined]]);
  });
  it("writes nothing during a wipe or after a session change", async () => {
    beginLocalWipe();
    expect(await mutateStoredOps((c) => [...c, op("a")])).toBeNull();
    endLocalWipe();
    const p = mutateStoredOps((c) => [...c, op("b")]);
    bumpSessionEpoch();
    await p;
    expect(await readStoredOps()).toEqual([]);
  });
  it("caps refuse new work but trim GPS points first", () => {
    const full = Array.from({ length: MAX_QUEUE_OPS }, (_, i) => op(String(i)));
    expect(() => enforceCaps([...full, op("x")])).toThrow(QueueFullError);
    const withLoc = [{ ...op("loc", "location_update"), data: {} }, ...full.slice(1)];
    expect(enforceCaps([...withLoc, op("x")]).map((o) => o.id)).not.toContain("loc");
    expect(() => enforceCaps([op("big")], { maxBytes: 10 })).toThrow(QueueFullError);
  });
  it("one replay at a time", () => {
    expect(tryBeginReplay()).toBe(true);
    expect(tryBeginReplay()).toBe(false);
    endReplay();
    expect(tryBeginReplay()).toBe(true);
  });
});

describe("sync issues", () => {
  it("are per owner, use fixed text, skip owner mismatch, and can be dismissed", async () => {
    const dropped = [
      { op: op("a"), reason: "JOB_CHANGED", status: 409 },
      { op: op("b"), reason: "owner_mismatch" },
      { op: op("c"), reason: "http_403", status: 403 },
    ];
    const issues = issuesFromDropped(dropped, owner, 0);
    expect(issues.map((i) => i.id)).toEqual(["a", "c"]);
    expect(JSON.stringify(issues)).not.toContain("data");
    await recordSyncIssues(issues);
    expect(await readSyncIssues(other)).toEqual([]);
    expect((await readSyncIssues(owner)).length).toBe(2);
    await dismissSyncIssue("a");
    expect((await readSyncIssues(owner)).map((i) => i.id)).toEqual(["c"]);
    expect(syncIssueMessage("JOB_CHANGED", 409)).toMatch(/changed by someone else/);
    expect(syncIssueMessage("SOMETHING", 403)).toMatch(/permission/);
    expect(syncIssueMessage(undefined, 422)).toBe("The server didn't accept this change.");
  });
});

describe("replay verdicts", () => {
  const deps = { now: () => 1000 };
  const mk = (jobId) => createOperation({ type: "checklist_update", data: { jobId, items: [] } }, 0, owner);
  const apiOf = (fn) => ({ putChecklist: async (jobId) => fn(jobId), getJob: async () => ({ ok: true }) });

  it("IDEMPOTENCY_IN_PROGRESS retries with the same key", async () => {
    const r = { ok: false, status: 409, data: { errorCode: "IDEMPOTENCY_IN_PROGRESS" } };
    expect(replayVerdict(r)).toBe("retry");
    const a = mk("j1");
    const out = await processQueue({ ops: [a], api: apiOf(() => r), deps, session: owner });
    expect(out.remaining[0].idempotencyKey).toBe(a.idempotencyKey);
    expect(out.dropped).toEqual([]);
  });
  it("403 (QA #61 L-3, same rule as the status queue): that op is dropped, the rest of THAT job waits untouched, other jobs go on", async () => {
    const calls = [];
    const a1 = mk("j1");
    const a2 = mk("j1");
    const b1 = mk("j2");
    const out = await processQueue({
      ops: [a1, a2, b1],
      api: apiOf((j) => { calls.push(j); return j === "j1" ? { ok: false, status: 403, data: {} } : { ok: true, status: 200, data: {} }; }),
      deps,
      session: owner,
    });
    expect(calls).toEqual(["j1", "j2"]);
    expect(out.dropped.map((d) => [d.op.id, d.status])).toEqual([[a1.id, 403]]);
    expect(out.remaining.map((o) => o.id)).toEqual([a2.id]);
    expect(out.remaining[0]).toEqual(a2); // untouched
    expect(out.done.map((d) => d.op.id)).toEqual([b1.id]);
    expect(out.forbiddenJobs).toEqual(["j1"]);
    expect(syncIssueMessage(out.dropped[0].reason, 403)).toBe("You no longer have permission to make this change.");
  });
  it("network errors never hit the attempt cap; Retry-After is honored on 429 (main #58), not 503", async () => {
    let ops = [mk("j1")];
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) {
      const out = await processQueue({ ops: ops.map((o) => ({ ...o, nextAttemptAt: 0 })), api: apiOf(() => { throw new TypeError("Network request failed"); }), deps, session: owner });
      ops = out.remaining;
    }
    expect(ops).toHaveLength(1);
    // Main (#58): Retry-After is honored on 429 (capped at MAX_RETRY_AFTER_MS); a 503 uses the backoff.
    const out = await processQueue({ ops: [mk("j1")], api: apiOf(() => ({ ok: false, status: 429, data: {}, retryAfter: 120 })), deps, session: owner });
    expect(out.remaining[0].nextAttemptAt).toBe(1000 + 120_000);
    expect(out.rateLimited).toBe(true);
    const o503 = await processQueue({ ops: [mk("j1")], api: apiOf(() => ({ ok: false, status: 503, data: {}, retryAfter: 120 })), deps, session: owner });
    expect(o503.remaining[0].nextAttemptAt).toBeLessThan(1000 + 120_000);
    expect(o503.rateLimited).toBe(false);
  });
  it("conflicts are dropped (never re-sent) and surfaced", async () => {
    const out = await processQueue({ ops: [mk("j1")], api: apiOf(() => ({ ok: false, status: 409, data: { errorCode: "CHECKLIST_CHANGED" } })), deps, session: owner });
    expect(out.remaining).toEqual([]);
    expect(issuesFromDropped(out.dropped, owner)[0].code).toBe("CHECKLIST_CHANGED");
  });
});

describe("network state", () => {
  it("flips once per change and reports came-online", () => {
    const seen = [];
    onNetworkChange((s, info) => seen.push([s.online, info.cameOnline]));
    setNetworkReachable(false);
    setNetworkReachable(false);
    reportRequestOutcome(200);
    reportRequestOutcome(503);
    expect(seen).toEqual([[false, false], [true, true]]);
    expect(getNetworkState().online).toBe(true);
  });
});
