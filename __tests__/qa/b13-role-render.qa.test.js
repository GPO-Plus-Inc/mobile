// QA B13 follow-up (Security, Dec 7): the tab screens never rendered in the real bundle before #43,
// so role-gated UI runs for the first time. Render EVERY tab screen with the REAL useUser, the REAL
// role/capability code and the REAL createV1Api over a fake transport (no network), as Technician,
// Dispatch Manager, DSD Driver and Sales Manager, and pin the role gating per Bryan's rulings:
//  - Dispatch: read-only in the app; the only action is Start on an UNASSIGNED job; company-wide list.
//  - Technician: line-item prices visible on an assigned job; Start offered on its own job.
//  - DSD: field role; scanner tab when the server `dsd` flag is on (truck/warehouse scoping is server-side).
jest.setTimeout(30000);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
let mockJobId = "job-mine";
jest.mock("expo-router", () => {
  const R = require("react");
  const Screen = (p) => { (global.__tabScreens = global.__tabScreens || []).push({ name: p.name, href: p.options && p.options.href }); return null; };
  const Tabs = ({ children }) => R.createElement(R.Fragment, null, children);
  Tabs.Screen = Screen;
  return {
    router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
    useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => ({ id: mockJobId }),
    Redirect: () => null, Link: ({ children }) => children, Tabs,
  };
});
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });

const mockState = { me: null, listPriority: "Medium" };
const mockRequests = [];
jest.mock("../../src/api/v1", () => {
  const actual = jest.requireActual("../../src/api/v1");
  // Shaped like the API's jobSummary (contract JobSummary, additionalProperties: false). The contract has
  // NO priority on list items; `listPriority` adds one only for the gating checks (see B15 below).
  const jobs = () => [
    { id: "job-mine", status: "pending", job_type: "service", scheduled_start: "2026-12-07T17:00:00.000Z", title: "Mine job", client_name: "Acme", assignee_ids: [mockState.me.id] },
    { id: "job-other", status: "pending", job_type: "service", scheduled_start: "2026-12-07T18:00:00.000Z", title: "Other tech job", client_name: "Acme", assignee_ids: ["someone-else"] },
    { id: "job-unassigned", status: "pending", job_type: "service", scheduled_start: "2026-12-07T19:00:00.000Z", title: "Unassigned job", client_name: "Acme", assignee_ids: [] },
  ].map((j) => (mockState.listPriority === undefined ? j : { ...j, priority: mockState.listPriority }));
  const bodyFor = (p) => {
    const path = String(p).split("?")[0];
    if (path === "/v1/me") return mockState.me;
    if (path === "/v1/bootstrap") return { features: { dsd: true } };
    const m = path.match(/^\/v1\/jobs\/([^/]+)$/);
    if (m) return { ...(jobs().find((j) => j.id === m[1]) || {}), priority: "Medium" }; // JobDetail has priority
    if (/^\/v1\/jobs\/[^/]+\/line-items$/.test(path)) return { line_items: [{ id: "li1", description: "Filter 20x20", quantity: 2, unit_price: "12.50", type: "inventory" }] };
    if (path === "/v1/jobs") return { items: jobs(), data: jobs(), jobs: jobs(), total: 3 };
    return { items: [], data: [], activities: [], total: 0 };
  };
  const request = async (p, init) => {
    mockRequests.push([String(p), (init && init.method) || "GET"]);
    const text = JSON.stringify(bodyFor(p));
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text), headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;

const ROLES = {
  Technician: { id: "u-tech", role: "Technician" },
  "Dispatch Manager": { id: "u-disp", role: "Dispatch Manager" },
  "DSD Driver": { id: "u-dsd", role: "DSD Driver" },
  "Sales Manager": { id: "u-sales", role: "Sales Manager" },
};
const TAB_SCREENS = ["home", "index", "jobs", "job/[id]", "settings", "schedule", "photos", "sales", "scanner"];

function signIn(roleName) {
  const u = ROLES[roleName];
  mockState.me = { id: u.id, name: `QA ${roleName}`, email: "qa@example.invalid", role: u.role, organization_id: "o1", permissions: [] };
  const { useAuthStore } = require("../../src/utils/auth/store");
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: u.id, role: u.role, organizationId: "o1", permissions: [] } });
}
const texts = (tree) => {
  const out = [];
  const walk = (n) => { if (n == null) return; if (typeof n === "string") { out.push(n); return; } if (Array.isArray(n)) { n.forEach(walk); return; } walk(n.children); };
  walk(tree.toJSON());
  return out.join(" | ");
};
async function render(path, jobId) {
  if (jobId) mockJobId = jobId;
  const Screen = require(`../../src/app/(tabs)/${path}`).default;
  const QC = require("@tanstack/react-query");
  const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const errors = [];
  const spy = jest.spyOn(console, "error").mockImplementation((...a) => errors.push(a.map(String).join(" ")));
  let tree;
  try {
    await act(async () => { tree = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen))); });
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  } finally { spy.mockRestore(); }
  const txt = texts(tree);
  const json = tree.toJSON();
  await act(async () => tree.unmount());
  client.clear();
  return { txt, json, errors: errors.filter((e) => /is not a function|The above error occurred|TypeError|ReferenceError|Cannot read/.test(e)) };
}

const results = {};
const flat = (t) => t.replace(/\s*\|\s*/g, " ").replace(/\$ /g, "$");
afterAll(() => { require("fs").writeFileSync(require("path").join(__dirname, "..", "..", "..", "role-render-results.json"), JSON.stringify(results, null, 2)); });

describe.each(Object.keys(ROLES))("QA B13 role render: %s", (roleName) => {
  beforeEach(() => { signIn(roleName); mockRequests.length = 0; mockState.listPriority = "Medium"; });

  // B15 (found by this gate, pre-existing, not from #43): JobsList does `job.priority !== "normal" &&
  // job.priority.toUpperCase()`, but the API's list items (contract JobSummary) never carry `priority`, so
  // the Jobs tab throws "Cannot read properties of undefined (reading 'toUpperCase')" as soon as the list
  // has a job. test.failing pins the bug; when Mobile fixes it this starts failing: flip it to test().
  test.failing("B15: Jobs tab renders contract-shaped list items (no priority) without a runtime error", async () => {
    mockState.listPriority = undefined;
    for (const n of ["index", "jobs"]) {
      const r = await render(n);
      expect(r.errors).toEqual([]);
    }
  });

  test.each(TAB_SCREENS)("tab screen %s renders with no runtime error", async (name) => {
    const r = await render(name, "job-mine");
    (results[roleName] = results[roleName] || {})[name] = { errors: r.errors, rendered: r.json != null, sample: r.txt.slice(0, 300) };
    expect(r.errors).toEqual([]);
    if (["home", "index", "jobs", "job/[id]", "settings"].includes(name)) expect(r.txt.length).toBeGreaterThan(0); // not blank
  });

  test("tab bar: visible tabs for the role", async () => {
    global.__tabScreens = [];
    await render("_layout");
    const shown = [...new Set(global.__tabScreens.filter((s) => s.href !== null).map((s) => s.name))];
    (results[roleName] = results[roleName] || {}).tabs = shown;
    const want = {
      Technician: ["home", "index", "photos", "settings"],
      "Dispatch Manager": ["home", "index", "settings"],
      "DSD Driver": ["home", "index", "photos", "settings", "scanner"],
      "Sales Manager": ["home", "index", "settings"],
    }[roleName];
    for (const t of want) expect(shown).toEqual(expect.arrayContaining([t]));
    for (const t of ["schedule", "sales"]) expect(shown).not.toContain(t);
    if (roleName !== "DSD Driver") expect(shown).not.toContain("scanner");
  });

  test("job detail gating: own job, another tech's job, unassigned job", async () => {
    const mine = await render("job/[id]", "job-mine");
    const other = await render("job/[id]", "job-other");
    const unassigned = await render("job/[id]", "job-unassigned");
    const g = (r) => ({ start: /Start Job/.test(r.txt), complete: /Complete Job/.test(r.txt), price: /\$12\.50\s*each/.test(flat(r.txt)), errors: r.errors.length });
    (results[roleName] = results[roleName] || {}).jobDetail = { mine: g(mine), other: g(other), unassigned: g(unassigned) };
    for (const r of [mine, other, unassigned]) expect(r.errors).toEqual([]);
    if (roleName === "Technician" || roleName === "DSD Driver") {
      expect(g(mine).start).toBe(true); // own pending job
      expect(g(mine).price).toBe(true); // Technicians see line-item prices
      expect(g(other).start).toBe(false);
      expect(g(unassigned).start).toBe(false);
    }
    if (roleName === "Dispatch Manager") {
      expect(g(mine).start).toBe(false); // an assigned job: read-only
      expect(g(other).start).toBe(false);
      expect(g(unassigned).start).toBe(true); // the ONLY app action
      for (const r of [mine, other, unassigned]) expect(g(r).complete).toBe(false);
    }
    if (roleName === "Sales Manager") {
      for (const r of [mine, other, unassigned]) { expect(g(r).start).toBe(false); expect(g(r).complete).toBe(false); }
    }
  });

  test("jobs list scope", async () => {
    await render("index");
    const calls = mockRequests.filter(([p]) => p.startsWith("/v1/jobs?") || p === "/v1/jobs").map(([p]) => p);
    (results[roleName] = results[roleName] || {}).jobListCalls = calls;
    expect(calls.length).toBeGreaterThan(0);
    if (roleName === "Dispatch Manager") expect(calls.some((p) => /scope=company/.test(p))).toBe(true);
    else expect(calls.some((p) => /scope=company/.test(p))).toBe(false);
  });

  test("writes: rendering never POSTs/PUTs anything", async () => {
    for (const n of TAB_SCREENS) await render(n, "job-mine");
    const writes = mockRequests.filter(([p, m]) => m !== "GET" && m !== "HEAD" && !/^\/v1\/(location|push-token|devices)/.test(p));
    (results[roleName] = results[roleName] || {}).writesOnRender = writes;
    expect(writes).toEqual([]);
  });
});
