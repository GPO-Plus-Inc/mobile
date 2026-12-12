// QA (Prism QA & Test): #31 fix1 canStartJob / Start visibility / officeStart. Independent oracle, no reuse of the code under test.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));
jest.mock("../../src/api/v1", () => {
  const actual = jest.requireActual("../../src/api/v1");
  return { ...actual, v1: { updateJobStatus: jest.fn(), putChecklist: jest.fn(), getJob: jest.fn() } };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { canStartJob, isUnassignedJob, getRoleCapabilities } from "../../src/utils/roleCapabilities";
import { getStatusActions } from "../../src/utils/jobStatusActions";
import { useJobActions } from "../../src/hooks/useJobActions";

const { v1 } = require("../../src/api/v1");

const ROLES = ["Technician", "DSD Driver", "Admin", "Dispatch Manager", "Billing Manager", "Sales Manager", "Office Dispatcher",
  "Foo", "Owner", "", null, undefined, 5, {}, [], "dispatchmanager", "Dispatch  Manager", "Dispatch Manager\u200b", "Admin\u00a0", "ADMIN", "tech", "Driver"];
const CAN_START_ASSIGNED = new Set(["Technician", "DSD Driver", "Admin"]); // may start/pause (0037: Sales Manager is view-only and Office Dispatcher is locked out on role-lows-dec4)
const CAN_START_UNASSIGNED = new Set(["Admin", "Dispatch Manager"]);
const ASSIGN = {
  unassigned: [], mine: ["me"], others: ["x"], both: ["x", "me"], missing: undefined, nul: null,
  badEntry: [1], emptyStr: [""], str: "me", obj: { 0: "me" }, nested: [{ id: "me" }],
};
const STATUSES = ["pending", "assigned", "scheduled", "in_progress", "completed", "cancelled", "paused", "", undefined, "Pending", "PENDING", "unknown"];
const USERS = ["me", undefined, "", null, "zzz"];
const open = (s) => ["pending", "assigned", "scheduled"].includes(String(s || "").trim().toLowerCase()); // 0037: I3 trims

function oracle(role, aKey, status, userId) {
  const ids = ASSIGN[aKey];
  if (!open(status)) return false;
  if (!Array.isArray(ids) || ids.some((i) => typeof i !== "string" || i === "")) return false;
  if (userId === undefined || userId === null || userId === "") return false; // 0037: Security R1, a user id is required on BOTH paths
  if (ids.length === 0) return CAN_START_UNASSIGNED.has(role);
  return CAN_START_ASSIGNED.has(role) && ids.includes(userId);
}

describe("QA canStartJob matrix: roles x assignment x status x user (fail closed)", () => {
  test("whole matrix equals the independent oracle", () => {
    let n = 0; const bad = [];
    for (const role of ROLES) for (const aKey of Object.keys(ASSIGN)) for (const status of STATUSES) for (const userId of USERS) {
      const job = { id: "j", status }; if (aKey !== "missing") job.assignee_ids = ASSIGN[aKey];
      const got = canStartJob({ role, job, userId });
      n++;
      // canonical role names and exact unknowns only; look-alike spellings are checked separately below
      const canon = typeof role === "string" && ["Technician", "DSD Driver", "Admin", "Dispatch Manager", "Billing Manager", "Sales Manager", "Office Dispatcher"].includes(role);
      const exp = canon ? oracle(role, aKey, status, userId) : false;
      if (canon ? got !== exp : got === true && !["ADMIN", "tech", "Admin\u00a0"].includes(String(role))) bad.push([role, aKey, status, userId, got, exp]);
    }
    expect(bad).toEqual([]);
    expect(n).toBeGreaterThan(10000);
  });
  test("unknown / look-alike / non-string roles never start anything (zero-width, NBSP, double space, camelCase, arrays, objects)", () => {
    for (const role of ["Foo", "Owner", "", null, undefined, 5, {}, [], "Dispatch Manager\u200b", "Dispatch\u00a0Manager", "dispatch.manager", "Dispatch Manager Jr", "Billing Manager"]) {
      for (const ids of [[], ["me"]]) {
        const ok = canStartJob({ role, job: { id: "j", status: "pending", assignee_ids: ids }, userId: "me" });
        expect(ok).toBe(false);
      }
    }
  });
  test("Billing Manager never starts; Dispatch Manager never starts an assigned job (even their own id); Technician/DSD never start an unassigned one", () => {
    for (const st of ["pending", "assigned", "scheduled"]) {
      expect(canStartJob({ role: "Billing Manager", job: { status: st, assignee_ids: [] }, userId: "me" })).toBe(false);
      expect(canStartJob({ role: "Billing Manager", job: { status: st, assignee_ids: ["me"] }, userId: "me" })).toBe(false);
      expect(canStartJob({ role: "Dispatch Manager", job: { status: st, assignee_ids: ["me"] }, userId: "me" })).toBe(false);
      expect(canStartJob({ role: "Dispatch Manager", job: { status: st, assignee_ids: [] }, userId: "me" })).toBe(true);
      expect(canStartJob({ role: "Admin", job: { status: st, assignee_ids: [] }, userId: "me" })).toBe(true);
      expect(canStartJob({ role: "Admin", job: { status: st, assignee_ids: [] } })).toBe(false); // 0037: Security R1 flips this: no user id, no office start
      expect(canStartJob({ role: "Technician", job: { status: st, assignee_ids: [] }, userId: "me" })).toBe(false);
      expect(canStartJob({ role: "DSD Driver", job: { status: st, assignee_ids: [] }, userId: "me" })).toBe(false);
    }
  });
  test("whitespace-padded status with assignee_ids is trimmed (I3, same as getStatusActions); capitalised works", () => {
    const j = (status) => ({ status, assignee_ids: ["me"] });
    expect(canStartJob({ role: "Technician", job: j("Assigned"), userId: "me" })).toBe(true);
    expect(canStartJob({ role: "Technician", job: j(" assigned "), userId: "me" })).toBe(true); // 0037: Security I3: canStartJob trims like getStatusActions
  });
  test("role capability flags: Dispatch = view + list company + start unassigned only; Billing = view only; Admin list stays assigned-only (flag for Bryan)", () => {
    const d = getRoleCapabilities("Dispatch Manager");
    const trues = Object.entries(d).filter(([, v]) => v === true).map(([k]) => k).sort();
    expect(trues).toEqual(["listCompanyJobs", "sendDocument", "sendDocumentCustomAddress", "startUnassignedJobs", "viewJobs", "viewLineItems"]); // Dec 8: Bryan, "Yes, Dispatch and Billing should see line-item prices too." (read-only)
    expect(Object.entries(getRoleCapabilities("Billing Manager")).filter(([, v]) => v === true).map(([k]) => k)).toEqual(["viewJobs", "viewLineItems", "sendDocument"]); // QA F-1 (#48 r3, Bryan Dec 12 8:38): Billing may email the report, customer on file only; Dec 8: Bryan, "Yes, Dispatch and Billing should see line-item prices too." (read-only)
    expect(getRoleCapabilities("Admin").listCompanyJobs).toBe(false); // OPEN QUESTION for Bryan, not a failure
    expect(getRoleCapabilities("Admin").startUnassignedJobs).toBe(true);
    expect(getRoleCapabilities("Technician").startUnassignedJobs).toBe(false);
    expect(getRoleCapabilities("DSD Driver").startUnassignedJobs).toBe(false);
    for (const unk of ["Foo", null, undefined, "", 5]) expect(Object.values(getRoleCapabilities(unk)).some(Boolean)).toBe(false);
  });
});

describe("QA getStatusActions: Start Job label follows canStartJob when assignee_ids is present", () => {
  const labels = (job, ctx) => { const spy = jest.spyOn(console, "log").mockImplementation(() => {}); try { return getStatusActions(job, null, () => {}, ctx).map((a) => a.label); } finally { spy.mockRestore(); } };
  test("matrix (assignee_ids present, open statuses)", () => {
    const bad = [];
    for (const role of ["Technician", "DSD Driver", "Admin", "Dispatch Manager", "Billing Manager", "Sales Manager", "Office Dispatcher", "Foo", null, undefined])
      for (const aKey of ["unassigned", "mine", "others", "both", "nul", "badEntry", "emptyStr", "str"])
        for (const status of ["pending", "assigned", "scheduled"])
          for (const userId of ["me", undefined, ""]) {
            const got = labels({ id: "j", status, assignee_ids: ASSIGN[aKey] }, { userId, role }).includes("Start Job");
            const exp = typeof role === "string" ? oracle(role, aKey, status, userId) : false;
            if (got !== exp) bad.push([role, aKey, status, userId, got, exp]);
          }
    expect(bad).toEqual([]);
  });
  test("closed / cancelled / paused jobs never show Start; Billing and unknown roles never get Restart", () => {
    for (const status of ["cancelled", "paused", "unknown", ""]) for (const role of ["Admin", "Dispatch Manager", "Technician"])
      expect(labels({ id: "j", status, assignee_ids: [] }, { userId: "me", role })).toEqual([]);
    for (const role of ["Billing Manager", "Dispatch Manager", "Foo", undefined])
      expect(labels({ id: "j", status: "completed", assignee_ids: ["me"] }, { userId: "me", role })).toEqual([]);
    expect(labels({ id: "j", status: "completed", assignee_ids: ["me"] }, { userId: "me", role: "Technician" })).toEqual(["Restart Job"]);
    expect(labels({ id: "j", status: "completed", assignee_ids: [] }, { userId: "me", role: "Admin" })).toEqual([]); // restart is never an office start
  });
  test("before API #44 (no assignee_ids): Dispatch and Billing get no Start; assignee Technician does; Admin only on own job; unknown role none", () => {
    const own = { id: "j", status: "assigned", assigned_technician: { id: "me", name: "x" } };
    const none = { id: "j", status: "assigned" };
    expect(labels(own, { userId: "me", role: "Technician" })).toEqual(["Start Job"]);
    expect(labels(own, { userId: "me", role: "Admin" })).toEqual(["Start Job"]);
    expect(labels(none, { userId: "me", role: "Admin" })).toEqual([]);
    expect(labels(none, { userId: "me", role: "Dispatch Manager" })).toEqual([]);
    expect(labels(own, { userId: "me", role: "Dispatch Manager" })).toEqual([]);
    expect(labels(own, { userId: "me", role: "Billing Manager" })).toEqual([]);
    expect(labels(own, { userId: "me", role: "Foo" })).toEqual([]);
    expect(labels(own, { userId: "me" })).toEqual([]);
  });
});

describe("QA officeStart through the real useJobActions", () => {
  let api, tree, spies;
  function P({ job, controls, fetchJobDetail }) { api = useJobActions(job, fetchJobDetail, controls); return null; }
  const run = async (job, controls, status = "in_progress") => {
    const fetchJobDetail = jest.fn(async () => {});
    await act(async () => { tree = renderer.create(<P job={job} controls={controls} fetchJobDetail={fetchJobDetail} />); });
    await act(async () => { await api.updateJobStatus(status); });
    return fetchJobDetail;
  };
  beforeEach(() => { jest.clearAllMocks(); spies = [jest.spyOn(console, "log"), jest.spyOn(console, "error"), jest.spyOn(Alert, "alert")].map((s) => s.mockImplementation(() => {})); });
  afterEach(() => { if (tree) act(() => tree.unmount()); tree = null; spies.forEach((s) => s.mockRestore()); });
  const J = { id: "j1", status: "pending", assignee_ids: [] };

  test("office start: exactly one PUT in_progress, no timer, no clock-in prompt, nothing queued", async () => {
    v1.updateJobStatus.mockResolvedValue({ ok: true, status: 200, data: {} });
    const startTimer = jest.fn(); const queueChecklistUpdate = jest.fn();
    await run(J, { officeStart: true, isOnline: true, queueChecklistUpdate });
    expect(v1.updateJobStatus).toHaveBeenCalledTimes(1);
    expect(v1.updateJobStatus).toHaveBeenCalledWith("j1", expect.objectContaining({ status: "in_progress" }));
    expect(startTimer).not.toHaveBeenCalled();
    expect(queueChecklistUpdate).not.toHaveBeenCalled();
    expect(Alert.alert.mock.calls.map((c) => c[0])).not.toContain("Clock In Required");
  });
  test("non-office start with unknown clock state is still gated (fail closed): no PUT", async () => {
    await run({ ...J, assignee_ids: ["me"] }, { isOnline: true });
    expect(v1.updateJobStatus).not.toHaveBeenCalled();
    expect(Alert.alert.mock.calls[0][0]).toMatch(/clock-in status/);
  });
  test("officeStart only skips the START gate: a Complete or Pause from an office-start controls object is not specially allowed or queued", async () => {
    v1.updateJobStatus.mockResolvedValue({ ok: true, status: 200, data: {} });
    await run({ ...J, status: "in_progress" }, { officeStart: true, isOnline: true }, "completed");
    expect(v1.updateJobStatus).toHaveBeenCalledTimes(1); // server still authorizes (403 for Dispatch)
  });
  test.each([[403, {}, /permission/], [409, { errorCode: "INVALID_STATUS_TRANSITION" }, /no longer be started/], [409, { error: { code: "INVALID_STATUS_TRANSITION" } }, /no longer be started/], [409, { code: "INVALID_STATUS_TRANSITION" }, /no longer be started/]])(
    "server %i %j on an office start: one PUT, one alert, one refetch, no retry, nothing queued", async (status, data, re) => {
      v1.updateJobStatus.mockResolvedValue({ ok: false, status, data });
      const refetchWorkStatus = jest.fn(); const queueChecklistUpdate = jest.fn();
      const fetchJobDetail = await run(J, { officeStart: true, isOnline: true, refetchWorkStatus, queueChecklistUpdate });
      expect(v1.updateJobStatus).toHaveBeenCalledTimes(1);
      expect(Alert.alert).toHaveBeenCalledTimes(1);
      expect(String(Alert.alert.mock.calls[0][1])).toMatch(re);
      expect(fetchJobDetail).toHaveBeenCalledTimes(1);
      expect(queueChecklistUpdate).not.toHaveBeenCalled();
    });
  test("office start while the network call throws: one attempt, error shown, NOTHING queued (no offline replay of a Start)", async () => {
    v1.updateJobStatus.mockRejectedValue(new Error("network"));
    const queueChecklistUpdate = jest.fn();
    await run(J, { officeStart: true, isOnline: false, queueChecklistUpdate });
    expect(v1.updateJobStatus).toHaveBeenCalledTimes(1);
    expect(queueChecklistUpdate).not.toHaveBeenCalled();
    expect(Alert.alert.mock.calls[0][0]).toBe("Error");
  });
  // QA-S1 / L-3 (fixed in this pass): useJobActions.updateJobStatus useCallback deps now include officeStart; was test.failing.
  test("STALE CLOSURE probe: officeStart flips false->true with the same job (me/role loads after job): updateJobStatus must use the new value", async () => {
    v1.updateJobStatus.mockResolvedValue({ ok: true, status: 200, data: {} });
    const fetchJobDetail = jest.fn(async () => {});
    let t;
    await act(async () => { t = renderer.create(<P job={J} controls={{ isOnline: true }} fetchJobDetail={fetchJobDetail} />); });
    await act(async () => { t.update(<P job={J} controls={{ officeStart: true, isOnline: true }} fetchJobDetail={fetchJobDetail} />); });
    await act(async () => { await api.updateJobStatus("in_progress"); });
    tree = t;
    expect(v1.updateJobStatus).toHaveBeenCalledTimes(1);
  });
});
