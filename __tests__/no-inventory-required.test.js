// "No inventory required" (PM-41, Bryan Dec 18): checking the box lets a driver complete a job with no
// inventory / delivery lines. The completion sends { no_inventory_required: true } on
// POST /v1/jobs/:id/complete; unchecked sends no body, as before. Only the lines gate is lifted:
// the checklist gate and other proof gates stay. Rendered with the REAL job screen over a fake transport.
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

const mockState = { job: {}, lines: [], completeResponse: null, checklist: undefined };
const mockRequests = [];
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const request = async (p, init) => {
    const path = String(p).split("?")[0];
    const method = (init && init.method) || "GET";
    mockRequests.push({ path, method, body: init && init.body !== undefined ? JSON.parse(init.body) : undefined });
    let status = 200;
    let body;
    if (path === "/v1/me") body = { id: "u-tech", role: "Technician", permissions: [] };
    else if (path === "/v1/jobs/job-1/complete" && method === "POST") {
      const r = mockState.completeResponse || { status: 200, body: { ...mockState.job, status: "completed" } };
      status = r.status;
      body = r.body;
      if (status === 200) mockState.job = { ...mockState.job, status: "completed", no_inventory_required: !!(init && init.body && JSON.parse(init.body).no_inventory_required) || mockState.job.no_inventory_required === true };
    } else if (path === "/v1/jobs/job-1") {
      body = { ...mockState.job, line_items: mockState.lines, ...(mockState.checklist ? { checklist: mockState.checklist } : {}) };
    } else if (/line-items$/.test(path)) body = { line_items: mockState.lines };
    else if (path === "/v1/work-sessions") body = { isClockedIn: true, status: "clocked_in" };
    else body = { items: [], data: [], activities: [], total: 0 };
    const text = JSON.stringify(body);
    return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text), headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { Alert } = require("react-native");
const { subscribeToast } = require("../src/utils/toast");
const toastLog = [];
subscribeToast((t) => toastLog.push(t.message));

const baseJob = (extra = {}) => ({
  id: "job-1",
  status: "in_progress",
  job_type: "delivery",
  title: "PRISM DRIVER TEST 1",
  client_name: "Store",
  assignee_ids: ["u-tech"],
  actual_start: "2026-12-18T17:00:00.000Z",
  ...extra,
});

function signIn() {
  const { useAuthStore } = require("../src/utils/auth/store");
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: "u-tech", role: "Technician", organizationId: "o1", permissions: [] } });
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
const boxes = (tree) => tree.root.findAll((n) => n.props && n.props.testID === "no-inventory-required" && typeof n.props.onPress === "function");
const box = (tree) => boxes(tree)[0];
const checked = (tree) => box(tree).props.accessibilityState.checked;
async function press(node) { await act(async () => { node.props.onPress(); }); await settle(); }
function button(tree, label) {
  return tree.root.findAll((n) => typeof n.props?.onPress === "function" && n.findAll((c) => c.type === "Text" || typeof c.type === "string").some((c) => c.children && c.children.includes(label)))[0];
}
const completes = () => mockRequests.filter((r) => r.path === "/v1/jobs/job-1/complete");
const writes = () => mockRequests.filter((r) => r.method !== "GET" && r.method !== "HEAD");

beforeEach(() => {
  toastLog.length = 0;
  mockRequests.length = 0;
  mockState.job = baseJob();
  mockState.lines = [];
  mockState.completeResponse = null;
  mockState.checklist = undefined;
  signIn();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  for (const [t, c] of trees) { await act(async () => { try { t.unmount(); } catch {} }); c.clear(); }
  trees = [];
  jest.restoreAllMocks();
});

describe("checkbox rendering and default", () => {
  test("renders on an in-progress job and defaults to unchecked when the job has no saved value", async () => {
    const tree = await renderJob();
    expect(textOf(tree)).toContain("No inventory required");
    expect(box(tree)).toBeTruthy();
    expect(checked(tree)).toBe(false);
    expect(box(tree).props.accessibilityRole).toBe("checkbox");
  });
  test("defaults to checked when the server returns no_inventory_required: true", async () => {
    mockState.job = baseJob({ no_inventory_required: true });
    const tree = await renderJob();
    expect(checked(tree)).toBe(true);
  });
  test.each([[false], ["true"], [1], [null]])("non-true saved value %j stays unchecked", async (v) => {
    mockState.job = baseJob({ no_inventory_required: v });
    const tree = await renderJob();
    expect(checked(tree)).toBe(false);
  });
  test("toggling flips the box and writes nothing (Save and Complete stay separate)", async () => {
    const tree = await renderJob();
    await press(box(tree));
    expect(checked(tree)).toBe(true);
    await press(box(tree));
    expect(checked(tree)).toBe(false);
    expect(writes()).toEqual([]);
  });
  test("not shown on a job that is not in progress and has no saved value; a completed job shows the saved value read-only", async () => {
    mockState.job = baseJob({ status: "assigned" });
    let tree = await renderJob();
    expect(boxes(tree)).toHaveLength(0);
    mockState.job = baseJob({ status: "completed", no_inventory_required: true });
    tree = await renderJob();
    expect(checked(tree)).toBe(true);
    expect(box(tree).props.accessibilityState.disabled).toBe(true);
  });
});

describe("completion with the box unchecked (existing behavior)", () => {
  test("Complete sends POST /complete with no body; a missing-lines refusal blocks completion with fixed copy", async () => {
    mockState.completeResponse = {
      status: 422,
      body: { success: false, code: "PROOF_MISSING", missing: ["lines"], error: { code: "PROOF_MISSING", message: "RAW SERVER TEXT lines", details: { missing: ["lines"] } } },
    };
    const tree = await renderJob();
    const complete = button(tree, "Complete Job");
    expect(complete).toBeTruthy();
    await press(complete);
    expect(completes()).toHaveLength(1);
    expect(completes()[0].body).toBeUndefined();
    const call = Alert.alert.mock.calls.find((c) => c[0] === "Finish required steps");
    expect(call).toBeTruthy();
    expect(call[1]).toContain('"No inventory required"');
    expect(call[1]).not.toContain("RAW SERVER TEXT");
    expect(Alert.alert.mock.calls.some((c) => c[0] === "Job Completed")).toBe(false);
  });
});

describe("completion with the box checked", () => {
  test("with no lines, Complete sends { no_inventory_required: true } and the job completes", async () => {
    const tree = await renderJob();
    await press(box(tree));
    await press(button(tree, "Complete Job"));
    expect(completes()).toHaveLength(1);
    expect(completes()[0].body).toEqual({ no_inventory_required: true });
    // vc16: "Job completed" is a non-blocking toast, not an Alert popup.
    expect(Alert.alert.mock.calls.some((c) => c[0] === "Job Completed")).toBe(false);
    expect(toastLog).toContain("Job completed.");
  });
  test("a saved no_inventory_required: true is kept across refresh and sent on Complete without re-checking", async () => {
    mockState.job = baseJob({ no_inventory_required: true });
    const tree = await renderJob();
    expect(checked(tree)).toBe(true);
    // pull to refresh: the job reloads with the saved value
    const scroll = tree.root.findAll((n) => n.props && n.props.refreshControl)[0];
    await act(async () => { scroll.props.refreshControl.props.onRefresh(); });
    await settle();
    expect(checked(tree)).toBe(true);
    await press(button(tree, "Complete Job"));
    expect(completes()[0].body).toEqual({ no_inventory_required: true });
  });
  test("checking and then unchecking sends no body", async () => {
    const tree = await renderJob();
    await press(box(tree));
    await press(box(tree));
    await press(button(tree, "Complete Job"));
    expect(completes()[0].body).toBeUndefined();
  });
  test("the checklist gate still blocks Complete when checked (only lines are lifted)", async () => {
    mockState.checklist = { items: [{ id: "c1", type: "item", title: "Count shelves", required: true, completed: false }] };
    const tree = await renderJob();
    await press(box(tree));
    expect(checked(tree)).toBe(true);
    await press(button(tree, "Complete Job"));
    expect(completes()).toHaveLength(0);
    expect(Alert.alert.mock.calls.some((c) => c[0] === "Checklist Not Complete")).toBe(true);
  });
  test("a signature refusal from the server is still shown, with fixed copy", async () => {
    mockState.completeResponse = {
      status: 422,
      body: { success: false, error: { code: "PROOF_MISSING", message: "RAW", details: { missing: ["signature"] } } },
    };
    const tree = await renderJob();
    await press(box(tree));
    await press(button(tree, "Complete Job"));
    expect(completes()[0].body).toEqual({ no_inventory_required: true });
    const call = Alert.alert.mock.calls.find((c) => c[0] === "Finish required steps");
    expect(call[1]).toContain("Add the customer signature.");
    expect(call[1]).not.toContain("RAW");
  });
});

describe("QA M-1: the real mobile /complete refusal shape (details list with DELIVERY_LINES_REQUIRED)", () => {
  const realShape = (codes) => ({
    status: 422,
    body: {
      success: false,
      error: {
        code: "PROOF_MISSING",
        message: "RAW SERVER TEXT proof",
        details: codes.map((code) => ({ code, message: "RAW SERVER TEXT " + code })),
      },
    },
  });
  test("unchecked, only delivery lines missing: fixed copy names the lines and hints at No inventory required", async () => {
    mockState.completeResponse = realShape(["DELIVERY_LINES_REQUIRED"]);
    const tree = await renderJob();
    await press(button(tree, "Complete Job"));
    expect(completes()).toHaveLength(1);
    expect(completes()[0].body).toBeUndefined();
    const call = Alert.alert.mock.calls.find((c) => c[0] === "Finish required steps");
    expect(call).toBeTruthy();
    expect(call[1]).toBe('This job can\'t be completed yet.\n• Add inventory or delivery items, or check "No inventory required".');
    expect(call[1]).not.toContain("RAW SERVER TEXT");
    expect(Alert.alert.mock.calls.some((c) => c[0] === "Job Completed")).toBe(false);
  });
  test("delivery lines plus signature, photo and checklist: every gap is listed, lines included, no server text", async () => {
    mockState.completeResponse = realShape(["DELIVERY_LINES_REQUIRED", "SIGNATURE_REQUIRED", "PHOTO_REQUIRED", "CHECKLIST_REQUIRED"]);
    const tree = await renderJob();
    await press(button(tree, "Complete Job"));
    const call = Alert.alert.mock.calls.find((c) => c[0] === "Finish required steps");
    expect(call[1].split("\n")).toEqual([
      "This job can't be completed yet.",
      '• Add inventory or delivery items, or check "No inventory required".',
      "• Add the customer signature.",
      "• Add the required photo.",
      "• Finish the required checklist items.",
    ]);
    expect(call[1]).not.toContain("RAW SERVER TEXT");
  });
  test("checked but the server still refuses for signature: delivery lines are not named, signature is", async () => {
    mockState.completeResponse = realShape(["SIGNATURE_REQUIRED"]);
    const tree = await renderJob();
    await press(box(tree));
    await press(button(tree, "Complete Job"));
    expect(completes()[0].body).toEqual({ no_inventory_required: true });
    const call = Alert.alert.mock.calls.find((c) => c[0] === "Finish required steps");
    expect(call[1]).toContain("Add the customer signature.");
    expect(call[1]).not.toContain("No inventory required");
  });
  test("helper: delivery_lines maps to the lines text, and lines + delivery_lines show it once", () => {
    const { completionFailureMessage, completionMissingKeys } = require("../src/utils/noInventoryRequired");
    const r = { status: 422, data: { errorCode: "PROOF_MISSING", errorDetails: [{ code: "DELIVERY_LINES_REQUIRED" }] } };
    expect(completionMissingKeys(r)).toEqual(["delivery_lines"]);
    expect(completionFailureMessage(r)).toContain('"No inventory required"');
    const both = { status: 422, data: { errorCode: "PROOF_MISSING", missing: ["lines", "delivery_lines"] } };
    expect(completionFailureMessage(both).split("\n")).toHaveLength(2);
  });
});

describe("API client body", () => {
  const mk = () => {
    const { createV1Api } = jest.requireActual("../src/api/v1");
    const calls = [];
    const api = createV1Api(async (p, init) => { calls.push({ p, method: init.method, body: init.body }); return { ok: true, status: 200, text: async () => "{}", headers: { get: () => null } }; });
    return { api, calls };
  };
  test("completed + true -> POST /complete with the strict body; false / absent / truthy non-boolean -> no body", async () => {
    const { api, calls } = mk();
    await api.updateJobStatus("j1", { status: "completed", no_inventory_required: true });
    await api.updateJobStatus("j1", { status: "completed", no_inventory_required: false });
    await api.updateJobStatus("j1", { status: "completed" });
    await api.updateJobStatus("j1", { status: "completed", no_inventory_required: "true" });
    expect(calls.map((c) => [c.p, c.method, c.body])).toEqual([
      ["/v1/jobs/j1/complete", "POST", JSON.stringify({ no_inventory_required: true })],
      ["/v1/jobs/j1/complete", "POST", undefined],
      ["/v1/jobs/j1/complete", "POST", undefined],
      ["/v1/jobs/j1/complete", "POST", undefined],
    ]);
  });
  test("non-completion status changes never carry the field", async () => {
    const { api, calls } = mk();
    await api.updateJobStatus("j1", { status: "scheduled", no_inventory_required: true });
    expect(calls[0].p).toBe("/v1/jobs/j1");
    expect(calls[0].body).toBe(JSON.stringify({ status: "scheduled" }));
  });
  test("GET /v1/jobs/:id keeps no_inventory_required on the job", async () => {
    const { createV1Api } = jest.requireActual("../src/api/v1");
    const api = createV1Api(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ id: "j1", status: "completed", no_inventory_required: true }), headers: { get: () => null } }));
    const r = await api.getJob("j1");
    expect(r.data.job.no_inventory_required).toBe(true);
  });
});

describe("fixed completion copy", () => {
  const { completionFailureMessage, completionMissingKeys } = require("../src/utils/noInventoryRequired");
  test("reads missing keys from top-level, details object and details list", () => {
    expect(completionMissingKeys({ data: { missing: ["lines"] } })).toEqual(["lines"]);
    expect(completionMissingKeys({ data: { details: { missing: ["signature", "photo"] } } })).toEqual(["signature", "photo"]);
    expect(completionMissingKeys({ data: { errorDetails: [{ code: "CHECKLIST_REQUIRED" }] } })).toEqual(["checklist"]);
  });
  test("never returns server text", () => {
    for (const r of [
      { status: 422, data: { errorCode: "PROOF_MISSING", error: "SECRET", missing: ["lines"] } },
      { status: 403, data: { error: "SECRET" } },
      { status: 422, data: { errorCode: "VALIDATION_ERROR", error: "SECRET" } },
      { status: 500, data: { error: "SECRET" } },
      { status: 409, data: { errorCode: "JOB_CLOSED", error: "SECRET" } },
    ]) expect(completionFailureMessage(r)).not.toContain("SECRET");
  });
});
