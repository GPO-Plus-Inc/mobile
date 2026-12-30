// vc15: Planogram UX rework (arrival count -> set point restock instruction) and duplicate PRISM+ logo removal.
// Reuses the vc14 planogram fixtures/mocks pattern: Blend count section + real Job Detail over a fake transport.
jest.setTimeout(30000);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: "job-1" }),
  Redirect: () => null,
}));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });

const mockState = { job: {}, lines: [], attachments: [], me: null };
const mockRequests = [];
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const request = async (p, init) => {
    const path = String(p).split("?")[0];
    const method = (init && init.method) || "GET";
    mockRequests.push({ path, method, body: init && init.body !== undefined ? JSON.parse(init.body) : undefined });
    let status = 200;
    let body;
    if (path === "/v1/me") body = mockState.me || { id: "u-tech", role: "Technician", permissions: [] };
    else if (path === "/v1/jobs/job-1/planogram/counts" && method === "POST") {
      const sent = JSON.parse(init.body).items;
      const items = mockState.job.planogram.items.map((i) => {
        const onShelfCount = sent.find((s) => s.itemId === i.itemId).onShelfCount;
        const addedQty = Math.max(0, i.requiredQty - onShelfCount);
        return { ...i, onShelfCount, addedQty, toAddQty: addedQty };
      });
      const compliance = { planogramId: mockState.job.planogram.id, items, recordedAt: "2026-12-20T23:00:00.000Z" };
      mockState.job = { ...mockState.job, planogram: { ...mockState.job.planogram, items }, planogramCompliance: compliance };
      body = { jobId: "job-1", hasPlanogram: true, planogram: mockState.job.planogram, compliance, planogramEnforcement: mockState.job.planogramEnforcement };
    } else if (path === "/v1/jobs/job-1/planogram") {
      body = { planogram_id: null, cells: [] };
    } else if (path === "/v1/jobs/job-1") {
      body = { ...mockState.job, line_items: mockState.lines, attachments: mockState.attachments };
    } else if (/line-items$/.test(path)) body = { line_items: mockState.lines };
    else if (path === "/v1/work-sessions") body = { isClockedIn: true, status: "clocked_in" };
    else body = { items: [], data: [], activities: [], notes: [], total: 0 };
    const text = JSON.stringify(body);
    return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text), headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const React = require("react");
const fs = require("fs");
const path = require("path");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { Alert } = require("react-native");

const pg = require("../src/utils/planogram");
const PlanogramEnforcementSection = require("../src/components/JobDetail/PlanogramEnforcementSection").default;

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

const STEPS = "Step 1: Count what's on the shelf upon arrival. Step 2: Restock the exact amount shown below to reach the set point.";
const ITEMS = [
  { itemId: "64b000000000000000000001", name: "Cola 12oz", sku: "CO-12", requiredQty: 6, positionLabel: "Shelf 1, Col A", displayOrder: 0, onShelfCount: null },
  { itemId: "name:lime chips", name: "Lime Chips", sku: "", requiredQty: 3, positionLabel: null, displayOrder: 1, onShelfCount: null },
  { itemId: "64b000000000000000000003", name: "Water", sku: "WA-1", requiredQty: 2, positionLabel: "   ", displayOrder: 2, onShelfCount: null },
  { itemId: "64b000000000000000000004", name: "Juice", sku: "JU-1", requiredQty: 4, displayOrder: 3, onShelfCount: null },
];
const [C, L, W, J] = ITEMS.map((i) => i.itemId);
const enforcedJob = (extra = {}) => ({
  id: "job-1",
  status: "in_progress",
  job_type: "service",
  title: "Cooler restock",
  client_name: "Store",
  assignee_ids: ["u-tech"],
  actual_start: "2026-12-20T17:00:00.000Z",
  planogram_id: "pg-1",
  planogram: { id: "pg-1", name: "Location Shelf", active: true, items: ITEMS.map((i) => ({ ...i })) },
  planogramCompliance: null,
  planogramEnforcement: { enforced: true, source: "service_location", planogramId: "pg-1" },
  ...extra,
});

function signIn(role = "Technician") {
  const { useAuthStore } = require("../src/utils/auth/store");
  mockState.me = { id: "u-tech", role, permissions: ["job.update"] };
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: "u-tech", role, organizationId: "o1", permissions: ["job.update"] } });
}
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const texts = (tree) => { const o = []; const w = (n) => { if (n == null) return; if (typeof n === "string") o.push(n); else if (Array.isArray(n)) n.forEach(w); else w(n.children); }; w(tree.toJSON()); return o.join(""); };
const byId = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const one = (tree, id) => { const f = byId(tree, id); if (!f.length) throw new Error("missing " + id); return f[0]; };
const textOf = (tree, id) => texts({ toJSON: () => one(tree, id) });
const pressable = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.props.onPress === "function")[0];
async function press(tree, id) { const n = pressable(tree, id); if (!n) throw new Error("no pressable " + id); await act(async () => { n.props.onPress(); }); await settle(); }
async function type(tree, id, text) { const n = one(tree, id); await act(async () => { n.props.onChangeText(text); }); await settle(); }

let trees = [];
async function renderNode(el) {
  let tree;
  await act(async () => { tree = renderer.create(el); });
  await settle();
  trees.push([tree, null]);
  return tree;
}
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
const section = (job, props = {}) => React.createElement(PlanogramEnforcementSection, { job, jobId: "job-1", hasBeforePhoto: true, ...props });
const posts = () => mockRequests.filter((r) => r.path === "/v1/jobs/job-1/planogram/counts");

beforeEach(() => {
  mockRequests.length = 0;
  mockState.job = enforcedJob();
  mockState.lines = [];
  mockState.attachments = [{ id: "a1", caption: "before photo", file_url: "https://x/y.jpg" }];
  signIn();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  for (const [t, c] of trees) { await act(async () => { try { t.unmount(); } catch {} }); if (c) c.clear(); }
  trees = [];
  jest.restoreAllMocks();
});

describe("vc15 planogram copy helpers", () => {
  test("two-step helper copy and arrival label constants", () => {
    expect(pg.PLANOGRAM_STEPS_COPY).toBe(STEPS);
    expect(pg.ARRIVAL_COUNT_LABEL).toBe("On shelf upon arrival");
    expect(pg.setPointText(6)).toBe("Set point: 6");
  });
  test("restockDirective: uncounted, short, exact, over", () => {
    const it = ITEMS[0];
    expect(pg.restockDirective(pg.computePlanogramRow(it, undefined))).toBe("Enter arrival count above");
    expect(pg.restockDirective(pg.computePlanogramRow(it, 3))).toBe("Add 3 more to reach set point of 6");
    expect(pg.restockDirective(pg.computePlanogramRow(it, 6))).toBe("At set point (6) \u2014 Add 0");
    expect(pg.restockDirective(pg.computePlanogramRow(it, 8))).toBe("At set point (6) \u2014 Add 0");
    expect(pg.restockDirective(null)).toBe("Enter arrival count above");
  });
  test("computePlanogramRow preserves positionLabel and omits null/empty/absent", () => {
    expect(pg.computePlanogramRow(ITEMS[0], 1).positionLabel).toBe("Shelf 1, Col A");
    expect(pg.computePlanogramRow(ITEMS[1], 1).positionLabel).toBeNull();
    expect(pg.computePlanogramRow(ITEMS[2], 1).positionLabel).toBeNull();
    expect(pg.computePlanogramRow(ITEMS[3], 1).positionLabel).toBeNull();
    expect(pg.computePlanogramRow({ itemId: "x", positionLabel: " Shelf 2, Col B " }, 0).positionLabel).toBe("Shelf 2, Col B");
    expect(pg.computePlanogramRow({ itemId: "x", positionLabel: 3 }, 0).positionLabel).toBeNull();
  });
});

describe("vc15 PlanogramEnforcementSection UX", () => {
  test("section shows the two-step arrival -> restock helper copy", async () => {
    const tree = await renderNode(section(enforcedJob()));
    expect(textOf(tree, "planogram-steps-copy")).toBe(STEPS);
  });

  test("rows show positionLabel beside the name and 'Set point: M'; old 'Need M' copy is gone", async () => {
    const tree = await renderNode(section(enforcedJob()));
    expect(textOf(tree, "planogram-position-" + C)).toBe("Shelf 1, Col A");
    for (const id of [L, W, J]) expect(byId(tree, "planogram-position-" + id)).toHaveLength(0);
    expect(textOf(tree, "planogram-need-" + C)).toBe("Set point: 6");
    expect(textOf(tree, "planogram-need-" + L)).toBe("Set point: 3");
    const t = texts(tree);
    expect(t).toContain("Cola 12oz");
    expect(t).toContain("SKU CO-12");
    expect(t).not.toMatch(/Need \d/);
  });

  test("every row has a visible 'On shelf upon arrival' label above the stepper + keypad input", async () => {
    const tree = await renderNode(section(enforcedJob()));
    for (const id of [C, L, W, J]) {
      expect(textOf(tree, "planogram-arrival-label-" + id)).toBe("On shelf upon arrival");
      expect(one(tree, "planogram-count-" + id).props.accessibilityLabel).toBe("On shelf upon arrival for " + ITEMS.find((i) => i.itemId === id).name);
    }
    // Visible label precedes its input in render order.
    const json = JSON.stringify(tree.toJSON());
    expect(json.indexOf("planogram-arrival-label-" + C)).toBeLessThan(json.indexOf('"planogram-count-' + C + '"'));
  });

  test("quick buttons read 'None (0)' and 'Already full (M)' and set the arrival count", async () => {
    const tree = await renderNode(section(enforcedJob()));
    expect(texts({ toJSON: () => pressable(tree, "planogram-zero-" + C) })).toBe("None (0)");
    expect(texts({ toJSON: () => pressable(tree, "planogram-full-" + C) })).toBe("Already full (6)");
    expect(texts({ toJSON: () => pressable(tree, "planogram-full-" + L) })).toBe("Already full (3)");
    expect(texts(tree)).not.toMatch(/(^|[^a-z])Full([^a-z(]|$)/);
    await press(tree, "planogram-full-" + C);
    expect(one(tree, "planogram-count-" + C).props.value).toBe("6");
    await press(tree, "planogram-zero-" + C);
    expect(one(tree, "planogram-count-" + C).props.value).toBe("0");
  });

  test("prominent restock directive banner per row updates live", async () => {
    const tree = await renderNode(section(enforcedJob()));
    for (const id of [C, L, W, J]) {
      expect(byId(tree, "planogram-directive-" + id)).toHaveLength(1);
      expect(textOf(tree, "planogram-badge-uncounted-" + id)).toBe("Enter arrival count above");
    }
    await type(tree, "planogram-count-" + C, "3");
    expect(textOf(tree, "planogram-directive-" + C)).toBe("Add 3 more to reach set point of 6");
    const st = Object.assign({}, ...[].concat(one(tree, "planogram-badge-add-" + C).props.style).filter(Boolean));
    expect(st.fontWeight).toBe("800");
    expect(st.fontSize).toBeGreaterThanOrEqual(16);
    await press(tree, "planogram-plus-" + C);
    expect(textOf(tree, "planogram-directive-" + C)).toBe("Add 2 more to reach set point of 6");
    await type(tree, "planogram-count-" + C, "6");
    expect(textOf(tree, "planogram-directive-" + C)).toBe("At set point (6) \u2014 Add 0");
    await type(tree, "planogram-count-" + C, "9");
    expect(textOf(tree, "planogram-directive-" + C)).toBe("At set point (6) \u2014 Add 0");
    await type(tree, "planogram-count-" + C, "");
    expect(textOf(tree, "planogram-directive-" + C)).toBe("Enter arrival count above");
    const t = texts(tree);
    expect(t).not.toContain("Tap to count");
    expect(t).not.toContain("Full \u00b7 Add 0");
  });

  test("pre-fill from planogramCompliance drives the directive", async () => {
    const compliance = { planogramId: "pg-1", items: [{ itemId: C, onShelfCount: 2 }, { itemId: L, onShelfCount: 3 }] };
    const tree = await renderNode(section(enforcedJob({ planogramCompliance: compliance })));
    expect(textOf(tree, "planogram-directive-" + C)).toBe("Add 4 more to reach set point of 6");
    expect(textOf(tree, "planogram-directive-" + L)).toBe("At set point (3) \u2014 Add 0");
    expect(textOf(tree, "planogram-directive-" + W)).toBe("Enter arrival count above");
  });

  test("before-photo gate still locks inputs; read-only closed job has no save", async () => {
    let tree = await renderNode(section(enforcedJob(), { hasBeforePhoto: false }));
    expect(texts(tree)).toContain("Take the Before Photo above to begin counting shelf inventory");
    expect(one(tree, "planogram-count-" + C).props.editable).toBe(false);
    expect(pressable(tree, "planogram-full-" + C).props.disabled).toBe(true);
    tree = await renderNode(section(enforcedJob({ status: "completed" }), { readOnly: true }));
    expect(byId(tree, "planogram-save")).toHaveLength(0);
    expect(texts(tree)).toContain("This job is closed. Planogram counts are read-only.");
  });

  test("save still POSTs the exact 1:1 contract in planogram order", async () => {
    const tree = await renderNode(section(enforcedJob()));
    await type(tree, "planogram-count-" + C, "3");
    await press(tree, "planogram-zero-" + L);
    await press(tree, "planogram-full-" + W);
    await type(tree, "planogram-count-" + J, "1");
    await press(tree, "planogram-save");
    expect(posts()).toHaveLength(1);
    expect(posts()[0].method).toBe("POST");
    expect(posts()[0].body).toEqual({ items: [
      { itemId: C, onShelfCount: 3 },
      { itemId: L, onShelfCount: 0 },
      { itemId: W, onShelfCount: 2 },
      { itemId: J, onShelfCount: 1 },
    ] });
  });
});

describe("vc15 Job Detail: enforced lock and non-enforced cart flow", () => {
  test("enforced job shows the reworked section after the before photo and hides freeform Add Inventory", async () => {
    const tree = await renderJob();
    const t = texts(tree);
    expect(byId(tree, "planogram-enforcement")).toHaveLength(1);
    expect(t).toContain(STEPS);
    expect(t).toContain("Shelf 1, Col A");
    expect(t).not.toContain("Add Inventory");
  });
  test("non-enforced job keeps the freeform shopping-cart inventory flow and shows no planogram section", async () => {
    mockState.job = enforcedJob({ planogramEnforcement: { enforced: false, source: null, planogramId: null } });
    const tree = await renderJob();
    expect(byId(tree, "planogram-enforcement")).toHaveLength(0);
    expect(texts(tree)).toContain("Add Inventory");
    expect(texts(tree)).not.toContain(STEPS);
  });
});

describe("vc15 duplicate PRISM+ logo removed", () => {
  const SUBHEADERS = [
    "src/components/JobsScreen/Header.jsx",
    "src/components/JobDetail/JobHeader.jsx",
    "src/app/(tabs)/settings.jsx",
    "src/app/(tabs)/scanner.jsx",
  ];
  test("in-screen subheaders no longer render the PRISM+ mark", () => {
    for (const f of SUBHEADERS) {
      expect(read(f)).not.toMatch(/BrandMark/);
      expect(read(f)).not.toMatch(/prism-brand-mark/);
    }
  });
  test("the top tab header keeps the single PRISM+ mark (tabs + job breadcrumb)", () => {
    const layout = read("src/app/(tabs)/_layout.jsx");
    expect(layout).toContain("headerTitle: () => <BrandMark size={20} />");
    expect(layout).toContain("<BrandMark size={20} />");
  });
  test("only the top tab layout and the Login screen import BrandMark in src/app + src/components", () => {
    const files = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(jsx?|tsx?)$/.test(e.name)) files.push(p); } };
    walk(path.join(ROOT, "src/app"));
    walk(path.join(ROOT, "src/components"));
    const users = files.filter((p) => /<BrandMark/.test(fs.readFileSync(p, "utf8"))).map((p) => path.relative(ROOT, p)).sort();
    // vc16: the startup loading screen also shows the PRISM+ mark on the same dark background.
    // The Android forced-update screen is a full-screen replacement and uses the same mark.
    expect(users).toEqual(["src/app/(tabs)/_layout.jsx", "src/app/sign-in.jsx", "src/components/ForcedUpdateScreen.jsx", "src/components/StartupLoadingScreen.jsx"]);
  });
  test("Login screen mark and splash image stay intact", () => {
    expect(read("src/app/sign-in.jsx")).toContain("<BrandMark size={32} />");
    expect(JSON.stringify(JSON.parse(read("app.json")).expo.plugins)).toContain("splash-icon.png");
  });
  test("job breadcrumb title in the top header renders exactly one PRISM+ mark", async () => {
    const Title = require("../src/app/(tabs)/_layout.jsx").JobBreadcrumbTitle;
    const tree = await renderNode(React.createElement(Title));
    expect(byId(tree, "prism-brand-mark")).toHaveLength(1);
  });
});
