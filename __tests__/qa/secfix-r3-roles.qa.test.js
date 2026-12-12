// QA 0031 r3 (3/3) - PR #29 (mobile/security-followups-dec1-r3 @ 361b58a): independent checks of Bryan's role rules.
//  (1) exhaustive canStartJob oracle written from the RULE, not from the code (role x job x user)
//  (2) company list: fallback on 400/403/422 only, never wider, one call per page, no retry, real v1 client + fake fetch
//  (3) Start refusals via the real v1 client: exactly one PUT, one message, one refetch, nothing queued in storage
//  (4) the REAL job-detail screen: which status buttons each role is offered
//  (5) lockout path: the real lockout screen, and the real delete screen for an unknown role touches no job data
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

// ---------------------------------------------------------------- (1)
describe("(1) canStartJob: rule-derived oracle over role x job x user", () => {
  const { canStartJob, isUnassignedJob, jobAssigneeIds, getRoleCapabilities, can, ROLE_CAPABILITIES } = require("../../src/utils/roleCapabilities");
  const ME = "me-1";
  // Bryan's rules: Dispatch Manager / Admin: Start on UNASSIGNED jobs. Technician / DSD / Admin: Start where they are an assignee
  // (Admin's assigned Start is pre-existing, unchanged). Dispatch: never an assigned job (mine or other's). Billing: never.
  const oracle = (role, assignee_ids, status, userId) => {
    if (!["pending", "assigned", "scheduled"].includes(status)) return false;
    if (!Array.isArray(assignee_ids) || assignee_ids.some((x) => typeof x !== "string" || x === "")) return false; // unknown -> closed
    const startsUnassigned = role === "Dispatch Manager" || role === "Admin";
    const startsAssigned = role === "Technician" || role === "DSD Driver" || role === "Admin";
    if (!userId) return false; // 0037: Security R1, user id required on both paths
    if (assignee_ids.length === 0) return startsUnassigned;
    return startsAssigned && assignee_ids.includes(userId);
  };
  const IDS = [undefined, null, "me-1", "", 7, {}, [], [ME], ["other"], [ME, "other"], ["other", ME], [""], [null], [7], [{ id: ME }], [ME, 7]];
  const STATUSES = ["pending", "assigned", "scheduled", "in_progress", "completed", "cancelled", "", undefined, "PENDING"];
  const USERS = [ME, "", undefined, null];
  test("every combination agrees with the oracle (allowed roles)", () => {
    let n = 0;
    for (const role of ROLES_ALLOWED) for (const ids of IDS) for (const status of STATUSES) for (const userId of USERS) {
      const job = { id: "j", status, assignee_ids: ids };
      const st = typeof status === "string" ? status.toLowerCase() : status;
      const expected = oracle(role, ids, status === "PENDING" ? "pending" : st, userId); // the app lower-cases status
      expect({ role, ids, status, userId, got: canStartJob({ role, job, userId }) }).toEqual({ role, ids, status, userId, got: expected });
      n++;
    }
    expect(n).toBe(ROLES_ALLOWED.length * IDS.length * STATUSES.length * USERS.length);
  });
  test("unknown / look-alike roles can never Start anything, any job, any user", () => {
    for (const role of BAD_ROLES) for (const ids of IDS) for (const userId of USERS) {
      expect(canStartJob({ role, job: { id: "j", status: "pending", assignee_ids: ids }, userId })).toBe(false);
    }
    expect(canStartJob()).toBe(false);
    expect(canStartJob({})).toBe(false);
    expect(canStartJob({ role: "Admin" })).toBe(false);
    expect(canStartJob({ role: "Admin", job: null, userId: ME })).toBe(false);
    expect(canStartJob({ role: "Admin", job: "pending", userId: ME })).toBe(false);
  });
  test("legacy `assignees` is never read, `assignee_ids` is the only source", () => {
    for (const legacy of [[], [ME], [{ id: ME }]]) {
      expect(jobAssigneeIds({ status: "pending", assignees: legacy })).toBeNull();
      for (const role of ROLES_ALLOWED) expect(canStartJob({ role, job: { status: "pending", assignees: legacy }, userId: ME })).toBe(false);
    }
    // assignee_ids wins even when `assignees` disagrees
    expect(canStartJob({ role: "Dispatch Manager", job: { status: "pending", assignee_ids: ["x"], assignees: [] }, userId: ME })).toBe(false);
    expect(isUnassignedJob({ status: "pending", assignee_ids: [], assignees: ["x"] })).toBe(true);
  });
  test("capability table: exactly the final rules, and frozen", () => {
    const keys = Object.keys(getRoleCapabilities("Technician"));
    const on = (role) => keys.filter((k) => can(role, k)).sort();
    expect(on("Dispatch Manager")).toEqual(["listCompanyJobs", "sendDocument", "sendDocumentCustomAddress", "startUnassignedJobs", "viewJobs", "viewLineItems"]); // Dec 8: Bryan, "Yes, Dispatch and Billing should see line-item prices too." (read-only)
    expect(on("Billing Manager")).toEqual(["sendDocument", "viewJobs", "viewLineItems"]); // QA F-1 (#48 r3, Bryan Dec 12 8:38): + sendDocument, customer on file only; Dec 8: Bryan, "Yes, Dispatch and Billing should see line-item prices too." (read-only)
    expect(can("Admin", "listCompanyJobs")).toBe(false);              // FLAG: Admin list company-wide? still with Bryan
    expect(can("Admin", "startUnassignedJobs")).toBe(true);
    for (const r of ["Technician", "DSD Driver"]) { expect(can(r, "listCompanyJobs")).toBe(false); expect(can(r, "startUnassignedJobs")).toBe(false); }
    for (const r of BAD_ROLES) expect(keys.filter((k) => can(r, k))).toEqual([]);
    expect(Object.isFrozen(ROLE_CAPABILITIES)).toBe(true);
    for (const k of Object.keys(ROLE_CAPABILITIES)) expect(Object.isFrozen(ROLE_CAPABILITIES[k])).toBe(true);
    expect(() => { "use strict"; getRoleCapabilities("Dispatch Manager").completeJob = true; }).toThrow();
    expect(can("Dispatch Manager", "completeJob")).toBe(false);
    for (const k of ["constructor", "__proto__", "toString", "hasOwnProperty"]) expect(keys.filter((x) => can(k, x))).toEqual([]);
  });
});

// ---------------------------------------------------------------- (2)
describe("(2) company list: fallback is narrower-only, one call per page, no retry (real v1 client, fake fetch)", () => {
  let fetchLog, script, v1, fetchJobsPage, COMPANY_SCOPE_FALLBACK_STATUSES;
  const load = () => {
    fresh();
    ({ v1 } = require("../../src/api/v1"));
    ({ fetchJobsPage, COMPANY_SCOPE_FALLBACK_STATUSES } = require("../../src/hooks/useJobs"));
  };
  beforeEach(() => {
    mockSecure.clear(); mockSecure.set("prism.v1.accessToken", "ACCESS"); mockSecure.set("prism.v1.refreshToken", "REFRESH");
    fetchLog = []; script = [];
    global.fetch.mockReset();
    global.fetch.mockImplementation(async (url, init = {}) => {
      fetchLog.push({ url: String(url), method: init.method || "GET" });
      if (String(url).includes("/v1/auth/")) return res(401, {});
      const s = script.shift();
      if (!s) throw new Error(`QA: unscripted ${url}`);
      if (s.throw) throw s.throw;
      return res(s.status, s.json ?? {});
    });
    load();
  });
  const jobsUrls = () => fetchLog.filter((c) => /\/v1\/jobs(\?|$)/.test(c.url)).map((c) => c.url);
  test("allowed list constant is exactly 400/403/422", () => { expect([...COMPANY_SCOPE_FALLBACK_STATUSES].sort()).toEqual([400, 403, 422]); });
  test.each([400, 403, 422])("company %i -> exactly ONE company request then exactly ONE assigned request; the assigned request carries no scope", async (status) => {
    script.push({ status, json: { errorCode: "SCOPE_NOT_ALLOWED" } }, { status: 200, json: { jobs: [{ id: "a1" }], hasMore: false } });
    const r = await fetchJobsPage({ companyScope: true, role: "dispatch", limit: 25, offset: 0 });
    const urls = jobsUrls();
    expect(urls).toHaveLength(2);
    expect(urls[0]).toMatch(/scope=company/);
    expect(urls[1]).not.toMatch(/scope=/);
    expect(r.ok).toBe(true);
    expect(r.data.jobs.map((j) => j.id)).toEqual(["a1"]);
  });
  test.each([401, 404, 409, 429, 500, 502, 503, 0])("company %i is NOT a fallback: surfaced as is, no second request", async (status) => {
    if (status === 0) script.push({ throw: new TypeError("Network request failed") }); else script.push({ status });
    let r; try { r = await fetchJobsPage({ companyScope: true, role: "dispatch", limit: 25, offset: 0 }); } catch (e) { r = { threw: true }; }
    expect(jobsUrls().length).toBeLessThanOrEqual(1 + (status === 401 ? 0 : 0));
    expect(jobsUrls().filter((u) => !/scope=company/.test(u))).toEqual([]);
    if (!r.threw) expect(r.ok).toBe(false);
  });
  test("a role without company scope never sends scope=company, not even once", async () => {
    script.push({ status: 200, json: { jobs: [], hasMore: false } });
    await fetchJobsPage({ companyScope: false, role: "technician", limit: 25, offset: 0 });
    expect(jobsUrls()).toHaveLength(1);
    expect(jobsUrls()[0]).not.toMatch(/scope=/);
  });
  test("the fallback list cannot offer Start to Dispatch: every assigned-only job is refused by canStartJob (assigned, or no assignee data)", () => {
    const { canStartJob } = require("../../src/utils/roleCapabilities");
    for (const ids of [undefined, ["u-other"], ["dispatch-user"]]) {
      expect(canStartJob({ role: "Dispatch Manager", job: { status: "pending", assignee_ids: ids }, userId: "dispatch-user" })).toBe(false);
    }
  });
  test("a company page that works later fails 403: the fallback page is still assigned-only (can only ever be narrower)", async () => {
    script.push({ status: 200, json: { jobs: [{ id: "c1" }], hasMore: true } }, { status: 403 }, { status: 200, json: { jobs: [{ id: "a9" }], hasMore: false } });
    await fetchJobsPage({ companyScope: true, role: "dispatch", limit: 25, offset: 0 });
    await fetchJobsPage({ companyScope: true, role: "dispatch", limit: 25, offset: 25 });
    expect(jobsUrls()).toHaveLength(3);
    expect(jobsUrls()[2]).not.toMatch(/scope=/);
  });
});

// ---------------------------------------------------------------- (3)
describe("(3) Start refused by the server: one PUT, one message, one refetch, nothing queued (real v1 + real hook)", () => {
  let fetchLog, putStatus, putJson, v1, useJobActions, AsyncStorage;
  const mountHook = async (job, fetchJobDetail, controls = {}) => {
    let api; function H() { api = useJobActions(job, fetchJobDetail, controls); return null; }
    let t; await act(async () => { t = renderer.create(React.createElement(H)); });
    return { api: () => api, unmount: () => act(() => t.unmount()) };
  };
  beforeEach(() => {
    fresh();
    mockSecure.clear(); mockSecure.set("prism.v1.accessToken", "ACCESS"); mockSecure.set("prism.v1.refreshToken", "REFRESH");
    fetchLog = []; putStatus = 403; putJson = {};
    global.fetch.mockReset();
    global.fetch.mockImplementation(async (url, init = {}) => {
      fetchLog.push({ url: String(url), method: init.method || "GET", body: init.body });
      if (String(url).includes("/v1/auth/")) return res(401, {});
      if ((init.method || "GET") === "PUT") { if (putStatus === "throw") throw new TypeError("Network request failed"); return res(putStatus, putJson); }
      return res(200, {});
    });
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    AsyncStorage = require("@react-native-async-storage/async-storage"); AsyncStorage.clear?.();
    ({ v1 } = require("../../src/api/v1")); ({ useJobActions } = require("../../src/hooks/useJobActions"));
  });
  afterEach(() => jest.restoreAllMocks());
  const puts = () => fetchLog.filter((c) => c.method === "PUT");
  test.each([[403, {}, "permission"], [409, { errorCode: "INVALID_STATUS_TRANSITION" }, "no longer be started"]])("%i %j: exactly one PUT in_progress, one alert, one refetch, storage untouched", async (status, json, text) => {
    putStatus = status; putJson = json;
    const fetchJobDetail = jest.fn(async () => {});
    const h = await mountHook({ id: "j1", status: "pending" }, fetchJobDetail, { officeStart: true }); // r5: #31 needs the explicit office-start flag (no clock-in gate)
    await act(async () => { await h.api().updateJobStatus("in_progress"); });
    expect(puts()).toHaveLength(1);
    expect(JSON.parse(puts()[0].body)).toMatchObject({ status: "in_progress" });
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(String(Alert.alert.mock.calls[0][1])).toMatch(new RegExp(text));
    expect(fetchJobDetail).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);              // nothing queued, nothing cached
    await new Promise((r) => setTimeout(r, 50));
    expect(puts()).toHaveLength(1);                                    // and nothing retried later
    h.unmount();
  });
  test("a refused Start with a clock-in gate (assigned tech) does not call the server at all when not clocked in; other 409 codes keep the old error path (no refetch)", async () => {
    const fetchJobDetail = jest.fn(async () => {});
    const h = await mountHook({ id: "j1", status: "pending" }, fetchJobDetail, { isClockedIn: false });
    await act(async () => { await h.api().updateJobStatus("in_progress"); });
    expect(puts()).toHaveLength(0);
    h.unmount();
    putStatus = 409; putJson = { errorCode: "NOT_CLOCKED_IN", error: "Clock in first" };
    const h2 = await mountHook({ id: "j1", status: "pending" }, fetchJobDetail, { isClockedIn: true });
    await act(async () => { await h2.api().updateJobStatus("in_progress"); });
    expect(puts()).toHaveLength(1);
    expect(fetchJobDetail).toHaveBeenCalledTimes(1); // r5: #25 NOT_CLOCKED_IN prompt refetches the job once; still one PUT, no retry
    await new Promise((r) => setTimeout(r, 50));
    expect(puts()).toHaveLength(1);
    h2.unmount();
  });
  test("a 403 on a non-Start change (Pause) is not treated as the Start refusal and nothing is queued", async () => {
    putStatus = 403;
    const fetchJobDetail = jest.fn(async () => {});
    const h = await mountHook({ id: "j1", status: "in_progress" }, fetchJobDetail, { isClockedIn: true });
    await act(async () => { await h.api().updateJobStatus("scheduled"); });
    expect(puts()).toHaveLength(1);
    expect(fetchJobDetail).toHaveBeenCalledTimes(1); // r5: #25 N1 refetches after any rejected change (403/404/409/422); still one PUT, no retry, nothing queued
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    h.unmount();
  });
  test("network failure on Start: one attempt, no queue entry, no auto-retry", async () => {
    putStatus = "throw";
    const h = await mountHook({ id: "j1", status: "pending" }, jest.fn(async () => {}), { officeStart: true }); // r5
    await act(async () => { await h.api().updateJobStatus("in_progress").catch(() => {}); });
    await new Promise((r) => setTimeout(r, 50));
    expect(puts()).toHaveLength(1);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    h.unmount();
  });
});

// ---------------------------------------------------------------- (4)
describe("(4) the REAL job-detail screen: which status buttons each role is offered", () => {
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
  test("Dispatch Manager: unassigned pending job -> ONLY Start Job; read-only checklist/photos/signature", async () => {
    const s = await show("Dispatch Manager", "dm1", jobOf({ assignee_ids: [] }));
    expect(s.buttons).toEqual(["Start Job"]);
    expect(s.checklistReadOnly).toBe(true); expect(s.photoCapture).toBeFalsy(); expect(s.sigCapture).toBeFalsy();
  });
  test.each([
    ["assigned to someone else", { assignee_ids: ["other"] }],
    ["assigned to the dispatcher himself", { assignee_ids: ["dm1"] }],
    ["assignee data missing", { assignee_ids: undefined }],
    ["malformed assignee data", { assignee_ids: [7] }],
    ["legacy 'assignees' only", { assignee_ids: undefined, assignees: [] }],
    ["unassigned but in_progress", { assignee_ids: [], status: "in_progress" }],
    ["unassigned but completed", { assignee_ids: [], status: "completed" }],
    ["unassigned but cancelled", { assignee_ids: [], status: "cancelled" }],
  ])("Dispatch Manager: %s -> no status button at all", async (_l, over) => {
    const s = await show("Dispatch Manager", "dm1", jobOf(over));
    expect(s.buttons).toEqual([]);
  });
  test("Billing Manager: never any status button, on any job, even unassigned", async () => {
    for (const over of [{ assignee_ids: [] }, { assignee_ids: ["bm1"] }, { status: "in_progress", assignee_ids: ["bm1"] }, { status: "completed", assignee_ids: ["bm1"] }]) {
      const s = await show("Billing Manager", "bm1", jobOf(over));
      expect(s.buttons).toEqual([]);
      expect(s.checklistReadOnly).toBe(true);
    }
  });
  test("Admin: Start on an unassigned job", async () => {
    const s = await show("Admin", "ad1", jobOf({ assignee_ids: [] }));
    expect(s.buttons).toEqual(["Start Job"]);
  });
  test("Technician: Start on own job; (assignee-only Start is #25, unchanged here) in_progress shows Complete + Pause", async () => {
    expect((await show("Technician", "t1", jobOf({ assignee_ids: ["t1"] }))).buttons).toEqual(["Start Job"]);
    expect((await show("Technician", "t1", jobOf({ assignee_ids: ["t1"], status: "in_progress" }))).buttons).toEqual(["Complete Job", "Pause Job"]);
  });
  test("Dispatch Manager on an in_progress job never gets Complete or Pause", async () => {
    expect((await show("Dispatch Manager", "dm1", jobOf({ status: "in_progress", assignee_ids: [] }))).buttons).toEqual([]);
  });
});

// ---------------------------------------------------------------- (5)
describe("(5) lockout path: Sign out + Delete account, and nothing else", () => {
  const UNK = [undefined, null, "", "Inactive", "dispatch manager", "Billing Manager2", "Warehouse Lead", "customer", { name: "x" }];
  const label = (r) => { try { return JSON.stringify(r) ?? String(r); } catch { return String(r); } };
  let tree;
  afterEach(() => { if (tree) act(() => tree.unmount()); tree = null; jest.clearAllMocks(); });
  const byId = (root, id) => root.findAll((n) => n.props?.testID === id && typeof n.props.onPress === "function")[0];
  test.each(UNK.map((r) => [label(r), r]))("role %s: signed-in lockout screen offers Sign out, in-app Delete (-> /account/delete only) and the https web fallback; no tabs, no job data", (_l, role) => {
    fresh();
    const { useAuthStore } = require("../../src/utils/auth/store");
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", role } });
    const { router } = require("expo-router");
    const Screen = require("../../src/app/sign-in-required").default;
    act(() => { tree = renderer.create(React.createElement(Screen)); });
    const root = tree.root;
    expect(root.findAll((n) => n.props?.testID === "role-lockout").length).toBeGreaterThan(0);
    act(() => byId(root, "lockout-sign-out").props.onPress());
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    act(() => byId(root, "lockout-delete-account").props.onPress());
    expect(router.push.mock.calls).toEqual([["/account/delete"]]);
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    act(() => byId(root, "lockout-delete-account-web").props.onPress());
    expect(open.mock.calls).toEqual([["https://prismplus.ai/delete-account"]]);
    open.mockRestore();
    expect(router.replace).not.toHaveBeenCalled();
    // nothing else is pressable on the screen
    const pressables = root.findAll((n) => typeof n.props?.onPress === "function" && n.props.testID);
    expect([...new Set(pressables.map((n) => n.props.testID))].sort()).toEqual(["lockout-delete-account", "lockout-delete-account-web", "lockout-sign-out"]);
  });
  test("signed-out 'Sign in required' variant shows no lockout/Delete controls", () => {
    fresh();
    const { useAuthStore } = require("../../src/utils/auth/store");
    useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
    const Screen = require("../../src/app/sign-in-required").default;
    act(() => { tree = renderer.create(React.createElement(Screen)); });
    expect(tree.root.findAll((n) => n.props?.testID && /lockout/.test(n.props.testID))).toEqual([]);
  });
  test("static: the lockout screen imports no data layer (no v1, no hooks for jobs/queries)", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../../src/app/sign-in-required.jsx"), "utf8");
    const imports = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]).sort();
    expect(imports).toEqual(["@/utils/auth/store", "@/utils/auth/useAuth", "expo-router", "react-native", "react-native-safe-area-context"]);
  });
  test("the real /account/delete screen, mounted for an UNKNOWN role with the REAL offline-sync hook, requests no job or work data (only the deletion path)", async () => {
    fresh();
    const log = [];
    global.fetch.mockReset();
    global.fetch.mockImplementation(async (url, init = {}) => { log.push(`${init.method || "GET"} ${String(url).replace("https://api.example.invalid", "")}`); return res(200, {}); });
    mockSecure.clear(); mockSecure.set("prism.v1.accessToken", "ACCESS"); mockSecure.set("prism.v1.refreshToken", "REFRESH");
    const { useAuthStore } = require("../../src/utils/auth/store");
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", organizationId: "o1", role: "Inactive" } });
    const Screen = require("../../src/app/account/delete").default;
    await act(async () => { tree = renderer.create(React.createElement(Screen)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    const bad = log.filter((l) => /\/v1\/(jobs|work-sessions|clock|location|time|uploads|attachments|signatures|checklist|bootstrap|me\/jobs|schedule|clients|inventory|invoices)/.test(l));
    expect(bad).toEqual([]);
    expect(log.every((l) => /\/v1\/me(\b|\/account-deletion)/.test(l))).toBe(true);
    expect(log.filter((l) => l.startsWith("POST"))).toEqual([]);      // nothing is submitted without the user's confirmation
  });
});

// ---------------------------------------------------------------- (6)
describe("(6) re-gate checks kept from the earlier gate: wipe scope, #22 stage wipe, M1 dev-only log", () => {
  const KEYS = { prodA: "prism.v1.accessToken", prodR: "prism.v1.refreshToken", stageA: "prism.v1.accessToken.stage", stageR: "prism.v1.refreshToken.stage" };
  const seed = () => { mockSecure.clear(); mockSecure.set(KEYS.prodA, "pa"); mockSecure.set(KEYS.prodR, "pr"); mockSecure.set(KEYS.stageA, "sa"); mockSecure.set(KEYS.stageR, "sr"); };
  let prevToggle;
  beforeEach(() => { fresh(); prevToggle = process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE; process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1"; });
  afterEach(() => { try { require("../../src/api/environments").resetApiEnvironmentForTests(); } catch {} if (prevToggle === undefined) delete process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE; else process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = prevToggle; });
  const remaining = () => ["prodA", "prodR", "stageA", "stageR"].filter((k) => mockSecure.has(KEYS[k]));
  test("sign-out token wipe deletes ONLY the active environment's pair (stage active -> production survives; production active -> stage survives)", async () => {
    const env = require("../../src/api/environments");
    const { createSecureStoreAdapter } = require("../../src/api/tokenStorage");
    seed(); env.setApiEnvironment("stage");
    await createSecureStoreAdapter().wipe();
    expect(remaining()).toEqual(["prodA", "prodR"]);
    seed(); env.resetApiEnvironmentForTests(); env.setApiEnvironment("production");
    await createSecureStoreAdapter().wipe();
    expect(remaining()).toEqual(["stageA", "stageR"]);
  });
  test("a completed deletion (full wipe) clears BOTH environments from either active environment; WIPE_KEYS is pinned", async () => {
    const env = require("../../src/api/environments");
    const ts = require("../../src/api/tokenStorage");
    expect([...ts.WIPE_KEYS].sort()).toEqual(Object.values(KEYS).sort());
    for (const active of ["stage", "production"]) {
      seed(); env.resetApiEnvironmentForTests(); env.setApiEnvironment(active);
      await ts.createSecureStoreAdapter().wipe({ allEnvironments: true });
      expect(remaining()).toEqual([]);
    }
  });
  test("one failing delete does not leave the other key behind and the error still surfaces", async () => {
    const SS = require("expo-secure-store");
    const ts = require("../../src/api/tokenStorage");
    seed();
    const orig = SS.deleteItemAsync.getMockImplementation();
    SS.deleteItemAsync.mockImplementation(async (k) => { if (k === KEYS.prodA) throw new Error("boom"); mockSecure.delete(k); });
    await expect(ts.createSecureStoreAdapter().wipe({ allEnvironments: true })).rejects.toThrow("boom");
    expect(remaining()).toEqual(["prodA"]);
    SS.deleteItemAsync.mockImplementation(orig);
  });
  test("M1: dropping ownerless queued work logs a count-only line ONLY when __DEV__ is true; the (always-on) warn line carries no ids; foreign-owner ops drop silently from the dev log", async () => {
    const { processQueue, createOperation } = require("../../src/api/offlineQueue");
    const SESSION = { user_id: "uA", org_id: "o1" };
    const ownerless = { id: "x1", type: "location_update", timestamp: "t", retryCount: 0, nextAttemptAt: 0, progress: {}, idempotencyKey: "key-secret-0001", data: { latitude: 1, longitude: 2, jobId: "secret-job-9" } };
    const foreign = { ...ownerless, id: "x2", idempotencyKey: "key-secret-0002", owner: { user_id: "uZ", org_id: "o1" } };
    const deps = { now: () => Date.now(), readBlob: jest.fn(), put: jest.fn(), convertToJpeg: jest.fn() };
    const api = { postLocation: jest.fn(async () => ({ ok: true, status: 200 })) };
    const run = async (dev) => {
      const prev = global.__DEV__; global.__DEV__ = dev;
      const log = jest.spyOn(console, "log").mockImplementation(() => {});
      const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
      const r = await processQueue({ ops: [ownerless, foreign], api, deps, session: SESSION });
      const out = { logs: log.mock.calls.map((c) => c.join(" ")), warns: warn.mock.calls.map((c) => c.join(" ")), r };
      log.mockRestore(); warn.mockRestore(); global.__DEV__ = prev;
      return out;
    };
    const off = await run(false);
    expect(off.logs.filter((l) => /ownerless/.test(l))).toEqual([]);
    const on = await run(true);
    expect(on.logs.filter((l) => /ownerless/.test(l))).toEqual(["[offlineQueue] dropped 1 ownerless queued op(s) from before owner binding"]);
    for (const out of [off, on]) {
      expect(out.r.remaining).toEqual([]);
      expect(api.postLocation).not.toHaveBeenCalled();                    // nothing of either dropped op was sent
      expect(out.warns.join("\n")).not.toMatch(/secret|uZ|uA|o1|key-/);   // no PII / ids in the always-on warn
    }
  });
});
