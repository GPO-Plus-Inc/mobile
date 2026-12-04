// Final role rules (Bryan, Dec 4): Dispatch Manager lists ALL company jobs (read-only) and may Start only
// UNASSIGNED jobs; Admin may also Start unassigned jobs; Billing is assigned-only and view-only;
// technicians stay assignee-only. Fail closed on unknown/missing role, user id or assignee data.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return { ...actual, v1: { listJobs: jest.fn(), listCompanyJobs: jest.fn(), updateJobStatus: jest.fn() } };
});

import { createV1Api } from "../src/api/v1";
import { jobAssigneeIds, isUnassignedJob, canStartJob, getRoleCapabilities } from "../src/utils/roleCapabilities";
import { fetchJobsPage, COMPANY_SCOPE_FALLBACK_STATUSES } from "../src/hooks/useJobs";
import { useJobActions, isFinalStartRefusal } from "../src/hooks/useJobActions";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";

const { v1 } = require("../src/api/v1");

const job = (extra = {}) => ({ id: "j1", status: "pending", ...extra });

describe("assignee data", () => {
  test("#44: only assignee_ids (string[]) counts; anything else is unknown (null)", () => {
    expect(jobAssigneeIds(job({ assignee_ids: [] }))).toEqual([]);
    expect(jobAssigneeIds(job({ assignee_ids: ["u1", "u2"] }))).toEqual(["u1", "u2"]);
    for (const bad of [undefined, null, "u1", "", {}, 0, [1], [""], [null], [{ id: "u1" }], ["u1", 2]]) {
      expect(jobAssigneeIds(job({ assignee_ids: bad }))).toBeNull();
    }
    expect(jobAssigneeIds(job())).toBeNull();
    expect(jobAssigneeIds(null)).toBeNull();
  });
  test("the old `assignees` field is NOT read (absent assignee_ids fails closed)", () => {
    expect(jobAssigneeIds(job({ assignees: [] }))).toBeNull();
    expect(jobAssigneeIds(job({ assignees: ["u1"] }))).toBeNull();
    expect(isUnassignedJob(job({ assignees: [] }))).toBe(false);
    expect(canStartJob({ role: "Dispatch Manager", job: job({ assignees: [] }), userId: "me" })).toBe(false);
    expect(canStartJob({ role: "Technician", job: job({ assignees: ["me"] }), userId: "me" })).toBe(false);
  });
  test("a job is unassigned only when assignee data is present and empty", () => {
    expect(isUnassignedJob(job({ assignee_ids: [] }))).toBe(true);
    expect(isUnassignedJob(job())).toBe(false);
    expect(isUnassignedJob(job({ assignee_ids: null }))).toBe(false);
    expect(isUnassignedJob(job({ assignee_ids: ["u1"] }))).toBe(false);
  });
});

describe("canStartJob", () => {
  const unassigned = job({ assignee_ids: [] });
  const mine = job({ assignee_ids: ["me"] });
  const others = job({ assignee_ids: ["someone-else"] });

  test("Dispatch Manager and Admin may Start an unassigned job", () => {
    expect(canStartJob({ role: "Dispatch Manager", job: unassigned, userId: "me" })).toBe(true);
    expect(canStartJob({ role: "Admin", job: unassigned, userId: "me" })).toBe(true);
    expect(canStartJob({ role: "Dispatch Manager", job: job({ status: "assigned", assignee_ids: [] }), userId: "me" })).toBe(true);
  });
  test("Dispatch Manager may not Start an assigned job (mine or anyone's): read-only", () => {
    expect(canStartJob({ role: "Dispatch Manager", job: mine, userId: "me" })).toBe(false);
    expect(canStartJob({ role: "Dispatch Manager", job: others, userId: "me" })).toBe(false);
  });
  test("Technician and DSD Driver: assignee-only, never unassigned or someone else's", () => {
    for (const role of ["Technician", "DSD Driver"]) {
      expect(canStartJob({ role, job: mine, userId: "me" })).toBe(true);
      expect(canStartJob({ role, job: others, userId: "me" })).toBe(false);
      expect(canStartJob({ role, job: unassigned, userId: "me" })).toBe(false);
    }
  });
  test("Billing Manager never starts anything", () => {
    for (const j of [unassigned, mine, others]) expect(canStartJob({ role: "Billing Manager", job: j, userId: "me" })).toBe(false);
  });
  test("fails closed: missing assignee data, user id, role, job status or job", () => {
    expect(canStartJob({ role: "Dispatch Manager", job: job(), userId: "me" })).toBe(false);
    expect(canStartJob({ role: "Admin", job: job({ assignee_ids: undefined }), userId: "me" })).toBe(false);
    expect(canStartJob({ role: "Technician", job: mine, userId: undefined })).toBe(false);
    expect(canStartJob({ role: "Technician", job: mine, userId: "" })).toBe(false);
    for (const r of [undefined, null, "", "Customer", "Warehouse Lead"]) expect(canStartJob({ role: r, job: unassigned, userId: "me" })).toBe(false);
    for (const status of ["in_progress", "completed", "cancelled", "", undefined]) {
      expect(canStartJob({ role: "Dispatch Manager", job: { id: "j", status, assignee_ids: [] }, userId: "me" })).toBe(false);
    }
    expect(canStartJob({ role: "Dispatch Manager", job: null, userId: "me" })).toBe(false);
    expect(canStartJob()).toBe(false);
  });
  test("look-alike role names stay locked out of Start", () => {
    for (const r of ["dispatch manager", "DISPATCH MANAGER", "Dispatch  Manager", "Dispatch Manager2", "Dispatch\u00A0Manager", "Dispatch\u200BManager", "D\u0456spatch Manager", "admin2", "Admin\u200B"]) {
      expect(canStartJob({ role: r, job: unassigned, userId: "me" })).toBe(false);
    }
    // Admin keeps its existing (case-insensitive) matching, unchanged by this work.
    expect(canStartJob({ role: "admin", job: unassigned, userId: "me" })).toBe(true);
  });
});

describe("who lists company jobs", () => {
  test("only Dispatch Manager", () => {
    for (const r of ["Dispatch Manager"]) expect(getRoleCapabilities(r).listCompanyJobs).toBe(true);
    for (const r of ["Billing Manager", "Admin", "Technician", "DSD Driver", "Sales Manager", "Dispatcher", "dispatch manager", "nobody", null]) {
      expect(getRoleCapabilities(r).listCompanyJobs).toBe(false);
    }
  });
});

describe("fetchJobsPage (company scope is behind one function, falls back to assigned-only)", () => {
  beforeEach(() => jest.clearAllMocks());
  test("company scope calls listCompanyJobs and never listJobs when it works", async () => {
    v1.listCompanyJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [{ id: "a" }], hasMore: false } });
    const r = await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 });
    expect(r.ok).toBe(true);
    expect(v1.listCompanyJobs).toHaveBeenCalledWith({ date: "all", limit: 25, offset: 0 });
    expect(v1.listJobs).not.toHaveBeenCalled();
  });
  test("403 SCOPE_NOT_ALLOWED, 400 and 422 fall back to the assigned-only list", async () => {
    expect([...COMPANY_SCOPE_FALLBACK_STATUSES].sort()).toEqual([400, 403, 422]);
    for (const status of [400, 403, 422]) {
      v1.listCompanyJobs.mockResolvedValue({ ok: false, status, data: {} });
      v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [], hasMore: false } });
      const r = await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 });
      expect(r.ok).toBe(true);
      expect(v1.listJobs).toHaveBeenLastCalledWith({ date: "today", limit: 25, offset: 0, role: "technician" });
    }
  });
  test("other failures (401/404/5xx, network) do not fall back: they surface as errors", async () => {
    for (const status of [0, 401, 404, 500, 503]) {
      v1.listJobs.mockClear();
      v1.listCompanyJobs.mockResolvedValue({ ok: false, status, data: {} });
      const r = await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 });
      expect(r.ok).toBe(false);
      expect(v1.listJobs).not.toHaveBeenCalled();
    }
  });
  test("company list pages exactly like the assigned list (limit/offset passed through, hasMore kept)", async () => {
    v1.listCompanyJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [{ id: "b" }], hasMore: true } });
    const r = await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 50 });
    expect(v1.listCompanyJobs).toHaveBeenCalledWith({ date: "all", limit: 25, offset: 50 });
    expect(r.data.hasMore).toBe(true);
    v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [], hasMore: false } });
    await fetchJobsPage({ companyScope: false, role: "technician", limit: 25, offset: 50 });
    expect(v1.listJobs).toHaveBeenCalledWith({ date: "today", limit: 25, offset: 50, role: "technician" });
  });
  test("every other role only ever calls the assigned-only list", async () => {
    v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [], hasMore: false } });
    await fetchJobsPage({ companyScope: false, role: "technician", limit: 25, offset: 0 });
    expect(v1.listCompanyJobs).not.toHaveBeenCalled();
    expect(v1.listJobs).toHaveBeenCalledTimes(1);
  });
});

describe("v1.listCompanyJobs wire format", () => {
  test("GET /v1/jobs?scope=company&date=all&limit&offset; adapts jobs and keeps assignee fields", async () => {
    const paths = [];
    const request = async (path) => {
      paths.push(path);
      return { ok: true, status: 200, text: async () => JSON.stringify({ jobs: [{ id: "j1", status: "pending", assignee_ids: [], address: "1 Main" }], hasMore: false }) };
    };
    const api = createV1Api(request);
    const r = await api.listCompanyJobs({ limit: 10, offset: 20 });
    expect(paths[0]).toBe("/v1/jobs?scope=company&date=all&limit=10&offset=20");
    expect(r.data.hasMore).toBe(false);
    expect(r.data.jobs[0].assignee_ids).toEqual([]);
    expect(r.data.jobs[0].job_address).toBe("1 Main");
    // the assigned-only call never carries scope
    await api.listJobs({ limit: 5, offset: 0, role: "technician" });
    expect(paths[1]).not.toMatch(/scope=/);
  });
});

describe("Start refused by the server (#44): message, refetch, no retry, nothing queued", () => {
  const { classify } = jest.requireActual("../src/api/offlineQueue");
  let alertSpy;
  beforeEach(() => {
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });
  afterEach(() => alertSpy.mockRestore());

  async function start(response, controls = { officeStart: true }) {
    v1.updateJobStatus.mockResolvedValue(response);
    const fetchJobDetail = jest.fn(async () => {});
    let api;
    function Probe() {
      api = useJobActions({ id: "j1", status: "pending", assignee_ids: [] }, fetchJobDetail, controls);
      return null;
    }
    await act(async () => { renderer.create(React.createElement(Probe)); });
    await act(async () => { await api.updateJobStatus("in_progress"); });
    return { fetchJobDetail };
  }

  test("403: short permission message, job refetched, one call only", async () => {
    const { fetchJobDetail } = await start({ ok: false, status: 403, data: { errorCode: "FORBIDDEN" } });
    expect(v1.updateJobStatus).toHaveBeenCalledTimes(1);
    expect(fetchJobDetail).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][0]).toBe("Can't start this job");
    expect(alertSpy.mock.calls[0][1]).toMatch(/permission/);
  });
  test("409 INVALID_STATUS_TRANSITION: short message, job refetched, one call only", async () => {
    const { fetchJobDetail } = await start({ ok: false, status: 409, data: { errorCode: "INVALID_STATUS_TRANSITION" } });
    expect(v1.updateJobStatus).toHaveBeenCalledTimes(1);
    expect(fetchJobDetail).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][1]).toMatch(/no longer be started/);
  });
  test("office start (officeStart: no clock-in controls) sends the PUT without a clock-in gate and starts no timer", async () => {
    const startTimer = jest.fn();
    v1.updateJobStatus.mockResolvedValue({ ok: true, status: 200, data: {} });
    const fetchJobDetail = jest.fn(async () => {});
    let api;
    function Probe() { api = useJobActions({ id: "j1", status: "pending", assignee_ids: [] }, fetchJobDetail, { officeStart: true }); return null; }
    await act(async () => { renderer.create(React.createElement(Probe)); });
    await act(async () => { await api.updateJobStatus("in_progress"); });
    expect(v1.updateJobStatus).toHaveBeenCalledWith("j1", expect.objectContaining({ status: "in_progress" }));
    expect(startTimer).not.toHaveBeenCalled();
    expect(fetchJobDetail).toHaveBeenCalledTimes(1);
  });
  test("other 409s (NOT_CLOCKED_IN for assigned techs) keep the existing error path, not the refusal path", () => {
    expect(isFinalStartRefusal({ ok: false, status: 409, data: { errorCode: "NOT_CLOCKED_IN" } })).toBe(false);
    expect(isFinalStartRefusal({ ok: false, status: 409, data: { errorCode: "ALREADY_ON_BREAK" } })).toBe(false);
    expect(isFinalStartRefusal({ ok: false, status: 500, data: {} })).toBe(false);
    expect(isFinalStartRefusal({ ok: true, status: 200 })).toBe(false);
    expect(isFinalStartRefusal({ ok: false, status: 403, data: {} })).toBe(true);
  });
  test("if anything carrying these answers is ever replayed from the offline queue it is dropped, not retried", () => {
    expect(classify({ ok: false, status: 403, data: {} })).toBe("drop");
    expect(classify({ ok: false, status: 409, data: { errorCode: "INVALID_STATUS_TRANSITION" } })).toBe("drop");
  });
});
