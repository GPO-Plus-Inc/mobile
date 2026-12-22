// vc18 (Bryan, Dec 21): after the driver completes a job, a "Finish Job" button sits above
// "Restart Job" on the job detail screen. Tapping it closes the job page and takes the driver back
// to the Home tab. It is shown ONLY in the completed state (never scheduled / assigned /
// in progress / paused / cancelled) and performs no status change or API call.
// Rendered with the REAL job screen over a fake transport, plus the ActionButtons component.
jest.setTimeout(30000);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 48, bottom: 48, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismissTo: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useLocalSearchParams: () => ({ id: "job-1" }),
  Redirect: () => null,
}));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });

const mockState = { job: {}, me: null };
const mockRequests = [];
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const request = async (p, init) => {
    const path = String(p).split("?")[0];
    const method = (init && init.method) || "GET";
    mockRequests.push({ path, method });
    let body;
    if (path === "/v1/me") body = mockState.me;
    else if (path === "/v1/jobs/job-1") body = { ...mockState.job, line_items: [] };
    else if (path === "/v1/work-sessions") body = { isClockedIn: true, status: "clocked_in" };
    else body = { items: [], data: [], activities: [], total: 0 };
    const text = JSON.stringify(body);
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text), headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const fs = require("fs");
const path = require("path");
const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { router } = require("expo-router");
const { ActionButtons } = require("../src/components/JobDetail/ActionButtons");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const flat = (style) => [].concat(style || []).flat(Infinity).reduce((a, s) => Object.assign(a, s || {}), {});

const baseJob = (extra = {}) => ({
  id: "job-1",
  status: "completed",
  job_type: "delivery",
  title: "QA DSD Prism Test Job 23 - 2026-12-21",
  client_name: "Store",
  assignee_ids: ["u-tech"],
  actual_start: "2026-12-21T17:00:00.000Z",
  actual_end: "2026-12-21T18:00:00.000Z",
  ...extra,
});

function signIn(role = "Technician", id = "u-tech") {
  const { useAuthStore } = require("../src/utils/auth/store");
  mockState.me = { id, role, permissions: [] };
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id, role, organizationId: "o1", permissions: [] } });
}
const textOf = (tree) => { const o = []; const w = (n) => { if (n == null) return; if (typeof n === "string") o.push(n); else if (Array.isArray(n)) n.forEach(w); else w(n.children); }; w(tree.toJSON()); return o.join(" | "); };
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

let trees = [];
async function renderJob() {
  const Screen = require("../src/app/(tabs)/job/[id]").default;
  const QC = require("@tanstack/react-query");
  const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  let tree;
  await act(async () => { tree = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen))); });
  await settle();
  trees.push([tree, client]);
  return tree;
}
const hosts = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
// Nearest ancestor (or self) that handles presses.
const pressable = (node) => { let n = node; while (n && typeof n.props?.onPress !== "function") n = n.parent; return n; };
async function press(node) { await act(async () => { pressable(node).props.onPress(); }); await settle(); }
const finish = (tree) => hosts(tree, "finish-job-button");
const restart = (tree) => hosts(tree, "restart-job-button");
const writes = () => mockRequests.filter((r) => r.method !== "GET" && r.method !== "HEAD");
// Position of a host node in the rendered tree (document order), for the "above" check.
function order(tree) {
  const out = [];
  const walk = (n) => { if (!n || typeof n !== "object") return; if (Array.isArray(n)) return n.forEach(walk); out.push(n); (n.children || []).forEach(walk); };
  walk(tree.toJSON());
  return out;
}
// The sticky bottom bar: nearest ancestor View positioned absolutely at the bottom.
function stickyBar(node) {
  let n = node.parent;
  while (n && !(typeof n.type === "string" && flat(n.props.style).position === "absolute" && flat(n.props.style).bottom === 0)) n = n.parent;
  return n;
}
function scrollPaddingBottom(tree) {
  const scroll = tree.root.findAll((n) => n.props && n.props.refreshControl && n.props.contentContainerStyle)[0];
  return flat(scroll.props.contentContainerStyle).paddingBottom;
}

beforeEach(() => {
  mockRequests.length = 0;
  mockState.job = baseJob();
  signIn();
  for (const k of Object.keys(router)) if (typeof router[k]?.mockClear === "function") router[k].mockClear();
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  for (const [t, c] of trees) { await act(async () => { try { t.unmount(); } catch {} }); c.clear(); }
  trees = [];
  jest.restoreAllMocks();
});

describe("Finish Job visibility (real job screen)", () => {
  test.each([["completed"], ["Completed"], [" COMPLETED "]])("completed (%j): Finish Job and Restart Job both render", async (status) => {
    mockState.job = baseJob({ status });
    const tree = await renderJob();
    expect(finish(tree)).toHaveLength(1);
    expect(restart(tree)).toHaveLength(1);
    expect(textOf(tree)).toContain("Finish Job");
    expect(textOf(tree)).toContain("Restart Job");
  });

  test.each([
    ["scheduled (never started)", { status: "scheduled", actual_start: null }],
    ["assigned (never started)", { status: "assigned", actual_start: null }],
    ["pending", { status: "pending", actual_start: null }],
    ["in_progress", { status: "in_progress" }],
    ["paused (scheduled + actual_start)", { status: "scheduled" }],
    ["paused (assigned + actual_start)", { status: "assigned" }],
    ["paused (paused + actual_start)", { status: "paused" }],
    ["cancelled", { status: "cancelled" }],
  ])("%s: no Finish Job", async (_name, extra) => {
    mockState.job = baseJob(extra);
    const tree = await renderJob();
    expect(finish(tree)).toHaveLength(0);
    expect(textOf(tree)).not.toContain("Finish Job");
  });

  test("completed job where Restart Job is not offered (not an assignee): no Finish Job", async () => {
    mockState.job = baseJob({ assignee_ids: ["someone-else"] });
    const tree = await renderJob();
    expect(restart(tree)).toHaveLength(0);
    expect(finish(tree)).toHaveLength(0);
  });
});

describe("Finish Job position and layout", () => {
  test("Finish Job renders above Restart Job in the tree, in the same sticky bottom bar", async () => {
    const tree = await renderJob();
    const nodes = order(tree);
    const fi = nodes.findIndex((n) => n.props && n.props.testID === "finish-job-button");
    const ri = nodes.findIndex((n) => n.props && n.props.testID === "restart-job-button");
    expect(fi).toBeGreaterThanOrEqual(0);
    expect(ri).toBeGreaterThan(fi);
    // Same sticky container: the Finish button's parent also contains the Restart button.
    const bar = stickyBar(finish(tree)[0]);
    expect(bar).toBeTruthy();
    expect(flat(bar.props.style).position).toBe("absolute");
    expect(stickyBar(restart(tree)[0])).toBe(bar);
    expect(bar.findAll((n) => n.props && n.props.testID === "restart-job-button" && typeof n.type === "string")).toHaveLength(1);
    // First child of the bar, before the status-action row that holds Restart Job.
    expect(bar.children[0].findAll((n) => n.props && n.props.testID === "finish-job-button").length).toBeGreaterThan(0);
    expect(bar.children[0].findAll((n) => n.props && n.props.testID === "restart-job-button")).toHaveLength(0);
    expect(bar.children[1].findAll((n) => n.props && n.props.testID === "restart-job-button").length).toBeGreaterThan(0);
  });

  test("Finish Job is the prominent primary button; Restart Job is secondary (outlined)", async () => {
    const tree = await renderJob();
    const f = flat(finish(tree)[0].props.style);
    const r = flat(restart(tree)[0].props.style);
    expect(f.backgroundColor).toBe("#287A71");
    expect(r.backgroundColor).toBe("#fff");
    expect(r.borderColor).toBe("#287A71");
  });

  test("accessibility: role button and labels", async () => {
    const tree = await renderJob();
    expect(finish(tree)[0].props.accessibilityRole).toBe("button");
    expect(finish(tree)[0].props.accessibilityLabel).toBe("Finish Job");
    expect(restart(tree)[0].props.accessibilityRole).toBe("button");
  });

  test("vc17 spacing kept: no double bottom inset, slim padding, both buttons >= 44px", async () => {
    const tree = await renderJob();
    const bar = flat(stickyBar(finish(tree)[0]).props.style);
    expect(bar.paddingBottom).toBe(8);
    expect(bar.paddingTop).toBe(8);
    expect(flat(finish(tree)[0].props.style).marginBottom).toBe(8);
    for (const b of [finish(tree)[0], restart(tree)[0]]) {
      const s = flat(b.props.style);
      expect(s.minHeight).toBeGreaterThanOrEqual(44);
      expect((s.paddingVertical || 0) * 2 + 20).toBeGreaterThanOrEqual(44);
    }
    const code = (p) => read(p).replace(/\/\/.*$/gm, "");
    expect(code("src/components/JobDetail/ActionButtons.jsx")).not.toMatch(/insets\.bottom|useSafeAreaInsets/);
  });

  test("scroll content clears the taller completed bar; other states keep the vc17 72px", async () => {
    let tree = await renderJob();
    expect(scrollPaddingBottom(tree)).toBe(124);
    mockState.job = baseJob({ status: "in_progress" });
    tree = await renderJob();
    expect(scrollPaddingBottom(tree)).toBe(72);
    mockState.job = baseJob({ status: "scheduled", actual_start: null });
    tree = await renderJob();
    expect(scrollPaddingBottom(tree)).toBe(72);
  });
});

describe("Finish Job press", () => {
  test("navigates straight to the Home tab and sends no API write / status change", async () => {
    const tree = await renderJob();
    const before = writes().length;
    await press(finish(tree)[0]);
    expect(router.navigate).toHaveBeenCalledTimes(1);
    expect(router.navigate).toHaveBeenCalledWith("/(tabs)/home");
    expect(router.push).not.toHaveBeenCalled();
    expect(router.back).not.toHaveBeenCalled();
    expect(writes().length).toBe(before);
    // Still completed on screen: no restart happened.
    expect(textOf(tree)).toContain("Restart Job");
  });

  test("Home route is the real Home tab, not the Jobs tab (index)", () => {
    const layout = read("src/app/(tabs)/_layout.jsx");
    const home = layout.slice(layout.indexOf('name="home"'));
    expect(home.slice(0, home.indexOf("/>"))).toMatch(/title: "Home"/);
    const index = layout.slice(layout.indexOf('name="index"'));
    expect(index.slice(0, index.indexOf("/>"))).toMatch(/title: "Jobs"/);
    expect(read("src/utils/staffAccess.js")).toMatch(/if \(visible\?\.home\) return "\/\(tabs\)\/home";/);
  });

  test("Restart Job still restarts (unchanged behavior)", async () => {
    const tree = await renderJob();
    await press(restart(tree)[0]);
    expect(router.navigate).not.toHaveBeenCalled();
    expect(writes().length).toBeGreaterThanOrEqual(1);
  });
});

describe("ActionButtons component", () => {
  const icon = () => null;
  let tree;
  const mount = (props) => { act(() => { tree = renderer.create(React.createElement(ActionButtons, props)); }); return tree; };
  afterEach(() => { if (tree) { act(() => tree.unmount()); tree = null; } });
  const byId = (id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
  const pressable = (node) => { let n = node; while (n && typeof n.props?.onPress !== "function") n = n.parent; return n; };

  test("Finish Job only for completed with Restart Job offered and an onFinishJob handler", () => {
    const restartAction = [{ label: "Restart Job", action: jest.fn(), color: "#287A71", icon }];
    mount({ statusActions: restartAction, updating: false, job: { status: "completed" }, onFinishJob: jest.fn() });
    expect(byId("finish-job-button")).toHaveLength(1);
    act(() => tree.unmount()); tree = null;

    mount({ statusActions: restartAction, updating: false, job: { status: "completed" } });
    expect(byId("finish-job-button")).toHaveLength(0);
    act(() => tree.unmount()); tree = null;

    mount({ statusActions: [{ label: "Start Job", action: jest.fn(), color: "#287A71", icon }], updating: false, job: { status: "scheduled", actual_start: "x" }, onFinishJob: jest.fn() });
    expect(byId("finish-job-button")).toHaveLength(0);
    act(() => tree.unmount()); tree = null;

    mount({ statusActions: restartAction, updating: false, job: { status: "paused" }, onFinishJob: jest.fn() });
    expect(byId("finish-job-button")).toHaveLength(0);
  });

  test("pressing Finish Job calls only onFinishJob, even while a status update is in flight", () => {
    const onFinishJob = jest.fn();
    const restartAction = jest.fn();
    mount({ statusActions: [{ label: "Restart Job", action: restartAction, color: "#287A71", icon }], updating: true, job: { status: "completed" }, onFinishJob });
    const f = pressable(byId("finish-job-button")[0]);
    expect(f.props.disabled).toBeFalsy();
    act(() => f.props.onPress());
    expect(onFinishJob).toHaveBeenCalledTimes(1);
    expect(restartAction).not.toHaveBeenCalled();
  });
});
