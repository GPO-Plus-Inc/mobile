// QA B16 / O1 / O2 (mobile/b16-jobs-tab), all rendered with the REAL screens, hooks, role code and createV1Api
// over a fake transport (no network).
//  B16: the Jobs list crashed on API-shaped JobSummary items (no `priority`): job.priority.toUpperCase().
//  O1 : Sales Manager, Dispatch Manager and Billing Manager see line items + prices, READ-ONLY (Dec 8 rulings).
//  O2 : the view mode is derived from the signed-in role (it used to be a store value nothing ever set), so a
//       DSD Driver lists with role=dsd and sees Planogram; a Technician does not.
jest.setTimeout(30000);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: "job-mine" }),
  Redirect: () => null,
}));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });

const mockState = { me: null, priority: undefined };
const mockRequests = [];
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  // Shaped like the API's jobSummary: NO priority, no job_address on some rows.
  const summary = () => [
    { id: "job-mine", status: "pending", job_type: "service", scheduled_start: "2026-12-07T17:00:00.000Z", title: "Mine job", client_name: "Acme", assignee_ids: [mockState.me.id], planogram_id: "pg1" },
    { id: "job-bare", status: "in_progress", title: "Bare job", assignee_ids: [mockState.me.id] },
    { id: "job-nostatus", title: "No status", assignee_ids: [] },
  ].map((j) => (mockState.priority === undefined ? j : { ...j, priority: mockState.priority }));
  const bodyFor = (p) => {
    const path = String(p).split("?")[0];
    if (path === "/v1/me") return mockState.me;
    const m = path.match(/^\/v1\/jobs\/([^/]+)$/);
    if (m) return summary().find((j) => j.id === m[1]) || {};
    if (/^\/v1\/jobs\/[^/]+\/line-items$/.test(path)) return { line_items: [{ id: "li1", description: "Filter 20x20", quantity: 2, unit_price: "12.50", type: "inventory" }] };
    if (path === "/v1/jobs") return { jobs: summary(), hasMore: false };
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
  "DSD Driver": { id: "u-dsd", role: "DSD Driver" },
  "Sales Manager": { id: "u-sales", role: "Sales Manager" },
  "Dispatch Manager": { id: "u-disp", role: "Dispatch Manager" },
  "Billing Manager": { id: "u-bill", role: "Billing Manager" },
};
function signIn(roleName) {
  const u = ROLES[roleName];
  mockState.me = { id: u.id, name: `T ${roleName}`, email: "t@example.invalid", role: u.role, organization_id: "o1", permissions: [] };
  const { useAuthStore } = require("../src/utils/auth/store");
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: u.id, role: u.role, organizationId: "o1", permissions: [] } });
}
const textOf = (tree) => { const o = []; const w = (n) => { if (n == null) return; if (typeof n === "string") o.push(n); else if (Array.isArray(n)) n.forEach(w); else w(n.children); }; w(tree.toJSON()); return o.join(" | ").replace(/\s*\|\s*/g, " ").replace(/\$ /g, "$"); };
async function render(path) {
  const Screen = require(`../src/app/(tabs)/${path}`).default;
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
beforeEach(() => { mockRequests.length = 0; mockState.priority = undefined; require("../src/utils/viewMode").useViewMode.setState({ role: null }); });

describe("B16: the Jobs list renders API-shaped JobSummary items (no priority)", () => {
  test.each(["index", "jobs"])("%s tab shows the jobs and throws nothing", async (screen) => {
    signIn("Technician");
    const r = await render(screen);
    expect(r.errors).toEqual([]);
    expect(r.txt).toMatch(/Mine job/);
    expect(r.txt).toMatch(/Bare job/);
    expect(r.txt).toMatch(/No status/);
  });
  test.each([[undefined], [null], [""], ["normal"], ["Normal"], [5], [{}]])("no priority badge and no crash for priority=%j", async (priority) => {
    signIn("Technician");
    mockState.priority = priority === undefined ? undefined : priority;
    if (priority === null) mockState.priority = null;
    const r = await render("jobs");
    expect(r.errors).toEqual([]);
    expect(r.txt).not.toMatch(/NORMAL|\[OBJECT/i);
  });
  test("a real non-normal priority still shows its badge", async () => {
    signIn("Technician");
    mockState.priority = "high";
    const r = await render("jobs");
    expect(r.errors).toEqual([]);
    expect(r.txt).toMatch(/HIGH/);
  });
  test("hasPriorityBadge", () => {
    const { hasPriorityBadge } = require("../src/components/JobsScreen/JobsList");
    expect(["high", "Medium", "urgent", " low "].map(hasPriorityBadge)).toEqual([true, true, true, true]);
    expect([undefined, null, "", "  ", "normal", " NORMAL ", 3, {}, []].map(hasPriorityBadge)).toEqual(Array(9).fill(false));
  });
});

describe("O1: line items and prices by role on a job the user can see", () => {
  const writeControls = (r) => /Add Inventory|Add Services/.test(r.txt);
  const price = (r) => /\$12\.50\s*each/.test(r.txt);
  test.each(["Technician", "DSD Driver"])("%s: line items, prices and edit controls (unchanged)", async (role) => {
    signIn(role);
    const r = await render("job/[id]");
    expect(r.errors).toEqual([]);
    expect(r.txt).toMatch(/Filter 20x20/);
    expect(price(r)).toBe(true);
    expect(writeControls(r)).toBe(true);
  });
  test("Sales Manager: sees the line item, its price and the subtotal, with no add / edit / remove controls", async () => {
    signIn("Sales Manager");
    const r = await render("job/[id]");
    expect(r.errors).toEqual([]);
    expect(r.txt).toMatch(/Filter 20x20/);
    expect(price(r)).toBe(true);
    expect(r.txt).toMatch(/Subtotal \$25\.00/);
    expect(r.txt).toMatch(/Qty 2/);
    expect(writeControls(r)).toBe(false);
    // No +/- or remove touchables around the row, and no Start / Complete either.
    expect(r.txt).not.toMatch(/Start Job|Complete Job/);
  });
  test("Sales Manager: the rendered line-items section has no pressable controls at all", async () => {
    signIn("Sales Manager");
    const Screen = require("../src/app/(tabs)/job/[id]").default;
    const QC = require("@tanstack/react-query");
    const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false } } });
    let tree;
    await act(async () => { tree = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen))); });
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const InventorySection = require("../src/components/JobDetail/InventorySection").InventorySection;
    const sec = tree.root.findAllByType(InventorySection)[0];
    expect(sec.props.readOnly).toBe(true);
    for (const k of ["onAddInventory", "onAddService", "onUpdateQuantity", "onRemoveItem"]) expect(sec.props[k]).toBeUndefined();
    await act(async () => tree.unmount());
    client.clear();
    const writes = mockRequests.filter(([p, m]) => m !== "GET" && m !== "HEAD" && !/^\/v1\/(location|push-token|devices)/.test(p));
    expect(writes).toEqual([]);
  });
  // Dec 8, Bryan: "Yes, Dispatch and Billing should see line-item prices too." Read-only, like Sales Manager.
  test.each(["Dispatch Manager", "Billing Manager"])("%s: sees line items and prices, read-only (no write controls or handlers)", async (role) => {
    signIn(role);
    const r = await render("job/[id]");
    expect(r.errors).toEqual([]);
    expect(r.txt).toMatch(/Filter 20x20/);
    expect(price(r)).toBe(true);
    expect(r.txt).toMatch(/Subtotal \$25\.00/);
    expect(r.txt).toMatch(/Qty 2/);
    expect(writeControls(r)).toBe(false);
    const Screen = require("../src/app/(tabs)/job/[id]").default;
    const QC = require("@tanstack/react-query");
    const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false } } });
    let tree;
    await act(async () => { tree = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen))); });
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((res) => setTimeout(res, 0)); });
    const { InventorySection } = require("../src/components/JobDetail/InventorySection");
    const sec = tree.root.findAllByType(InventorySection)[0];
    expect(sec.props.readOnly).toBe(true);
    for (const k of ["onAddInventory", "onAddService", "onUpdateQuantity", "onRemoveItem"]) expect(sec.props[k]).toBeUndefined();
    expect(sec.findAll((n) => typeof n.props.onPress === "function")).toEqual([]);
    await act(async () => tree.unmount());
    client.clear();
  });
  test("capabilities: Sales, Dispatch and Billing view line items read-only; editLineItems is unchanged for every role", () => {
    const { getRoleCapabilities } = require("../src/utils/roleCapabilities");
    const on = (r, k) => getRoleCapabilities(r)[k] === true;
    for (const r of ["Sales Manager", "Dispatch Manager", "Billing Manager"]) { expect(on(r, "viewLineItems")).toBe(true); expect(on(r, "editLineItems")).toBe(false); }
    for (const r of ["Office Dispatcher", "something-new"]) { expect(on(r, "viewLineItems")).toBe(false); expect(on(r, "editLineItems")).toBe(false); }
    for (const r of ["Technician", "DSD Driver", "Admin"]) { expect(on(r, "viewLineItems")).toBe(true); expect(on(r, "editLineItems")).toBe(true); }
  });
  test("InventorySection readOnly hides every write control; default still shows them", () => {
    const { InventorySection } = require("../src/components/JobDetail/InventorySection");
    const items = [{ id: "a", description: "Hose", quantity: "3", unit_price: "2.00", total: "6.00" }];
    const pressables = (t) => t.root.findAll((n) => typeof n.props?.onPress === "function");
    let t;
    act(() => { t = renderer.create(React.createElement(InventorySection, { lineItems: items, readOnly: true, onAddService: jest.fn() })); });
    expect(pressables(t).length).toBe(0);
    expect(textOf(t)).toMatch(/\$2\.00 each/);
    act(() => { t.update(React.createElement(InventorySection, { lineItems: items, onAddService: jest.fn() })); });
    expect(pressables(t).length).toBeGreaterThan(3);
    act(() => t.unmount());
  });
});

describe("O2: the view mode comes from the signed-in role", () => {
  const roleParam = () => {
    const calls = mockRequests.map(([p]) => p).filter((p) => /^\/v1\/jobs\?/.test(p) && !/scope=company/.test(p));
    return calls.map((p) => new URLSearchParams(p.split("?")[1]).get("role"));
  };
  test("DSD Driver lists jobs with role=dsd", async () => {
    signIn("DSD Driver");
    await render("jobs");
    expect(roleParam().length).toBeGreaterThan(0);
    expect(new Set(roleParam())).toEqual(new Set(["dsd"]));
  });
  test.each(["Technician", "Sales Manager", "Billing Manager"])("%s lists jobs with role=technician", async (role) => {
    signIn(role);
    await render("jobs");
    expect(new Set(roleParam())).toEqual(new Set(["technician"]));
  });
  test("viewRoleFor maps every DSD spelling to dsd and everything else (including unknown / missing) to technician", () => {
    const { viewRoleFor } = require("../src/utils/viewMode");
    for (const r of ["DSD Driver", "dsd_driver", "dsd-driver", "dsd", " DSD Driver "]) expect(viewRoleFor(r)).toBe("dsd");
    for (const r of ["Technician", "Admin", "Sales Manager", "Dispatch Manager", "", null, undefined, "x"]) expect(viewRoleFor(r)).toBe("technician");
  });
  test("signing out / switching user switches the mode (no stale value)", () => {
    const { useViewMode } = require("../src/utils/viewMode");
    const { useAuthStore } = require("../src/utils/auth/store");
    let seen;
    const Probe = () => { seen = useViewMode().role; return null; };
    signIn("DSD Driver");
    let t;
    act(() => { t = renderer.create(React.createElement(Probe)); });
    expect(seen).toBe("dsd");
    act(() => { useAuthStore.setState({ user: { id: "x", role: "Technician" } }); });
    expect(seen).toBe("technician");
    act(() => t.unmount());
  });
  test("an explicit override (nothing in the app sets one) still wins; null means derive", () => {
    const { useViewMode } = require("../src/utils/viewMode");
    signIn("Technician");
    let seen;
    const Probe = () => { seen = useViewMode().role; return null; };
    let t;
    act(() => { t = renderer.create(React.createElement(Probe)); });
    expect(seen).toBe("technician");
    act(() => { useViewMode.setState({ role: "dsd" }); });
    expect(seen).toBe("dsd");
    act(() => { useViewMode.setState({ role: null }); });
    expect(seen).toBe("technician");
    act(() => t.unmount());
    const fs = require("fs"); const path = require("path");
    const callers = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(jsx?|tsx?)$/.test(e.name) && /setRole\(/.test(fs.readFileSync(p, "utf8")) && !p.endsWith("viewMode.js")) callers.push(p); } };
    walk(path.join(__dirname, "../src"));
    expect(callers).toEqual([]); // still nothing sets the override
  });

  describe("Planogram section (lock on)", () => {
    const mount = async (roleName) => {
      jest.resetModules();
      jest.doMock("../src/utils/featureLocks", () => ({ ...jest.requireActual("../src/utils/featureLocks"), PLANOGRAM_GRID_ENABLED: true }));
      const R = require("react");
      const T = require("react-test-renderer");
      const { QueryClient: QC, QueryClientProvider: QP } = require("@tanstack/react-query");
      const { v1 } = require("../src/api/v1");
      const { useAuthStore } = require("../src/utils/auth/store");
      const u = ROLES[roleName];
      useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: u.id, role: u.role } });
      const spy = jest.spyOn(v1, "getJobPlanogram").mockResolvedValue({ ok: true, status: 200, data: { planogram_id: "pg1", cells: [{ cell_id: "r0c0", row: 0, col: 0, product_name: "Chips", status: "pending" }] } });
      const PS = require("../src/components/JobDetail/PlanogramSection").default;
      let t;
      await T.act(async () => { t = T.create(R.createElement(QP, { client: new QC({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }) }, R.createElement(PS, { job: { id: "job-mine", planogram_id: "pg1" } }))); });
      await T.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      return { t, spy };
    };
    afterEach(() => jest.dontMock("../src/utils/featureLocks"));
    test("a DSD Driver sees the Planogram cells (no override set)", async () => {
      const { t, spy } = await mount("DSD Driver");
      expect(spy).toHaveBeenCalledWith("job-mine");
      expect(JSON.stringify(t.toJSON())).toMatch(/Chips/);
    });
    test.each(["Technician", "Sales Manager"])("%s does not see Planogram and never fetches it", async (role) => {
      const { t, spy } = await mount(role);
      expect(t.toJSON()).toBeNull();
      expect(spy).not.toHaveBeenCalled();
    });
  });
});
