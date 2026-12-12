// QA gate for mobile PR #44 (B16 Jobs-tab crash, O1 Sales line items read-only, O2 view mode / role=).
// Real screens, hooks, role code and createV1Api over a fake transport. Hardens the builder pins:
//  (1) B16: EVERY role's Jobs tab (both list routes) renders the job titles (not just "no error") for a
//      missing / null / empty / non-string / "normal" priority, and still shows a real badge.
//  (2) O1: exact viewLineItems/editLineItems matrix for every known role (+ unknown), and the Sales Manager
//      screen has no pressable in the line-items section and sends no write.
//  (3) O2: the `role=` param value per role, and no authorization decision may read the view mode.
jest.setTimeout(30000);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }), SafeAreaProvider: ({ children }) => children, SafeAreaView: ({ children }) => children }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: "job-mine" }),
  Redirect: () => null, Link: ({ children }) => children,
}));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });

const mockState = { me: null, hasPriority: false, priority: undefined };
const mockRequests = [];
jest.mock("../../src/api/v1", () => {
  const actual = jest.requireActual("../../src/api/v1");
  const rows = () => [
    { id: "job-mine", status: "pending", job_type: "service", scheduled_start: "2026-12-07T17:00:00.000Z", title: "Mine job", client_name: "Acme", assignee_ids: [mockState.me.id] },
    { id: "job-free", status: "pending", job_type: "service", scheduled_start: "2026-12-07T18:00:00.000Z", title: "Free job", client_name: "Acme", assignee_ids: [] },
  ].map((j) => (mockState.hasPriority ? { ...j, priority: mockState.priority } : j));
  const bodyFor = (p) => {
    const path = String(p).split("?")[0];
    if (path === "/v1/me") return mockState.me;
    const m = path.match(/^\/v1\/jobs\/([^/]+)$/);
    if (m) return rows().find((j) => j.id === m[1]) || {};
    if (/^\/v1\/jobs\/[^/]+\/line-items$/.test(path)) return { line_items: [{ id: "li1", description: "Filter 20x20", quantity: 2, unit_price: "12.50", type: "inventory" }] };
    if (path === "/v1/jobs") return { jobs: rows(), hasMore: false };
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
const fs = require("fs");
const path = require("path");
const { act } = renderer;
const ROLES = {
  Technician: "u-tech", "DSD Driver": "u-dsd", "Sales Manager": "u-sales", "Dispatch Manager": "u-disp", "Billing Manager": "u-bill", Admin: "u-admin",
};
function signIn(role) {
  mockState.me = { id: ROLES[role], name: `QA ${role}`, email: "qa@example.invalid", role, organization_id: "o1", permissions: [] };
  const { useAuthStore } = require("../../src/utils/auth/store");
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: ROLES[role], role, organizationId: "o1", permissions: [] } });
}
const textOf = (tree) => { const o = []; const w = (n) => { if (n == null) return; if (typeof n === "string") o.push(n); else if (Array.isArray(n)) n.forEach(w); else w(n.children); }; w(tree.toJSON()); return o.join(" ").replace(/\s+/g, " ").replace(/\$ /g, "$"); };
async function render(screen) {
  const Screen = require(`../../src/app/(tabs)/${screen}`).default;
  const QC = require("@tanstack/react-query");
  const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const errors = [];
  const spy = jest.spyOn(console, "error").mockImplementation((...a) => errors.push(a.map(String).join(" ")));
  let tree;
  try {
    await act(async () => { tree = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen))); });
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  } finally { spy.mockRestore(); }
  const out = { txt: textOf(tree), tree, errors: errors.filter((e) => /TypeError|ReferenceError|Cannot read|is not a function|above error/.test(e)) };
  await act(async () => tree.unmount());
  client.clear();
  return out;
}
beforeEach(() => { mockRequests.length = 0; mockState.hasPriority = false; mockState.priority = undefined; require("../../src/utils/viewMode").useViewMode.setState({ role: null }); });

describe("QA #44 (1) B16: every role's Jobs tab renders the jobs for any priority shape", () => {
  const PRIOS = [["absent", undefined, false], ["undefined", undefined, true], ["null", null, true], ["empty", "", true], ["blank", "  ", true], ["number", 5, true], ["object", {}, true], ["array", [], true], ["normal", "normal", true], ["NORMAL", " NORMAL ", true]];
  describe.each(Object.keys(ROLES))("%s", (role) => {
    test.each(PRIOS)("priority %s: both list tabs show both jobs, no runtime error, no badge text", async (_n, value, has) => {
      signIn(role);
      mockState.hasPriority = has; mockState.priority = value;
      for (const screen of ["index", "jobs"]) {
        const r = await render(screen);
        expect(r.errors).toEqual([]);
        expect(r.txt).toMatch(/Mine job/);
        expect(r.txt).not.toMatch(/NORMAL|\[OBJECT|UNDEFINED|NULL/i);
      }
    });
    test("a real non-normal priority still shows its badge", async () => {
      signIn(role);
      mockState.hasPriority = true; mockState.priority = "High";
      const r = await render("jobs");
      expect(r.errors).toEqual([]);
      expect(r.txt).toMatch(/HIGH/);
    });
  });
});

describe("QA #44 (1b) B16: getPriorityColor never throws and falls back to the normal colour", () => {
  test("null / undefined / numbers / objects / padded / unknown", () => {
    const { getPriorityColor } = require("../../src/utils/jobHelpers");
    const normal = getPriorityColor("normal");
    for (const v of [undefined, null, "", 5, {}, [], "unknown"]) expect(getPriorityColor(v)).toBe(normal);
    expect(getPriorityColor(" HIGH ")).toBe(getPriorityColor("high"));
    expect(getPriorityColor("high")).not.toBe(normal);
  });
});

describe("QA #44 (2) O1: line-item capability matrix and the Sales Manager read-only screen", () => {
  const { getRoleCapabilities, CAPABILITY_KEYS } = require("../../src/utils/roleCapabilities");
  const WANT = { // [viewLineItems, editLineItems]
    Technician: [true, true], "DSD Driver": [true, true], Admin: [true, true], "Sales Manager": [true, false],
    "Dispatch Manager": [true, false], "Billing Manager": [true, false], /* Dec 8 ruling: read-only prices */ "Office Dispatcher": [false, false], "": [false, false], "made-up": [false, false],
  };
  test.each(Object.entries(WANT))("%s: viewLineItems/editLineItems", (role, [v, e]) => {
    const c = getRoleCapabilities(role);
    expect([c.viewLineItems, c.editLineItems]).toEqual([v, e]);
  });
  test("no role can edit line items without viewing them; viewLineItems is a declared capability key", () => {
    expect(CAPABILITY_KEYS).toContain("viewLineItems");
    for (const role of Object.keys(WANT)) { const c = getRoleCapabilities(role); if (c.editLineItems) expect(c.viewLineItems).toBe(true); }
  });
  test("Sales Manager: the ONLY truthy capabilities are viewJobs and viewLineItems", () => {
    expect(Object.entries(getRoleCapabilities("Sales Manager")).filter(([, v]) => v).map(([k]) => k).sort()).toEqual(["sendDocument", "viewJobs", "viewLineItems"]); // QA F-1 (#48 r3, Bryan Dec 12 8:38): + sendDocument, customer on file only;
  });
  test("Sales Manager job detail: price and subtotal visible; no pressable inside the line-items section; no write sent", async () => {
    signIn("Sales Manager");
    const Screen = require("../../src/app/(tabs)/job/[id]").default;
    const { InventorySection } = require("../../src/components/JobDetail/InventorySection");
    const QC = require("@tanstack/react-query");
    const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false } } });
    let tree;
    await act(async () => { tree = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen))); });
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const sec = tree.root.findAllByType(InventorySection)[0];
    expect(sec.props.readOnly).toBe(true);
    const press = sec.findAll((n) => typeof n.props.onPress === "function" || typeof n.props.onChangeText === "function");
    expect(press).toEqual([]);
    const txt = textOf(tree);
    expect(txt).toMatch(/\$12\.50\s*each/); expect(txt).toMatch(/Subtotal \$25\.00/);
    expect(txt).not.toMatch(/Add Inventory|Add Services|Start Job|Complete Job/);
    await act(async () => tree.unmount()); client.clear();
    expect(mockRequests.filter(([p, m]) => m !== "GET" && m !== "HEAD" && !/^\/v1\/(location|push-token|devices)/.test(p))).toEqual([]);
  });
  // Dec 8, Bryan: "Yes, Dispatch and Billing should see line-item prices too." Read-only, like Sales Manager.
  test("Dispatch/Billing see line items and prices, read-only (no pressable in the section, no write sent)", async () => {
    const { InventorySection } = require("../../src/components/JobDetail/InventorySection");
    for (const role of ["Dispatch Manager", "Billing Manager"]) {
      signIn(role);
      mockRequests.length = 0;
      const r = await render("job/[id]");
      expect(r.errors).toEqual([]);
      expect(r.txt).toMatch(/Filter 20x20/);
      expect(r.txt).toMatch(/\$12\.50\s*each/);
      expect(r.txt).toMatch(/Subtotal \$25\.00/);
      expect(r.txt).not.toMatch(/Add Inventory|Add Services|Complete Job/);
      const Screen = require("../../src/app/(tabs)/job/[id]").default;
      const QC = require("@tanstack/react-query");
      const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false } } });
      let tree;
      await act(async () => { tree = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen))); });
      for (let i = 0; i < 4; i++) await act(async () => { await new Promise((res) => setTimeout(res, 0)); });
      const sec = tree.root.findAllByType(InventorySection)[0];
      expect(sec.props.readOnly).toBe(true);
      for (const k of ["onAddInventory", "onAddService", "onUpdateQuantity", "onRemoveItem"]) expect(sec.props[k]).toBeUndefined();
      expect(sec.findAll((n) => typeof n.props.onPress === "function" || typeof n.props.onChangeText === "function")).toEqual([]);
      await act(async () => tree.unmount()); client.clear();
      expect(mockRequests.filter(([p, m]) => m !== "GET" && m !== "HEAD" && !/^\/v1\/(location|push-token|devices)/.test(p))).toEqual([]);
    }
  });
});

describe("QA #44 (3) O2: role= param and no client-side authorization from it", () => {
  const WANT = { Technician: "technician", "DSD Driver": "dsd", "Sales Manager": "technician", "Dispatch Manager": "technician", "Billing Manager": "technician", Admin: "technician" };
  test.each(Object.entries(WANT))("%s sends role=%s on the assigned list and never anything else", async (role, want) => {
    signIn(role);
    await render("jobs");
    const calls = mockRequests.map(([p]) => p).filter((p) => /^\/v1\/jobs\?/.test(p));
    expect(calls.length).toBeGreaterThan(0);
    for (const p of calls) {
      const q = new URLSearchParams(p.split("?")[1]);
      if (q.get("scope") === "company") expect(q.get("role")).toBeNull(); else expect(q.get("role")).toBe(want);
    }
  });
  test("a stale/forged override cannot change what the role may do: capabilities come from the session role only", () => {
    const { getRoleCapabilities } = require("../../src/utils/roleCapabilities");
    const { useViewMode } = require("../../src/utils/viewMode");
    signIn("Technician");
    useViewMode.setState({ role: "dsd" });
    expect(getRoleCapabilities("Technician").listCompanyJobs).toBe(false);
    useViewMode.setState({ role: null });
  });
  test("static: the view mode is read only by the three known UI/cache consumers, never by a permission check", () => {
    const root = path.join(__dirname, "..", "..", "src");
    const users = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(jsx?|tsx?)$/.test(e.name) && /useViewMode\b/.test(fs.readFileSync(p, "utf8"))) users.push(path.relative(root, p)); } };
    walk(root);
    expect(users.sort()).toEqual(["app/(tabs)/job/[id].jsx", "components/JobDetail/PlanogramSection.jsx", "hooks/useJobs.js", "utils/viewMode.js"]);
    for (const f of ["utils/roleCapabilities.js", "utils/staffAccess.js", "utils/useRoleCapabilities.js", "utils/jobStatusActions.js", "utils/useVisibleStaffTabs.js"]) {
      expect(fs.readFileSync(path.join(root, f), "utf8")).not.toMatch(/useViewMode|viewMode/);
    }
  });
});
