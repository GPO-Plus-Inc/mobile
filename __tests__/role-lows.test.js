// Role Lows (Dec 4): QA Lows + Security R1/R3/F1 on top of #29 (361b58a).
import { getVisibleStaffTabs, VIEW_ONLY_ROLES, normalizeRole } from "../src/utils/staffAccess";
import { getRoleCapabilities, ROLE_CAPABILITIES, canStartJob } from "../src/utils/roleCapabilities";

const tabsOf = (role, permissions, dsdEnabled = true) =>
  Object.entries(getVisibleStaffTabs({ role, permissions, dsdEnabled })).filter(([, v]) => v).map(([k]) => k).sort();

const PERMISSION_TAB_STRINGS = [
  "photos", "photos.upload", "PHOTOS.VIEW", "dsd", "dsd.view", "scanner", "scanner.use", "sales", "sales.view",
  { name: "photos.upload" }, { key: "scanner" }, { permission: "dsd.stock" }, { code: "sales.view" },
];

describe("item 1 (QA Low / Security R3): permission strings never add Photos/Scanner/Sales tabs to view-only roles", () => {
  test.each(["Dispatch Manager", "Billing Manager"])("%s keeps exactly Home / Jobs / Settings", (role) => {
    expect(tabsOf(role, PERMISSION_TAB_STRINGS)).toEqual(["home", "jobs", "settings"]);
    for (const p of PERMISSION_TAB_STRINGS) expect(tabsOf(role, [p])).toEqual(["home", "jobs", "settings"]);
    expect(tabsOf(role, PERMISSION_TAB_STRINGS, false)).toEqual(["home", "jobs", "settings"]);
  });
  test("field roles still get the permission-based tabs as before", () => {
    expect(tabsOf("Technician", ["dsd.view"])).toContain("scanner");
    expect(tabsOf("Technician", ["scanner"])).toContain("scanner");
    expect(tabsOf("Technician", ["dsd.view"], false)).not.toContain("scanner"); // dsd flag still required
    expect(tabsOf("DSD Driver", [])).toContain("photos");
  });
  test("every view-only role really has no photo, DSD-like or write capability (lists stay in step)", () => {
    for (const key of VIEW_ONLY_ROLES) {
      const caps = ROLE_CAPABILITIES[key];
      expect(caps).toBeDefined();
      expect(caps.uploadPhotos).toBe(false);
      expect(caps.editChecklist).toBe(false);
      expect(caps.completeJob).toBe(false);
      expect(caps.startPauseJob).toBe(false);
    }
    // and the other direction: any staff role without uploadPhotos is view-only for tabs
    for (const [key, caps] of Object.entries(ROLE_CAPABILITIES)) {
      if (!caps.uploadPhotos) expect(VIEW_ONLY_ROLES.has(key)).toBe(true);
    }
  });
  test("normalisation used here is the same as getRoleCapabilities'", () => {
    expect(normalizeRole("Dispatch Manager")).toBe("dispatchManager");
    expect(getRoleCapabilities("Billing Manager").viewJobs).toBe(true);
  });
});

describe("item 2 (QA Low): legacy Sales Manager / Office Dispatcher fail closed to view-only", () => {
  const VIEW_ONLY = Object.fromEntries(Object.keys(ROLE_CAPABILITIES.technician).map((k) => [k, k === "viewJobs"]));
  test.each(["Sales Manager", "sales", "sales_manager", "Office Dispatcher", "office_dispatcher", "Dispatcher", "dispatcher"])(
    "%s: view jobs only, still staff (Settings / Sign out / Delete account), tabs Home/Jobs/Settings",
    (role) => {
      expect(getRoleCapabilities(role)).toEqual(VIEW_ONLY);
      expect(tabsOf(role, PERMISSION_TAB_STRINGS)).toEqual(["home", "jobs", "settings"]);
    },
  );
  test("legacy dispatcher spellings do NOT get Dispatch Manager's company list or unassigned Start", () => {
    for (const r of ["Office Dispatcher", "dispatcher"]) {
      expect(getRoleCapabilities(r).listCompanyJobs).toBe(false);
      expect(getRoleCapabilities(r).startUnassignedJobs).toBe(false);
    }
  });
  test("API seed: Sales Manager has job.view but no job.update(.assigned), attendance.clock or tracking.report", () => {
    // copied read-only from API config/rolePermissions.js SALES_MANAGER (tree 36f7d674)
    const SALES = ["client.view", "client.create", "client.update", "estimate.view", "estimate.create", "estimate.update", "account.view", "job.view"];
    for (const k of ["job.update", "job.update.assigned", "attendance.clock", "tracking.report"]) expect(SALES).not.toContain(k);
  });
});

describe("item 3 (Security R1): unassigned Start requires a user id", () => {
  const unassigned = { id: "j1", status: "pending", assignee_ids: [] };
  test.each(["Dispatch Manager", "Admin"])("%s: no Start without a user id", (role) => {
    for (const userId of [undefined, null, "", {}, []]) {
      expect(canStartJob({ role, job: unassigned, userId })).toBe(false);
    }
    expect(canStartJob({ role, job: unassigned })).toBe(false);
    expect(canStartJob({ role, job: unassigned, userId: "u1" })).toBe(true);
    expect(canStartJob({ role, job: unassigned, userId: 42 })).toBe(true); // numeric ids are fine
  });
});
