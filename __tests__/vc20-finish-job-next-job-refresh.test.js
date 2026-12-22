// vc20 (Bryan, live Android QA Dec 22): after completing a job and tapping "Finish Job", the app
// went back to Home but the "Next Job" card still showed the job just finished, and the Jobs tab
// still showed that job with its old status (e.g. "Assigned") instead of "Completed".
// Cause: useJobs caches GET /v1/jobs for 60s, Complete Job only refreshed the job detail, and
// Finish Job only navigated, so the shared ["jobs", ...] lists were never updated or refetched.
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

// Fake navigation (React Navigation NavigationContext) so focus / blur can be simulated.
const mockNav = {
  listeners: {},
  focused: true,
  isFocused() { return this.focused; },
  addListener(evt, cb) {
    (this.listeners[evt] = this.listeners[evt] || []).push(cb);
    return () => { this.listeners[evt] = (this.listeners[evt] || []).filter((f) => f !== cb); };
  },
  emit(evt) { (this.listeners[evt] || []).slice().forEach((f) => f()); },
};
jest.mock("@react-navigation/core", () => {
  const actual = jest.requireActual("@react-navigation/core");
  const R = require("react");
  return { ...actual, NavigationContext: R.createContext(mockNav) };
});

const HOUR = 3600 * 1000;
const future = (h) => new Date(Date.now() + h * HOUR).toISOString();
const mockState = { job: {}, me: null, list: [], listDelayMs: 0 };
const mockRequests = [];
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const request = async (p, init) => {
    const full = String(p);
    const path = full.split("?")[0];
    const method = (init && init.method) || "GET";
    mockRequests.push({ path, method });
    let body;
    let status = 200;
    if (path === "/v1/me") body = mockState.me;
    else if (path === "/v1/jobs" && method === "GET") {
      if (mockState.listDelayMs) await new Promise((r) => setTimeout(r, mockState.listDelayMs));
      body = { jobs: mockState.list.map((j) => ({ ...j })), hasMore: false };
    } else if (path === "/v1/jobs/job-14/complete" && method === "POST") {
      mockState.job = { ...mockState.job, status: "completed" };
      mockState.list = mockState.list.map((j) => (j.id === "job-14" ? { ...j, status: "completed" } : j));
      body = { success: true, job: mockState.job };
    } else if (path === "/v1/jobs/job-14" && method === "PUT") {
      const next = init && init.body ? JSON.parse(init.body).status : undefined;
      if (next) {
        mockState.job = { ...mockState.job, status: next };
        mockState.list = mockState.list.map((j) => (j.id === "job-14" ? { ...j, status: next } : j));
      }
      body = { success: true, job: mockState.job };
    } else if (path === "/v1/jobs/job-14") body = { ...mockState.job, line_items: [] };
    else if (path === "/v1/work-sessions") body = { isClockedIn: true, status: "clocked_in" };
    else body = { items: [], data: [], activities: [], total: 0 };
    const text = JSON.stringify(body);
    return { ok: status < 400, status, text: async () => text, json: async () => JSON.parse(text), headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { router } = require("expo-router");
const sync = require("../src/utils/jobsListSync");

const job14 = (status) => ({ id: "job-14", title: "Job 14", status, scheduled_start: future(1), client_name: "Store", assignee_ids: ["u-tech"] });
const job15 = () => ({ id: "job-15", title: "Job 15", status: "assigned", scheduled_start: future(2), client_name: "Store", assignee_ids: ["u-tech"] });

function signIn() {
  const { useAuthStore } = require("../src/utils/auth/store");
  mockState.me = { id: "u-tech", role: "Technician", permissions: [] };
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: "u-tech", role: "Technician", organizationId: "o1", permissions: [] } });
}
const textOf = (tree) => { const o = []; const w = (n) => { if (n == null) return; if (typeof n === "string") o.push(n); else if (Array.isArray(n)) n.forEach(w); else w(n.children); }; w(tree.toJSON()); return o.join(" | "); };
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); };
const hosts = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const pressable = (node) => { let n = node; while (n && typeof n.props?.onPress !== "function") n = n.parent; return n; };
async function press(node) { await act(async () => { pressable(node).props.onPress(); }); await settle(); }
const listGets = () => mockRequests.filter((r) => r.path === "/v1/jobs" && r.method === "GET").length;
const writes = () => mockRequests.filter((r) => r.method !== "GET" && r.method !== "HEAD");

let trees = [];
async function mountApp() {
  const QC = require("@tanstack/react-query");
  const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const Home = require("../src/app/(tabs)/home.jsx").default;
  const Jobs = require("../src/app/(tabs)/index.jsx").default;
  const Job = require("../src/app/(tabs)/job/[id]").default;
  const wrap = (C) => React.createElement(QC.QueryClientProvider, { client }, React.createElement(C));
  const out = {};
  await act(async () => {
    out.home = renderer.create(wrap(Home));
    out.jobs = renderer.create(wrap(Jobs));
    out.job = renderer.create(wrap(Job));
  });
  await settle(12);
  trees.push([out, client]);
  return out;
}

beforeEach(async () => {
  mockRequests.length = 0;
  mockState.listDelayMs = 0;
  mockState.job = { ...job14("in_progress"), job_type: "delivery", actual_start: new Date().toISOString() };
  mockState.list = [job14("assigned"), job15()];
  mockNav.listeners = {};
  mockNav.focused = true;
  sync.resetConfirmedJobStatuses();
  signIn();
  for (const k of Object.keys(router)) if (typeof router[k]?.mockClear === "function") router[k].mockClear();
  jest.spyOn(console, "log").mockImplementation(() => {});
  const AsyncStorage = require("@react-native-async-storage/async-storage").default || require("@react-native-async-storage/async-storage");
  await AsyncStorage.clear();
});
afterEach(async () => {
  for (const [o, c] of trees) {
    await act(async () => { for (const t of [o.home, o.jobs, o.job]) { try { t.unmount(); } catch {} } });
    c.clear();
  }
  trees = [];
  jest.restoreAllMocks();
});

describe("vc20: Finish Job -> Home Next Job + Jobs tab refresh", () => {
  test("complete + Finish Job: Home Next Job moves to the next open job and the Jobs tab drops the finished job, with no manual refresh", async () => {
    const app = await mountApp();
    expect(textOf(app.home)).toContain("Job 14");
    expect(textOf(app.jobs)).toContain("Job 14");

    // Complete Job on the job screen (server confirms via POST /complete).
    const complete = app.job.root.findAll((n) => typeof n.props?.onPress === "function" && textOf({ toJSON: () => n }) !== "" && /Complete Job/.test(textOf({ toJSON: () => ({ children: n.children }) })));
    // Fall back to the ActionButtons prop if the button text is nested differently.
    if (complete.length) await press(complete[complete.length - 1]);
    else {
      const { ActionButtons } = require("../src/components/JobDetail/ActionButtons");
      const ab = app.job.root.findAllByType(ActionButtons)[0];
      await act(async () => { await ab.props.statusActions.find((a) => a.label === "Complete Job").onPress(); });
      await settle();
    }
    expect(mockRequests.some((r) => r.path === "/v1/jobs/job-14/complete" && r.method === "POST")).toBe(true);
    expect(hosts(app.job, "finish-job-button").length).toBe(1);

    // Home and Jobs tab already reflect the completion before Finish Job is tapped.
    expect(textOf(app.home)).not.toContain("Job 14");
    expect(textOf(app.home)).toContain("Job 15");

    const before = writes().length;
    await press(hosts(app.job, "finish-job-button")[0]);
    expect(router.navigate).toHaveBeenCalledWith("/(tabs)/home");
    expect(writes().length).toBe(before); // vc18 rule: Finish Job performs no write

    const homeText = textOf(app.home);
    expect(homeText).not.toContain("Job 14");
    expect(homeText).toContain("Job 15");
    const card = hosts(app.home, "next-job-card")[0];
    await press(card);
    expect(router.push).toHaveBeenCalledWith("/(tabs)/job/job-15");
    expect(router.push).not.toHaveBeenCalledWith("/(tabs)/job/job-14");
    expect(textOf(app.jobs)).not.toContain("Job 14");
  });

  test("when the finished job was the last open job, Home shows the no-upcoming-jobs state", async () => {
    mockState.list = [job14("assigned")];
    const app = await mountApp();
    sync.recordConfirmedJobStatus("job-14", "completed");
    await settle();
    expect(textOf(app.home)).toContain("No upcoming jobs scheduled.");
  });

  test("Job 14 symptom: a confirmed completion flips the stale 'Assigned' list status right away, even if the list refetch is slow", async () => {
    const app = await mountApp();
    mockState.listDelayMs = 400;
    mockState.list = mockState.list.map((j) => ({ ...j })); // server still says assigned until completion
    await act(async () => { sync.recordConfirmedJobStatus("job-14", "completed"); });
    // Jobs tab for a field role hides completed jobs from the active queue: the stale Assigned row is gone.
    expect(textOf(app.jobs)).not.toContain("Job 14");
    expect(textOf(app.home)).toContain("Job 15");
    await settle(100);
  });

  test("a list response from a request started BEFORE the completion cannot bring back the old status", async () => {
    const started = sync.jobsListRequestMarker();
    sync.recordConfirmedJobStatus("job-14", "completed");
    sync.reconcileConfirmedJobStatuses([{ id: "job-14", status: "assigned" }], started);
    expect(sync.applyConfirmedJobStatuses([{ id: "job-14", status: "assigned" }])[0].status).toBe("completed");
    // A request started AFTER the completion is trusted (server is the source of truth, e.g. Restart).
    const later = sync.jobsListRequestMarker();
    sync.reconcileConfirmedJobStatuses([{ id: "job-14", status: "in_progress" }], later);
    expect(sync.applyConfirmedJobStatuses([{ id: "job-14", status: "in_progress" }])[0].status).toBe("in_progress");
  });

  test("returning to Home after it was blurred refetches the jobs list; the initial focus does not double-fetch", async () => {
    const app = await mountApp();
    const initial = listGets();
    await act(async () => { mockNav.emit("focus"); });
    await settle();
    expect(listGets()).toBe(initial);
    await act(async () => { mockNav.emit("blur"); });
    mockState.list = [job15()];
    await act(async () => { mockNav.emit("focus"); });
    await settle();
    expect(listGets()).toBeGreaterThan(initial);
    expect(textOf(app.home)).not.toContain("Job 14");
  });

  test("Finish Job refreshes the jobs lists (GET only) and navigates Home", async () => {
    mockState.job = { ...mockState.job, status: "completed" };
    const app = await mountApp();
    const gets = listGets();
    const w = writes().length;
    await press(hosts(app.job, "finish-job-button")[0]);
    expect(router.navigate).toHaveBeenCalledWith("/(tabs)/home");
    expect(listGets()).toBeGreaterThan(gets);
    expect(writes().length).toBe(w);
  });
});
