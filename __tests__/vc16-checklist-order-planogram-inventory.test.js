// vc16 (Bryan): (1) Job Detail section order: Checklist moves below After Photos, so the bottom order is
// After Photos -> Checklist -> Notes. (2) Every Save / re-Save of the planogram arrival counts re-reads the
// job's inventory / cart (GET /v1/jobs/:jobId/line-items), which the server re-syncs from the counts, so the
// populated / adjusted restock lines show right away. Existing invariants stay: MQA-11 before-photo gate,
// enforced freeform-inventory lock, service lines still editable.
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

// Server stand-in. syncLines=true emulates api/planogram-sync-job-inventory: on every counts save the
// server rewrites the planogram-sourced inventory lines to addedQty = max(0, requiredQty - onShelfCount).
const mockState = { job: {}, lines: [], attachments: [], me: null, syncLines: true, countsStatus: null, linesFail: false };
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
      if (mockState.countsStatus) {
        status = mockState.countsStatus;
        body = { error: "RAW SERVER TEXT", code: status === 409 ? "JOB_COMPLETED" : "SERVER_ERROR" };
      } else {
        const sent = JSON.parse(init.body).items;
        const items = mockState.job.planogram.items.map((i) => {
          const onShelfCount = sent.find((s) => s.itemId === i.itemId).onShelfCount;
          const addedQty = Math.max(0, i.requiredQty - onShelfCount);
          return { ...i, onShelfCount, addedQty, toAddQty: addedQty };
        });
        const compliance = { planogramId: mockState.job.planogram.id, planogramName: mockState.job.planogram.name, items, recordedAt: "2026-12-21T17:00:00.000Z" };
        mockState.job = { ...mockState.job, planogramCompliance: compliance };
        if (mockState.syncLines) {
          const services = mockState.lines.filter((l) => l.item_type === "service");
          const synced = items
            .filter((i) => i.addedQty > 0 && !String(i.itemId).startsWith("name:"))
            .map((i) => ({ id: "pl-" + i.itemId, item_type: "part", inventory_item_id: i.itemId, description: i.name, quantity: i.addedQty, unit_price: 1 }));
          mockState.lines = [...synced, ...services];
        }
        body = { jobId: "job-1", hasPlanogram: true, planogram: mockState.job.planogram, compliance, planogramEnforcement: mockState.job.planogramEnforcement };
      }
    } else if (path === "/v1/jobs/job-1/planogram") {
      body = { planogram_id: null, cells: [] };
    } else if (path === "/v1/jobs/job-1") {
      body = { ...mockState.job, line_items: mockState.lines, attachments: mockState.attachments };
    } else if (/line-items$/.test(path) && method === "GET") {
      if (mockState.linesFail) { status = 500; body = { error: "RAW SERVER TEXT" }; }
      else body = { line_items: mockState.lines };
    } else if (path === "/v1/work-sessions") body = { isClockedIn: true, status: "clocked_in" };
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

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const JOB_SRC = "src/app/(tabs)/job/[id].jsx";

const ITEMS = [
  { itemId: "64b000000000000000000001", name: "Cola 12oz", sku: "CO-12", requiredQty: 5, displayOrder: 0, onShelfCount: null },
  { itemId: "name:lime chips", name: "Lime Chips", sku: "", requiredQty: 3, displayOrder: 1, onShelfCount: null },
  { itemId: "64b000000000000000000003", name: "Water", sku: "WA-1", requiredQty: 2, displayOrder: 2, onShelfCount: null },
];
const COLA = "pl-64b000000000000000000001";
const WATER = "pl-64b000000000000000000003";
const CHECKLIST = { items: [{ id: "c1", title: "Wipe cooler glass", completed: false }] };
const enforcedJob = (extra = {}) => ({
  id: "job-1",
  status: "in_progress",
  job_type: "service",
  title: "Cooler restock",
  client_name: "Store",
  assignee_ids: ["u-tech"],
  actual_start: "2026-12-20T17:00:00.000Z",
  checklist: CHECKLIST,
  planogram_id: "pg-1",
  planogram: { id: "pg-1", name: "Location Shelf", active: true, items: ITEMS.map((i) => ({ ...i })) },
  planogramCompliance: null,
  planogramEnforcement: { enforced: true, source: "service_location", planogramId: "pg-1" },
  ...extra,
});
const BEFORE = [{ id: "a1", caption: "before photo", file_url: "https://x/y.jpg" }];

function signIn(role = "Technician") {
  const { useAuthStore } = require("../src/utils/auth/store");
  mockState.me = { id: "u-tech", role, permissions: ["job.update"] };
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: "u-tech", role, organizationId: "o1", permissions: ["job.update"] } });
}
const settle = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const nodeText = (n) => { const o = []; const w = (x) => { if (x == null) return; if (typeof x === "string" || typeof x === "number") o.push(String(x)); else if (Array.isArray(x)) x.forEach(w); else w(x.children); }; w(n); return o.join(""); };
const texts = (tree) => nodeText(tree.toJSON());
const byId = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const pressable = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.props.onPress === "function")[0];
async function press(tree, id) { const n = pressable(tree, id); if (!n) throw new Error("no pressable " + id); await act(async () => { n.props.onPress(); }); await settle(); }
async function type(tree, id, text) { const n = byId(tree, id)[0]; if (!n) throw new Error("missing " + id); await act(async () => { n.props.onChangeText(text); }); await settle(); }

// Pre-order list of rendered host nodes, so positions compare in on-screen order.
function hostNodes(tree) { const out = []; const w = (n) => { if (!n || typeof n === "string") return; if (Array.isArray(n)) return n.forEach(w); out.push(n); (n.children || []).forEach(w); }; w(tree.toJSON()); return out; }
function positionOf(tree, pred) { return hostNodes(tree).findIndex(pred); }
const isTestId = (id) => (n) => n.props && n.props.testID === id;
const isText = (t) => (n) => n.type === "Text" && nodeText(n) === t;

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
const posts = () => mockRequests.filter((r) => r.path === "/v1/jobs/job-1/planogram/counts" && r.method === "POST");
const lineGets = () => mockRequests.filter((r) => r.path === "/v1/jobs/job-1/line-items" && r.method === "GET");
const lineQty = (tree, id) => { const f = byId(tree, "line-item-qty-" + id); return f.length ? nodeText(f[0]) : null; };

beforeEach(() => {
  mockRequests.length = 0;
  mockState.job = enforcedJob();
  mockState.lines = [];
  mockState.attachments = BEFORE;
  mockState.syncLines = true;
  mockState.countsStatus = null;
  mockState.linesFail = false;
  signIn();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  for (const [t, c] of trees) { await act(async () => { try { t.unmount(); } catch {} }); if (c) c.clear(); }
  trees = [];
  jest.restoreAllMocks();
});

describe("vc16 item 1: Checklist below After Photos", () => {
  test("source order: Before -> Planogram -> Inventory -> Signature -> After Photos -> Checklist -> Notes", () => {
    const src = read(JOB_SRC);
    const at = (s) => { const i = src.indexOf(s); expect(i).toBeGreaterThan(-1); return i; };
    const before = at('mode="before"');
    const plano = at("<PlanogramEnforcementSection");
    const inv = at("<InventorySection");
    const sig = at("<SignatureSection");
    const after = at('mode="after"');
    const checklist = at("<ChecklistSection");
    const notes = at("<JobNotesSection");
    expect(plano).toBeGreaterThan(before);
    expect(inv).toBeGreaterThan(plano);
    expect(sig).toBeGreaterThan(inv);
    expect(after).toBeGreaterThan(sig);
    expect(checklist).toBeGreaterThan(after);
    expect(notes).toBeGreaterThan(checklist);
    // Rendered exactly once: the old position above Signature is gone.
    expect(src.split("<ChecklistSection").length - 1).toBe(1);
  });

  test.each([["Technician"], ["DSD Driver"]])("%s: rendered job screen shows After Photos -> Checklist -> Notes", async (role) => {
    signIn(role);
    const tree = await renderJob();
    const after = positionOf(tree, isTestId("photo-section-after"));
    const checklist = positionOf(tree, isText("Checklist"));
    const notes = positionOf(tree, isTestId("job-note-input"));
    const sig = positionOf(tree, isTestId("signature-capture"));
    expect(after).toBeGreaterThanOrEqual(0);
    expect(checklist).toBeGreaterThan(after);
    expect(notes).toBeGreaterThan(checklist);
    if (sig >= 0) expect(after).toBeGreaterThan(sig);
  });

  test("non-enforced job keeps the same bottom order", async () => {
    mockState.job = enforcedJob({ planogramEnforcement: { enforced: false }, planogram: null });
    const tree = await renderJob();
    const after = positionOf(tree, isTestId("photo-section-after"));
    const checklist = positionOf(tree, isText("Checklist"));
    const notes = positionOf(tree, isTestId("job-note-input"));
    expect(checklist).toBeGreaterThan(after);
    expect(notes).toBeGreaterThan(checklist);
  });
});

describe("vc16 item 2: planogram Save / re-Save refreshes the job inventory / cart", () => {
  test("first Save: POSTs counts, then re-reads GET line-items, and the restock lines appear in the cart", async () => {
    const tree = await renderJob();
    expect(byId(tree, "line-item-" + COLA)).toHaveLength(0);
    const getsBefore = lineGets().length;
    // Arrival: Cola 4 (set point 5 -> add 1), Lime Chips 1 (3 -> add 2), Water 0 (2 -> add 2).
    await type(tree, "planogram-count-" + ITEMS[0].itemId, "4");
    await type(tree, "planogram-count-" + ITEMS[1].itemId, "1");
    await type(tree, "planogram-count-" + ITEMS[2].itemId, "0");
    await press(tree, "planogram-save");
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body.items.map((x) => x.onShelfCount)).toEqual([4, 1, 0]);
    expect(lineGets().length).toBeGreaterThan(getsBefore);
    // The line-items read happens after the counts POST.
    const postIdx = mockRequests.findIndex((r) => r.path === "/v1/jobs/job-1/planogram/counts");
    const getIdx = mockRequests.map((r, i) => [r, i]).filter(([r]) => r.path === "/v1/jobs/job-1/line-items" && r.method === "GET").map(([, i]) => i).pop();
    expect(getIdx).toBeGreaterThan(postIdx);
    expect(byId(tree, "line-item-" + COLA)).toHaveLength(1);
    expect(lineQty(tree, COLA)).toBe("Qty 1");
    expect(lineQty(tree, WATER)).toBe("Qty 2");
    expect(byId(tree, "planogram-saved-badge")).toHaveLength(1);
  });

  test("re-Save after fixing a miscount adjusts the cart quantities right away (idempotent re-sync)", async () => {
    const tree = await renderJob();
    await type(tree, "planogram-count-" + ITEMS[0].itemId, "4");
    await type(tree, "planogram-count-" + ITEMS[1].itemId, "1");
    await type(tree, "planogram-count-" + ITEMS[2].itemId, "0");
    await press(tree, "planogram-save");
    expect(lineQty(tree, COLA)).toBe("Qty 1");
    // Driver goes back: Cola was actually 2 (add 3); Water was already full at 2 (line drops).
    await type(tree, "planogram-count-" + ITEMS[0].itemId, "2");
    await type(tree, "planogram-count-" + ITEMS[2].itemId, "2");
    const getsBefore = lineGets().length;
    await press(tree, "planogram-save");
    expect(posts()).toHaveLength(2);
    expect(posts()[1].body.items.map((x) => x.onShelfCount)).toEqual([2, 1, 2]);
    expect(lineGets().length).toBeGreaterThan(getsBefore);
    expect(lineQty(tree, COLA)).toBe("Qty 3");
    expect(byId(tree, "line-item-" + WATER)).toHaveLength(0);
  });

  test("re-Save with unchanged counts still re-reads the cart", async () => {
    const tree = await renderJob();
    for (const i of ITEMS) await press(tree, "planogram-full-" + i.itemId);
    await press(tree, "planogram-save");
    const getsBefore = lineGets().length;
    await press(tree, "planogram-save");
    expect(posts()).toHaveLength(2);
    expect(lineGets().length).toBeGreaterThan(getsBefore);
  });

  test("failed Save does not re-read the cart and shows no raw server text", async () => {
    mockState.countsStatus = 500;
    const tree = await renderJob();
    for (const i of ITEMS) await press(tree, "planogram-full-" + i.itemId);
    const getsBefore = lineGets().length;
    await press(tree, "planogram-save");
    expect(posts()).toHaveLength(1);
    expect(lineGets().length).toBe(getsBefore);
    expect(texts(tree)).not.toContain("RAW SERVER TEXT");
  });

  test("cart refresh failure after Save keeps the saved state and never shows raw server text", async () => {
    const tree = await renderJob();
    for (const i of ITEMS) await press(tree, "planogram-full-" + i.itemId);
    mockState.linesFail = true;
    await press(tree, "planogram-save");
    expect(byId(tree, "planogram-saved-badge")).toHaveLength(1);
    expect(texts(tree)).not.toContain("RAW SERVER TEXT");
  });

  test("after Save the enforced cart still locks inventory lines but keeps service lines editable; no Add Inventory", async () => {
    mockState.lines = [{ id: "svc-1", item_type: "service", description: "Cooler clean", quantity: 1, unit_price: 10 }];
    const tree = await renderJob();
    await type(tree, "planogram-count-" + ITEMS[0].itemId, "4");
    await type(tree, "planogram-count-" + ITEMS[1].itemId, "1");
    await type(tree, "planogram-count-" + ITEMS[2].itemId, "0");
    await press(tree, "planogram-save");
    expect(byId(tree, "line-item-" + COLA)).toHaveLength(1);
    expect(byId(tree, "line-item-qty-" + COLA)).toHaveLength(1); // read-only quantity text
    expect(byId(tree, "line-item-svc-1")).toHaveLength(1);
    expect(byId(tree, "line-item-qty-svc-1")).toHaveLength(0); // service keeps steppers
    expect(texts(tree)).not.toContain("Add Inventory");
  });

  test("MQA-11 before-photo gate still blocks counting and saving, so no cart refresh happens", async () => {
    mockState.attachments = [];
    const tree = await renderJob();
    expect(byId(tree, "planogram-before-photo-notice")).toHaveLength(1);
    const save = pressable(tree, "planogram-save");
    expect(save.props.disabled === true || save.props.accessibilityState?.disabled === true).toBe(true);
    expect(posts()).toHaveLength(0);
  });
});

describe("vc16 standing rules", () => {
  test("no dependency or native config change", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.dependencies["expo-application"]).toBeDefined();
    const app = JSON.parse(read("app.json"));
    expect(JSON.stringify(app)).not.toContain("updates.url");
  });
});
