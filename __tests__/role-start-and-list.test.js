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
  return { ...actual, v1: { listJobs: jest.fn(), listCompanyJobs: jest.fn() } };
});

import { createV1Api } from "../src/api/v1";
import { jobAssigneeIds, isUnassignedJob, canStartJob, getRoleCapabilities } from "../src/utils/roleCapabilities";
import { fetchJobsPage } from "../src/hooks/useJobs";

const { v1 } = require("../src/api/v1");

const job = (extra = {}) => ({ id: "j1", status: "pending", ...extra });

describe("assignee data", () => {
  test("only arrays count; anything else is unknown (null)", () => {
    expect(jobAssigneeIds(job({ assignee_ids: [] }))).toEqual([]);
    expect(jobAssigneeIds(job({ assignee_ids: ["u1", "u2"] }))).toEqual(["u1", "u2"]);
    expect(jobAssigneeIds(job({ assignees: [{ id: "u1" }, "u2"] }))).toEqual(["u1", "u2"]);
    for (const bad of [undefined, null, "u1", "", {}, 0, { assignee_ids: "u1" }]) {
      expect(jobAssigneeIds(job({ assignee_ids: bad }))).toBeNull();
    }
    expect(jobAssigneeIds(job())).toBeNull();
    expect(jobAssigneeIds(null)).toBeNull();
    expect(jobAssigneeIds(job({ assignees: [{ name: "no id" }] }))).toBeNull();
    expect(jobAssigneeIds(job({ assignees: [null] }))).toBeNull();
  });
  test("a job is unassigned only when assignee data is present and empty", () => {
    expect(isUnassignedJob(job({ assignee_ids: [] }))).toBe(true);
    expect(isUnassignedJob(job({ assignees: [] }))).toBe(true);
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
  test("API without the scope (400/422) falls back to the assigned-only list", async () => {
    for (const status of [400, 422]) {
      v1.listCompanyJobs.mockResolvedValue({ ok: false, status, data: {} });
      v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [], hasMore: false } });
      const r = await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 });
      expect(r.ok).toBe(true);
      expect(v1.listJobs).toHaveBeenLastCalledWith({ date: "today", limit: 25, offset: 0, role: "technician" });
    }
  });
  test("other failures (401/403/5xx) do not fall back to anything wider or silent", async () => {
    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: 403, data: {} });
    const r = await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 });
    expect(r.ok).toBe(false);
    expect(v1.listJobs).not.toHaveBeenCalled();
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
    expect(r.data.jobs[0].assignee_ids).toEqual([]);
    expect(r.data.jobs[0].job_address).toBe("1 Main");
    // the assigned-only call never carries scope
    await api.listJobs({ limit: 5, offset: 0, role: "technician" });
    expect(paths[1]).not.toMatch(/scope=/);
  });
});
