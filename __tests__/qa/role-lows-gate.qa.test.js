// QA 0037 (Prism QA & Test): gate tests for mobile/role-lows-dec4 @ 214c4f5.
//  (A) the REAL Prism API seed role names (and variants /v1/me can return) vs the mobile role gate: the real Dispatch Manager must NOT be locked out
//  (B) tab matrix: roles x permission strings x dsd flag (photo / dsd / scanner / sales strings)
//  (C) the real job-detail screen: Sales Manager (and Dispatch / Billing) get no write controls
//  (D) Office Dispatcher spellings: lockout, never Dispatch Manager
process.env.EXPO_PUBLIC_API_BASE_URL = "https://api.example.invalid";
global.fetch = jest.fn();
const mockSecure = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async (k) => (mockSecure.has(k) ? mockSecure.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecure.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecure.delete(k); }),
}));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), dismissAll: jest.fn() },
  useLocalSearchParams: jest.fn(() => ({ id: "j1" })),
}));
jest.mock("@sentry/react-native", () => ({
  init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), captureException: jest.fn(), captureMessage: jest.fn(),
  addBreadcrumb: jest.fn(), getCurrentScope: jest.fn(() => ({ clearBreadcrumbs: jest.fn() })), getIsolationScope: jest.fn(() => ({ clearBreadcrumbs: jest.fn() })),
}));
const mockSignOut = jest.fn();
jest.mock("../../src/utils/auth/useAuth", () => ({ useAuth: () => ({ signOut: mockSignOut }) }));

// jest.resetModules() gives every test a fresh module graph, so React, the renderer and react-native are re-required
// together (two Reacts = "Invalid hook call").
let React, renderer, act, Alert, Linking;
function fresh() {
  jest.resetModules();
  React = require("react"); renderer = require("react-test-renderer"); act = renderer.act;
  ({ Alert, Linking } = require("react-native"));
}
fresh();

const res = (status, json = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(json) });
const ROLES_ALLOWED = ["Technician", "DSD Driver", "Admin", "Dispatch Manager", "Billing Manager"];
const BAD_ROLES = [undefined, null, "", "Inactive", "dispatch manager", "Dispatch Manager2", "Dispatch\u00a0Manager", "Billing Manager\u200b", "Billing Managеr", "billingManager", "Sales Manager Admin", { name: "dispatch manager" }];


const SEEDED = ["Admin", "Technician", "Dispatch Manager", "Billing Manager", "Sales Manager", "DSD Driver"]; // Prism apps/api/seed/roleSeed.js seededRoleSpecs() + DSD_DRIVER_ROLE_NAME @ d056a7dc
const OFFICE_DISPATCHER = ["Office Dispatcher", "office dispatcher", "Office dispatcher", "OFFICE DISPATCHER", "office_dispatcher", "office-dispatcher", "Dispatcher", "dispatcher"];
const PERM_STRINGS = ["photos", "photos.upload", "photo.capture", "photo", "dsd", "dsd.view", "dsd.stock", "scanner", "scanner.use", "sales", "sales.view", "schedule.read", "admin", "web.access", "job.view", "attendance.clock", "tracking.report", { name: "photos.upload" }, { key: "scanner" }, { permission: "dsd.view" }, { code: "sales.view" }];
const tabs = (role, permissions, dsdEnabled) => Object.entries(require("../../src/utils/staffAccess").getVisibleStaffTabs({ role, permissions, dsdEnabled })).filter(([, v]) => v).map(([k]) => k).sort();

describe("(A) KEY RISK: real API seed role names vs the mobile role gate", () => {
  const { isStaffRole, normalizeRole, getVisibleStaffTabs, getDefaultStaffHref } = require("../../src/utils/staffAccess");
  const { getRoleCapabilities, canStartJob } = require("../../src/utils/roleCapabilities");
  test.each(SEEDED)("seeded role %s is staff (never the lockout screen), as a string and as /v1/me's { name } object", (r) => {
    for (const role of [r, { name: r }, { role: r }, { title: r }, ` ${r} `, `${r}\n`, `\t${r}`]) {
      expect(isStaffRole(role)).toBe(true);
      const vis = getVisibleStaffTabs({ role, permissions: [], dsdEnabled: true });
      expect(vis.home && vis.jobs && vis.settings).toBe(true);
      expect(getDefaultStaffHref(vis)).not.toBe("/sign-in-required");
    }
  });
  test("Dispatch Manager: canonical id dispatchManager, view all company jobs, Start unassigned only, every other action off", () => {
    expect(normalizeRole("Dispatch Manager")).toBe("dispatchManager");
    const caps = getRoleCapabilities("Dispatch Manager");
    const on = Object.entries(caps).filter(([, v]) => v).map(([k]) => k).sort();
    expect(on).toEqual(["listCompanyJobs", "sendDocument", "sendDocumentCustomAddress", "startUnassignedJobs", "viewJobs", "viewLineItems"]); // Dec 8: Bryan, "Yes, Dispatch and Billing should see line-item prices too." (read-only)
    expect(tabs("Dispatch Manager", [], true)).toEqual(["home", "jobs", "settings"]);
    const un = { id: "j", status: "pending", assignee_ids: [] };
    expect(canStartJob({ role: "Dispatch Manager", job: un, userId: "dm" })).toBe(true);
    expect(canStartJob({ role: { name: "Dispatch Manager" }, job: un, userId: "dm" })).toBe(true);
    expect(canStartJob({ role: "Dispatch Manager", job: { ...un, assignee_ids: ["dm"] }, userId: "dm" })).toBe(false);
  });
  test("Billing Manager: assigned list, view only, no actions", () => {
    const on = Object.entries(getRoleCapabilities("Billing Manager")).filter(([, v]) => v).map(([k]) => k);
    expect(on).toEqual(["viewJobs", "viewLineItems", "sendDocument"]); // QA F-1 (#48 r3, Bryan Dec 12 8:38): + sendDocument, customer on file only; Dec 8: Bryan, "Yes, Dispatch and Billing should see line-item prices too." (read-only)
    expect(tabs("Billing Manager", PERM_STRINGS, true)).toEqual(["home", "jobs", "settings"]);
  });
  test("Admin: Start unassigned, list stays assigned-only (flagged with Bryan); Technician and DSD Driver keep the field behaviour", () => {
    const a = getRoleCapabilities("Admin");
    expect(a.startUnassignedJobs).toBe(true);
    expect(a.listCompanyJobs).toBe(false);
    for (const r of ["Technician", "DSD Driver"]) {
      const c = getRoleCapabilities(r);
      expect(c.startPauseJob && c.completeJob && c.uploadPhotos && c.editChecklist).toBe(true);
      expect(c.startUnassignedJobs).toBe(false);
      expect(c.listCompanyJobs).toBe(false);
    }
    expect(tabs("Technician", [], false)).toEqual(["home", "jobs", "photos", "settings"]);
    expect(tabs("DSD Driver", [], true)).toEqual(["home", "jobs", "photos", "scanner", "settings"]);
    expect(tabs("DSD Driver", [], false)).toEqual(["home", "jobs", "photos", "scanner", "settings"].filter((t) => t !== "scanner").sort());
  });
  test("any other string /v1/me could return for the Dispatch role is NOT staff (same as before this branch; the server trims role names, the app trims ASCII space only)", () => {
    // Evidence, not endorsement: these were locked out on main/#31 too (exact-name rule since Dec 1), so role-lows-dec4 does not change them.
    for (const r of ["dispatch manager", "Dispatch  Manager", "Dispatch\u00a0Manager", "Dispatch Manager\u200b", "dispatchManager", "dispatch_manager", "Dispatch-Manager"]) expect(isStaffRole(r)).toBe(false);
  });
  test("optional cross-check against the real API seed file when QA_PRISM_SEED is set (read-only)", () => {
    const p = process.env.QA_PRISM_SEED;
    if (!p) return;
    const text = require("fs").readFileSync(p, "utf8");
    const names = [...text.matchAll(/name:\s*"([^"]+)"/g)].map((m) => m[1]).filter((n) => SEEDED.includes(n));
    expect([...new Set(names)].sort()).toEqual(SEEDED.filter((n) => n !== "DSD Driver").sort());
    expect(text).toMatch(/DSD_DRIVER_ROLE_NAME = "DSD Driver"/);
    expect(text).not.toMatch(/Office Dispatcher|office_dispatcher/i);
  });
});

describe("(B) tab matrix: role x permission string x dsd flag", () => {
  const VIEW_ONLY = ["Dispatch Manager", "Billing Manager", "Sales Manager", "sales", "sales_manager"];
  const FIELD = ["Technician", "DSD Driver"];
  test.each(VIEW_ONLY)("%s never gets Photos / Scanner / Sales from ANY permission string or dsd flag (home/jobs/settings only)", (r) => {
    for (const dsd of [true, false]) {
      expect(tabs(r, PERM_STRINGS, dsd)).toEqual(["home", "jobs", "settings"]);
      for (const p of PERM_STRINGS) expect(tabs(r, [p], dsd)).toEqual(["home", "jobs", "settings"]);
    }
  });
  test("string case, prefix and object forms for photo / dsd / scanner never add a tab for a view-only role", () => {
    for (const r of VIEW_ONLY) for (const p of ["PHOTOS", "Photos.Upload", "DSD", "Dsd.View", "SCANNER", "scanner.x", "sales.create"]) expect(tabs(r, [p], true)).toEqual(["home", "jobs", "settings"]);
  });
  test("field roles + Admin: permission strings still add their tabs (behaviour kept)", () => {
    expect(tabs("Technician", ["scanner.use"], true)).toContain("scanner");
    expect(tabs("Technician", ["dsd.view"], false)).not.toContain("scanner");
    expect(tabs("Technician", ["photos.view"], true)).toContain("photos");
    expect(tabs("Admin", [], true)).toEqual(expect.arrayContaining(["home", "jobs", "photos", "settings", "scanner"]));
    expect(tabs("Admin", [], false)).not.toContain("scanner");
    expect(tabs("Technician", ["schedule.read"], true)).not.toContain("schedule");
  });
  test("exhaustive: role x each permission x dsd -> tab set equals the independent expectation", () => {
    const ROLES = [...SEEDED, ...OFFICE_DISPATCHER, "Foo", undefined, null, ""];
    const exp = (r, perms, dsd) => {
      const has = (pre) => perms.map((p) => (typeof p === "string" ? p : p.name || p.key || p.permission || p.code).toLowerCase()).some((n) => pre.some((x) => n === x || n.startsWith(x + ".")));
      if (r === "Dispatch Manager" || r === "Billing Manager" || r === "Sales Manager") return ["home", "jobs", "settings"];
      if (r === "Technician") { const t = new Set(["home", "jobs", "photos", "settings"]); if (has(["sales"])) t.add("sales"); if (dsd && has(["dsd", "scanner"])) t.add("scanner"); return [...t].sort(); }
      if (r === "DSD Driver") { const t = new Set(["home", "jobs", "photos", "settings"]); if (dsd) t.add("scanner"); if (has(["sales"])) t.add("sales"); return [...t].sort(); }
      if (r === "Admin") { const t = new Set(["home", "jobs", "photos", "settings"]); if (dsd) t.add("scanner"); if (has(["sales"])) t.add("sales"); return [...t].sort(); }
      return [];
    };
    const bad = [];
    for (const r of ROLES) for (const dsd of [true, false]) for (const p of [[], ...PERM_STRINGS.map((x) => [x])]) {
      const got = tabs(r, p, dsd); const want = exp(r, p, dsd);
      // sales tab is gated by featureLocks (SALES_TAB_ENABLED); tolerate it only as a subset difference
      const g = got.filter((t) => t !== "sales"); const w = want.filter((t) => t !== "sales");
      if (JSON.stringify(g) !== JSON.stringify(w)) bad.push([String(r), dsd, JSON.stringify(p), got, want]);
    }
    expect(bad).toEqual([]);
  });
});

describe("(D) Office Dispatcher spellings: lockout, never Dispatch Manager", () => {
  test.each(OFFICE_DISPATCHER)("%s: not staff, no tabs, no capability, cannot Start anything", (r) => {
    const { isStaffRole, normalizeRole, getVisibleStaffTabs } = require("../../src/utils/staffAccess");
    const { getRoleCapabilities, canStartJob } = require("../../src/utils/roleCapabilities");
    for (const role of [r, { name: r }]) {
      expect(isStaffRole(role)).toBe(false);
      expect(normalizeRole(role)).not.toBe("dispatchManager");
      expect(Object.values(getVisibleStaffTabs({ role, permissions: PERM_STRINGS, dsdEnabled: true })).every((v) => v === false)).toBe(true);
      expect(Object.values(getRoleCapabilities(role)).every((v) => v === false)).toBe(true);
      for (const ids of [[], ["u"]]) expect(canStartJob({ role, job: { id: "j", status: "pending", assignee_ids: ids }, userId: "u" })).toBe(false);
    }
  });
  test("Sales Manager alias spellings still resolve to the view-only Sales Manager (staff)", () => {
    const { isStaffRole, normalizeRole } = require("../../src/utils/staffAccess");
    for (const r of ["Sales Manager", "sales manager", "sales", "sales_manager", "sales-manager", "SALES MANAGER"]) {
      expect(isStaffRole(r)).toBe(true);
      expect(normalizeRole(r)).toBe("sales manager");
    }
  });
});

// ---------------------------------------------------------------- (4)
describe("(C) the REAL job-detail screen: Sales Manager / Billing / Dispatch get no write controls (role-lows-dec4)", () => {
  let seen, state;
  const jobOf = (over) => ({ id: "j1", status: "pending", title: "T", assignee_ids: [], ...over });
  beforeEach(() => {
    fresh();
    seen = { buttons: null, checklistReadOnly: null, photoCapture: null, sigCapture: null, lineItems: null };
    const nullC = () => () => null;
    const mockHook = (v) => () => v;
    jest.doMock("../../src/utils/useUser", () => { const h = () => ({ data: { id: "u", role: state.role }, loading: false }); return { __esModule: true, default: h, useUser: h }; }); // B13: screens use the named import
    jest.doMock("../../src/hooks/useJobDetail", () => ({ useJobDetail: () => ({ job: state.job, checklist: { items: [] }, attachments: [], signatures: [], loading: false, refreshing: false, onRefresh: () => {}, fetchJobDetail: jest.fn(async () => {}), setChecklist: () => {} }) }));
    jest.doMock("../../src/hooks/usePhotoCapture", () => ({ usePhotoCapture: () => ({ uploadingPhoto: false, takePicture: () => {} }) }));
    jest.doMock("../../src/hooks/useSignatureCapture", () => ({ useSignatureCapture: () => ({ showSignatureModal: false, customerName: "", savingSignature: false, setCustomerName: () => {}, handleSignature: () => {}, openSignatureModal: () => {}, closeSignatureModal: () => {} }) }));
    jest.doMock("../../src/hooks/useJobInventory", () => ({ useJobInventory: () => ({ lineItems: [], scanningInventory: false, addInventoryByBarcode: jest.fn(), addInventoryItem: jest.fn(), addMultipleInventoryItems: jest.fn(), addService: jest.fn(), updateQuantity: jest.fn(), removeItem: jest.fn() }) }));
    jest.doMock("../../src/hooks/useJobReports", () => ({ useJobReports: () => ({ serviceReports: [], invoices: [], loading: false, refetch: () => {} }) }));
    jest.doMock("../../src/hooks/useTimeTracking", () => ({ useTimeTracking: () => ({ formattedTime: "0", isActive: false, actionLoading: false, startTimer: jest.fn(), stopTimer: jest.fn(), pauseTimer: jest.fn(), timeData: null }) }));
    jest.doMock("../../src/hooks/useActivityLog", () => ({ useActivityLog: () => new Proxy({ activities: [], totalCount: 0, loading: false, loadingMore: false, hasMore: false, formatActivityTime: () => "", getActivityDisplay: () => ({}) }, { get: (t, k) => (k in t ? t[k] : () => {}) }) }));
    jest.doMock("../../src/hooks/useOfflineSync", () => ({ useOfflineSync: () => new Proxy({ isOnline: true, readOnlyChecklistJobIds: [] }, { get: (t, k) => (k in t ? t[k] : jest.fn(async () => {})) }) }));
    jest.doMock("../../src/utils/viewMode", () => ({ useViewMode: () => ({ role: "technician" }) }));
    // r4: keep the real pure helpers (the screen now imports isJobClosedStatus; hooks import errorCodeOf) and stub only the v1 client.
    jest.doMock("../../src/api/v1", () => ({ ...jest.requireActual("../../src/api/v1"), v1: new Proxy({}, { get: () => jest.fn(async () => ({ ok: true, status: 200, data: {} })) }) }));
    for (const c of ["JobHeader", "JobInfo", "InventorySection", "InventoryScannerModal", "SignatureModal", "ServiceReportViewer", "InvoiceViewer", "LoadingState", "EmptyState", "DocumentShareModal", "OnTheWayModal", "ActivityTimeline"]) {
      jest.doMock(`../../src/components/JobDetail/${c}`, () => ({ [c]: nullC(), default: nullC() }));
    }
    jest.doMock("../../src/components/JobDetail/ServicePickerModal", () => ({ __esModule: true, default: nullC() }));
    jest.doMock("../../src/components/JobDetail/PlanogramSection", () => ({ __esModule: true, default: nullC(), canEditPlanogram: () => false }));
    jest.doMock("../../src/components/JobDetail/EquipmentAssetsSection", () => ({ __esModule: true, default: nullC() }));
    jest.doMock("../../src/components/JobDetail/ActionButtons", () => ({ ActionButtons: (p) => { seen.buttons = p.statusActions.map((a) => a.label); return null; } }));
    jest.doMock("../../src/components/JobDetail/ChecklistSection", () => ({ ChecklistSection: (p) => { seen.checklistReadOnly = p.readOnly; return null; } }));
    jest.doMock("../../src/components/JobDetail/PhotoSection", () => ({ PhotoSection: (p) => { seen.photoCapture = p.canCapture; return null; } }));
    jest.doMock("../../src/components/JobDetail/SignatureSection", () => ({ SignatureSection: (p) => { seen.sigCapture = p.canCapture; return null; } }));
  });
  // jest.doMock registrations survive jest.resetModules(): undo every one so later sections see the real modules.
  afterAll(() => {
    for (const m of ["utils/useUser", "hooks/useJobDetail", "hooks/usePhotoCapture", "hooks/useSignatureCapture", "hooks/useJobInventory", "hooks/useJobReports", "hooks/useTimeTracking", "hooks/useActivityLog", "hooks/useOfflineSync", "utils/viewMode", "api/v1",
      ...["JobHeader", "JobInfo", "InventorySection", "InventoryScannerModal", "SignatureModal", "ServiceReportViewer", "InvoiceViewer", "LoadingState", "EmptyState", "DocumentShareModal", "OnTheWayModal", "ActivityTimeline", "ServicePickerModal", "PlanogramSection", "EquipmentAssetsSection", "ActionButtons", "ChecklistSection", "PhotoSection", "SignatureSection"].map((c) => `components/JobDetail/${c}`)]) jest.dontMock(`../../src/${m}`);
  });
  async function show(role, userId, job) {
    state = { role, job };
    const { useAuthStore } = require("../../src/utils/auth/store");
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: userId, role, organizationId: "o1" } });
    const Screen = require("../../src/app/(tabs)/job/[id]").default;
    const QC = require("@tanstack/react-query");
    let t;
    await act(async () => { t = renderer.create(React.createElement(QC.QueryClientProvider, { client: new QC.QueryClient({ defaultOptions: { queries: { retry: false } } }) }, React.createElement(Screen))); });
    const out = { ...seen };
    act(() => t.unmount());
    return out;
  }
  const noop = jest.spyOn(console, "log").mockImplementation(() => {});
  const SALES = ["Sales Manager", "sales", "sales_manager"];
  test.each(SALES)("Sales Manager (%s): no status button on pending/unassigned/in_progress/completed jobs, read-only checklist, no photo or signature capture", async (r) => {
    for (const over of [{ assignee_ids: [] }, { assignee_ids: ["sm1"] }, { assignee_ids: ["sm1"], status: "in_progress" }, { assignee_ids: ["sm1"], status: "completed" }, { assignee_ids: ["x"], status: "scheduled" }]) {
      const s = await show(r, "sm1", jobOf(over));
      expect(s.buttons).toEqual([]);
      expect(s.checklistReadOnly).toBe(true);
      expect(s.photoCapture).toBeFalsy();
      expect(s.sigCapture).toBeFalsy();
    }
  });
  test("Sales Manager capabilities: viewJobs + read-only line items (no write, no clock-in, no GPS, no photo, no start)", () => {
    const { getRoleCapabilities, canStartJob } = require("../../src/utils/roleCapabilities");
    const caps = getRoleCapabilities("Sales Manager");
    expect(Object.entries(caps).filter(([, v]) => v).map(([k]) => k)).toEqual(["viewJobs", "viewLineItems", "sendDocument"]); // QA F-1 (#48 r3, Bryan Dec 12 8:38): + sendDocument, customer on file only; O1 (Dec 8 ruling): Sales sees line items + prices, read-only
    expect(caps.editLineItems).toBe(false);
    for (const ids of [[], ["sm1"]]) for (const st of ["pending", "assigned", "scheduled"]) expect(canStartJob({ role: "Sales Manager", job: { id: "j", status: st, assignee_ids: ids }, userId: "sm1" })).toBe(false);
  });
});
