// vc20 (Bryan, Dec 22): Jobs tab Open / Completed segmented toggle with counts, default Open, for
// every role; completing + finishing a job moves it from Open into Completed (and updates Home's
// Next Job card) without pull-to-refresh or restart.
jest.setTimeout(30000);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismissTo: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useLocalSearchParams: () => ({ id: "job-14" }),
  Redirect: () => null,
}));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });

const HOUR = 3600 * 1000;
const future = (h) => new Date(Date.now() + h * HOUR).toISOString();
const mockState = { job: {}, me: null, list: [] };
const mockRequests = [];
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const request = async (p, init) => {
    const path = String(p).split("?")[0];
    const method = (init && init.method) || "GET";
    mockRequests.push({ path, method });
    let body;
    if (path === "/v1/me") body = mockState.me;
    else if (path === "/v1/jobs" && method === "GET") body = { jobs: mockState.list.map((j) => ({ ...j })), hasMore: false };
    else if (path === "/v1/jobs/job-14/complete" && method === "POST") {
      mockState.job = { ...mockState.job, status: "completed" };
      mockState.list = mockState.list.map((j) => (j.id === "job-14" ? { ...j, status: "completed" } : j));
      body = { success: true, job: mockState.job };
    } else if (path === "/v1/jobs/job-14") body = { ...mockState.job, line_items: [] };
    else if (path === "/v1/work-sessions") body = { isClockedIn: true, status: "clocked_in" };
    else body = { items: [], data: [], activities: [], total: 0 };
    const text = JSON.stringify(body);
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text), headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const sync = require("../src/utils/jobsListSync");
const { JobsList, closedJobs } = require("../src/components/JobsScreen/JobsList");
const { BLEND } = require("../src/constants/brand");

const textOf = (node) => {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (node.toJSON && node.children === undefined) return textOf(node.toJSON());
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  return textOf(node.children);
};
const flat = (style) => [].concat(style || []).flat(Infinity).reduce((a, s) => Object.assign(a, s || {}), {});
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); };
const hosts = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const pressable = (node) => { let n = node; while (n && typeof n.props?.onPress !== "function") n = n.parent; return n; };
async function press(node) { await act(async () => { pressable(node).props.onPress(); }); await settle(); }

function signIn(role = "Technician", id = "u-tech") {
  const { useAuthStore } = require("../src/utils/auth/store");
  mockState.me = { id, role, permissions: [] };
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id, role, organizationId: "o1", permissions: [] } });
}

const trees = [];
function renderList(jobs) {
  let t;
  act(() => { t = renderer.create(React.createElement(JobsList, { jobs, refreshing: false, onRefresh: () => {}, insets: { bottom: 0 } })); });
  trees.push(t);
  return t;
}

const mixed = [
  { id: "a", title: "Open job A", status: "assigned" },
  { id: "b", title: "Done job B", status: "completed" },
  { id: "c", title: "Canceled job C", status: "cancelled" },
  { id: "d", title: "Working job D", status: "in_progress" },
  { id: "e", title: "Paused job E", status: "paused" },
];

beforeEach(async () => {
  mockRequests.length = 0;
  sync.resetConfirmedJobStatuses();
  signIn();
  jest.spyOn(console, "log").mockImplementation(() => {});
  const AS = require("@react-native-async-storage/async-storage");
  await (AS.default || AS).clear();
});
afterEach(() => {
  while (trees.length) { const t = trees.pop(); try { act(() => t.unmount()); } catch {} }
  sync.resetConfirmedJobStatuses();
  jest.restoreAllMocks();
});

describe("Jobs tab Open / Completed toggle", () => {
  test.each(["Technician", "DSD Driver", "Admin", "Dispatch Manager"])("%s: defaults to Open with counts on both segments", (role) => {
    signIn(role);
    const t = renderList(mixed);
    const all = textOf(t);
    expect(hosts(t, "jobs-segment-toggle").length).toBe(1);
    expect(all).toContain("Open (3)");
    expect(all).toContain("Completed (2)");
    expect(all).toContain("Open job A");
    expect(all).toContain("Working job D");
    expect(all).toContain("Paused job E");
    expect(all).not.toContain("Done job B");
    expect(all).not.toContain("Canceled job C");
    expect(pressable(hosts(t, "jobs-segment-open")[0]).props.accessibilityState).toEqual({ selected: true });
  });

  test("switching to Completed shows completed jobs and canceled jobs (with their own Cancelled badge)", () => {
    const t = renderList(mixed);
    act(() => pressable(hosts(t, "jobs-segment-completed")[0]).props.onPress());
    const all = textOf(t);
    expect(all).toContain("Done job B");
    expect(all).toContain("Canceled job C");
    expect(all).toContain("Cancelled");
    expect(all).not.toContain("Open job A");
    expect(all).not.toContain("Working job D");
    act(() => pressable(hosts(t, "jobs-segment-open")[0]).props.onPress());
    expect(textOf(t)).toContain("Open job A");
    expect(textOf(t)).not.toContain("Done job B");
  });

  test("empty Completed segment shows its own empty state", () => {
    const t = renderList([mixed[0]]);
    expect(textOf(t)).toContain("Completed (0)");
    act(() => pressable(hosts(t, "jobs-segment-completed")[0]).props.onPress());
    expect(textOf(t)).toContain("No completed jobs yet");
  });

  test("closedJobs keeps input order and handles non-arrays", () => {
    expect(closedJobs(mixed).map((j) => j.id)).toEqual(["b", "c"]);
    expect(closedJobs(null)).toEqual([]);
  });

  test("toggle uses only Blend brand colors (selected segment Blend primary with white text)", () => {
    const t = renderList(mixed);
    const open = hosts(t, "jobs-segment-open")[0];
    const done = hosts(t, "jobs-segment-completed")[0];
    expect(flat(open.props.style).backgroundColor).toBe(BLEND.primary);
    expect(flat(done.props.style).backgroundColor).toBe("transparent");
    expect(flat(hosts(t, "jobs-segment-toggle")[0].props.style).backgroundColor).toBe(BLEND.primaryTint);
  });
});

describe("completing + finishing a job updates the Jobs tab segments and Home live", () => {
  const job14 = (status) => ({ id: "job-14", title: "Job 14", status, scheduled_start: future(1), client_name: "Store", assignee_ids: ["u-tech"] });
  const job15 = () => ({ id: "job-15", title: "Job 15", status: "assigned", scheduled_start: future(2), client_name: "Store", assignee_ids: ["u-tech"] });
  let app;
  async function mountApp() {
    const QC = require("@tanstack/react-query");
    const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const wrap = (C) => React.createElement(QC.QueryClientProvider, { client }, React.createElement(C));
    const out = { client };
    await act(async () => {
      out.home = renderer.create(wrap(require("../src/app/(tabs)/home.jsx").default));
      out.jobs = renderer.create(wrap(require("../src/app/(tabs)/index.jsx").default));
      out.job = renderer.create(wrap(require("../src/app/(tabs)/job/[id]").default));
    });
    await settle(12);
    app = out;
    return out;
  }
  beforeEach(() => {
    mockState.job = { ...job14("in_progress"), job_type: "delivery", actual_start: new Date().toISOString() };
    mockState.list = [job14("assigned"), job15()];
  });
  afterEach(async () => {
    if (!app) return;
    const o = app; app = null;
    await act(async () => { for (const t of [o.home, o.jobs, o.job]) { try { t.unmount(); } catch {} } });
    o.client.clear();
  });

  test("Job 14: after Complete Job the Jobs tab shows Open (1) / Completed (1); Completed lists Job 14 as Completed; Home Next Job is Job 15", async () => {
    const a = await mountApp();
    expect(textOf(a.jobs)).toContain("Open (2)");
    expect(textOf(a.jobs)).toContain("Completed (0)");
    expect(textOf(a.home)).toContain("Job 14");

    const complete = a.job.root.findAll((n) => typeof n.props?.onPress === "function" && /Complete Job/.test(textOf({ toJSON: () => ({ children: n.children }) })));
    expect(complete.length).toBeGreaterThan(0);
    await press(complete[complete.length - 1]);
    await settle(12);
    expect(mockRequests.some((r) => r.path === "/v1/jobs/job-14/complete" && r.method === "POST")).toBe(true);

    // Finish Job is navigation only; tapping it still triggers no write.
    const writesBefore = mockRequests.filter((r) => r.method !== "GET" && r.method !== "HEAD").length;
    await press(hosts(a.job, "finish-job-button")[0]);
    expect(mockRequests.filter((r) => r.method !== "GET" && r.method !== "HEAD").length).toBe(writesBefore);

    const jobsText = textOf(a.jobs);
    expect(jobsText).toContain("Open (1)");
    expect(jobsText).toContain("Completed (1)");
    expect(jobsText).not.toContain("Job 14"); // Open segment no longer lists it (stale "Assigned" row gone)
    expect(jobsText).toContain("Job 15");

    act(() => pressable(hosts(a.jobs, "jobs-segment-completed")[0]).props.onPress());
    const doneText = textOf(a.jobs);
    expect(doneText).toContain("Job 14");
    expect(doneText).toContain("Completed");
    expect(doneText).not.toContain("Assigned");
    expect(doneText).not.toContain("Job 15");

    const homeText = textOf(a.home);
    expect(homeText).not.toContain("Job 14");
    expect(homeText).toContain("Job 15");
  });

  test("Finish Job is only offered once the job is completed (never on assigned / in_progress jobs)", async () => {
    mockState.job = { ...mockState.job, status: "in_progress" };
    const a = await mountApp();
    expect(hosts(a.job, "finish-job-button").length).toBe(0);
  });
});
