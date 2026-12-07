// QA 0037 (Prism QA & Test): mobile/role-lows-dec4 @ 214c4f5, company-list 403 fallback and page-2 reload (QA Low), real useJobs hook.
// Independent of Mobile's role-lows.test.js: own fixtures, exact-list assertions, gap and duplicate probes.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("../../src/api/v1", () => {
  const actual = jest.requireActual("../../src/api/v1");
  return { ...actual, v1: { listJobs: jest.fn(), listCompanyJobs: jest.fn() } };
});
jest.mock("../../src/utils/viewMode", () => ({ useViewMode: () => ({ role: "technician" }) }));

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const AsyncStorage = require("@react-native-async-storage/async-storage").default || require("@react-native-async-storage/async-storage");
const { useJobs, fetchJobsPage, COMPANY_SCOPE_FALLBACK_STATUSES } = require("../../src/hooks/useJobs");
const { v1 } = require("../../src/api/v1");

const rows = (p, from, n) => Array.from({ length: n }, (_, i) => ({ id: `${p}${from + i}`, status: "pending", assignee_ids: [] }));
const ids = (l) => l.map((j) => j.id);
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount(user) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let api;
  function Probe() { api = useJobs(user); return null; }
  let tree;
  await act(async () => { tree = renderer.create(React.createElement(QueryClientProvider, { client }, React.createElement(Probe))); });
  await flush();
  return { get api() { return api; }, unmount: () => { act(() => tree.unmount()); client.clear(); } };
}
const DM = { id: "dm1", organizationId: "o1", role: "Dispatch Manager" };
let warn;
beforeEach(async () => { jest.clearAllMocks(); v1.listCompanyJobs.mockReset(); v1.listJobs.mockReset(); await AsyncStorage.clear(); warn = jest.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => warn.mockRestore());

describe("fallback statuses and the dev note", () => {
  test("fallback statuses are exactly 400/403/422", () => { expect([...COMPANY_SCOPE_FALLBACK_STATUSES]).toEqual([400, 403, 422]); });
  test.each([400, 403, 422])("company list %i -> assigned list served, scope 'assigned', one dev note with status", async (st) => {
    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: st, data: { errorCode: "X" } });
    v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: [], hasMore: false } });
    const r = await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 });
    expect(r.scope).toBe("assigned");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(`(${st}`);
    expect(String(warn.mock.calls[0][0])).not.toMatch(/@|address/i);
  });
  test.each([401, 404, 500, 503])("company list %i is NOT a fallback: surfaced as company/not ok, no assigned call, no dev note", async (st) => {
    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: st, data: {} });
    const r = await fetchJobsPage({ companyScope: true, role: "technician", limit: 25, offset: 0 });
    expect(r.ok).toBe(false);
    expect(r.scope).toBe("company");
    expect(v1.listJobs).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
  test("Technician / Billing / Sales / unknown roles never ask for the company list", async () => {
    v1.listJobs.mockImplementation(async () => ({ ok: true, status: 200, data: { jobs: rows("a", 1, 2), hasMore: false } }));
    for (const role of ["Technician", "DSD Driver", "Billing Manager", "Sales Manager", "Admin", "Office Dispatcher", "Foo"]) {
      const h = await mount({ id: `u-${role}`, organizationId: "o1", role });
      expect(ids(h.api.jobs)).toEqual(["a1", "a2"]);
      h.unmount();
    }
    expect(v1.listCompanyJobs).not.toHaveBeenCalled();
  });
});

describe("page-2 reload", () => {
  test("Dispatch Manager: company page 1 OK; company page 2 = 403 -> list becomes assigned page 1 only (no company rows, no dupes); later pages use assigned offsets with no gap", async () => {
    v1.listCompanyJobs.mockResolvedValueOnce({ ok: true, status: 200, data: { jobs: rows("c", 1, 25), hasMore: true } });
    const h = await mount(DM);
    expect(ids(h.api.jobs)).toEqual(ids(rows("c", 1, 25)));
    expect(v1.listCompanyJobs).toHaveBeenLastCalledWith({ date: "all", limit: 25, offset: 0 });

    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: 403, data: { errorCode: "SCOPE_NOT_ALLOWED" } });
    v1.listJobs.mockImplementation(async ({ offset }) => ({ ok: true, status: 200, data: { jobs: offset === 0 ? [...rows("a", 1, 24), { id: "a3", status: "pending" }] : rows("a", 100 + offset, 25), hasMore: true } }));
    await act(async () => { await h.api.loadMore(); });
    await flush();
    expect(ids(h.api.jobs)).toEqual([...ids(rows("a", 1, 24))]); // a3 duplicate collapsed, only assigned rows
    expect(h.api.jobs.every((j) => String(j.id).startsWith("a"))).toBe(true);
    expect(new Set(ids(h.api.jobs)).size).toBe(h.api.jobs.length);

    const company = v1.listCompanyJobs.mock.calls.length;
    await act(async () => { await h.api.loadMore(); });
    await flush();
    expect(v1.listCompanyJobs.mock.calls.length).toBe(company); // never back to the company list until refresh
    const last = v1.listJobs.mock.calls[v1.listJobs.mock.calls.length - 1][0];
    expect(last.offset).toBe(25); // server offset = raw rows already fetched (25, one was a duplicate): using the deduped count (24) would re-request a row
    expect(new Set(ids(h.api.jobs)).size).toBe(h.api.jobs.length);
    h.unmount();
  });
  // QA-L1 (role-lows-dec4), fixed in the PM-7 small pass: onRefresh() used to call setCompanyFallback(false) and query.refetch() in the same
  // tick, so the refetch ran the OLD (assigned) queryFn and the company key showed its cached page 1 with NO company request. Now the refresh
  // re-requests once the key is the company key.
  test("manual refresh after a fallback re-requests the company list (intended by the code comment)", async () => {
    v1.listCompanyJobs.mockResolvedValueOnce({ ok: true, status: 200, data: { jobs: rows("c", 1, 25), hasMore: true } });
    const h = await mount(DM);
    v1.listCompanyJobs.mockResolvedValueOnce({ ok: false, status: 403, data: {} });
    v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: rows("a", 1, 3), hasMore: false } });
    await act(async () => { await h.api.loadMore(); });
    await flush();
    expect(ids(h.api.jobs)).toEqual(["a1", "a2", "a3"]);
    v1.listCompanyJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: rows("c", 1, 5), hasMore: false } });
    const cc = v1.listCompanyJobs.mock.calls.length;
    await act(async () => { await h.api.onRefresh(); });
    await flush();
    expect(v1.listCompanyJobs.mock.calls.length - cc).toBeGreaterThanOrEqual(1);
    expect(ids(h.api.jobs)).toEqual(ids(rows("c", 1, 5)));
    h.unmount();
  });
  test("company page 2 answers 500: no fallback, page-1 rows kept untouched, no assigned call", async () => {
    v1.listCompanyJobs.mockResolvedValueOnce({ ok: true, status: 200, data: { jobs: rows("c", 1, 25), hasMore: true } });
    const h = await mount(DM);
    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: 500, data: {} });
    await act(async () => { await h.api.loadMore(); });
    await flush();
    expect(ids(h.api.jobs)).toEqual(ids(rows("c", 1, 25)));
    expect(v1.listJobs).not.toHaveBeenCalled();
    h.unmount();
  });
  test("company page 2 overlaps page 1 (list shifted): duplicates collapsed, first copy and order kept, no loss", async () => {
    v1.listCompanyJobs.mockResolvedValueOnce({ ok: true, status: 200, data: { jobs: rows("c", 1, 25), hasMore: true } });
    const h = await mount(DM);
    v1.listCompanyJobs.mockResolvedValueOnce({ ok: true, status: 200, data: { jobs: rows("c", 24, 10), hasMore: false } });
    await act(async () => { await h.api.loadMore(); });
    await flush();
    expect(ids(h.api.jobs)).toEqual(ids(rows("c", 1, 33)));
    h.unmount();
  });
  test("page 1 already fell back (422): the list is assigned-only from the start and never asks for the company list on Load more", async () => {
    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: 422, data: {} });
    v1.listJobs.mockImplementation(async ({ offset }) => ({ ok: true, status: 200, data: { jobs: rows("a", 1 + offset, 25), hasMore: offset === 0 } }));
    const h = await mount(DM);
    expect(ids(h.api.jobs)).toEqual(ids(rows("a", 1, 25)));
    const company = v1.listCompanyJobs.mock.calls.length;
    await act(async () => { await h.api.loadMore(); });
    await flush();
    expect(v1.listCompanyJobs.mock.calls.length).toBe(company);
    expect(ids(h.api.jobs)).toEqual(ids(rows("a", 1, 50)));
    h.unmount();
  });
  test("cache: an assigned fallback is stored under the assigned key, never the company key (Security F1)", async () => {
    v1.listCompanyJobs.mockResolvedValue({ ok: false, status: 403, data: {} });
    v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: rows("a", 1, 2), hasMore: false } });
    const h = await mount(DM);
    h.unmount();
    const { jobsStorageKey } = require("../../src/hooks/useJobs");
    const { apiOrigin } = require("../../src/api/offlineQueue");
    const { getApiBaseUrl } = require("../../src/api/config");
    const base = { user: { id: "dm1", organizationId: "o1" }, origin: apiOrigin(getApiBaseUrl), role: "technician" };
    expect(await AsyncStorage.getItem(jobsStorageKey({ ...base, scope: "company" }))).toBeNull();
    expect(JSON.parse(await AsyncStorage.getItem(jobsStorageKey({ ...base, scope: "assigned" }))).jobs).toHaveLength(2);
  });
});
