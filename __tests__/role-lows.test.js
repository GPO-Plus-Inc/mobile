// Role Lows (Dec 4): QA Lows + Security R1/R3/F1 on top of #29 (361b58a).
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

describe("item 2 (QA Low): Sales Manager view-only; Office Dispatcher locked out (not an API role)", () => {
  const VIEW_ONLY = Object.fromEntries(Object.keys(ROLE_CAPABILITIES.technician).map((k) => [k, k === "viewJobs" || k === "viewLineItems"])); // viewLineItems: Sales sees line items + prices read-only (Dec 8 ruling)
  test.each(["Sales Manager", "sales", "sales_manager"])(
    "%s: view jobs + read-only line items only, still staff (Settings / Sign out / Delete account), tabs Home/Jobs/Settings",
    (role) => {
      // Bryan's Dec 12 8:38 AM ruling + QA F-1 (#48 r3): Sales sends the report to the customer on file only,
      // so sendDocument is true; sendDocumentCustomAddress stays false (never sends `to`).
      expect(getRoleCapabilities(role)).toEqual({ ...VIEW_ONLY, sendDocument: true });
      expect(getRoleCapabilities(role).sendDocumentCustomAddress).toBe(false);
      expect(tabsOf(role, PERMISSION_TAB_STRINGS)).toEqual(["home", "jobs", "settings"]);
    },
  );
  test.each(["Office Dispatcher", "office dispatcher", "office_dispatcher", "office-dispatcher", "Dispatcher", "dispatcher"])(
    "%s: no capabilities, no tabs (lockout screen), never Dispatch Manager",
    (role) => {
      expect(Object.values(getRoleCapabilities(role)).every((v) => v === false)).toBe(true);
      expect(tabsOf(role, PERMISSION_TAB_STRINGS)).toEqual([]);
      expect(normalizeRole(role)).not.toBe("dispatchManager");
    },
  );
  test("API seed: Sales Manager has job.view but no job.update(.assigned), attendance.clock or tracking.report", () => {
    // copied read-only from API config/rolePermissions.js SALES_MANAGER
    const SALES = ["client.view", "client.create", "client.update", "estimate.view", "estimate.create", "estimate.update", "account.view", "job.view", "web.access"];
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

describe("item 4 (Security F1): company and assigned lists never share a cache entry or query key", () => {
  const { fetchJobsPage, jobsStorageKey, jobsQueryKey } = require("../src/hooks/useJobs");
  const { v1 } = require("../src/api/v1");
  const user = { id: "u1", organizationId: "o1" };
  const origin = "https://api.example.invalid";
  beforeEach(() => jest.clearAllMocks());

  test("storage keys differ by scope and include user, org and origin", () => {
    const c = jobsStorageKey({ user, origin, role: "technician", scope: "company" });
    const a = jobsStorageKey({ user, origin, role: "technician", scope: "assigned" });
    expect(c).not.toBe(a);
    for (const k of [c, a]) {
      expect(k).toContain("u1");
      expect(k).toContain("o1");
      expect(k).toContain(encodeURIComponent(origin));
    }
    expect(jobsStorageKey({ user: { id: "u2", organizationId: "o1" }, origin, role: "technician", scope: "company" })).not.toBe(c);
    expect(jobsStorageKey({ user: { id: "u1", organizationId: "o2" }, origin, role: "technician", scope: "company" })).not.toBe(c);
    expect(jobsStorageKey({ user, origin: "https://other.invalid", role: "technician", scope: "company" })).not.toBe(c);
  });
  test("query keys carry user, org, origin, role and scope", () => {
    expect(jobsQueryKey({ user, origin, role: "technician", scope: "company" })).toEqual(["jobs", "u1", "o1", origin, "technician", "company"]);
    expect(jobsQueryKey({ user, origin, role: "technician", scope: "assigned" })).toEqual(["jobs", "u1", "o1", origin, "technician", "assigned"]);
    expect(jobsQueryKey({ user: { id: "u1", org_id: "o9" }, origin, role: "technician", scope: "x" })[2]).toBe("o9");
  });
  test("fetchJobsPage reports the SERVED scope (an assigned fallback is never labelled company)", async () => {
    v1.listCompanyJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [], hasMore: false } });
    expect((await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 })).scope).toBe("company");
    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: 403, data: { errorCode: "SCOPE_NOT_ALLOWED" } });
    v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [], hasMore: false } });
    expect((await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 })).scope).toBe("assigned");
    expect((await fetchJobsPage({ companyScope: false, role: "technician", limit: 25, offset: 0 })).scope).toBe("assigned");
  });
  test("the hook writes the cache under the served scope's key", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../src/hooks/useJobs.js"), "utf8");
    expect(src).toMatch(/jobsStorageKey\(\{ user: \{ id: user\?\.id, organizationId: orgId \}, origin, role, scope \}\)/);
    expect(src).not.toMatch(/queryKey: \["jobs", user\?\.id \|\| null, role/);
  });
});

jest.mock("../src/utils/viewMode", () => ({ useViewMode: () => ({ role: "technician" }) }));

describe("item 5 (QA Low): company-list fallback is logged in dev and never leaves gaps or duplicates", () => {
  const React = require("react");
  const renderer = require("react-test-renderer");
  const { act } = renderer;
  const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
  const { useJobs, fetchJobsPage, dedupeJobsById } = require("../src/hooks/useJobs");
  const { v1 } = require("../src/api/v1");
  const page = (prefix, from, n) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${from + i}`, status: "pending" }));
  const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  let warn;
  beforeEach(() => {
    jest.clearAllMocks();
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  async function mount(user) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    let api;
    function Probe() { api = useJobs(user); return null; }
    let tree;
    await act(async () => {
      tree = renderer.create(React.createElement(QueryClientProvider, { client }, React.createElement(Probe)));
    });
    await flush();
    return { get api() { return api; }, unmount: () => { act(() => tree.unmount()); client.clear(); }, client };
  }

  test("dedupeJobsById keeps the first copy and keeps id-less rows", () => {
    expect(dedupeJobsById([{ id: 1 }, { id: "1" }, { id: 2 }, { x: 1 }, { x: 2 }, { id: 2 }])).toEqual([{ id: 1 }, { id: 2 }, { x: 1 }, { x: 2 }]);
  });

  test("403 on the company list logs a dev-only note (status + code, no PII)", async () => {
    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: 403, data: { errorCode: "SCOPE_NOT_ALLOWED" } });
    v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [], hasMore: false } });
    await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/company list refused \(403 SCOPE_NOT_ALLOWED\)/);
    warn.mockClear();
    v1.listCompanyJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [], hasMore: false } });
    await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 });
    expect(warn).not.toHaveBeenCalled();
  });

  test("company scope failing on page 2: list is refetched from page 1 as assigned-only, no company rows left, no duplicates", async () => {
    v1.listCompanyJobs.mockResolvedValueOnce({ ok: true, status: 200, data: { jobs: page("c", 1, 25), hasMore: true } });
    const h = await mount({ id: "dm1", organizationId: "o1", role: "Dispatch Manager" });
    expect(h.api.jobs.map((j) => j.id)).toEqual(page("c", 1, 25).map((j) => j.id));

    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: 403, data: { errorCode: "SCOPE_NOT_ALLOWED" } });
    v1.listJobs.mockImplementation(async ({ offset }) => ({ ok: true, status: 200, data: { jobs: offset === 0 ? [...page("a", 1, 3), { id: "a2", status: "pending" }] : page("a", 90, 2), hasMore: false } }));
    await act(async () => { await h.api.loadMore(); });
    await flush();
    // the mismatched page-2 answer (offset 25) was discarded; page 1 refetched as assigned-only
    const offsets = v1.listJobs.mock.calls.map((c) => c[0].offset);
    expect(offsets).toContain(0);
    expect(h.api.jobs.map((j) => j.id)).toEqual(["a1", "a2", "a3"]);
    expect(h.api.jobs.some((j) => String(j.id).startsWith("c"))).toBe(false);
    // later pages stay assigned-only (no company request again until a manual refresh)
    const companyCalls = v1.listCompanyJobs.mock.calls.length;
    await act(async () => { await h.api.loadMore(); });
    await flush();
    expect(v1.listCompanyJobs.mock.calls.length).toBe(companyCalls);
    h.unmount();
  });

  test("page 1 already fell back: Load more pages the assigned list (never asks for the company list) and dedupes overlaps", async () => {
    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: 422, data: {} });
    v1.listJobs.mockImplementation(async ({ offset }) => ({ ok: true, status: 200, data: { jobs: offset === 0 ? page("a", 1, 25) : page("a", 25, 25), hasMore: offset === 0 } }));
    const h = await mount({ id: "dm1", organizationId: "o1", role: "Dispatch Manager" });
    expect(h.api.jobs).toHaveLength(25);
    const companyCalls = v1.listCompanyJobs.mock.calls.length;
    await act(async () => { await h.api.loadMore(); });
    await flush();
    expect(v1.listCompanyJobs.mock.calls.length).toBe(companyCalls);
    expect(v1.listJobs).toHaveBeenLastCalledWith({ date: "today", limit: 25, offset: 25, role: "technician" });
    const ids = h.api.jobs.map((j) => j.id);
    expect(ids).toHaveLength(49); // a1..a49, the overlapping a25 kept once
    expect(new Set(ids).size).toBe(ids.length);
    h.unmount();
  });
});

describe("item 6 (Security G1): a prismplus://account/delete deep link can never start a deletion by itself", () => {
  const fs = require("fs");
  const path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "../src/app/account/delete.jsx"), "utf8");
  test("the delete screen reads no route/deep-link params", () => {
    expect(src).not.toMatch(/useLocalSearchParams|useGlobalSearchParams|useSearchParams|Linking\.getInitialURL|Linking\.addEventListener/);
  });
  test("submit is only wired to the in-screen Delete button or the in-screen discard confirmation, never called from an effect", () => {
    const calls = src.match(/\bsubmit\(/g) || [];
    expect(calls).toEqual([]); // never invoked directly
    const refs = (src.match(/onPress[=:]\s*\{?\s*submit\b/g) || []).length;
    expect(refs).toBe(2); // onPress={submit} on the button, onPress: submit in the confirm Alert
  });
  test("the request needs the in-screen password AND the typed confirm word", () => {
    const { isDeletionFormValid } = require("../src/app/account/delete");
    const { ACCOUNT_DELETION_CONFIRM_WORD } = require("../src/api/v1");
    expect(isDeletionFormValid("", ACCOUNT_DELETION_CONFIRM_WORD)).toBe(false);
    expect(isDeletionFormValid("pw", "")).toBe(false);
    expect(isDeletionFormValid("pw", ACCOUNT_DELETION_CONFIRM_WORD.toLowerCase())).toBe(ACCOUNT_DELETION_CONFIRM_WORD === ACCOUNT_DELETION_CONFIRM_WORD.toLowerCase());
    expect(isDeletionFormValid("pw", ACCOUNT_DELETION_CONFIRM_WORD)).toBe(true);
  });
});
