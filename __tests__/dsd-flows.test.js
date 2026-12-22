// DSD Scanner-first load / deliver / return (stage only, behind bootstrap feature_flags.dsd).
// Pure helpers (api/dsd.js), the /v1 client methods (api/v1.js), role gating (utils/dsdAccess.js).
// Bodies are pinned to the Prism API validators (apps/api/validation/schemas.js):
//   POST /v1/dsd/loads       z.strictObject({ lines: [{ itemId?, barcode?, quantity }] })
//   POST /v1/dsd/deliveries  z.strictObject({ jobId, lines: [{ itemId?, barcode?, quantity }] })
//   POST /v1/dsd/returns     z.strictObject({ jobId, lines: [{ lineItemId, quantity }] })
const dsd = require("../src/api/dsd");
const { createV1Api } = require("../src/api/v1");
const { getDsdCapabilities, dsdModesFor, DSD_PERMISSION_KEYS } = require("../src/utils/dsdAccess");
const { getVisibleStaffTabs } = require("../src/utils/staffAccess");

const ITEM_A = "64b000000000000000000a01";
const ITEM_B = "64b000000000000000000b02";
const JOB = "64b0000000000000000000j1".replace("j", "c");
const LINE_A = "64b0000000000000000001a1";
const FIXED_ATTEMPT = "dsd-fixed-attempt";
const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

function transport(answers = {}) {
  const calls = [];
  const request = async (path, init = {}) => {
    calls.push({ path: String(path), method: init.method || "GET", headers: { ...(init.headers || {}) }, body: init.body === undefined ? undefined : JSON.parse(init.body) });
    const hit = answers[String(path).split("?")[0]] || { status: 201, body: {} };
    const a = typeof hit === "function" ? hit(path, init) : hit;
    const text = JSON.stringify(a.body ?? {});
    return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => text, headers: { get: () => null } };
  };
  return { calls, request };
}

describe("DSD request bodies match the strict validators exactly", () => {
  const lines = [
    { key: ITEM_A, itemId: ITEM_A, barcode: "0001", name: "Cola 12pk", sku: "C12", quantity: 3, max: 9 },
    { key: "bc:0002", itemId: null, barcode: " 0002 ", name: "Chips", sku: "", quantity: 1 },
  ];

  test("load: { lines: [{ itemId | barcode, quantity }] } and nothing else", () => {
    expect(dsd.buildLoadBody(lines)).toEqual({ lines: [{ itemId: ITEM_A, quantity: 3 }, { barcode: "0002", quantity: 1 }] });
    for (const l of dsd.buildLoadBody(lines).lines) {
      expect(["itemId", "barcode"].filter((k) => k in l)).toHaveLength(1); // exactly one ref per line
      expect(Object.keys(l).sort()).toEqual(expect.arrayContaining(["quantity"]));
      expect(Object.keys(l).length).toBe(2);
    }
    expect(Object.keys(dsd.buildLoadBody(lines))).toEqual(["lines"]);
  });

  test("deliver: { jobId, lines } with the same stock lines", () => {
    const body = dsd.buildDeliveryBody(JOB, lines);
    expect(body).toEqual({ jobId: JOB, lines: [{ itemId: ITEM_A, quantity: 3 }, { barcode: "0002", quantity: 1 }] });
    expect(Object.keys(body).sort()).toEqual(["jobId", "lines"]);
  });

  test("return: { jobId, lines: [{ lineItemId, quantity }] }, no reason or item fields", () => {
    const body = dsd.buildReturnBody(JOB, [{ key: ITEM_A, itemId: ITEM_A, lineItemId: LINE_A, barcode: "1", name: "x", quantity: 2, max: 5 }]);
    expect(body).toEqual({ jobId: JOB, lines: [{ lineItemId: LINE_A, quantity: 2 }] });
    expect(Object.keys(body.lines[0]).sort()).toEqual(["lineItemId", "quantity"]);
    expect(JSON.stringify(body)).not.toMatch(/reason|itemId"|barcode|name/);
  });

  test("buildDsdBody dispatches by mode and refuses an unknown mode", () => {
    expect(dsd.buildDsdBody("load", { lines })).toEqual(dsd.buildLoadBody(lines));
    expect(dsd.buildDsdBody("deliver", { jobId: JOB, lines })).toEqual(dsd.buildDeliveryBody(JOB, lines));
    expect(() => dsd.buildDsdBody("unload", { lines })).toThrow();
  });
});

describe("the /v1 client sends one POST per submit with the caller's Idempotency-Key", () => {
  test.each([
    ["load", "/v1/dsd/loads", { lines: [{ itemId: ITEM_A, quantity: 2, name: "drop me", key: ITEM_A }] }, { lines: [{ itemId: ITEM_A, quantity: 2 }] }],
    ["deliver", "/v1/dsd/deliveries", { jobId: JOB, extra: 1, lines: [{ barcode: "0002", quantity: 4, sku: "x" }] }, { jobId: JOB, lines: [{ barcode: "0002", quantity: 4 }] }],
    ["return", "/v1/dsd/returns", { jobId: JOB, reason: "x", lines: [{ lineItemId: LINE_A, itemId: ITEM_A, quantity: 1 }] }, { jobId: JOB, lines: [{ lineItemId: LINE_A, quantity: 1 }] }],
  ])("%s -> POST %s with only the validator's keys", async (mode, path, input, wire) => {
    const t = transport();
    const api = createV1Api(t.request);
    await api.dsdSubmit(mode, input, { idempotencyKey: FIXED_ATTEMPT });
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0].path).toBe(path);
    expect(t.calls[0].method).toBe("POST");
    expect(t.calls[0].headers["Idempotency-Key"]).toBe(FIXED_ATTEMPT);
    expect(t.calls[0].headers["Content-Type"]).toBe("application/json");
    expect(t.calls[0].body).toEqual(wire);
  });

  test("stock, movements and delivery-lines are GETs with no key and only known query params", async () => {
    const t = transport({ "/v1/dsd/stock": { status: 200, body: {} } });
    const api = createV1Api(t.request);
    await api.dsdStock();
    await api.dsdMovements();
    await api.dsdMovements({ jobId: JOB, type: "return", limit: 100 });
    await api.listDeliveryLines(JOB);
    expect(t.calls.map((c) => [c.method, c.path])).toEqual([
      ["GET", "/v1/dsd/stock"],
      ["GET", "/v1/dsd/movements?limit=25"],
      ["GET", "/v1/dsd/movements?jobId=" + JOB + "&type=return&limit=100"],
      ["GET", "/v1/jobs/" + JOB + "/delivery-lines"],
    ]);
    for (const c of t.calls) expect(c.headers["Idempotency-Key"]).toBeUndefined();
  });
});

describe("idempotency: one key per submission, stable across retries", () => {
  test("the same body gets the same key on every retry; a changed body gets a new one", () => {
    let n = 0;
    const keys = dsd.createSubmissionKeys(() => "k-" + ++n + "-abcdefgh");
    const body = dsd.buildLoadBody([{ itemId: ITEM_A, quantity: 2 }]);
    const k1 = keys.keyFor(body);
    expect(keys.keyFor(body)).toBe(k1);
    expect(keys.keyFor(JSON.parse(JSON.stringify(body)))).toBe(k1);
    const k2 = keys.keyFor(dsd.buildLoadBody([{ itemId: ITEM_A, quantity: 3 }]));
    expect(k2).not.toBe(k1);
  });

  test("success and IDEMPOTENCY_CONFLICT end the submission; the next attempt gets a new key", () => {
    let n = 0;
    const keys = dsd.createSubmissionKeys(() => "k-" + ++n + "-abcdefgh");
    const body = dsd.buildLoadBody([{ itemId: ITEM_A, quantity: 2 }]);
    const k1 = keys.keyFor(body);
    keys.succeeded();
    const k2 = keys.keyFor(body);
    expect(k2).not.toBe(k1);
    keys.conflict();
    expect(keys.keyFor(body)).not.toBe(k2);
  });

  test("the default key matches the API's Idempotency-Key rule", () => {
    const keys = dsd.createSubmissionKeys();
    expect(keys.keyFor({ lines: [] })).toMatch(KEY_RE);
  });
});

describe("quantity validation (whole units 1..10000, 1..100 lines)", () => {
  test.each([[1, true], [10000, true], [0, false], [-1, false], [10001, false], [2.5, false], [NaN, false], ["2", false], [null, false]])(
    "isValidDsdQuantity(%p) = %p",
    (q, ok) => expect(dsd.isValidDsdQuantity(q)).toBe(ok),
  );

  test.each([["3", 3], [" 12 ", 12], ["0", null], ["2.5", null], ["-1", null], ["1e3", null], ["10001", null], ["", null], ["abc", null]])(
    "parseDsdQuantity(%p) = %p",
    (s, q) => expect(dsd.parseDsdQuantity(s)).toBe(q),
  );

  test("steppers clamp into 1..max (and 1..10000 without a max)", () => {
    expect(dsd.clampDsdQuantity(0)).toBe(1);
    expect(dsd.clampDsdQuantity(20000)).toBe(10000);
    expect(dsd.clampDsdQuantity(7, 5)).toBe(5);
  });

  test("validateDsdLines refuses empty, too many, bad and over-max lines", () => {
    expect(dsd.validateDsdLines([])).toBe("NO_LINES");
    expect(dsd.validateDsdLines(Array.from({ length: 101 }, () => ({ quantity: 1 })))).toBe("TOO_MANY_LINES");
    expect(dsd.validateDsdLines([{ quantity: 0 }])).toBe("BAD_QUANTITY");
    expect(dsd.validateDsdLines([{ quantity: 1.5 }])).toBe("BAD_QUANTITY");
    expect(dsd.validateDsdLines([{ quantity: 6, max: 5 }], { maxFor: (l) => l.max })).toBe("OVER_MAX");
    expect(dsd.validateDsdLines([{ quantity: 5, max: 5 }], { maxFor: (l) => l.max })).toBeNull();
  });

  test("scanning the same item again adds one; never past 100 lines", () => {
    let lines = dsd.addOrIncrementLine([], { id: ITEM_A, name: "A", barcode: "1" });
    lines = dsd.addOrIncrementLine(lines, { id: ITEM_A, name: "A", barcode: "1" });
    expect(lines).toHaveLength(1);
    expect(lines[0].quantity).toBe(2);
    let many = [];
    for (let i = 0; i < 105; i += 1) many = dsd.addOrIncrementLine(many, { id: (i + 1).toString(16).padStart(24, "0") });
    expect(many).toHaveLength(100);
    expect(dsd.removeLine(lines, ITEM_A)).toEqual([]);
  });
});

describe("error codes map to fixed strings; the server's message is never shown", () => {
  const RAW = "RAW SERVER TEXT do not show";
  const res = (status, code, details) => ({ ok: false, status, data: { error: RAW, errorCode: code, errorDetails: details || [] } });
  test.each([
    [409, "NOT_CLOCKED_IN", "NOT_CLOCKED_IN", true],
    [409, "NO_CURRENT_VEHICLE", "NO_CURRENT_VEHICLE", true],
    [409, "INSUFFICIENT_STOCK", "INSUFFICIENT_STOCK", false],
    [422, "UNKNOWN_BARCODE", "UNKNOWN_BARCODE", false],
    [409, "IDEMPOTENCY_CONFLICT", "IDEMPOTENCY_CONFLICT", false],
    [409, "JOB_CLOSED", "JOB_CLOSED", false],
    [422, "JOB_LINE_LIMIT", "JOB_LINE_LIMIT", false],
    [422, "RETURN_EXCEEDS_DELIVERED", "RETURN_EXCEEDS_DELIVERED", false],
    [403, "FORBIDDEN", "FORBIDDEN", false],
    [403, undefined, "FORBIDDEN", false],
    [404, "NOT_FOUND", "NOT_FOUND", false],
    [503, "LEDGER_BUSY", "LEDGER_BUSY", true],
    [422, "VALIDATION_ERROR", "VALIDATION_ERROR", false],
    [400, "VALIDATION_ERROR", "VALIDATION_ERROR", false],
    [401, "UNAUTHENTICATED", "UNAUTHENTICATED", false],
    [429, "RATE_LIMITED", "RATE_LIMITED", true],
    [500, "INTERNAL", "SERVER", true],
    [418, "SOMETHING_NEW", "GENERIC", true],
  ])("%i %s -> %s", (status, code, expected, retryable) => {
    const f = dsd.describeDsdFailure(res(status, code), { mode: "deliver" });
    expect(f.code).toBe(expected);
    expect(f.message).toBe(dsd.DSD_MESSAGES[expected]);
    expect(f.message).not.toContain(RAW);
    expect(f.retryable).toBe(retryable);
  });

  test("a stale clock-in segment, load's warehouse shortage and a thrown request have their own fixed text", () => {
    expect(dsd.describeDsdFailure(res(409, "NOT_CLOCKED_IN", [{ code: "STALE_OPEN_SEGMENT" }])).message).toBe(dsd.DSD_MESSAGES.STALE_OPEN_SEGMENT);
    expect(dsd.describeDsdFailure(res(409, "INSUFFICIENT_STOCK"), { mode: "load" }).message).toBe(dsd.DSD_MESSAGES.INSUFFICIENT_STOCK_LOAD);
    expect(dsd.describeDsdFailure(null, { threw: true })).toMatchObject({ code: "NETWORK", retryable: true, newKey: false });
  });

  test("only IDEMPOTENCY_CONFLICT asks for a new key", () => {
    expect(dsd.describeDsdFailure(res(409, "IDEMPOTENCY_CONFLICT")).newKey).toBe(true);
    expect(dsd.describeDsdFailure(res(503, "LEDGER_BUSY")).newKey).toBe(false);
  });

  test("read failures are fixed strings too", () => {
    expect(dsd.describeDsdReadFailure(res(409, "NO_CURRENT_VEHICLE"))).toBe(dsd.DSD_MESSAGES.NO_CURRENT_VEHICLE);
    expect(dsd.describeDsdReadFailure(res(403, "FORBIDDEN"))).toBe(dsd.DSD_MESSAGES.FORBIDDEN);
    expect(dsd.describeDsdReadFailure(res(500, "X"))).toBe(dsd.DSD_MESSAGES.LOAD_FAILED);
    expect(dsd.describeDsdReadFailure(null, { threw: true })).toBe(dsd.DSD_MESSAGES.NETWORK);
  });

  test("no DSD message names a server field or the forbidden words", () => {
    const all = Object.values(dsd.DSD_MESSAGES).join(" ");
    expect(all).not.toMatch(/Idempotency|ledger|409|422|403/);
  });
});

describe("return: only items delivered to the job, capped at delivered minus returned", () => {
  const deliveryLines = [
    { id: "m1", item_id: ITEM_A, item_name: "Cola", sku: "C", qty: 4 },
    { id: "m2", item_id: ITEM_A, item_name: "Cola", sku: "C", qty: 2 },
    { id: "m3", item_id: ITEM_B, item_name: "Chips", sku: "P", qty: 1 },
  ];
  const lineItems = [
    { id: LINE_A, inventoryItemId: ITEM_A, itemType: "part", name: "Cola", barcode: "111" },
    { id: "64b0000000000000000001a2", inventoryItemId: ITEM_A, itemType: "part", name: "Cola" },
    { id: "64b0000000000000000001b1", inventoryItemId: ITEM_B, itemType: "part", name: "Chips" },
    { id: "64b0000000000000000001c1", inventoryItemId: null, serviceId: "s", itemType: "service", name: "Labor" },
  ];
  test("one row per delivered item, using a part line's id as lineItemId", () => {
    const rows = dsd.returnableLines({ deliveryLines, lineItems, returned: [{ type: "return", itemId: ITEM_A, qty: 1 }, { type: "return", itemId: ITEM_B, qty: 1 }] });
    expect(rows).toEqual([{ id: ITEM_A, lineItemId: LINE_A, name: "Cola", sku: "C", barcode: "111", max: 5 }]);
  });
  test("a part line whose item was never delivered is not returnable", () => {
    expect(dsd.returnableLines({ deliveryLines: [], lineItems })).toEqual([]);
  });
});

describe("role gating: only roles the API allows see DSD actions", () => {
  const DRIVER_KEYS = ["job.view.assigned", "job.update.assigned", "inventory.view.scoped", "stock.load", "stock.deliver", "stock.return", "attendance.clock", "tracking.report"];
  test("flag off (missing, false, unknown value): nothing, for every role", () => {
    for (const dsdEnabled of [undefined, false, "true", 1, null]) {
      expect(getDsdCapabilities({ role: "DSD Driver", permissions: DRIVER_KEYS, dsdEnabled }).any).toBe(false);
      expect(getDsdCapabilities({ role: "Admin", permissions: DRIVER_KEYS, dsdEnabled }).any).toBe(false);
    }
  });
  test("DSD Driver with its seeded keys gets load, deliver, remove, return and stock", () => {
    const caps = getDsdCapabilities({ role: "DSD Driver", permissions: DRIVER_KEYS, dsdEnabled: true });
    expect(caps).toEqual({ load: true, deliver: true, remove: true, return: true, stock: true, any: true });
    expect(dsdModesFor(caps)).toEqual(["lookup", "load", "deliver", "remove", "return", "stock"]);
  });
  test("Technician never gets a DSD action, even holding the keys", () => {
    expect(getDsdCapabilities({ role: "Technician", permissions: ["job.view.assigned", "job.update.assigned"], dsdEnabled: true }).any).toBe(false);
    expect(getDsdCapabilities({ role: "Technician", permissions: DRIVER_KEYS, dsdEnabled: true }).any).toBe(false);
  });
  test("view-only office roles and unknown roles get nothing", () => {
    for (const role of ["Dispatch Manager", "Billing Manager", "Sales Manager", "Office Dispatcher", "", null, "Inactive"]) {
      expect(getDsdCapabilities({ role, permissions: DRIVER_KEYS.concat(["inventory.view"]), dsdEnabled: true }).any).toBe(false);
    }
  });
  test("each action needs its own exact key (no prefix match)", () => {
    const only = (keys) => getDsdCapabilities({ role: "DSD Driver", permissions: keys, dsdEnabled: true });
    expect(only(["stock.load"])).toMatchObject({ load: true, deliver: false, return: false, stock: false });
    expect(only(["stock"])).toMatchObject({ any: false });
    expect(only(["stock.loadx", "stock.deliver.extra"])).toMatchObject({ any: false });
    expect(only([{ name: "STOCK.RETURN" }])).toMatchObject({ return: true });
    expect(only(["inventory.view"])).toMatchObject({ stock: true, load: false });
    expect(dsdModesFor(only(["stock.load"]))).toEqual(["lookup", "load"]);
  });
  test("Admin (holds every key) is allowed by the API and gets the modes", () => {
    const keys = Object.values(DSD_PERMISSION_KEYS).flat();
    expect(getDsdCapabilities({ role: "Admin", permissions: keys, dsdEnabled: true }).any).toBe(true);
  });
  test("the Scanner tab rule itself is unchanged: hidden for everyone with the flag off", () => {
    expect(getVisibleStaffTabs({ role: "DSD Driver", permissions: DRIVER_KEYS, dsdEnabled: false }).scanner).toBe(false);
    expect(getVisibleStaffTabs({ role: "DSD Driver", permissions: DRIVER_KEYS, dsdEnabled: true }).scanner).toBe(true);
    expect(getVisibleStaffTabs({ role: "Technician", permissions: [], dsdEnabled: true }).scanner).toBe(false);
  });
});
