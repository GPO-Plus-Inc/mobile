// DSD Scanner screen (stage only): flag-off state, role gating on screen, the Scanner-first load / deliver /
// return flows over the REAL /v1 client (fake transport), the stable Idempotency-Key across retries, fixed error
// strings, quantity validation and the offline block.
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

describe("flag off: the Scanner tab stays hidden and no DSD call is made", () => {
  test.each([[undefined], [{}], [{ dsd: false }], [{ dsd: "off" }], [{ schedule_tab: true }]])("featureFlags %p -> redirect home, no DSD UI, no requests", async (flags) => {
    signIn(DRIVER, flags);
    const tree = await renderScanner();
    const redirect = tree.root.findAll((n) => n.type === "Redirect");
    expect(redirect).toHaveLength(1);
    expect(redirect[0].props.href).toBe("/(tabs)/home");
    expect(has(tree, "dsd-mode-bar")).toBe(false);
    expect(mockCalls).toEqual([]);
    await act(async () => tree.unmount());
  });

  test("the tab list hides Scanner for the driver with the flag off", () => {
    const { getVisibleStaffTabs } = require("../src/utils/staffAccess");
    expect(getVisibleStaffTabs({ role: DRIVER.role, permissions: DRIVER.permissions, dsdEnabled: false }).scanner).toBe(false);
  });
});

describe("flag on: role gating on the Scanner screen", () => {
  test("a Technician who can see the Scanner keeps the plain barcode lookup, with no DSD modes", async () => {
    signIn(TECH, { dsd: true });
    const tree = await renderScanner();
    expect(tree.root.findAll((n) => n.type === "Redirect")).toHaveLength(0);
    expect(has(tree, "dsd-mode-bar")).toBe(false);
    expect(textOf(tree)).toContain("Barcode Scanner");
    expect(dsdCalls()).toEqual([]);
    await act(async () => tree.unmount());
  });

  test("a DSD Driver gets Lookup / Load / Deliver / Return / Truck stock; Lookup is the existing screen", async () => {
    signIn(DRIVER, { dsd: true });
    const tree = await renderScanner();
    expect(has(tree, "dsd-mode-bar")).toBe(true);
    for (const m of ["lookup", "load", "deliver", "return", "stock"]) expect(has(tree, "dsd-mode-" + m)).toBe(true);
    expect(textOf(tree)).toContain("Barcode Scanner");
    expect(dsdCalls()).toEqual([]); // nothing loads until a DSD mode is opened
    await act(async () => tree.unmount());
  });

  test("a driver holding only stock.load sees only Lookup and Load", async () => {
    signIn({ ...DRIVER, permissions: ["stock.load"] }, { dsd: true });
    const tree = await renderScanner();
    expect(has(tree, "dsd-mode-load")).toBe(true);
    for (const m of ["deliver", "return", "stock"]) expect(has(tree, "dsd-mode-" + m)).toBe(false);
    await act(async () => tree.unmount());
  });

  test("a 403 from the server still shows a fixed message", async () => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/dsd/stock"] = { status: 403, body: { success: false, error: { code: "FORBIDDEN", message: RAW } } };
    mockRoutes["/v1/dsd/movements"] = { status: 403, body: { success: false, error: { code: "FORBIDDEN", message: RAW } } };
    const tree = await renderScanner();
    await press(tree, "dsd-mode-stock");
    expect(textOf(tree)).toContain(DSD_MESSAGES.FORBIDDEN);
    expect(textOf(tree)).not.toContain(RAW);
    await act(async () => tree.unmount());
  });
});

describe("load: scan -> lines -> review -> one POST, key stable across retries", () => {
  async function openLoadWithLines(tree) {
    await press(tree, "dsd-mode-load");
    await type(tree, "dsd-scan-input", "0001");
    await submitEditing(tree, "dsd-scan-input");
    await type(tree, "dsd-scan-input", "0001");
    await submitEditing(tree, "dsd-scan-input");
    await type(tree, "dsd-search-input", "chi");
    await press(tree, "dsd-search-go");
    await press(tree, "dsd-result-" + ITEM_B);
  }

  test("scanning builds lines (same item adds one), search adds another, submit sends the exact body", async () => {
    signIn(DRIVER, { dsd: true });
    const tree = await renderScanner();
    await openLoadWithLines(tree);
    expect(all(tree, "dsd-step-" + ITEM_A + "-qty")[0].props.children).toBe("2");
    expect(mockCalls.some((c) => c.path === "/v1/inventory?search=chi&limit=20")).toBe(true);
    await press(tree, "dsd-review-go");
    expect(has(tree, "dsd-review")).toBe(true);
    await press(tree, "dsd-submit");
    expect(posts()).toHaveLength(1);
    expect(posts()[0].path).toBe("/v1/dsd/loads");
    expect(posts()[0].body).toEqual({ lines: [{ itemId: ITEM_A, quantity: 2 }, { itemId: ITEM_B, quantity: 1 }] });
    expect(posts()[0].headers["Idempotency-Key"]).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(has(tree, "dsd-success")).toBe(true);
    await act(async () => tree.unmount());
  });

  test("a failed submit retried sends the same Idempotency-Key; a new submission after success gets a new one", async () => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/dsd/loads"] = (c, n) => (n === 1 ? { status: 503, body: { success: false, error: { code: "LEDGER_BUSY", message: RAW } } } : n === 2 ? { throw: true } : { status: 201, body: {} });
    const tree = await renderScanner();
    await openLoadWithLines(tree);
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(textOf(tree)).toContain(DSD_MESSAGES.LEDGER_BUSY);
    expect(textOf(tree)).not.toContain(RAW);
    await press(tree, "dsd-submit"); // network error
    expect(textOf(tree)).toContain(DSD_MESSAGES.NETWORK);
    await press(tree, "dsd-submit"); // success
    const keys = posts().map((p) => p.headers["Idempotency-Key"]);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(posts().every((p) => JSON.stringify(p.body) === JSON.stringify(posts()[0].body))).toBe(true);
    expect(has(tree, "dsd-success")).toBe(true);

    await press(tree, "dsd-again");
    await type(tree, "dsd-scan-input", "0001");
    await submitEditing(tree, "dsd-scan-input");
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(posts()).toHaveLength(4);
    expect(posts()[3].headers["Idempotency-Key"]).not.toBe(keys[0]);
    await act(async () => tree.unmount());
  });

  test("editing the list after a failure sends a new key (never the old key with another body)", async () => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/dsd/loads"] = (c, n) => (n === 1 ? { status: 409, body: { success: false, error: { code: "NOT_CLOCKED_IN", message: RAW } } } : { status: 201, body: {} });
    const tree = await renderScanner();
    await openLoadWithLines(tree);
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(textOf(tree)).toContain(DSD_MESSAGES.NOT_CLOCKED_IN);
    await press(tree, "dsd-edit");
    await press(tree, "dsd-step-" + ITEM_B + "-inc");
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(posts()).toHaveLength(2);
    expect(posts()[1].body.lines[1]).toEqual({ itemId: ITEM_B, quantity: 2 });
    expect(posts()[1].headers["Idempotency-Key"]).not.toBe(posts()[0].headers["Idempotency-Key"]);
    await act(async () => tree.unmount());
  });

  test("an unknown barcode shows a fixed message and adds nothing", async () => {
    signIn(DRIVER, { dsd: true });
    const tree = await renderScanner();
    await press(tree, "dsd-mode-load");
    await type(tree, "dsd-scan-input", "9999");
    await submitEditing(tree, "dsd-scan-input");
    expect(textOf(tree)).toContain(DSD_MESSAGES.BARCODE_NOT_FOUND);
    expect(textOf(tree)).not.toContain(RAW);
    expect(all(tree, "dsd-review-go").some((n) => n.props.disabled === true)).toBe(true);
    await act(async () => tree.unmount());
  });

  test.each([
    [409, "INSUFFICIENT_STOCK", "INSUFFICIENT_STOCK_LOAD"],
    [409, "NO_CURRENT_VEHICLE", "NO_CURRENT_VEHICLE"],
    [422, "UNKNOWN_BARCODE", "UNKNOWN_BARCODE"],
    [409, "IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
    [403, "FORBIDDEN", "FORBIDDEN"],
    [422, "VALIDATION_ERROR", "VALIDATION_ERROR"],
  ])("%i %s shows the fixed text, never the server's", async (status, code, key) => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/dsd/loads"] = { status, body: { success: false, error: { code, message: RAW } } };
    const tree = await renderScanner();
    await openLoadWithLines(tree);
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(textOf(tree)).toContain(DSD_MESSAGES[key]);
    expect(textOf(tree)).not.toContain(RAW);
    expect(has(tree, "dsd-success")).toBe(false);
    await act(async () => tree.unmount());
  });
});

describe("quantity validation on screen", () => {
  test("typed 0, 2.5, -1 and 10001 are refused with a fixed message; the stepper stops at 1", async () => {
    signIn(DRIVER, { dsd: true });
    const tree = await renderScanner();
    await press(tree, "dsd-mode-load");
    await type(tree, "dsd-scan-input", "0001");
    await submitEditing(tree, "dsd-scan-input");
    for (const bad of ["0", "2.5", "-1", "10001", "abc"]) {
      await type(tree, "dsd-qty-" + ITEM_A, bad);
      await act(async () => { node(tree, "dsd-qty-" + ITEM_A).props.onEndEditing(); });
      expect(textOf(tree)).toContain(DSD_MESSAGES.BAD_QUANTITY);
      expect(all(tree, "dsd-step-" + ITEM_A + "-qty")[0].props.children).toBe("1");
    }
    expect(all(tree, "dsd-step-" + ITEM_A + "-dec").some((n) => n.props.disabled === true)).toBe(true);
    await type(tree, "dsd-qty-" + ITEM_A, "7");
    await act(async () => { node(tree, "dsd-qty-" + ITEM_A).props.onEndEditing(); });
    expect(all(tree, "dsd-step-" + ITEM_A + "-qty")[0].props.children).toBe("7");
    await press(tree, "dsd-remove-" + ITEM_A);
    expect(has(tree, "dsd-line-" + ITEM_A)).toBe(false);
    expect(posts()).toEqual([]);
    await act(async () => tree.unmount());
  });
});

describe("offline: DSD writes are blocked, never queued", () => {
  test("offline shows the fixed message, Submit is disabled and pressing it sends nothing", async () => {
    signIn(DRIVER, { dsd: true });
    const tree = await renderScanner();
    await press(tree, "dsd-mode-load");
    await type(tree, "dsd-scan-input", "0001");
    await submitEditing(tree, "dsd-scan-input");
    await press(tree, "dsd-review-go");
    await act(async () => { setNetworkReachable(false); });
    await flush();
    expect(has(tree, "dsd-offline")).toBe(true);
    expect(textOf(tree)).toContain(DSD_MESSAGES.OFFLINE);
    const submit = all(tree, "dsd-submit");
    expect(submit.some((n) => n.props.disabled === true)).toBe(true);
    // Even a forced press does not POST.
    const touch = submit.find((n) => n.props.accessibilityState);
    expect(touch.props.onPress).toBeUndefined();
    expect(posts()).toEqual([]);
    await act(async () => { setNetworkReachable(true); });
    await flush();
    await press(tree, "dsd-submit");
    expect(posts()).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  test("DSD code never touches the offline queue", () => {
    const fs = require("fs");
    const path = require("path");
    const files = ["src/api/dsd.js", "src/components/Dsd/DsdFlow.jsx", "src/components/Dsd/DsdStockView.jsx", "src/utils/dsdAccess.js"];
    for (const f of files) {
      const src = fs.readFileSync(path.join(__dirname, "..", f), "utf8");
      expect(src).not.toMatch(/enqueue|offlineQueue|statusQueue|queueStore|OFFLINE_STATUS_QUEUE_ENABLED/);
    }
  });
});

describe("deliver and return need a job; return picks from the job's delivered lines", () => {
  test("deliver: today's open jobs, then one POST { jobId, lines }", async () => {
    signIn(DRIVER, { dsd: true });
    const tree = await renderScanner();
    await press(tree, "dsd-mode-deliver");
    expect(mockCalls.some((c) => c.path.startsWith("/v1/jobs?date=today"))).toBe(true);
    expect(has(tree, "dsd-job-" + JOB)).toBe(true);
    expect(has(tree, "dsd-job-64b0000000000000000000c9")).toBe(false); // completed job hidden
    await press(tree, "dsd-job-" + JOB);
    await type(tree, "dsd-scan-input", "0002");
    await submitEditing(tree, "dsd-scan-input");
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(posts()).toHaveLength(1);
    expect(posts()[0].path).toBe("/v1/dsd/deliveries");
    expect(posts()[0].body).toEqual({ jobId: JOB, lines: [{ itemId: ITEM_B, quantity: 1 }] });
    await press(tree, "dsd-open-job");
    expect(mockPush).toHaveBeenCalledWith("/(tabs)/job/" + JOB);
    await act(async () => tree.unmount());
  });

  test("deliver: 'Show all my jobs' asks for date=all", async () => {
    signIn(DRIVER, { dsd: true });
    const tree = await renderScanner();
    await press(tree, "dsd-mode-deliver");
    await press(tree, "dsd-jobs-toggle");
    expect(mockCalls.some((c) => c.path.startsWith("/v1/jobs?date=all"))).toBe(true);
    await act(async () => tree.unmount());
  });

  test("return: delivered items only, capped at delivered quantity, body { jobId, lines: [{ lineItemId, quantity }] }", async () => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/dsd/movements"] = { status: 200, body: { movements: [{ id: "r1", type: "return", itemId: ITEM_A, qty: 1 }], nextCursor: null } };
    const tree = await renderScanner();
    await press(tree, "dsd-mode-return");
    await press(tree, "dsd-job-" + JOB);
    expect(mockCalls.some((c) => c.path === "/v1/jobs/" + JOB + "/delivery-lines")).toBe(true);
    expect(mockCalls.some((c) => c.path === "/v1/dsd/movements?jobId=" + JOB + "&type=return&limit=100")).toBe(true);
    expect(has(tree, "dsd-returnable-" + ITEM_A)).toBe(true);
    // Scanning an item that was not delivered to this job adds nothing.
    await type(tree, "dsd-scan-input", "0002");
    await submitEditing(tree, "dsd-scan-input");
    expect(textOf(tree)).toContain("That item wasn't delivered to this job.");
    // Scanning a delivered item adds it; the stepper stops at delivered - returned (3 - 1 = 2).
    await type(tree, "dsd-scan-input", "0001");
    await submitEditing(tree, "dsd-scan-input");
    await press(tree, "dsd-step-" + ITEM_A + "-inc");
    expect(all(tree, "dsd-step-" + ITEM_A + "-qty")[0].props.children).toBe("2");
    expect(all(tree, "dsd-step-" + ITEM_A + "-inc").some((n) => n.props.disabled === true)).toBe(true);
    await type(tree, "dsd-qty-" + ITEM_A, "9");
    await act(async () => { node(tree, "dsd-qty-" + ITEM_A).props.onEndEditing(); });
    expect(all(tree, "dsd-step-" + ITEM_A + "-qty")[0].props.children).toBe("2");
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(posts()).toHaveLength(1);
    expect(posts()[0].path).toBe("/v1/dsd/returns");
    expect(posts()[0].body).toEqual({ jobId: JOB, lines: [{ lineItemId: LINE_A, quantity: 2 }] });
    await act(async () => tree.unmount());
  });

  test("return: RETURN_EXCEEDS_DELIVERED shows the fixed text", async () => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/dsd/returns"] = { status: 422, body: { success: false, error: { code: "RETURN_EXCEEDS_DELIVERED", message: RAW } } };
    const tree = await renderScanner();
    await press(tree, "dsd-mode-return");
    await press(tree, "dsd-job-" + JOB);
    await press(tree, "dsd-returnable-" + ITEM_A);
    await press(tree, "dsd-review-go");
    await press(tree, "dsd-submit");
    expect(textOf(tree)).toContain(DSD_MESSAGES.RETURN_EXCEEDS_DELIVERED);
    expect(textOf(tree)).not.toContain(RAW);
    await act(async () => tree.unmount());
  });
});

describe("truck stock and movements (read-only)", () => {
  test("shows the vehicle's items and recent movements; makes no writes", async () => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/dsd/movements"] = { status: 200, body: { movements: [{ id: "mv9", type: "load", itemId: ITEM_A, qty: 4, createdAt: "2026-12-15T08:00:00.000Z" }], nextCursor: null } };
    const tree = await renderScanner();
    await press(tree, "dsd-mode-stock");
    expect(textOf(tree)).toContain("Truck 7");
    expect(has(tree, "dsd-stock-" + ITEM_A)).toBe(true);
    expect(has(tree, "dsd-move-mv9")).toBe(true);
    expect(mockCalls.map((c) => c.path)).toEqual(expect.arrayContaining(["/v1/dsd/stock", "/v1/dsd/movements?limit=25"]));
    expect(posts()).toEqual([]);
    await act(async () => tree.unmount());
  });

  test("no vehicle: fixed NO_CURRENT_VEHICLE text", async () => {
    signIn(DRIVER, { dsd: true });
    mockRoutes["/v1/dsd/stock"] = { status: 409, body: { success: false, error: { code: "NO_CURRENT_VEHICLE", message: RAW } } };
    const tree = await renderScanner();
    await press(tree, "dsd-mode-stock");
    expect(textOf(tree)).toContain(DSD_MESSAGES.NO_CURRENT_VEHICLE);
    expect(textOf(tree)).not.toContain(RAW);
    await act(async () => tree.unmount());
  });
});
