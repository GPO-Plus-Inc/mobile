jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
import AsyncStorage from "@react-native-async-storage/async-storage";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { processQueue, createOperation, PARK_MS, ACTIVITY_NOTE_MAX_TRIES } from "@/api/offlineQueue";
import { clearJobCaches } from "@/api/offlineStorage";
import { readCachedJobDetail, writeCachedJobDetail, MAX_CACHED_JOB_DETAILS, jobDetailCacheKey } from "@/utils/jobDetailCache";
import { bumpSessionEpoch, getSessionEpoch } from "@/utils/sessionReset";
import { beginLocalWipe, endLocalWipe } from "@/utils/wipeGate";
import { OfflineBanner, formatLastUpdated, pendingSyncLabel, OFFLINE_TEXT, SAVED_COPY_TEXT } from "@/components/OfflineBanner";
import { OFFLINE_STATUS_QUEUE_ENABLED, offlineStatusQueueEnabled } from "@/utils/featureLocks";
import { syncIssueMessage, issuesFromDropped } from "@/api/offlineQueueStore";
import { pendingCountOf } from "@/hooks/usePendingSyncCount";

const owner = { user_id: "u1", org_id: "o1" };
const A = { userId: "u1", orgId: "o1", origin: "https://api.example" };
const B = { userId: "u2", orgId: "o1", origin: "https://api.example" };
const deps = { now: () => 1000 };
const textOf = (tree) => JSON.stringify(tree.toJSON());

beforeEach(() => AsyncStorage.clear());

describe("job detail cache", () => {
  it("is bound to the owner and survives a reload", async () => {
    await writeCachedJobDetail(A, "j1", { job: { id: "j1" } }, { now: 0 });
    expect((await readCachedJobDetail(A, "j1")).data.job.id).toBe("j1");
    expect(await readCachedJobDetail(B, "j1")).toBeNull();
    expect(await readCachedJobDetail({ ...A, origin: "https://other" }, "j1")).toBeNull();
  });
  it("keeps at most MAX_CACHED_JOB_DETAILS per owner, oldest evicted", async () => {
    for (let i = 0; i <= MAX_CACHED_JOB_DETAILS; i++) await writeCachedJobDetail(A, "j" + i, { job: { id: i } });
    expect(await readCachedJobDetail(A, "j0")).toBeNull();
    expect(await readCachedJobDetail(A, "j" + MAX_CACHED_JOB_DETAILS)).not.toBeNull();
    expect(MAX_CACHED_JOB_DETAILS).toBe(40);
  });
  it("is wiped with the job-list caches (sign-out / account switch)", async () => {
    await writeCachedJobDetail(A, "j1", { job: {} });
    await AsyncStorage.setItem("settings", "x");
    await clearJobCaches();
    expect(await readCachedJobDetail(A, "j1")).toBeNull();
    expect(await AsyncStorage.getItem("settings")).toBe("x");
  });
  it("writes nothing during a wipe or after the session changed", async () => {
    beginLocalWipe();
    expect(await writeCachedJobDetail(A, "j1", { job: {} })).toBe(false);
    endLocalWipe();
    const epoch = getSessionEpoch();
    bumpSessionEpoch();
    expect(await writeCachedJobDetail(A, "j1", { job: {} }, { epoch })).toBe(false);
    expect(await AsyncStorage.getItem(jobDetailCacheKey(A, "j1"))).toBeNull();
  });
});

describe("banners and badge", () => {
  it("render fixed text only when offline, on a saved copy, or with pending work", () => {
    let t;
    act(() => { t = renderer.create(<OfflineBanner offline={false} fromCache={false} pendingCount={0} />); });
    expect(t.toJSON()).toBeNull();
    const now = new Date(10 * 60000);
    act(() => { t.update(<OfflineBanner offline fromCache lastUpdated={new Date(0)} pendingCount={3} now={now} />); });
    const s = textOf(t);
    expect(s).toContain(OFFLINE_TEXT);
    expect(s).toContain(SAVED_COPY_TEXT);
    expect(s).toContain("Last updated 10 min ago");
    expect(s).toContain("3 changes waiting to sync");
  });
  it("labels", () => {
    expect(pendingSyncLabel(1)).toBe("1 change waiting to sync");
    expect(pendingSyncLabel(0)).toBeNull();
    expect(formatLastUpdated(null)).toBeNull();
    expect(pendingCountOf([{ type: "time_tracking" }, { type: "checklist_update" }])).toBe(1);
  });
});

describe("status changes never ride the general queue", () => {
  it("the flag is OFF by default", () => {
    expect(OFFLINE_STATUS_QUEUE_ENABLED).toBe(false);
    expect(offlineStatusQueueEnabled()).toBe(false);
  });
  it("a stray queued_job_status op is dropped unsent", async () => {
    const calls = [];
    const a = { updateJobStatus: async () => calls.push(1), completeJob: async () => calls.push(1), replayJobStatus: async () => calls.push(1) };
    const op = createOperation({ type: "queued_job_status", data: { jobId: "j1", status: "in_progress" } }, 0, owner);
    const r = await processQueue({ ops: [op], api: a, deps, session: owner });
    expect(calls).toEqual([]);
    expect(r.dropped).toHaveLength(1);
  });
});

describe("line items", () => {
  const upd = createOperation({ type: "line_item_update", data: { jobId: "j1", lineItemId: "l1", quantity: 3 } }, 0, owner);
  const rem = createOperation({ type: "line_item_remove", data: { jobId: "j1", lineItemId: "l2" } }, 0, owner);
  it("always send the op's Idempotency-Key", async () => {
    const seen = [];
    const a = {
      updateLineItem: async (j, b, o) => { seen.push(["u", b.quantity, o.idempotencyKey]); return { ok: true, status: 200, data: {} }; },
      deleteLineItem: async (j, id, o) => { seen.push(["d", id, o.idempotencyKey]); return { ok: true, status: 204, data: {} }; },
    };
    const r = await processQueue({ ops: [upd, rem], api: a, deps, session: owner });
    expect(r.done).toHaveLength(2);
    expect(seen).toEqual([["u", 3, upd.idempotencyKey], ["d", "l2", rem.idempotencyKey]]);
  });
  it("a removal of a line that is already gone (404) is done", async () => {
    const a = { deleteLineItem: async () => ({ ok: false, status: 404, data: { errorCode: "NOT_FOUND" } }) };
    const r = await processQueue({ ops: [rem], api: a, deps, session: owner });
    expect(r.done).toHaveLength(1);
  });
  it("409 JOB_CLOSED is surfaced as a sync issue, never re-sent", async () => {
    const a = { updateLineItem: async () => ({ ok: false, status: 409, data: { errorCode: "JOB_CLOSED" } }) };
    const r = await processQueue({ ops: [upd], api: a, deps, session: owner });
    expect(r.remaining).toEqual([]);
    expect(syncIssueMessage(r.dropped[0].reason, 409)).toMatch(/already closed/);
  });
});

describe("activity notes on the unserved route", () => {
  it("a 404 parks the note (kept, retried later, not reported yet); it never blocks the job", async () => {
    const note = createOperation({ type: "activity_log", data: { jobId: "j1", activityType: "note", description: "x" } }, 0, owner);
    const tick = createOperation({ type: "checklist_update", data: { jobId: "j1", items: [] } }, 0, owner);
    const a = {
      createActivity: async () => ({ ok: false, status: 404, data: {} }),
      putChecklist: async () => ({ ok: true, status: 200, data: {} }),
    };
    const r = await processQueue({ ops: [note, tick], api: a, deps, session: owner });
    expect(r.dropped).toEqual([]);
    expect(r.parked.map((o) => o.id)).toEqual([note.id]);
    expect(r.remaining[0]).toMatchObject({ id: note.id, parked: true, nextAttemptAt: 1000 + PARK_MS });
    expect(r.done.map((d) => d.op.id)).toEqual([tick.id]);
    const again = await processQueue({ ops: r.remaining.map((o) => ({ ...o, nextAttemptAt: 0 })), api: a, deps, session: owner });
    expect(again.parked).toEqual([]);
    expect(again.remaining).toHaveLength(1);
    expect(again.dropped).toEqual([]);
  });
  it("QA #61 L-1: bounded. After ACTIVITY_NOTE_MAX_TRIES 404s the note is removed (slot and badge freed) with ONE fixed issue", async () => {
    expect(ACTIVITY_NOTE_MAX_TRIES).toBe(4);
    let ops = [createOperation({ type: "activity_log", data: { jobId: "j1", activityType: "note", description: "x" } }, 0, owner)];
    const a = { createActivity: async () => ({ ok: false, status: 404, data: {} }) };
    const issues = [];
    for (let i = 1; i <= ACTIVITY_NOTE_MAX_TRIES; i++) {
      const r = await processQueue({ ops: ops.map((o) => ({ ...o, nextAttemptAt: 0 })), api: a, deps, session: owner });
      issues.push(...issuesFromDropped(r.dropped, owner, 0));
      ops = r.remaining;
      if (i < ACTIVITY_NOTE_MAX_TRIES) expect(ops).toHaveLength(1);
    }
    expect(ops).toEqual([]);
    expect(pendingCountOf(ops)).toBe(0);
    expect(issues.map((i) => i.code)).toEqual(["ACTIVITY_NOTE_NOT_SENT"]);
    expect(syncIssueMessage("ACTIVITY_NOTE_NOT_SENT", 404)).toBe("An activity note couldn't be sent to the server after several tries, so it was removed from this phone.");
    // and nothing more is ever sent for it
    const calls = [];
    await processQueue({ ops, api: { createActivity: async () => { calls.push(1); return { ok: false, status: 404, data: {} }; } }, deps, session: owner });
    expect(calls).toEqual([]);
  });
});
