// vc19 Driver Item Removal (Stage contract 1.2.13): exact POST body + Idempotency-Key, dispute photo with
// purpose "removal" -> photoAttachmentId, GET normalization + RemovedItemsSection, Scanner auto-select of the
// started job, DsdModeBar Remove + role gating, validation, online-only, fixed error strings.
jest.setTimeout(30000);

jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => {
  const R = require("react");
  return {
    router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() },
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
jest.mock("expo-image-picker", () => ({
  MediaTypeOptions: { Images: "Images" },
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: "file:///tmp/dispute.jpg" }] })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true })),
}));

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const fs = require("fs");
const path = require("path");
const { useAuthStore } = require("../src/utils/auth/store");
const { setNetworkReachable, __resetNetworkStateForTests } = require("../src/utils/networkState");
const R = require("../src/utils/removals");
const { getDsdCapabilities, dsdModesFor } = require("../src/utils/dsdAccess");
const { RemovedItemsSection } = require("../src/components/JobDetail/RemovedItemsSection");

const ITEM_A = "64b000000000000000000a01";
const ITEM_B = "64b000000000000000000b02";
const JOB = "64b0000000000000000000c1";
const JOB2 = "64b0000000000000000000c2";
const LINE_A = "64b0000000000000000001a1";
const PHOTO = "64b0000000000000000000f1";
const RAW = "RAW SERVER TEXT do not show";

const mockCalls = [];
let mockRoutes = {};
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const request = async (p, init = {}) => {
    const url = String(p);
    const call = { path: url, method: init.method || "GET", headers: { ...(init.headers || {}) }, body: init.body === undefined ? undefined : JSON.parse(init.body) };
    mockCalls.push(call);
    const base = url.split("?")[0];
    const n = mockCalls.filter((c) => c.path.split("?")[0] === base && c.method === call.method).length;
    const hit = mockRoutes[call.method + " " + base] ?? mockRoutes[base];
    const a = typeof hit === "function" ? hit(call, n) : hit || { status: 200, body: {} };
    if (a.throw) throw new TypeError("Network request failed");
    const text = JSON.stringify(a.body ?? {});
    return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => text, headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const DRIVER_KEYS = ["job.view.assigned", "job.update.assigned", "inventory.view.scoped", "stock.load", "stock.deliver", "stock.return", "attendance.clock", "tracking.report"];
const DRIVER = { id: "u-driver", role: "DSD Driver", organizationId: "o1", permissions: DRIVER_KEYS };
const TECH = { id: "u-tech", role: "Technician", organizationId: "o1", permissions: ["job.view.assigned", "job.update.assigned", "scanner.use"] };
const DISPATCH = { id: "u-dm", role: "Dispatch Manager", organizationId: "o1", permissions: [...DRIVER_KEYS, "job.view", "job.update"] };

function signIn(user, flags = { dsd: true }) {
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user, featureFlags: flags });
}
const flush = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); });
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
const removalPosts = () => mockCalls.filter((c) => c.method === "POST" && /\/removals$/.test(c.path));

const REMOVAL_ROW = {
  id: "64b0000000000000000000e1", organizationId: "o1", organization_id: "o1", jobId: JOB,
  storeId: "64b0000000000000000000s1", driverId: "u-driver", vehicleId: "64b0000000000000000000v1",
  inventoryItemId: ITEM_A, itemName: "Cola 12pk", itemSku: "C12", lineItemId: LINE_A, quantity: 2,
  reason: "other", reasonNote: "Box crushed in transit", offloadStatus: "pending_offload",
  photoAttachmentId: PHOTO, reopenGeneration: 0, timestamp: "2026-12-22T19:00:00.000Z",
};

function defaultRoutes() {
  return {
    "/v1/inventory/barcode-lookup": (c) => {
      const code = new URL("http://x" + c.path).searchParams.get("barcode");
      if (code === "0001") return { status: 200, body: { id: ITEM_A, name: "Cola 12pk", sku: "C12", barcode: "0001" } };
      return { status: 404, body: { success: false, error: { code: "BARCODE_NOT_FOUND", message: RAW } } };
    },
    "/v1/inventory": { status: 200, body: { items: [{ id: ITEM_B, name: "Chips", sku: "P1", barcode: "0002" }] } },
    "/v1/jobs": { status: 200, body: { jobs: [
      { id: JOB2, title: "Stop 2 - Pending Mart", status: "assigned" },
      { id: JOB, title: "Stop 1 - Corner Mart", status: "in_progress" },
    ], hasMore: false } },
    ["GET /v1/jobs/" + JOB + "/line-items"]: { status: 200, body: { line_items: [{ id: LINE_A, inventoryItemId: ITEM_A, itemType: "part", name: "Cola 12pk", sku: "C12", barcode: "0001", quantity: 3 }] } },
    ["GET /v1/jobs/" + JOB + "/removals"]: { status: 200, body: { success: true, removals: [] } },
    ["GET /v1/jobs/" + JOB2 + "/line-items"]: { status: 200, body: { line_items: [] } },
    ["GET /v1/jobs/" + JOB2 + "/removals"]: { status: 200, body: { success: true, removals: [] } },
    ["POST /v1/jobs/" + JOB + "/removals"]: { status: 201, body: { success: true, removal: REMOVAL_ROW, removals: [REMOVAL_ROW], planogramCompliance: { items: [] }, line_items: [] } },
  };
}

beforeEach(() => {
  mockCalls.length = 0;
  mockRoutes = defaultRoutes();
  __resetNetworkStateForTests();
});

async function renderScanner() {
  const Screen = require("../src/app/(tabs)/scanner").default;
  let tree;
  await act(async () => { tree = renderer.create(React.createElement(Screen)); });
  await flush();
  return tree;
}

async function openRemove(tree) {
  await press(tree, "dsd-mode-remove");
  await flush();
  return tree;
}

async function scanItem(tree, code = "0001") {
  await type(tree, "dsd-remove-scan-input", code);
  await submitEditing(tree, "dsd-remove-scan-input");
}

describe("1.2.13 request body", () => {
  test("buildRemovalBody sends exactly inventoryItemId, lineItemId, quantity, reason, reasonNote, photoAttachmentId", () => {
    const body = R.buildRemovalBody({
      item: { id: ITEM_A, lineItemId: LINE_A },
      quantity: "2",
      reason: "Other",
      note: "  Box <b>crushed</b>\u0007  in transit ",
      photoAttachmentId: PHOTO,
    });
    expect(body).toEqual({ inventoryItemId: ITEM_A, lineItemId: LINE_A, quantity: 2, reason: "other", reasonNote: "Box crushed in transit", photoAttachmentId: PHOTO });
  });

  test("optional fields are left out when absent", () => {
    expect(R.buildRemovalBody({ item: { id: ITEM_A }, quantity: 1, reason: "damaged" })).toEqual({ inventoryItemId: ITEM_A, quantity: 1, reason: "damaged" });
    expect(R.buildRemovalBody({ item: { id: ITEM_A, lineItemId: "not-an-id" }, quantity: 1, reason: "expired", note: "   " })).toEqual({ inventoryItemId: ITEM_A, quantity: 1, reason: "expired" });
  });

  test("removalRequestBody drops any non-1.2.13 key", () => {
    expect(R.removalRequestBody({ inventoryItemId: ITEM_A, itemId: ITEM_A, quantity: 1, reason: "damaged", note: "x", attachmentId: PHOTO, photoUrl: "u", storageKey: "k", lineItemId: null })).toEqual({ inventoryItemId: ITEM_A, quantity: 1, reason: "damaged" });
  });

  test("createJobRemoval posts to /v1/jobs/:jobId/removals with the Idempotency-Key header and only 1.2.13 fields", async () => {
    const { v1 } = require("../src/api/v1");
    const r = await v1.createJobRemoval(JOB, { inventoryItemId: ITEM_A, lineItemId: LINE_A, quantity: 2, reason: "other", reasonNote: "n", photoAttachmentId: PHOTO, itemId: "legacy", note: "legacy" }, { idempotencyKey: "removal-key-0001" });
    expect(r.ok).toBe(true);
    const post = removalPosts()[0];
    expect(post.path).toBe("/v1/jobs/" + JOB + "/removals");
    expect(post.headers["Idempotency-Key"]).toBe("removal-key-0001");
    expect(post.body).toEqual({ inventoryItemId: ITEM_A, lineItemId: LINE_A, quantity: 2, reason: "other", reasonNote: "n", photoAttachmentId: PHOTO });
  });

  test("createJobRemoval without a caller key still sends an Idempotency-Key (required by 1.2.13)", async () => {
    const { v1 } = require("../src/api/v1");
    await v1.createJobRemoval(JOB, { inventoryItemId: ITEM_A, quantity: 1, reason: "damaged" });
    expect(removalPosts()[0].headers["Idempotency-Key"]).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
  });
});

describe("validation", () => {
  test.each([[0], [-1], [1.5], ["abc"], [""], [1000001], ["1e3"]])("quantity %p is rejected", (q) => {
    expect(R.parseRemovalQuantity(q)).toBeNull();
    expect(R.validateRemovalDraft({ item: { id: ITEM_A }, quantity: q, reason: "damaged" })).toBe("BAD_QUANTITY");
  });
  test.each([[1], ["3"], [1000000]])("quantity %p is accepted", (q) => {
    expect(R.validateRemovalDraft({ item: { id: ITEM_A }, quantity: q, reason: "damaged" })).toBeNull();
  });
  test("reason other requires a non-empty reasonNote (after sanitizing)", () => {
    expect(R.validateRemovalDraft({ item: { id: ITEM_A }, quantity: 1, reason: "other" })).toBe("NOTE_REQUIRED");
    expect(R.validateRemovalDraft({ item: { id: ITEM_A }, quantity: 1, reason: "other", note: "   " })).toBe("NOTE_REQUIRED");
    expect(R.validateRemovalDraft({ item: { id: ITEM_A }, quantity: 1, reason: "other", note: "<i></i>" })).toBe("NOTE_REQUIRED");
    expect(R.validateRemovalDraft({ item: { id: ITEM_A }, quantity: 1, reason: "other", note: "why" })).toBeNull();
    expect(() => R.buildRemovalBody({ item: { id: ITEM_A }, quantity: 1, reason: "other" })).toThrow(R.REMOVAL_MESSAGES.NOTE_REQUIRED);
  });
  test("unknown reason and missing item are rejected", () => {
    expect(R.validateRemovalDraft({ item: { id: ITEM_A }, quantity: 1, reason: "lost" })).toBe("NO_REASON");
    expect(R.validateRemovalDraft({ item: null, quantity: 1, reason: "damaged" })).toBe("NO_ITEM");
  });
});

describe("fixed error strings (never raw server text)", () => {
  const cases = [
    [409, "JOB_CLOSED", "JOB_CLOSED"],
    [403, "FORBIDDEN", "FORBIDDEN"],
    [409, "IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
    [409, "IDEMPOTENCY_IN_PROGRESS", "IDEMPOTENCY_IN_PROGRESS"],
    [404, "NOT_FOUND", "NOT_FOUND"],
    [400, "VALIDATION_ERROR", "VALIDATION_ERROR"],
    [401, "UNAUTHORIZED", "UNAUTHORIZED"],
    [500, "INTERNAL", "GENERIC"],
  ];
  test.each(cases)("%i %s (nested error.code) -> fixed %s", (status, code, key) => {
    const out = R.describeRemovalFailure({ ok: false, status, data: { success: false, code, message: RAW, error: { code, message: RAW } } });
    expect(out.message).toBe(R.REMOVAL_MESSAGES[key]);
    expect(out.message).not.toContain(RAW);
  });
  test("top-level code only, and status-only fallbacks", () => {
    expect(R.describeRemovalFailure({ ok: false, status: 409, data: { code: "JOB_CLOSED", message: RAW } }).message).toBe(R.REMOVAL_MESSAGES.JOB_CLOSED);
    expect(R.describeRemovalFailure({ ok: false, status: 404, data: { message: RAW } }).message).toBe(R.REMOVAL_MESSAGES.NOT_FOUND);
    expect(R.describeRemovalFailure({ ok: false, status: 403, data: { message: RAW } }).message).toBe(R.REMOVAL_MESSAGES.FORBIDDEN);
  });
  test("network failure / thrown -> fixed network text; conflict rotates the key, in-progress keeps it", () => {
    expect(R.describeRemovalFailure({ ok: false, status: 0 }, {}).message).toBe(R.REMOVAL_MESSAGES.NETWORK);
    expect(R.describeRemovalFailure(null, { threw: true }).message).toBe(R.REMOVAL_MESSAGES.NETWORK);
    expect(R.describeRemovalFailure({ ok: false, status: 409, data: { error: { code: "IDEMPOTENCY_CONFLICT" } } }).newKey).toBe(true);
    expect(R.describeRemovalFailure({ ok: false, status: 409, data: { error: { code: "IDEMPOTENCY_IN_PROGRESS" } } }).newKey).toBe(false);
  });
});

describe("GET /v1/jobs/:jobId/removals normalization and RemovedItemsSection", () => {
  test("normalizes the 1.2.13 record", () => {
    const [r] = R.normalizeRemovalsList({ success: true, removals: [REMOVAL_ROW] });
    expect(r).toMatchObject({
      id: REMOVAL_ROW.id, itemId: ITEM_A, itemName: "Cola 12pk", sku: "C12", lineItemId: LINE_A, quantity: 2,
      reason: "other", reasonLabel: "Other", reasonNote: "Box crushed in transit", offloadStatus: "pending_offload",
      photoAttachmentId: PHOTO, hasPhoto: true, vehicleId: REMOVAL_ROW.vehicleId, storeId: REMOVAL_ROW.storeId,
    });
    expect(R.normalizeRemovalsList({ success: true, removals: [] })).toEqual([]);
    expect(R.normalizeRemovalsList(null)).toEqual([]);
  });

  test("listJobRemovals returns normalized removals", async () => {
    const { v1 } = require("../src/api/v1");
    mockRoutes["GET /v1/jobs/" + JOB + "/removals"] = { status: 200, body: { success: true, removals: [REMOVAL_ROW] } };
    const r = await v1.listJobRemovals(JOB);
    expect(r.ok).toBe(true);
    expect(mockCalls[0].path).toBe("/v1/jobs/" + JOB + "/removals");
    expect(r.data.removals[0].reasonNote).toBe("Box crushed in transit");
  });

  test("normalizeRemovalResult reads the 201 body", () => {
    const out = R.normalizeRemovalResult({ success: true, removal: REMOVAL_ROW, removals: [REMOVAL_ROW], planogramCompliance: { a: 1 }, line_items: [{ id: LINE_A }], replayed: true });
    expect(out.removal.id).toBe(REMOVAL_ROW.id);
    expect(out.removals).toHaveLength(1);
    expect(out.planogramCompliance).toEqual({ a: 1 });
    expect(out.lineItems).toEqual([{ id: LINE_A }]);
    expect(out.replayed).toBe(true);
  });

  async function renderSection(props) {
    let tree;
    await act(async () => { tree = renderer.create(React.createElement(RemovedItemsSection, props)); });
    return tree;
  }

  test("renders item name, SKU, quantity, reason label, reasonNote, pending offload and photo", async () => {
    const tree = await renderSection({ removals: R.normalizeRemovalsList({ removals: [REMOVAL_ROW] }) });
    const t = textOf(tree);
    for (const s of ["Removed Items", "Cola 12pk", "SKU ", "C12", "Removed ", "Other", "Box crushed in transit", "Pending offload", "Photo attached"]) expect(t).toContain(s);
    expect(has(tree, "removed-item-offload-" + REMOVAL_ROW.id)).toBe(true);
    await act(async () => tree.unmount());
  });

  test("empty list renders nothing on job detail, or the empty state when asked", async () => {
    const hidden = await renderSection({ removals: [] });
    expect(hidden.toJSON()).toBeNull();
    await act(async () => hidden.unmount());
    const empty = await renderSection({ removals: [], emptyState: true });
    expect(has(empty, "removed-items-empty")).toBe(true);
    expect(textOf(empty)).toContain("No removed items");
    await act(async () => empty.unmount());
  });
});

describe("DsdModeBar hosts Remove next to Deliver, with role gating", () => {
  test("DSD Driver modes are Lookup, Load, Deliver, Remove, Return, Truck stock", () => {
    const caps = getDsdCapabilities({ role: "DSD Driver", permissions: DRIVER_KEYS, dsdEnabled: true });
    expect(dsdModesFor(caps)).toEqual(["lookup", "load", "deliver", "remove", "return", "stock"]);
  });
  test("Dispatch Manager (read-only), Technician and flag off never get Remove", () => {
    for (const role of ["Dispatch Manager", "Technician", "Billing Manager"]) {
      const caps = getDsdCapabilities({ role, permissions: [...DRIVER_KEYS, "job.update"], dsdEnabled: true });
      expect(caps.remove).toBe(false);
      expect(dsdModesFor(caps)).not.toContain("remove");
    }
    expect(getDsdCapabilities({ role: "DSD Driver", permissions: DRIVER_KEYS, dsdEnabled: false }).remove).toBe(false);
  });
  test("Scanner shows the Remove tab right after Deliver for a DSD Driver", async () => {
    signIn(DRIVER);
    const tree = await renderScanner();
    expect(has(tree, "dsd-mode-remove")).toBe(true);
    const ids = tree.root.findAll((n) => typeof n.props?.testID === "string" && /^dsd-mode-(lookup|load|deliver|remove|return|stock)$/.test(n.props.testID) && typeof n.props.onPress === "function").map((n) => n.props.testID);
    expect([...new Set(ids)]).toEqual(["dsd-mode-lookup", "dsd-mode-load", "dsd-mode-deliver", "dsd-mode-remove", "dsd-mode-return", "dsd-mode-stock"]);
    await act(async () => tree.unmount());
  });
  test.each([["Dispatch Manager", DISPATCH], ["Technician", TECH]])("%s sees no Remove mode on the Scanner", async (_n, user) => {
    signIn(user);
    const tree = await renderScanner();
    expect(has(tree, "dsd-mode-remove")).toBe(false);
    expect(has(tree, "dsd-flow-remove")).toBe(false);
    await act(async () => tree.unmount());
  });
});

describe("Scanner Remove: auto-selects the started job, else Pick a job", () => {
  test("auto-selects the in_progress job", async () => {
    signIn(DRIVER);
    const tree = await renderScanner();
    await openRemove(tree);
    expect(has(tree, "dsd-flow-remove")).toBe(true);
    expect(has(tree, "dsd-job-picker")).toBe(false);
    expect(textOf(tree)).toContain("Stop 1 - Corner Mart");
    expect(has(tree, "dsd-active-job-badge")).toBe(true);
    await act(async () => tree.unmount());
  });

  test("falls back to the Pick a job list when no job is started", async () => {
    signIn(DRIVER);
    mockRoutes["/v1/jobs"] = { status: 200, body: { jobs: [{ id: JOB2, title: "Stop 2 - Pending Mart", status: "assigned" }, { id: JOB, title: "Done stop", status: "completed" }], hasMore: false } };
    const tree = await renderScanner();
    await openRemove(tree);
    expect(has(tree, "dsd-job-picker")).toBe(true);
    expect(has(tree, "dsd-remove-job-card")).toBe(false);
    expect(has(tree, "dsd-job-" + JOB2)).toBe(true);
    expect(has(tree, "dsd-job-" + JOB)).toBe(false); // closed jobs are not offered
    await press(tree, "dsd-job-" + JOB2);
    expect(has(tree, "dsd-flow-remove")).toBe(true);
    await act(async () => tree.unmount());
  });

  test("Change job shows the picker instead of auto-selecting again", async () => {
    signIn(DRIVER);
    const tree = await renderScanner();
    await openRemove(tree);
    await press(tree, "dsd-change-job");
    await flush();
    expect(has(tree, "dsd-job-picker")).toBe(true);
    await act(async () => tree.unmount());
  });

  test("Deliver does not auto-select (unchanged vc19 behavior)", async () => {
    signIn(DRIVER);
    const tree = await renderScanner();
    await press(tree, "dsd-mode-deliver");
    expect(has(tree, "dsd-job-picker")).toBe(true);
    await act(async () => tree.unmount());
  });

  test("findActiveStartedJob matches in_progress / In Progress only", () => {
    expect(R.findActiveStartedJob([{ id: 1, status: "assigned" }, { id: 2, status: "In Progress" }]).id).toBe(2);
    expect(R.findActiveStartedJob([{ id: 1, status: "assigned" }])).toBeNull();
    expect(R.findActiveStartedJob(null)).toBeNull();
  });
});

describe("Scanner Remove: submit, dispute photo, errors, online-only", () => {
  test("scan -> quantity -> reason -> Record Removal sends the exact 1.2.13 body with Idempotency-Key", async () => {
    signIn(DRIVER);
    const tree = await renderScanner();
    await openRemove(tree);
    await scanItem(tree);
    expect(has(tree, "dsd-remove-form")).toBe(true);
    await press(tree, "dsd-remove-reason-damaged");
    await press(tree, "dsd-remove-submit");
    const posts = removalPosts();
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toBe("/v1/jobs/" + JOB + "/removals");
    expect(posts[0].body).toEqual({ inventoryItemId: ITEM_A, quantity: 1, reason: "damaged" });
    expect(posts[0].headers["Idempotency-Key"]).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    // 201 removals list is shown from the response
    expect(has(tree, "dsd-remove-summary")).toBe(true);
    expect(textOf(tree)).toContain("Pending offload");
    await act(async () => tree.unmount());
  });

  test("picking an item from the job's line items sends lineItemId", async () => {
    signIn(DRIVER);
    const tree = await renderScanner();
    await openRemove(tree);
    await press(tree, "dsd-remove-job-item-" + ITEM_A);
    await press(tree, "dsd-remove-reason-short_shipped");
    await type(tree, "dsd-remove-note-input", "only 2 arrived");
    await press(tree, "dsd-remove-submit");
    expect(removalPosts()[0].body).toEqual({ inventoryItemId: ITEM_A, lineItemId: LINE_A, quantity: 1, reason: "short_shipped", reasonNote: "only 2 arrived" });
    await act(async () => tree.unmount());
  });

  test("Other without a note is blocked on the client; with a note it is sent", async () => {
    signIn(DRIVER);
    const tree = await renderScanner();
    await openRemove(tree);
    await scanItem(tree);
    await press(tree, "dsd-remove-reason-other");
    await press(tree, "dsd-remove-submit");
    expect(removalPosts()).toHaveLength(0);
    expect(textOf(tree)).toContain(R.REMOVAL_MESSAGES.NOTE_REQUIRED);
    await type(tree, "dsd-remove-note-input", "Box crushed");
    await press(tree, "dsd-remove-submit");
    expect(removalPosts()[0].body).toEqual({ inventoryItemId: ITEM_A, quantity: 1, reason: "other", reasonNote: "Box crushed" });
    await act(async () => tree.unmount());
  });

  test("a bad typed quantity is rejected", async () => {
    signIn(DRIVER);
    const tree = await renderScanner();
    await openRemove(tree);
    await scanItem(tree);
    await type(tree, "dsd-remove-qty-input", "0");
    await act(async () => { node(tree, "dsd-remove-qty-input").props.onEndEditing?.({ nativeEvent: { text: "0" } }); });
    await flush();
    expect(textOf(tree)).toContain(R.REMOVAL_MESSAGES.BAD_QUANTITY);
    await press(tree, "dsd-remove-reason-damaged");
    await type(tree, "dsd-remove-qty-input", "1.5");
    await press(tree, "dsd-remove-submit");
    expect(removalPosts()).toHaveLength(0);
    expect(textOf(tree)).toContain(R.REMOVAL_MESSAGES.BAD_QUANTITY);
    await type(tree, "dsd-remove-qty-input", "3");
    await press(tree, "dsd-remove-submit");
    expect(removalPosts()[0].body.quantity).toBe(3);
    await act(async () => tree.unmount());
  });

  test("dispute photo: uploads and attaches with purpose \"removal\", then sends photoAttachmentId", async () => {
    signIn(DRIVER);
    const ImagePicker = require("expo-image-picker");
    const DsdRemoveFlow = require("../src/components/Dsd/DsdRemoveFlow").default;
    const apiCalls = [];
    const api = {
      listLineItems: async () => ({ ok: true, data: { line_items: [] } }),
      listJobRemovals: async () => ({ ok: true, data: { success: true, removals: [] } }),
      lookupBarcode: async () => ({ ok: true, data: { item: { id: ITEM_A, name: "Cola 12pk", sku: "C12" } } }),
      uploadJobFile: async (jobId, opts) => { apiCalls.push({ fn: "upload", jobId, purpose: opts.purpose }); return { ok: true, storageKey: "org/o1/jobs/x/removal.jpg", url: "https://x/y" }; },
      createAttachment: async (jobId, opts) => { apiCalls.push({ fn: "attach", jobId, ...opts }); return { ok: true, status: 201, data: { id: PHOTO, purpose: "removal" } }; },
      createJobRemoval: async (jobId, body, opts) => { apiCalls.push({ fn: "remove", jobId, body, key: opts.idempotencyKey }); return { ok: true, status: 201, data: { success: true, removal: REMOVAL_ROW, removals: [REMOVAL_ROW], planogramCompliance: null, line_items: [] } }; },
    };
    let tree;
    await act(async () => { tree = renderer.create(React.createElement(DsdRemoveFlow, { job: { id: JOB, title: "Stop 1", status: "in_progress" }, api, preparePhoto: async (uri) => ({ uri, contentType: "image/jpeg" }), fetchBlob: async () => ({ size: 1000 }) })); });
    await flush();
    await type(tree, "dsd-remove-scan-input", "0001");
    await submitEditing(tree, "dsd-remove-scan-input");
    await press(tree, "dsd-remove-photo-btn");
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalled();
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(has(tree, "dsd-remove-photo-preview")).toBe(true);
    await press(tree, "dsd-remove-reason-expired");
    await press(tree, "dsd-remove-submit");
    expect(apiCalls.map((c) => c.fn)).toEqual(["upload", "attach", "remove"]);
    expect(apiCalls[0]).toMatchObject({ jobId: JOB, purpose: "removal" });
    expect(apiCalls[1]).toMatchObject({ jobId: JOB, purpose: "removal", storage_key: "org/o1/jobs/x/removal.jpg" });
    expect(apiCalls[2].body).toEqual({ inventoryItemId: ITEM_A, quantity: 1, reason: "expired", photoAttachmentId: PHOTO });
    expect(apiCalls[2].key).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    await act(async () => tree.unmount());
  });

  test("a failed dispute photo upload blocks the removal with a fixed message", async () => {
    signIn(DRIVER);
    const DsdRemoveFlow = require("../src/components/Dsd/DsdRemoveFlow").default;
    const createJobRemoval = jest.fn();
    const api = {
      listLineItems: async () => ({ ok: true, data: { line_items: [] } }),
      listJobRemovals: async () => ({ ok: true, data: { removals: [] } }),
      lookupBarcode: async () => ({ ok: true, data: { item: { id: ITEM_A, name: "Cola" } } }),
      uploadJobFile: async () => ({ ok: false, status: 415, data: { message: RAW } }),
      createAttachment: jest.fn(),
      createJobRemoval,
    };
    let tree;
    await act(async () => { tree = renderer.create(React.createElement(DsdRemoveFlow, { job: { id: JOB, status: "in_progress" }, api, preparePhoto: async (uri) => ({ uri, contentType: "image/jpeg" }), fetchBlob: async () => ({ size: 10 }) })); });
    await flush();
    await type(tree, "dsd-remove-scan-input", "0001");
    await submitEditing(tree, "dsd-remove-scan-input");
    await press(tree, "dsd-remove-photo-btn");
    await press(tree, "dsd-remove-reason-damaged");
    await press(tree, "dsd-remove-submit");
    expect(createJobRemoval).not.toHaveBeenCalled();
    expect(textOf(tree)).toContain(R.REMOVAL_MESSAGES.PHOTO_UPLOAD_FAILED);
    expect(textOf(tree)).not.toContain(RAW);
    await act(async () => tree.unmount());
  });

  test.each([
    [409, "JOB_CLOSED", "JOB_CLOSED"],
    [403, "FORBIDDEN", "FORBIDDEN"],
    [409, "IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT"],
    [404, "NOT_FOUND", "NOT_FOUND"],
    [400, "VALIDATION_ERROR", "VALIDATION_ERROR"],
  ])("server %i %s shows the fixed text, never the raw message", async (status, code, key) => {
    signIn(DRIVER);
    mockRoutes["POST /v1/jobs/" + JOB + "/removals"] = { status, body: { success: false, code, message: RAW, error: { code, message: RAW } } };
    const tree = await renderScanner();
    await openRemove(tree);
    await scanItem(tree);
    await press(tree, "dsd-remove-reason-damaged");
    await press(tree, "dsd-remove-submit");
    expect(removalPosts()).toHaveLength(1);
    expect(textOf(tree)).toContain(R.REMOVAL_MESSAGES[key]);
    expect(textOf(tree)).not.toContain(RAW);
    await act(async () => tree.unmount());
  });

  test("network failure shows the fixed network text and a retry reuses the same Idempotency-Key", async () => {
    signIn(DRIVER);
    mockRoutes["POST /v1/jobs/" + JOB + "/removals"] = (c, n) => (n === 1 ? { throw: true } : { status: 201, body: { success: true, removal: REMOVAL_ROW, removals: [REMOVAL_ROW] } });
    const tree = await renderScanner();
    await openRemove(tree);
    await scanItem(tree);
    await press(tree, "dsd-remove-reason-damaged");
    await press(tree, "dsd-remove-submit");
    expect(textOf(tree)).toContain(R.REMOVAL_MESSAGES.NETWORK);
    await press(tree, "dsd-remove-submit");
    const posts = removalPosts();
    expect(posts).toHaveLength(2);
    expect(posts[0].headers["Idempotency-Key"]).toBe(posts[1].headers["Idempotency-Key"]);
    await act(async () => tree.unmount());
  });

  test("offline: fixed offline notice, submit disabled, nothing sent and nothing queued", async () => {
    signIn(DRIVER);
    const tree = await renderScanner();
    await openRemove(tree);
    await scanItem(tree);
    await press(tree, "dsd-remove-reason-damaged");
    await act(async () => { setNetworkReachable(false); });
    await flush();
    expect(has(tree, "dsd-offline")).toBe(true);
    expect(textOf(tree)).toContain(R.REMOVAL_MESSAGES.OFFLINE);
    expect(node(tree, "dsd-remove-submit").props.disabled).toBe(true);
    await press(tree, "dsd-remove-submit");
    expect(removalPosts()).toHaveLength(0);
    await act(async () => { setNetworkReachable(true); });
    await act(async () => tree.unmount());
  });

  test("removal code never touches the offline queue and never names the forbidden fields", () => {
    const files = ["src/utils/removals.js", "src/components/Dsd/DsdRemoveFlow.jsx", "src/components/Dsd/DsdFlow.jsx", "src/components/JobDetail/RemovedItemsSection.jsx", "src/utils/dsdAccess.js"];
    for (const f of files) {
      const src = fs.readFileSync(path.join(__dirname, "..", f), "utf8");
      expect(src).not.toMatch(/enqueue|offlineQueue|statusQueue|queueStore|OFFLINE_STATUS_QUEUE_ENABLED/);
      expect(src).not.toMatch(new RegExp("complet" + "edAt|cancell" + "edAt"));
    }
  });
});
