// PM-7 (5) / QA L-1: pull-to-refresh after a company-list fallback re-requests the company list exactly once,
// falls back again (without looping) if the server still refuses it, and a normal refresh is unchanged.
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
jest.mock("../src/utils/viewMode", () => ({ useViewMode: () => ({ role: "technician" }) }));

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const AsyncStorage = require("@react-native-async-storage/async-storage").default || require("@react-native-async-storage/async-storage");
const { useJobs } = require("../src/hooks/useJobs");
const { v1 } = require("../src/api/v1");

const rows = (p, n) => Array.from({ length: n }, (_, i) => ({ id: `${p}${i + 1}`, status: "pending", assignee_ids: [] }));
const ids = (l) => l.map((j) => j.id);
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const DM = { id: "dm1", organizationId: "o1", role: "Dispatch Manager" };
const TECH = { id: "t1", organizationId: "o1", role: "Technician" };

async function mount(user) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let api;
  function Probe() { api = useJobs(user); return null; }
  let tree;
  await act(async () => { tree = renderer.create(React.createElement(QueryClientProvider, { client }, React.createElement(Probe))); });
  await flush();
  return { get api() { return api; }, unmount: () => { act(() => tree.unmount()); client.clear(); } };
}
const okCompany = (jobs, hasMore = false) => ({ ok: true, status: 200, data: { jobs, hasMore } });
const refused = { ok: false, status: 403, data: { errorCode: "SCOPE_NOT_ALLOWED" } };
let h, warn;
beforeEach(async () => {
  jest.clearAllMocks();
  v1.listCompanyJobs.mockReset();
  v1.listJobs.mockReset();
  await AsyncStorage.clear();
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { if (h) h.unmount(); h = null; warn.mockRestore(); });

// Company page 1 loads, then page 2 is refused (403): the hook falls back to the assigned-only list.
async function fallBack() {
  v1.listCompanyJobs.mockResolvedValueOnce(okCompany(rows("c", 25), true));
  h = await mount(DM);
  v1.listCompanyJobs.mockResolvedValueOnce(refused);
  v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: rows("a", 3), hasMore: false } });
  await act(async () => { await h.api.loadMore(); });
  await flush();
  expect(ids(h.api.jobs)).toEqual(["a1", "a2", "a3"]);
}

test("refresh after a fallback asks the server for the company list once and shows it", async () => {
  await fallBack();
  v1.listCompanyJobs.mockResolvedValue(okCompany(rows("n", 4)));
  const before = v1.listCompanyJobs.mock.calls.length;
  await act(async () => { await h.api.onRefresh(); });
  await flush();
  expect(v1.listCompanyJobs.mock.calls.length - before).toBe(1);
  expect(ids(h.api.jobs)).toEqual(["n1", "n2", "n3", "n4"]);
});

test("refresh after a fallback when the server still refuses the company list: assigned list again, no request loop", async () => {
  await fallBack();
  v1.listCompanyJobs.mockResolvedValue(refused);
  const before = v1.listCompanyJobs.mock.calls.length;
  await act(async () => { await h.api.onRefresh(); });
  await flush();
  await flush();
  expect(v1.listCompanyJobs.mock.calls.length - before).toBe(1);
  expect(ids(h.api.jobs)).toEqual(["a1", "a2", "a3"]);
});

test("a refresh with no fallback still refetches the current list once (unchanged)", async () => {
  v1.listCompanyJobs.mockResolvedValue(okCompany(rows("c", 2)));
  h = await mount(DM);
  const before = v1.listCompanyJobs.mock.calls.length;
  await act(async () => { await h.api.onRefresh(); });
  await flush();
  expect(v1.listCompanyJobs.mock.calls.length - before).toBe(1);
});

test("a technician (assigned list only) refreshes the assigned list and never asks for the company list", async () => {
  v1.listJobs.mockResolvedValue({ ok: true, status: 200, data: { jobs: rows("a", 2), hasMore: false } });
  h = await mount(TECH);
  await act(async () => { await h.api.onRefresh(); });
  await flush();
  expect(v1.listCompanyJobs).not.toHaveBeenCalled();
  expect(v1.listJobs.mock.calls.length).toBe(2);
});
