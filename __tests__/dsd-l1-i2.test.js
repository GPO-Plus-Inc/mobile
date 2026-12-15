// DSD follow-up: Security L-1 (delivery/return bodies and the submit path refuse a job id that isn't 24 hex
// characters) and QA I-2 (already-returned quantities are read across every movements page; a failed read leaves
// them unknown, blocks Return with fixed copy, and a retry can recover). Screen tests run over the REAL /v1
// client with a fake transport, as in dsd-scanner-screen.test.js.
jest.setTimeout(30000);

jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
const mockPush = jest.fn();
jest.mock("expo-router", () => {
  const R = require("react");
  return {
    router: { replace: jest.fn(), push: (...a) => mockPush(...a), back: jest.fn() },
    useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => ({}),
    Redirect: (props) => R.createElement("Redirect", { href: props.href }),
    Link: ({ children }) => children,
  };
});
jest.mock("lucide-react-native", () => {
  const R = require("react");
  return new Proxy({}, { get: () => () => R.createElement("Icon") });
});
jest.mock("../src/components/KeyboardAvoidingAnimatedView", () => {
  const R = require("react");
  const { View } = require("react-native");
  return ({ children, style }) => R.createElement(View, { style }, children);
});
jest.mock("../src/utils/useBranding", () => () => ({ accent: "#123456", header: "#FFFFFF" }));

const ITEM_A = "64b000000000000000000a01";
const ITEM_B = "64b000000000000000000b02";
const JOB = "64b0000000000000000000c1";
const LINE_A = "64b0000000000000000001a1";
const RAW = "RAW SERVER TEXT do not show";

// Fake transport for the REAL createV1Api. mockRoutes[path] = answer or (init, n) => answer.
const mockCalls = [];
let mockRoutes = {};
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const request = async (p, init = {}) => {
    const path = String(p);
    const call = { path, method: init.method || "GET", headers: { ...(init.headers || {}) }, body: init.body === undefined ? undefined : JSON.parse(init.body) };
    mockCalls.push(call);
    const base = path.split("?")[0];
    const n = mockCalls.filter((c) => c.path.split("?")[0] === base).length;
    const hit = mockRoutes[base];
    const a = typeof hit === "function" ? hit(call, n) : hit || { status: 200, body: {} };
    if (a.throw) throw new TypeError("Network request failed");
    const text = JSON.stringify(a.body ?? {});
    return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => text, headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { useAuthStore } = require("../src/utils/auth/store");
const { setNetworkReachable, __resetNetworkStateForTests } = require("../src/utils/networkState");
const { DSD_MESSAGES } = require("../src/api/dsd");

const DRIVER = { id: "u-driver", role: "DSD Driver", organizationId: "o1", permissions: ["job.view.assigned", "job.update.assigned", "inventory.view.scoped", "stock.load", "stock.deliver", "stock.return", "attendance.clock", "tracking.report"] };
const TECH = { id: "u-tech", role: "Technician", organizationId: "o1", permissions: ["job.view.assigned", "job.update.assigned", "attendance.clock", "tracking.report", "scanner.use"] };

function signIn(user, flags) {
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user, featureFlags: flags });
}

const flush = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });

async function renderScanner() {
  const Screen = require("../src/app/(tabs)/scanner").default;
  let tree;
  await act(async () => { tree = renderer.create(React.createElement(Screen)); });
  await flush();
  return tree;
}

const all = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id);
const has = (tree, id) => all(tree, id).length > 0;
const node = (tree, id) => {
  const list = all(tree, id);
  if (!list.length) throw new Error("no node " + id);
  return list.find((n) => typeof n.props.onPress === "function" || typeof n.props.onChangeText === "function") || list[0];
};
async function press(tree, id) {
  await act(async () => { node(tree, id).props.onPress(); });
  await flush();
}
async function type(tree, id, value) {
  await act(async () => { node(tree, id).props.onChangeText(value); });
}
async function submitEditing(tree, id) {
  await act(async () => { node(tree, id).props.onSubmitEditing(); });
  await flush();
}
const textOf = (tree) => JSON.stringify(tree.toJSON());
const noticeText = (tree) => (has(tree, "dsd-notice") ? JSON.stringify(all(tree, "dsd-notice")[0].findAll(() => true).map((n) => n.props && n.props.children).filter((c) => typeof c === "string")) : "");
const dsdCalls = () => mockCalls.filter((c) => c.path.startsWith("/v1/dsd/"));
const posts = () => mockCalls.filter((c) => c.method === "POST");

function defaultRoutes() {
  return {
    "/v1/inventory/barcode-lookup": (c) => {
      const code = new URL("http://x" + c.path).searchParams.get("barcode");
      if (code === "0001") return { status: 200, body: { id: ITEM_A, name: "Cola 12pk", sku: "C12", barcode: "0001", quantity_on_hand: 5 } };
      if (code === "0002") return { status: 200, body: { id: ITEM_B, name: "Chips", sku: "P1", barcode: "0002", quantity_on_hand: 2 } };
      return { status: 404, body: { success: false, error: { code: "BARCODE_NOT_FOUND", message: RAW } } };
    },
    "/v1/inventory": { status: 200, body: { items: [{ id: ITEM_B, name: "Chips", sku: "P1", barcode: "0002" }] } },
    "/v1/jobs": { status: 200, body: { jobs: [{ id: JOB, title: "Stop 1 - Corner Mart", status: "pending", client_name: "Corner Mart" }, { id: "64b0000000000000000000c9", title: "Done stop", status: "completed" }], hasMore: false } },
    "/v1/dsd/loads": { status: 201, body: { movementId: "m1", kind: "load", lines: [] } },
    "/v1/dsd/deliveries": { status: 201, body: { movementId: "m2", jobId: JOB, line_items: [] } },
    "/v1/dsd/returns": { status: 201, body: { movementId: "m3", jobId: JOB, line_items: [] } },
    ["/v1/jobs/" + JOB + "/delivery-lines"]: { status: 200, body: { lines: [{ id: "mv1", item_id: ITEM_A, item_name: "Cola 12pk", sku: "C12", qty: 3 }], ledger_available: true } },
    ["/v1/jobs/" + JOB + "/line-items"]: { status: 200, body: { line_items: [{ id: LINE_A, inventoryItemId: ITEM_A, itemType: "part", name: "Cola 12pk", sku: "C12", barcode: "0001", quantity: 3, unit_price: 0 }] } },
    "/v1/dsd/movements": { status: 200, body: { movements: [], nextCursor: null } },
    "/v1/dsd/stock": { status: 200, body: { location: { id: "v1", name: "Truck 7", type: "Vehicle" }, items: [{ inventoryItemId: ITEM_A, name: "Cola 12pk", sku: "C12", barcode: "0001", quantity: 5, quantity_on_hand: 5 }] } },
  };
}

beforeEach(() => {
  mockCalls.length = 0;
  mockRoutes = defaultRoutes();
  mockPush.mockReset();
  __resetNetworkStateForTests();
});

const dsd = require("../src/api/dsd");
const { createV1Api } = jest.requireActual("../src/api/v1");

describe("Security L-1: buildDeliveryBody / buildReturnBody refuse a job id that isn't 24 hex", () => {
  const lines = [{ key: ITEM_A, itemId: ITEM_A, lineItemId: LINE_A, barcode: "0001", quantity: 2 }];
  const bad = ["", "abc", JOB + "0", JOB.slice(1), " " + JOB, JOB + " ", "64b0000000000000000000g1", JOB + "/x", "../" + JOB.slice(3), "64b0000000000000000000c1?x=1", null, undefined, 123, {}, [JOB]];
  test.each(bad.map((b) => [b]))("deliver: %p throws DSD_INVALID_JOB_ID and builds no body", (id) => {
    let built;
    let err;
    try { built = dsd.buildDeliveryBody(id, lines); } catch (e) { err = e; }
    expect(built).toBeUndefined();
    expect(err).toBeInstanceOf(dsd.DsdJobIdError);
    expect(err.code).toBe("DSD_INVALID_JOB_ID");
  });
  test.each(bad.map((b) => [b]))("return: %p throws DSD_INVALID_JOB_ID and builds no body", (id) => {
    let built;
    let err;
    try { built = dsd.buildReturnBody(id, lines); } catch (e) { err = e; }
    expect(built).toBeUndefined();
    expect(err.code).toBe("DSD_INVALID_JOB_ID");
  });
  test("a 24-hex id (lower or upper case) still builds exactly the strict body", () => {
    expect(dsd.buildDeliveryBody(JOB, lines)).toEqual({ jobId: JOB, lines: [{ itemId: ITEM_A, quantity: 2 }] });
    expect(dsd.buildReturnBody(JOB.toUpperCase(), lines)).toEqual({ jobId: JOB.toUpperCase(), lines: [{ lineItemId: LINE_A, quantity: 2 }] });
    expect(() => dsd.buildDsdBody("deliver", { jobId: "nope", lines })).toThrow(dsd.DsdJobIdError);
    expect(() => dsd.buildDsdBody("return", { jobId: "nope", lines })).toThrow(dsd.DsdJobIdError);
    expect(dsd.isDsdJobId(JOB)).toBe(true);
  });
  test("the /v1 client sends nothing for a bad job id", async () => {
    const calls = [];
    const api = createV1Api(async (p, init) => { calls.push(p); return { ok: true, status: 201, text: async () => "{}", headers: { get: () => null } }; });
    expect(() => api.dsdDeliver({ jobId: "bad", lines }, { idempotencyKey: "dsd-fixed-attempt" })).toThrow(dsd.DsdJobIdError);
    expect(() => api.dsdReturn({ jobId: "bad", lines }, { idempotencyKey: "dsd-fixed-attempt" })).toThrow(dsd.DsdJobIdError);
    expect(calls).toEqual([]);
  });
  test("the fixed strings are used and name no server detail", () => {
    expect(dsd.DSD_MESSAGES.RETURNED_UNKNOWN).toBe("Couldn't check what's already been returned. Try again when you're online.");
    expect(typeof dsd.DSD_MESSAGES.INVALID_JOB_ID).toBe("string");
  });
});

describe("QA I-2: fetchAllReturnedMovements pages through every page, and a failure is unknown", () => {
  const page = (movements, nextCursor) => ({ ok: true, status: 200, data: { movements, nextCursor } });
  test("follows nextCursor until null and joins every page", async () => {
    const asked = [];
    const pages = { none: page([{ itemId: ITEM_A, qty: 1, type: "return" }], "c1"), c1: page([{ itemId: ITEM_A, qty: 2, type: "return" }], "c2"), c2: page([{ itemId: ITEM_B, qty: 1, type: "return" }], null) };
    const r = await dsd.fetchAllReturnedMovements(async ({ limit, cursor }) => { asked.push([limit, cursor]); return pages[cursor || "none"]; });
    expect(r.ok).toBe(true);
    expect(r.movements.map((m) => m.qty)).toEqual([1, 2, 1]);
    expect(asked).toEqual([[100, undefined], [100, "c1"], [100, "c2"]]);
  });
  test("a single page with no nextCursor is complete", async () => {
    const r = await dsd.fetchAllReturnedMovements(async () => page([], undefined));
    expect(r).toEqual({ ok: true, movements: [] });
  });
  test.each([
    ["a non-2xx page", async ({ cursor }) => (cursor ? { ok: false, status: 500, data: {} } : page([{ qty: 1 }], "c1"))],
    ["a thrown request", async () => { throw new TypeError("Network request failed"); }],
    ["a malformed page", async () => ({ ok: true, status: 200, data: {} })],
    ["a repeated cursor", async () => page([{ qty: 1 }], "loop")],
    ["a non-string cursor", async () => page([{ qty: 1 }], { id: "x" })],
  ])("%s -> { ok: false } (unknown), never a partial list", async (_n, fetchPage) => {
    const r = await dsd.fetchAllReturnedMovements(fetchPage, { maxPages: 5 });
    expect(r).toEqual({ ok: false });
  });
  test("more pages than the cap -> unknown", async () => {
    let n = 0;
    const r = await dsd.fetchAllReturnedMovements(async () => page([{ qty: 1 }], "c" + (n += 1)), { maxPages: 3 });
    expect(r).toEqual({ ok: false });
  });
});

const BAD_JOB = "job-6b2048fa";

describe("Security L-1 on screen: deliver/return don't submit for a job id that isn't 24 hex", () => {
  test.each([["deliver", "/v1/dsd/deliveries"], ["return", "/v1/dsd/returns"]])("%s: fixed message, no POST", async (mode) => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/jobs"] = { status: 200, body: { jobs: [{ id: BAD_JOB, title: "Odd stop", status: "pending" }], hasMore: false } };
    mockRoutes["/v1/jobs/" + BAD_JOB + "/delivery-lines"] = { status: 200, body: { lines: [{ id: "mv1", item_id: ITEM_A, item_name: "Cola 12pk", qty: 3 }] } };
    mockRoutes["/v1/jobs/" + BAD_JOB + "/line-items"] = { status: 200, body: { line_items: [{ id: LINE_A, inventoryItemId: ITEM_A, itemType: "part", name: "Cola 12pk", barcode: "0001" }] } };
    const tree = await renderScanner();
    await press(tree, "dsd-mode-" + mode);
    await press(tree, "dsd-job-" + BAD_JOB);
    if (mode === "return") await press(tree, "dsd-returnable-" + ITEM_A);
    else {
      await type(tree, "dsd-scan-input", "0002");
      await submitEditing(tree, "dsd-scan-input");
    }
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(posts()).toEqual([]);
    expect(textOf(tree)).toContain(DSD_MESSAGES.INVALID_JOB_ID);
    expect(has(tree, "dsd-done")).toBe(false);
    await act(async () => tree.unmount());
  });

  test("deliver with a normal 24-hex job id still posts once", async () => {
    signIn(DRIVER, { dsd: true });
    const tree = await renderScanner();
    await press(tree, "dsd-mode-deliver");
    await press(tree, "dsd-job-" + JOB);
    await type(tree, "dsd-scan-input", "0002");
    await submitEditing(tree, "dsd-scan-input");
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(posts()).toHaveLength(1);
    await act(async () => tree.unmount());
  });
});

const movementCalls = () => mockCalls.filter((c) => c.path.startsWith("/v1/dsd/movements?"));
const cursorOf = (c) => new URL("http://x" + c.path).searchParams.get("cursor");

async function openReturn(tree) {
  await press(tree, "dsd-mode-return");
  await press(tree, "dsd-job-" + JOB);
}

describe("QA I-2 on screen: already-returned quantities across pages; failure blocks; retry recovers", () => {
  test("multi-page totals: returns on later pages count, so the cap is delivered minus all returned", async () => {
    signIn(DRIVER, { dsd: true });
    // Delivered 3. Returned 1 on page 1 and 1 on page 2 -> up to 1. Reading only page 1 would allow 2.
    mockRoutes["/v1/dsd/movements"] = (c) => {
      const cur = cursorOf(c);
      if (!cur) return { status: 200, body: { movements: [{ id: "r1", type: "return", itemId: ITEM_A, qty: 1 }], nextCursor: "cur-2" } };
      if (cur === "cur-2") return { status: 200, body: { movements: [{ id: "r2", type: "return", itemId: ITEM_A, qty: 1 }], nextCursor: null } };
      return { status: 422, body: {} };
    };
    const tree = await renderScanner();
    await openReturn(tree);
    expect(movementCalls().map(cursorOf)).toEqual([null, "cur-2"]);
    expect(movementCalls()[1].path).toContain("jobId=" + JOB + "&type=return&limit=100&cursor=cur-2");
    await press(tree, "dsd-returnable-" + ITEM_A);
    expect(all(tree, "dsd-step-" + ITEM_A + "-qty")[0].props.children).toBe("1");
    expect(all(tree, "dsd-step-" + ITEM_A + "-inc").some((n) => n.props.disabled === true)).toBe(true);
    expect(all(tree, "dsd-step-" + ITEM_A + "-qty")[0].props.children).toBe("1");
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toEqual({ jobId: JOB, lines: [{ lineItemId: LINE_A, quantity: 1 }] });
    await act(async () => tree.unmount());
  });

  test("an item fully returned on a later page is not offered", async () => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/dsd/movements"] = (c) => (cursorOf(c) ? { status: 200, body: { movements: [{ id: "r2", type: "return", itemId: ITEM_A, qty: 2 }], nextCursor: null } } : { status: 200, body: { movements: [{ id: "r1", type: "return", itemId: ITEM_A, qty: 1 }], nextCursor: "cur-2" } });
    const tree = await renderScanner();
    await openReturn(tree);
    expect(has(tree, "dsd-returnable-" + ITEM_A)).toBe(false);
    expect(textOf(tree)).toContain("Nothing delivered to this job can be returned.");
    await act(async () => tree.unmount());
  });

  test.each([
    ["the first page fails", () => ({ status: 500, body: { success: false, error: { message: RAW } } })],
    ["a later page fails", (c) => (cursorOf(c) ? { status: 503, body: { success: false, error: { message: RAW } } } : { status: 200, body: { movements: [], nextCursor: "cur-2" } })],
    ["the request throws", () => ({ throw: true })],
  ])("failure (%s) -> already returned is unknown: nothing offered, Review blocked, fixed copy, Try again", async (_n, answer) => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/dsd/movements"] = answer;
    const tree = await renderScanner();
    await openReturn(tree);
    expect(textOf(tree)).toContain(DSD_MESSAGES.RETURNED_UNKNOWN);
    expect(textOf(tree)).not.toContain(RAW);
    expect(textOf(tree)).not.toContain("Nothing delivered to this job can be returned.");
    expect(has(tree, "dsd-returnable-" + ITEM_A)).toBe(false);
    expect(has(tree, "dsd-returnables-retry")).toBe(true);
    // Scanning can't add the item either, so there is no way to submit it.
    await type(tree, "dsd-scan-input", "0001");
    await submitEditing(tree, "dsd-scan-input");
    expect(has(tree, "dsd-line-" + ITEM_A)).toBe(false);
    expect(node(tree, "dsd-review-go").props.disabled).toBe(true);
    expect(posts()).toEqual([]);
    await act(async () => tree.unmount());
  });

  test("retry after a failure reads again and unblocks Return", async () => {
    signIn(DRIVER, { dsd: true });
    let failing = true;
    mockRoutes["/v1/dsd/movements"] = (c) => {
      if (failing) return { status: 500, body: { success: false, error: { message: RAW } } };
      return cursorOf(c)
        ? { status: 200, body: { movements: [{ id: "r2", type: "return", itemId: ITEM_A, qty: 1 }], nextCursor: null } }
        : { status: 200, body: { movements: [{ id: "r1", type: "return", itemId: ITEM_A, qty: 1 }], nextCursor: "cur-2" } };
    };
    const tree = await renderScanner();
    await openReturn(tree);
    expect(textOf(tree)).toContain(DSD_MESSAGES.RETURNED_UNKNOWN);
    failing = false;
    mockCalls.length = 0;
    await press(tree, "dsd-returnables-retry");
    expect(movementCalls().map(cursorOf)).toEqual([null, "cur-2"]);
    expect(textOf(tree)).not.toContain(DSD_MESSAGES.RETURNED_UNKNOWN);
    expect(has(tree, "dsd-returnables-retry")).toBe(false);
    await press(tree, "dsd-returnable-" + ITEM_A);
    expect(all(tree, "dsd-step-" + ITEM_A + "-qty")[0].props.children).toBe("1");
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(posts()).toHaveLength(1);
    expect(posts()[0].body).toEqual({ jobId: JOB, lines: [{ lineItemId: LINE_A, quantity: 1 }] });
    await act(async () => tree.unmount());
  });
});
