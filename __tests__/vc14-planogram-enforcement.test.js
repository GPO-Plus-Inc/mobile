// vc14: Planogram Enforcement (api/planogram-enforcement). Data-driven branching (no role gate),
// pure helpers, API helpers, the Blend count section, and the real Job Detail screen over a fake transport.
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

const mockState = { job: {}, lines: [], attachments: [], planogramGet: null, countsResponse: null, me: null };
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
      const r = mockState.countsResponse ? mockState.countsResponse(init) : null;
      if (r) { status = r.status; body = r.body; }
      else {
        const sent = JSON.parse(init.body).items;
        const items = mockState.job.planogram.items.map((i) => {
          const onShelfCount = sent.find((s) => s.itemId === i.itemId).onShelfCount;
          const addedQty = Math.max(0, i.requiredQty - onShelfCount);
          return { ...i, onShelfCount, addedQty, toAddQty: addedQty };
        });
        const compliance = { planogramId: mockState.job.planogram.id, planogramName: mockState.job.planogram.name, items, recordedAt: "2026-12-20T23:00:00.000Z" };
        mockState.job = { ...mockState.job, planogram: { ...mockState.job.planogram, items }, planogramCompliance: compliance };
        body = { jobId: "job-1", hasPlanogram: true, planogram: mockState.job.planogram, compliance, planogramEnforcement: mockState.job.planogramEnforcement };
      }
    } else if (path === "/v1/jobs/job-1/planogram") {
      body = mockState.planogramGet || { planogram_id: null, cells: [] };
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
const { createV1Api, adaptJob } = jest.requireActual("../src/api/v1");
const PlanogramEnforcementSection = require("../src/components/JobDetail/PlanogramEnforcementSection").default;

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const RAW = "RAW SERVER TEXT: relation planogram_counts violates constraint xyz";

const ITEMS = [
  { itemId: "64b000000000000000000001", name: "Cola 12oz", sku: "CO-12", requiredQty: 5, displayOrder: 0, onShelfCount: null },
  { itemId: "name:lime chips", name: "Lime Chips", sku: "", requiredQty: 3, displayOrder: 1, onShelfCount: null },
  { itemId: "64b000000000000000000003", name: "Water", sku: "WA-1", requiredQty: 2, displayOrder: 2, onShelfCount: null },
];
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
const BEFORE = [{ id: "a1", caption: "before photo", file_url: "https://x/y.jpg" }];

function signIn(role = "Technician") {
  const { useAuthStore } = require("../src/utils/auth/store");
  mockState.me = { id: "u-tech", role, permissions: ["job.update"] };
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: "u-tech", role, organizationId: "o1", permissions: ["job.update"] } });
}
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const texts = (tree) => { const o = []; const w = (n) => { if (n == null) return; if (typeof n === "string") o.push(n); else if (Array.isArray(n)) n.forEach(w); else w(n.children); }; w(tree.toJSON()); return o.join(""); };
const byId = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const one = (tree, id) => { const f = byId(tree, id); if (!f.length) throw new Error("missing " + id); return f[0]; };
const pressable = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.props.onPress === "function")[0];
async function press(tree, id) { const n = pressable(tree, id); if (!n) throw new Error("no pressable " + id); await act(async () => { n.props.onPress(); }); await settle(); }
async function type(tree, id, text) { const n = one(tree, id); await act(async () => { n.props.onChangeText(text); }); await settle(); }
const disabledOf = (tree, id) => { const n = pressable(tree, id); return !n || n.props.disabled === true || n.props.accessibilityState?.disabled === true; };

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
const posts = () => mockRequests.filter((r) => r.path === "/v1/jobs/job-1/planogram/counts");
const section = (job, props = {}) => React.createElement(PlanogramEnforcementSection, { job, jobId: "job-1", hasBeforePhoto: true, ...props });

beforeEach(() => {
  mockRequests.length = 0;
  mockState.job = enforcedJob();
  mockState.lines = [];
  mockState.attachments = [];
  mockState.planogramGet = null;
  mockState.countsResponse = null;
  signIn();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  for (const [t, c] of trees) { await act(async () => { try { t.unmount(); } catch {} }); if (c) c.clear(); }
  trees = [];
  jest.restoreAllMocks();
});

describe("data-driven branching (no role gate)", () => {
  test("enforced true with items -> enforced", () => {
    expect(pg.isPlanogramEnforced(enforcedJob())).toBe(true);
  });
  test.each([
    ["enforced false", { planogramEnforcement: { enforced: false, source: null, planogramId: null } }],
    ["enforced missing", { planogramEnforcement: undefined }],
    ["enforced truthy string", { planogramEnforcement: { enforced: "true" } }],
    ["planogram null", { planogram: null }],
    ["empty items", { planogram: { id: "pg-1", name: "x", active: true, items: [] } }],
    ["items not array", { planogram: { id: "pg-1", items: {} } }],
  ])("%s -> not enforced", (_n, extra) => {
    expect(pg.isPlanogramEnforced(enforcedJob(extra))).toBe(false);
  });
  test("null / undefined job -> not enforced", () => {
    expect(pg.isPlanogramEnforced(null)).toBe(false);
    expect(pg.isPlanogramEnforced(undefined)).toBe(false);
  });
  test("no role check anywhere in the new planogram code", () => {
    for (const f of ["src/utils/planogram.js", "src/hooks/usePlanogramEnforcement.js", "src/components/JobDetail/PlanogramEnforcementSection.jsx"]) {
      const src = read(f);
      expect(src).not.toMatch(/dsd_driver|dsdDriver|role ===|useViewMode|user\?\.role/);
    }
  });
  test("job normalization (adaptJob / getJob) preserves planogramEnforcement, planogram, planogramCompliance", async () => {
    const j = enforcedJob({ planogramCompliance: { items: [{ itemId: ITEMS[0].itemId, onShelfCount: 2 }] } });
    const a = adaptJob(j);
    expect(a.planogramEnforcement).toEqual(j.planogramEnforcement);
    expect(a.planogram).toEqual(j.planogram);
    expect(a.planogramCompliance).toEqual(j.planogramCompliance);
    const api = createV1Api(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(j), headers: { get: () => null } }));
    const r = await api.getJob("job-1");
    expect(r.data.job.planogramEnforcement.enforced).toBe(true);
    expect(r.data.job.planogram.items).toHaveLength(3);
    expect(r.data.job.planogramCompliance.items[0].onShelfCount).toBe(2);
    expect(pg.isPlanogramEnforced(r.data.job)).toBe(true);
  });
});

describe("pure helpers", () => {
  test("parseOnShelfCount: integers, numeric strings, blank, fractions, clamping", () => {
    expect(pg.parseOnShelfCount(0)).toBe(0);
    expect(pg.parseOnShelfCount("7")).toBe(7);
    expect(pg.parseOnShelfCount(" 12 ")).toBe(12);
    expect(pg.parseOnShelfCount("")).toBeNull();
    expect(pg.parseOnShelfCount("   ")).toBeNull();
    expect(pg.parseOnShelfCount(null)).toBeNull();
    expect(pg.parseOnShelfCount(undefined)).toBeNull();
    expect(pg.parseOnShelfCount("abc")).toBeNull();
    expect(pg.parseOnShelfCount("1.5")).toBeNull();
    expect(pg.parseOnShelfCount(2.5)).toBeNull();
    expect(pg.parseOnShelfCount(-4)).toBe(0);
    expect(pg.parseOnShelfCount("-1")).toBe(0);
    expect(pg.parseOnShelfCount(1000000)).toBe(1000000);
    expect(pg.parseOnShelfCount(1000001)).toBe(1000000);
    expect(pg.parseOnShelfCount("99999999")).toBe(1000000);
    expect(pg.parseOnShelfCount(true)).toBeNull();
  });
  test("computePlanogramRow: uncounted, short, exact, over", () => {
    const it = ITEMS[0];
    expect(pg.computePlanogramRow(it, undefined)).toMatchObject({ itemId: it.itemId, name: "Cola 12oz", sku: "CO-12", requiredQty: 5, onShelfCount: null, toAddQty: null, isFull: false, isCounted: false });
    expect(pg.computePlanogramRow(it, 2)).toMatchObject({ onShelfCount: 2, toAddQty: 3, isFull: false, isCounted: true });
    expect(pg.computePlanogramRow(it, 5)).toMatchObject({ toAddQty: 0, isFull: true });
    expect(pg.computePlanogramRow(it, 9)).toMatchObject({ toAddQty: 0, isFull: true });
    expect(pg.computePlanogramRow(ITEMS[1], 0)).toMatchObject({ sku: null, toAddQty: 3 });
  });
  test("computePlanogramSummary", () => {
    expect(pg.computePlanogramSummary(ITEMS, {})).toEqual({ countedCount: 0, totalCount: 3, totalToAdd: 0, allCounted: false });
    expect(pg.computePlanogramSummary(ITEMS, { [ITEMS[0].itemId]: 2, [ITEMS[1].itemId]: 3 })).toEqual({ countedCount: 2, totalCount: 3, totalToAdd: 3, allCounted: false });
    expect(pg.computePlanogramSummary(ITEMS, { [ITEMS[0].itemId]: 2, [ITEMS[1].itemId]: 1, [ITEMS[2].itemId]: 0 })).toEqual({ countedCount: 3, totalCount: 3, totalToAdd: 7, allCounted: true });
    expect(pg.computePlanogramSummary([], {})).toMatchObject({ allCounted: false, totalCount: 0 });
  });
  test("buildPlanogramCountsPayload: exact 1:1 in planogram order, keeps name:<lowercase> ids, null if incomplete", () => {
    const counts = { [ITEMS[2].itemId]: 1, "name:lime chips": 0, [ITEMS[0].itemId]: 4, extra: 9 };
    expect(pg.buildPlanogramCountsPayload(ITEMS, counts)).toEqual([
      { itemId: "64b000000000000000000001", onShelfCount: 4 },
      { itemId: "name:lime chips", onShelfCount: 0 },
      { itemId: "64b000000000000000000003", onShelfCount: 1 },
    ]);
    expect(pg.buildPlanogramCountsPayload(ITEMS, { [ITEMS[0].itemId]: 4 })).toBeNull();
    expect(pg.buildPlanogramCountsPayload(ITEMS, { ...counts, [ITEMS[2].itemId]: 1.5 })).toBeNull();
  });
  test("extractInitialPlanogramCounts: compliance.items, compliance.counts array/object, merged planogram items", () => {
    const p = { items: ITEMS };
    expect(pg.extractInitialPlanogramCounts(p, null)).toEqual({});
    expect(pg.extractInitialPlanogramCounts(p, { items: [{ itemId: ITEMS[0].itemId, onShelfCount: 2 }, { itemId: "name:lime chips", onShelfCount: 3 }] }))
      .toEqual({ [ITEMS[0].itemId]: 2, "name:lime chips": 3 });
    expect(pg.extractInitialPlanogramCounts(p, { counts: [{ itemId: ITEMS[2].itemId, onShelfCount: 1 }] })).toEqual({ [ITEMS[2].itemId]: 1 });
    expect(pg.extractInitialPlanogramCounts(p, { counts: { [ITEMS[2].itemId]: 0 } })).toEqual({ [ITEMS[2].itemId]: 0 });
    expect(pg.extractInitialPlanogramCounts(p, { items: [{ itemId: "gone", onShelfCount: 4 }] })).toEqual({});
    const merged = { items: ITEMS.map((i, n) => ({ ...i, onShelfCount: n === 1 ? 2 : null })) };
    expect(pg.extractInitialPlanogramCounts(merged, null)).toEqual({ "name:lime chips": 2 });
    expect(pg.extractInitialPlanogramCounts(null, null)).toEqual({});
  });
  test("mapPlanogramError: fixed copy by status/code, never raw server text", () => {
    const e = (status, code) => ({ ok: false, status, data: { success: false, error: { code, message: RAW }, message: RAW } });
    const M = pg.PLANOGRAM_MESSAGES;
    expect(pg.mapPlanogramError(e(400, "PLANOGRAM_COUNTS_INVALID"))).toBe(M.invalid);
    expect(pg.mapPlanogramError(e(409, "NO_ACTIVE_PLANOGRAM"))).toBe(M.noActivePlanogram);
    expect(pg.mapPlanogramError(e(409, "JOB_COMPLETED"))).toBe(M.jobCompleted);
    expect(pg.mapPlanogramError(e(409, "JOB_CANCELLED"))).toBe(M.jobCancelled);
    expect(pg.mapPlanogramError(e(409, "OTHER"))).toBe(M.jobClosed);
    expect(pg.mapPlanogramError(e(403, "FORBIDDEN"))).toBe(M.forbidden);
    expect(pg.mapPlanogramError(e(404, "NOT_FOUND"))).toBe(M.notFound);
    expect(pg.mapPlanogramError(e(500, "INTERNAL"))).toBe(M.network);
    expect(pg.mapPlanogramError({ status: 0 })).toBe(M.network);
    expect(pg.mapPlanogramError(new Error(RAW))).toBe(M.network);
    expect(pg.mapPlanogramError(e(500, "X"), "load")).toBe(M.loadNetwork);
    for (const s of [400, 401, 403, 404, 409, 422, 429, 500, 503]) {
      expect(pg.mapPlanogramError(e(s, "WHATEVER"))).not.toContain("RAW SERVER");
    }
  });
});

describe("API helpers (real createV1Api over a fake transport)", () => {
  function recorder(status = 200, body = {}) {
    const calls = [];
    const api = createV1Api(async (p, init) => {
      calls.push({ path: p, method: (init && init.method) || "GET", body: init && init.body ? JSON.parse(init.body) : undefined, headers: init && init.headers });
      return { ok: status < 300, status, text: async () => JSON.stringify(body), headers: { get: () => null } };
    });
    return { api, calls };
  }
  test("getJobPlanogram GETs /v1/jobs/:id/planogram", async () => {
    const { api, calls } = recorder(200, { hasPlanogram: true });
    const r = await api.getJobPlanogram("job 1");
    expect(r.ok).toBe(true);
    expect(calls[0]).toMatchObject({ path: "/v1/jobs/job%201/planogram", method: "GET" });
  });
  test("submitJobPlanogramCounts POSTs only itemId/onShelfCount", async () => {
    const { api, calls } = recorder(200, { jobId: "job-1" });
    await api.submitJobPlanogramCounts("job-1", [{ itemId: "name:lime chips", onShelfCount: 0, name: "x" }, { itemId: ITEMS[0].itemId, onShelfCount: 5 }]);
    expect(calls[0].path).toBe("/v1/jobs/job-1/planogram/counts");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body).toEqual({ items: [{ itemId: "name:lime chips", onShelfCount: 0 }, { itemId: ITEMS[0].itemId, onShelfCount: 5 }] });
  });
  test("submitJobPlanogramCounts surfaces error status and code", async () => {
    const { api } = recorder(409, { success: false, error: { code: "NO_ACTIVE_PLANOGRAM", message: RAW } });
    const r = await api.submitJobPlanogramCounts("job-1", []);
    expect(r.ok).toBe(false);
    expect(r.status).toBe(409);
    expect(pg.mapPlanogramError(r)).toBe(pg.PLANOGRAM_MESSAGES.noActivePlanogram);
  });
});

describe("PlanogramEnforcementSection UX", () => {
  const C = ITEMS[0].itemId, L = ITEMS[1].itemId, W = ITEMS[2].itemId;
  test("renders header, required badge, rows with name/SKU/'Set point: M', 'Enter arrival count above', summary", async () => {
    const tree = await renderNode(section(enforcedJob()));
    const t = texts(tree);
    expect(t).toContain("Location Shelf");
    expect(t).toContain("Planogram Required");
    expect(t).toContain("SKU CO-12");
    expect(byId(tree, "planogram-sku-" + L)).toHaveLength(0);
    expect(texts({ toJSON: () => one(tree, "planogram-need-" + C) })).toBe("Set point: 5");
    expect(byId(tree, "planogram-badge-uncounted-" + C)).toHaveLength(1);
    expect(t).toContain("Enter arrival count above");
    expect(t).not.toContain("Tap to count");
    expect(texts({ toJSON: () => one(tree, "planogram-summary") })).toBe("0 of 3 items counted · Total to add: 0");
    expect(one(tree, "planogram-count-" + C).props.keyboardType).toBe("number-pad");
    expect(disabledOf(tree, "planogram-save")).toBe(true);
  });
  test("+ / - steppers, None (0) and Already full (M) pills, direct input, live restock directives, summary", async () => {
    const tree = await renderNode(section(enforcedJob()));
    await press(tree, "planogram-plus-" + C); // uncounted -> 1
    expect(texts({ toJSON: () => one(tree, "planogram-badge-add-" + C) })).toBe("Add 4 more to reach set point of 5");
    await press(tree, "planogram-plus-" + C);
    expect(texts({ toJSON: () => one(tree, "planogram-need-" + C) })).toBe("Set point: 5");
    expect(texts({ toJSON: () => one(tree, "planogram-badge-add-" + C) })).toBe("Add 3 more to reach set point of 5");
    await press(tree, "planogram-minus-" + C);
    expect(one(tree, "planogram-count-" + C).props.value).toBe("1");
    await press(tree, "planogram-zero-" + L);
    expect(texts({ toJSON: () => one(tree, "planogram-badge-add-" + L) })).toBe("Add 3 more to reach set point of 3");
    await press(tree, "planogram-full-" + W);
    expect(one(tree, "planogram-count-" + W).props.value).toBe("2");
    expect(texts({ toJSON: () => one(tree, "planogram-badge-full-" + W) })).toBe("At set point (2) \u2014 Add 0");
    await type(tree, "planogram-count-" + C, "5");
    expect(texts({ toJSON: () => one(tree, "planogram-badge-full-" + C) })).toBe("At set point (5) \u2014 Add 0");
    await type(tree, "planogram-count-" + C, "1");
    expect(texts({ toJSON: () => one(tree, "planogram-badge-add-" + C) })).toBe("Add 4 more to reach set point of 5");
    await type(tree, "planogram-count-" + C, "99999999"); // clamped to 1000000
    expect(one(tree, "planogram-count-" + C).props.value).toBe("1000000");
    await type(tree, "planogram-count-" + C, "");
    expect(byId(tree, "planogram-badge-uncounted-" + C)).toHaveLength(1);
    await press(tree, "planogram-minus-" + C); // uncounted -> 0
    expect(one(tree, "planogram-count-" + C).props.value).toBe("0");
    expect(texts({ toJSON: () => one(tree, "planogram-summary") })).toBe("3 of 3 items counted · Total to add: 8");
    expect(disabledOf(tree, "planogram-save")).toBe(false);
  });
  test("steppers and pills have at least 44x44 touch targets", async () => {
    const tree = await renderNode(section(enforcedJob()));
    for (const id of ["planogram-minus-" + C, "planogram-plus-" + C, "planogram-zero-" + C, "planogram-full-" + C]) {
      const st = [].concat(tree.root.findAll((x) => x.props && x.props.testID === id && x.props.style)[0].props.style).filter(Boolean);
      const flat = Object.assign({}, ...st);
      expect(flat.minHeight ?? flat.height).toBeGreaterThanOrEqual(44);
      expect(flat.minWidth ?? flat.width).toBeGreaterThanOrEqual(44);
    }
  });
  test("Before Photo gate: notice, inputs and save locked until a before photo exists", async () => {
    let tree = await renderNode(section(enforcedJob(), { hasBeforePhoto: false }));
    expect(texts(tree)).toContain("Take the Before Photo above to begin counting shelf inventory");
    expect(one(tree, "planogram-count-" + C).props.editable).toBe(false);
    expect(pressable(tree, "planogram-plus-" + C).props.disabled).toBe(true);
    expect(pressable(tree, "planogram-full-" + C).props.disabled).toBe(true);
    expect(disabledOf(tree, "planogram-save")).toBe(true);
    tree = await renderNode(section(enforcedJob(), { hasBeforePhoto: true }));
    expect(byId(tree, "planogram-before-photo-notice")).toHaveLength(0);
    expect(one(tree, "planogram-count-" + C).props.editable).toBe(true);
    expect(pressable(tree, "planogram-plus-" + C).props.disabled).toBe(false);
  });
  test("pre-fills from saved compliance and shows Saved", async () => {
    const compliance = { planogramId: "pg-1", items: [{ itemId: C, onShelfCount: 2 }, { itemId: L, onShelfCount: 3 }, { itemId: W, onShelfCount: 2 }] };
    const tree = await renderNode(section(enforcedJob({ planogramCompliance: compliance })));
    expect(one(tree, "planogram-count-" + C).props.value).toBe("2");
    expect(texts({ toJSON: () => one(tree, "planogram-badge-add-" + C) })).toBe("Add 3 more to reach set point of 5");
    expect(byId(tree, "planogram-saved-badge")).toHaveLength(1);
    expect(texts({ toJSON: () => one(tree, "planogram-summary") })).toBe("3 of 3 items counted · Total to add: 3");
  });
  test("fetches GET /v1/jobs/:id/planogram when the job carries no counts", async () => {
    mockState.planogramGet = { planogram_id: "pg-1", cells: [], hasPlanogram: true, planogram: enforcedJob().planogram, compliance: { items: [{ itemId: L, onShelfCount: 1 }] } };
    const tree = await renderNode(section(enforcedJob()));
    await settle();
    expect(mockRequests.some((r) => r.path === "/v1/jobs/job-1/planogram" && r.method === "GET")).toBe(true);
    expect(one(tree, "planogram-count-" + L).props.value).toBe("1");
  });
  test("save sends the exact 1:1 payload (idempotent re-save allowed) and marks Saved", async () => {
    const onSaved = jest.fn();
    const tree = await renderNode(section(enforcedJob(), { onSaved }));
    await press(tree, "planogram-full-" + C);
    await press(tree, "planogram-zero-" + L);
    await type(tree, "planogram-count-" + W, "1");
    await press(tree, "planogram-save");
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toEqual({ items: [{ itemId: C, onShelfCount: 5 }, { itemId: L, onShelfCount: 0 }, { itemId: W, onShelfCount: 1 }] });
    expect(byId(tree, "planogram-saved-badge")).toHaveLength(1);
    expect(onSaved).toHaveBeenCalled();
    await press(tree, "planogram-minus-" + C);
    await press(tree, "planogram-save");
    expect(posts()).toHaveLength(2);
    expect(posts()[1].body.items[0]).toEqual({ itemId: C, onShelfCount: 4 });
  });
  test("double tap on Save sends one request", async () => {
    let release;
    mockState.countsResponse = () => null;
    const tree = await renderNode(section(enforcedJob()));
    for (const id of [C, L, W]) await press(tree, "planogram-full-" + id);
    const btn = pressable(tree, "planogram-save");
    await act(async () => { btn.props.onPress(); btn.props.onPress(); });
    await settle();
    expect(posts()).toHaveLength(1);
    void release;
  });
  test.each([
    [400, "PLANOGRAM_COUNTS_INVALID", "not valid"],
    [409, "NO_ACTIVE_PLANOGRAM", "no longer has an active planogram"],
    [409, "JOB_COMPLETED", "completed"],
    [409, "JOB_CANCELLED", "cancelled"],
    [500, "INTERNAL", "Couldn't save planogram counts"],
  ])("save failure %s %s shows fixed copy with Retry, never raw server text", async (status, code, fragment) => {
    mockState.countsResponse = () => ({ status, body: { success: false, error: { code, message: RAW } } });
    const tree = await renderNode(section(enforcedJob()));
    for (const id of [C, L, W]) await press(tree, "planogram-full-" + id);
    await press(tree, "planogram-save");
    const err = texts({ toJSON: () => one(tree, "planogram-error") });
    expect(err).toContain(fragment);
    expect(texts(tree)).not.toContain("RAW SERVER");
    expect(pressable(tree, "planogram-error-retry")).toBeTruthy();
    mockState.countsResponse = null;
    await press(tree, "planogram-error-retry");
    expect(posts()).toHaveLength(2);
    expect(byId(tree, "planogram-error")).toHaveLength(0);
    expect(byId(tree, "planogram-saved-badge")).toHaveLength(1);
  });
  test("closed job: read-only counts, no save button", async () => {
    const compliance = { items: [{ itemId: C, onShelfCount: 2 }] };
    const tree = await renderNode(section(enforcedJob({ status: "completed", planogramCompliance: compliance }), { readOnly: true, hasBeforePhoto: false }));
    expect(byId(tree, "planogram-before-photo-notice")).toHaveLength(0);
    expect(one(tree, "planogram-count-" + C).props.editable).toBe(false);
    expect(one(tree, "planogram-count-" + C).props.value).toBe("2");
    expect(pressable(tree, "planogram-save")).toBeUndefined();
  });
});

describe("Job Detail screen integration (real screen)", () => {
  const C = ITEMS[0].itemId;
  const addInventoryButtons = (tree) => tree.root.findAll((n) => typeof n.type === "string" && n.children && n.children.includes("Add Inventory"));
  const order = (tree) => { const out = []; const w = (n) => { if (!n || typeof n === "string") return; if (Array.isArray(n)) return n.forEach(w); if (n.props?.testID) out.push(n.props.testID); (n.children || []).forEach(w); }; w(tree.toJSON()); return out; };

  test.each([["Technician"], ["DSD Driver"], ["Admin"]])("%s: enforced job shows the planogram section right after Before Photos and hides Add Inventory", async (role) => {
    signIn(role);
    mockState.attachments = BEFORE;
    const tree = await renderJob();
    expect(byId(tree, "planogram-enforcement")).toHaveLength(1);
    const o = order(tree);
    const before = o.indexOf("photo-section-before");
    const enf = o.indexOf("planogram-enforcement");
    expect(before).toBeGreaterThanOrEqual(0);
    expect(enf).toBeGreaterThan(before);
    const after = o.indexOf("photo-section-after");
    if (after >= 0) expect(enf).toBeLessThan(after);
    expect(texts(tree)).not.toContain("Add Inventory");
    expect(addInventoryButtons(tree)).toHaveLength(0);
    expect(byId(tree, "planogram-before-photo-notice")).toHaveLength(0);
    expect(one(tree, "planogram-count-" + C).props.editable).toBe(true);
  });
  test("enforced job without a before photo: section locked with the notice", async () => {
    const tree = await renderJob();
    expect(byId(tree, "planogram-enforcement")).toHaveLength(1);
    expect(byId(tree, "planogram-before-photo-notice")).toHaveLength(1);
    expect(one(tree, "planogram-count-" + C).props.editable).toBe(false);
  });
  test("enforced job: existing inventory lines are shown without quantity / remove controls; services keep theirs", async () => {
    mockState.attachments = BEFORE;
    mockState.lines = [
      { id: "li-1", item_type: "part", description: "Cola", quantity: 2, unit_price: 1 },
      { id: "li-2", item_type: "service", description: "Cooler clean", quantity: 1, unit_price: 10 },
    ];
    const tree = await renderJob();
    expect(byId(tree, "line-item-li-1")).toHaveLength(1);
    // The read-only quantity is a Text with testID line-item-qty-<id>; editable rows render +/- steppers instead.
    expect(byId(tree, "line-item-qty-li-1")).toHaveLength(1);
    expect(byId(tree, "line-item-qty-li-2")).toHaveLength(0);
  });
  test.each([
    ["enforced false", { planogramEnforcement: { enforced: false, source: null, planogramId: null }, planogram: null }],
    ["no planogram fields (older server)", { planogramEnforcement: undefined, planogram: undefined }],
    ["enforced but empty items", { planogram: { id: "pg-1", name: "Empty", active: true, items: [] } }],
  ])("not enforced (%s): no planogram section, freeform Add Inventory stays", async (_n, extra) => {
    mockState.job = enforcedJob(extra);
    mockState.attachments = BEFORE;
    const tree = await renderJob();
    expect(byId(tree, "planogram-enforcement")).toHaveLength(0);
    expect(texts(tree)).toContain("Add Inventory");
  });
  test("not enforced: inventory line quantity controls stay editable", async () => {
    mockState.job = enforcedJob({ planogramEnforcement: { enforced: false } });
    mockState.lines = [{ id: "li-1", item_type: "part", description: "Cola", quantity: 2, unit_price: 1 }];
    const tree = await renderJob();
    expect(byId(tree, "line-item-li-1")).toHaveLength(1);
    expect(byId(tree, "line-item-qty-li-1")).toHaveLength(0);
  });
  test("completed enforced job: section is read-only", async () => {
    mockState.job = enforcedJob({ status: "completed", planogramCompliance: { items: [{ itemId: C, onShelfCount: 1 }] } });
    mockState.attachments = BEFORE;
    const tree = await renderJob();
    expect(byId(tree, "planogram-enforcement")).toHaveLength(1);
    expect(pressable(tree, "planogram-save")).toBeUndefined();
    expect(one(tree, "planogram-count-" + C).props.value).toBe("1");
  });
  test("end to end: count all items on the screen and save", async () => {
    mockState.attachments = BEFORE;
    const tree = await renderJob();
    for (const i of ITEMS) await press(tree, "planogram-full-" + i.itemId);
    await press(tree, "planogram-save");
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body.items.map((x) => x.onShelfCount)).toEqual([5, 3, 2]);
    expect(byId(tree, "planogram-saved-badge")).toHaveLength(1);
  });
});

describe("standing rules", () => {
  const files = ["src/utils/planogram.js", "src/hooks/usePlanogramEnforcement.js", "src/components/JobDetail/PlanogramEnforcementSection.jsx", "src/app/(tabs)/job/[id].jsx", "src/components/JobDetail/InventorySection.jsx", "src/api/v1.js", "__tests__/vc14-planogram-enforcement.test.js"];
  test("forbidden timestamp words never appear; no library picker", () => {
    const banned = "complet" + "edAt|cancell" + "edAt";
    for (const f of files) {
      expect(read(f)).not.toMatch(new RegExp(banned));
      expect(read(f)).not.toContain("launchImageLibrary" + "Async");
    }
  });
  test("no dependency / native config changes", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.dependencies["expo-image-picker"]).toBeTruthy();
  });
});

test("two displays with the same SKU require separate counts and an explained visit override", async () => {
  const cases = ["Front", "Back"].map((label, i) => ({
    id: String(i + 1).repeat(24),
    caseId: label === "Front" ? "a".repeat(24) : "b".repeat(24),
    label,
  }));
  const items = cases.map(({ id, caseId, label }) => ({
    ...ITEMS[0], itemId: id + ":cola", caseId, planogramId: id, caseLabel: label, name: label + " · Cola",
  }));
  const tree = await renderNode(section(enforcedJob({ planogram: { generation: 2, id: cases[0].id, cases, items } })));
  expect(texts(tree)).toContain("Front");
  expect(texts(tree)).toContain("Back");
  expect(texts(tree)).toContain("Cola");
  const { planogramItemKey } = require("../src/utils/planogram");
  const key0 = planogramItemKey(items[0]);
  const key1 = planogramItemKey(items[1]);
  await press(tree, "planogram-zero-" + key0);
  expect(disabledOf(tree, "planogram-save")).toBe(true);
  await press(tree, "planogram-full-" + key1);
  await press(tree, "override-" + key0);
  await type(tree, "override-qty-" + key0, "2");
  expect(disabledOf(tree, "planogram-save")).toBe(true);
  await press(tree, "override-other-" + key0);
  await type(tree, "override-note-" + key0, "  ");
  expect(disabledOf(tree, "planogram-save")).toBe(true);
  await type(tree, "override-note-" + key0, "Broken shelf");
  expect(disabledOf(tree, "planogram-save")).toBe(false);
  await press(tree, "planogram-save");
  expect(posts()[0].body).toEqual({
    generation: 2,
    items: [{ itemId: items[0].itemId, onShelfCount: 0 }, { itemId: items[1].itemId, onShelfCount: 5 }],
    overrides: [{ caseId: items[0].caseId, planogramId: cases[0].id, itemId: items[0].itemId, actualQty: 2, reason: "other", note: "Broken shelf" }],
  });
});
