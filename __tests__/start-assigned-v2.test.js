// start-assigned v2: Security N1/N2, status normalization, assignee-only Start,
// 409 NOT_CLOCKED_IN (live and queued replay).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () =>
  new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }),
);
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return {
    ...actual,
    v1: { ...actual.v1, headMe: jest.fn(async () => ({ status: 200 })), updateJobStatus: jest.fn() },
  };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { router } from "expo-router";
import { v1 } from "../src/api/v1";
import { getStatusActions, isJobAssignee, jobAssigneeIds, normalizeJobStatus } from "../src/utils/jobStatusActions";
import {
  queryClockStatus,
  clockedOutSession,
  clockInStatus,
  CLOCK_IN,
  CLOCK_OUT,
  CLOCK_UNKNOWN,
} from "../src/utils/workSession";
import { isNotClockedInResult, CLOCK_IN_PROMPT } from "../src/utils/clockInPrompt";
import { useJobActions } from "../src/hooks/useJobActions";
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { createOperation, processQueue, notClockedInDrops } from "../__fixtures__/ownedQueue"; // #29: replay needs a bound session; the fixture binds one
import { useAuthStore } from "../src/utils/auth/store";
import { OFFLINE_STORAGE_KEYS } from "../src/api/offlineStorage";

const SESSION = {
  isClockedIn: true, lunchActive: false, breakActive: false,
  totalSecondsToday: 60, lunchSecondsToday: 0, restSecondsToday: 0, breaksToday: [],
};
// Start visibility now also needs a role that may start (canStartJob, #29): default to a technician.
const startLabel = (j, ctx) => getStatusActions(j, null, () => {}, { role: "Technician", ...ctx }).map((a) => a.label);

describe("status is matched after trim + lowercase", () => {
  it.each(["Assigned", "ASSIGNED", "  assigned ", "Pending", "Scheduled"])("%j shows Start Job", (st) => {
    const j = { id: "j", status: st, assigned_technician: { id: "u1" } };
    expect(startLabel(j, { userId: "u1" })).toEqual(["Start Job"]);
  });
  it("in_progress and completed also match any case", () => {
    const base = { id: "j", assigned_technician: { id: "u1" } };
    expect(startLabel({ ...base, status: "In_Progress" }, { userId: "u1" })).toEqual(["Complete Job", "Pause Job"]);
    expect(startLabel({ ...base, status: " Completed" }, { userId: "u1" })).toEqual(["Restart Job"]);
  });
  it("non-strings are not a status", () => {
    expect(normalizeJobStatus(undefined)).toBe("");
    expect(normalizeJobStatus(5)).toBe("");
    expect(startLabel({ id: "j", status: null, assigned_technician: { id: "u1" } }, { userId: "u1" })).toEqual([]);
  });
});

describe("Start is shown only to an assignee of the job (by user id, for a role that may start)", () => {
  const j = { id: "j", status: "assigned", assigned_technician: { id: "tech-1", name: "Terry" } };
  it("the assignee sees Start Job", () => {
    expect(startLabel(j, { userId: "tech-1" })).toEqual(["Start Job"]);
    expect(isJobAssignee(j, "tech-1")).toBe(true);
  });
  it("a different technician does not", () => {
    expect(startLabel(j, { userId: "tech-2" })).toEqual([]);
  });
  it("a DSD Driver who is not assigned does not", () => {
    expect(startLabel(j, { userId: "driver-9", role: "DSD Driver" })).toEqual([]);
  });
  it("a DSD Driver who IS the assignee does", () => {
    expect(startLabel({ ...j, assigned_technician: { id: "driver-9" } }, { userId: "driver-9", role: "DSD Driver" })).toEqual(["Start Job"]);
  });
  it("fails closed when the user id or the assignees are missing", () => {
    expect(startLabel(j, {})).toEqual([]);
    expect(startLabel(j, undefined)).toEqual([]);
    expect(startLabel(j, { userId: null })).toEqual([]);
    expect(startLabel(j, { userId: "" })).toEqual([]);
    expect(startLabel({ ...j, assigned_technician: null }, { userId: "tech-1" })).toEqual([]);
    expect(startLabel({ ...j, assigned_technician: { name: "x" } }, { userId: "tech-1" })).toEqual([]);
    expect(startLabel({ id: "j", status: "assigned" }, { userId: "tech-1" })).toEqual([]);
    expect(jobAssigneeIds({})).toEqual([]);
  });
  it("ids compare as strings and a list of assignees is accepted", () => {
    expect(isJobAssignee({ assigned_technician: { id: 42 } }, "42")).toBe(true);
    expect(isJobAssignee({ assignees: [{ id: "a" }, "b"] }, "b")).toBe(true);
    expect(isJobAssignee({ assignees: [{ id: "a" }] }, "c")).toBe(false);
  });
  it("Restart (a start) follows the same rule; Complete and Pause are unchanged", () => {
    const done = { ...j, status: "completed" };
    expect(startLabel(done, { userId: "tech-1" })).toEqual(["Restart Job"]);
    expect(startLabel(done, { userId: "tech-2" })).toEqual([]);
    expect(startLabel({ ...j, status: "in_progress" }, { userId: "tech-2" })).toEqual(["Complete Job", "Pause Job"]);
  });
});

describe("N2: a failed work-session refetch resets the cached clocked-in state to unknown", () => {
  it("seeded true, refetch fails: not clocked in for Start, GPS and Home", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["work-status"], SESSION);
    const observer = new QueryObserver(client, {
      queryKey: ["work-status"],
      queryFn: async () => { throw new Error("Failed to load work status"); },
      retry: false,
      staleTime: 0,
    });
    expect(queryClockStatus(observer.getCurrentResult())).toBe(CLOCK_IN); // before: cached true
    await observer.refetch();
    const res = observer.getCurrentResult();
    expect(res.isError).toBe(true);
    expect(res.data).toEqual(SESSION); // react-query keeps the stale body...
    expect(queryClockStatus(res)).toBe(CLOCK_UNKNOWN); // ...the app does not trust it
    expect(queryClockStatus(res) === CLOCK_IN).toBe(false); // GPS / isClockedIn path
  });
  it("a later success trusts the body again; a bad body stays unknown", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ok = new QueryObserver(client, { queryKey: ["a"], queryFn: async () => SESSION, retry: false });
    await ok.refetch();
    expect(queryClockStatus(ok.getCurrentResult())).toBe(CLOCK_IN);
    const bad = new QueryObserver(client, { queryKey: ["b"], queryFn: async () => ({ success: false, message: "Unauthorized" }), retry: false });
    await bad.refetch();
    expect(queryClockStatus(bad.getCurrentResult())).toBe(CLOCK_UNKNOWN);
  });
});

describe("useJobActions", () => {
  let actions;
  let alertSpy;
  const job = { id: "j1", status: "assigned" };
  function Harness({ controls, fetchJobDetail }) {
    actions = useJobActions(job, fetchJobDetail, controls);
    return null;
  }
  async function start(controls, fetchJobDetail = jest.fn(async () => {})) {
    await act(async () => { renderer.create(<Harness controls={controls} fetchJobDetail={fetchJobDetail} />); });
    await act(async () => { await actions.updateJobStatus("in_progress"); });
    return fetchJobDetail;
  }
  beforeEach(() => {
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    v1.updateJobStatus.mockReset();
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([403, 404, 409, 422])("N1: a rejected start (%s) refetches the job and the work session once, with no retry", async (status) => {
    v1.updateJobStatus.mockResolvedValue({ ok: false, status, data: { error: "no", errorCode: "X" } });
    const refetchWorkStatus = jest.fn();
    const fetchJobDetail = await start({ clockStatus: CLOCK_IN, isClockedIn: true, refetchWorkStatus });
    expect(v1.updateJobStatus).toHaveBeenCalledTimes(1);
    expect(fetchJobDetail).toHaveBeenCalledTimes(1);
    expect(refetchWorkStatus).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledTimes(1);
  });
  it("N1: other failures (500) do not refetch", async () => {
    v1.updateJobStatus.mockResolvedValue({ ok: false, status: 500, data: { error: "boom" } });
    const fetchJobDetail = await start({ clockStatus: CLOCK_IN, isClockedIn: true });
    expect(fetchJobDetail).not.toHaveBeenCalled();
  });
  it("N2: unknown state blocks Start (no request); only an explicit 'in' goes through", async () => {
    await start({ clockStatus: CLOCK_UNKNOWN });
    expect(v1.updateJobStatus).not.toHaveBeenCalled();
    await start({}); // boolean not given: unknown, never clocked in
    expect(v1.updateJobStatus).not.toHaveBeenCalled();
  });

  it("409 NOT_CLOCKED_IN: marks clocked out, refetches job + work session, shows the clock-in prompt, no retry, no queueing", async () => {
    v1.updateJobStatus.mockResolvedValue({ ok: false, status: 409, data: { error: "You are not clocked in.", errorCode: "NOT_CLOCKED_IN" } });
    const markClockedOut = jest.fn();
    const refetchWorkStatus = jest.fn();
    const onClockInRequired = jest.fn();
    const queueChecklistUpdate = jest.fn();
    const fetchJobDetail = await start({ clockStatus: CLOCK_IN, isClockedIn: true, markClockedOut, refetchWorkStatus, onClockInRequired, queueChecklistUpdate });
    expect(v1.updateJobStatus).toHaveBeenCalledTimes(1);
    expect(markClockedOut).toHaveBeenCalledTimes(1);
    expect(fetchJobDetail).toHaveBeenCalledTimes(1);
    expect(refetchWorkStatus).toHaveBeenCalledTimes(1);
    expect(queueChecklistUpdate).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, message, buttons] = alertSpy.mock.calls[0];
    expect(title).toBe(CLOCK_IN_PROMPT.title);
    expect(message).toMatch(/clocked in/);
    expect(buttons.map((b) => b.text)).toEqual(["Not now", "Go to Home"]);
    buttons[1].onPress();
    expect(onClockInRequired).toHaveBeenCalledTimes(1); // path to clock in
  });
  it("markClockedOut sets the cached work session to clocked out", () => {
    const client = new QueryClient();
    client.setQueryData(["work-status"], SESSION);
    client.setQueryData(["work-status"], (prev) => clockedOutSession(prev));
    const next = client.getQueryData(["work-status"]);
    expect(next.isClockedIn).toBe(false);
    expect(next.totalSecondsToday).toBe(60);
    expect(clockInStatus(next)).toBe(CLOCK_OUT);
    expect(clockInStatus(clockedOutSession(undefined))).toBe(CLOCK_OUT);
  });
  it("isNotClockedInResult only matches 409 + NOT_CLOCKED_IN", () => {
    expect(isNotClockedInResult({ status: 409, data: { errorCode: "NOT_CLOCKED_IN" } })).toBe(true);
    expect(isNotClockedInResult({ status: 409, data: { errorCode: "JOB_CHANGED" } })).toBe(false);
    expect(isNotClockedInResult({ status: 422, data: { errorCode: "NOT_CLOCKED_IN" } })).toBe(false);
  });
});

describe("a queued Start that replays and gets 409 NOT_CLOCKED_IN is dropped, once, with the same key", () => {
  const nc = { ok: false, status: 409, data: { error: "You are not clocked in.", errorCode: "NOT_CLOCKED_IN" } };
  it("processQueue drops it (no retry) and notClockedInDrops finds it", async () => {
    const op = createOperation({ type: "job_status", data: { jobId: "j1", status: "in_progress" } });
    const api = { updateJobStatus: jest.fn(async () => nc) };
    const out = await processQueue({ ops: [op], api, deps: { now: () => Date.now() } });
    expect(api.updateJobStatus).toHaveBeenCalledTimes(1);
    expect(api.updateJobStatus.mock.calls[0][2]).toEqual({ idempotencyKey: op.idempotencyKey });
    expect(out.remaining).toEqual([]);
    expect(out.dropped).toHaveLength(1);
    expect(out.dropped[0]).toMatchObject({ reason: "NOT_CLOCKED_IN", status: 409 });
    expect(notClockedInDrops(out.dropped)).toHaveLength(1);
    // another 409 or another op type is not a clock-in drop
    expect(notClockedInDrops([{ op: { type: "checklist_update" }, status: 409, reason: "NOT_CLOCKED_IN" }, { op: { type: "job_status" }, status: 409, reason: "JOB_CHANGED" }])).toEqual([]);
  });
  it("only start/pause may be queued as job_status, never completed", async () => {
    const api = { updateJobStatus: jest.fn() };
    const op = createOperation({ type: "job_status", data: { jobId: "j1", status: "completed" } });
    const out = await processQueue({ ops: [op], api, deps: { now: () => Date.now() } });
    expect(api.updateJobStatus).not.toHaveBeenCalled();
    expect(out.dropped).toHaveLength(1);
  });
  it("useOfflineSync shows the clock-in prompt for it and removes the op", async () => {
    await AsyncStorage.clear();
    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    v1.updateJobStatus.mockReset();
    v1.updateJobStatus.mockResolvedValue(nc);
    // #29 owner binding: the op is owned by the signed-in user, so it replays.
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u-test", organizationId: "o-test", role: "technician" } });
    const op = createOperation({ type: "job_status", data: { jobId: "j1", status: "in_progress" } });
    await AsyncStorage.setItem(OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS, JSON.stringify([op]));
    const ref = {};
    function H() { ref.current = useOfflineSync(); return null; }
    let tree;
    await act(async () => { tree = renderer.create(<H />); });
    await act(async () => { await ref.current.syncWhenOnline(); });
    expect(v1.updateJobStatus).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls.some((c) => c[0] === CLOCK_IN_PROMPT.title)).toBe(true);
    const prompt = alertSpy.mock.calls.find((c) => c[0] === CLOCK_IN_PROMPT.title);
    prompt[2][1].onPress();
    expect(router.push).toHaveBeenCalledWith("/(tabs)/home");
    expect(JSON.parse(await AsyncStorage.getItem(OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS))).toEqual([]);
    await act(async () => { await ref.current.syncWhenOnline(); });
    expect(v1.updateJobStatus).toHaveBeenCalledTimes(1); // never replayed again
    act(() => tree.unmount());
    jest.restoreAllMocks();
  });
});
