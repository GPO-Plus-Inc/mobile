// QA (Prism QA & Test) 0021 - ActivityTimeline metadata allowlist (v1, mobile c3fa172).
// Component-level only (jest-expo + react-test-renderer). Device checks come in the device §3.5 runs (Android, then iOS).
jest.mock("lucide-react-native", () => {
  const React = require("react");
  return new Proxy({}, { get: () => () => React.createElement("Icon") });
});
const fs = require("fs");
const path = require("path");
const React = require("react");
const renderer = require("react-test-renderer");
const ROOT = path.join(__dirname, "../..");
const {
  ACTIVITY_METADATA_KEYS,
  filterActivityMetadata,
  isHiddenActivityMetadataKey,
} = require("../../src/utils/activityMetadata");
const { ActivityTimeline } = require("../../src/components/JobDetail/ActivityTimeline");

const BOX_BG = "#F9FAFB";
function collect(node, out = []) {
  if (node == null) return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { node.forEach((n) => collect(n, out)); return out; }
  const styles = [].concat(node.props && node.props.style ? node.props.style : []).flat(Infinity);
  for (const st of styles) if (st && st.backgroundColor) out.push(st.backgroundColor);
  collect(node.children, out);
  return out;
}
function render(activities) {
  let tree;
  renderer.act(() => {
    tree = renderer.create(React.createElement(ActivityTimeline, {
      activities, totalCount: activities.length,
      formatActivityTime: () => "now",
      getActivityDisplay: () => ({ icon: "Activity", color: "#000", label: "Note" }),
    }));
  });
  const toggles = tree.root.findAll((n) => n.props && typeof n.props.onPress === "function");
  if (toggles.length) renderer.act(() => toggles[0].props.onPress());
  const text = collect(tree.toJSON()).join("\n");
  renderer.act(() => tree.unmount());
  return text;
}
const act = (metadata, extra = {}) => ({ id: "a1", activity_type: "note", activity_description: "DESC-OK", timestamp_occurred: "2026-11-30T10:00:00Z", metadata, ...extra });
const renderMeta = (metadata) => render([act(metadata)]);

// (a) blocked keys, many spellings
const ZOHO_KEYS = ["zoho_id", "ZohoId", "zohoWorkOrder", "ZOHO_X", "zoho_extra", "zoho_work_order", "zoho", "Zoho", "zoho-id",
  "ZOHO", "zOhO_crm", "zohoCustomerId", "zoho_invoice_total", "__zoho", "_zoho_id", " zoho_id", "zoho_id ", "\tzohoId\n", "x_zoho_id", "fsm_zoho_ref"];
const BILLING_KEYS = ["import_batch_id", "importBatchId", "ImportBatchId", "IMPORT_BATCH_ID", "import-batch-id",
  "grand_total", "grandTotal", "GrandTotal", "GRAND_TOTAL", "grand-total",
  "billing_status", "billingStatus", "BillingStatus", "BILLING_STATUS", "billing-status",
  " grand_total", "billingStatus ", "import_batch_id\n"];
const BLOCKED = [...ZOHO_KEYS, ...BILLING_KEYS];

describe("QA 0021 (a): Zoho / import / billing keys never render", () => {
  test("isHidden: every zoho*-prefixed and billing spelling (case/snake/camel/kebab) is hidden", () => {
    const pref = ["zoho_id", "ZohoId", "zohoWorkOrder", "ZOHO_X", "zoho_extra", "zoho", "zoho-id", "zOhO_crm", "_zoho_id"];
    const bill = BILLING_KEYS.filter((k) => k === k.trim());
    expect([...pref, ...bill].filter((k) => !isHiddenActivityMetadataKey(k))).toEqual([]);
  });
  test("filter drops every blocked key (incl. whitespace-padded and embedded-zoho keys)", () => {
    const md = Object.fromEntries(BLOCKED.map((k, i) => [k, `LEAK${i}`]));
    expect(filterActivityMetadata(md)).toEqual({});
  });
  test("render: no blocked key or its value appears; box is hidden", () => {
    const md = Object.fromEntries(BLOCKED.map((k, i) => [k, `LEAK${i}`]));
    const text = renderMeta(md);
    expect(text).toContain("DESC-OK");
    expect(text).not.toMatch(/LEAK\d/);
    expect(text).not.toMatch(/zoho/i);
    expect(text).not.toMatch(/grand.?total|billing.?status|import.?batch/i);
    expect(text).not.toContain(BOX_BG);
  });
  test("render: nested Zoho/billing objects under blocked keys never render", () => {
    const text = renderMeta({ zoho_work_order: { id: "ZW-LEAK", grand_total: 99, lines: [{ zoho_item: "ZI-LEAK" }] },
      zoho_extra: { a: { b: "ZE-LEAK" } }, itemName: "Widget" });
    expect(text).toContain("itemName");
    expect(text).toContain("Widget");
    expect(text).not.toMatch(/ZW-LEAK|ZI-LEAK|ZE-LEAK|zoho|grand_total/i);
  });
  test("blocked-name guard wins even if an allowlisted name collides (defence in depth)", () => {
    // None of the 13 allowlisted keys normalises to a hidden form.
    expect(ACTIVITY_METADATA_KEYS.filter(isHiddenActivityMetadataKey)).toEqual([]);
  });
  test("top-level Zoho/billing fields on the activity row itself are not rendered", () => {
    const text = render([act({ itemName: "Widget" }, { zoho_work_order: { id: "TOP-LEAK" }, zoho_id: "TOP-LEAK2", grand_total: 777.77, billing_status: "BILLED-LEAK", import_batch_id: "IB-LEAK" })]);
    expect(text).not.toMatch(/TOP-LEAK|777\.77|BILLED-LEAK|IB-LEAK/);
  });
});

describe("QA 0021 (b): unknown keys dropped; box hidden when nothing is left", () => {
  test("unknown keys dropped, allowlisted kept", () => {
    expect(filterActivityMetadata({ foo: 1, invoice_total: 5, customer_email: "a@b.c", price: 3, ItemName: "case", itemname: "x", " itemName": "pad", quantity: 2 }))
      .toEqual({ quantity: 2 });
  });
  test.each([
    ["null", null], ["undefined", undefined], ["{}", {}], ["only blocked", { zoho_id: "z", grand_total: 1, billingStatus: "b", importBatchId: "i" }],
    ["only unknown", { foo: "FOO-LEAK", bar: 2 }], ["only null/undefined allowed values", { photoType: null, itemName: undefined }],
    ["string", "zoho_id"], ["array", ["photoType", "zoho"]], ["number", 42], ["boolean", true],
  ])("no metadata box for %s", (_n, md) => {
    const text = renderMeta(md);
    expect(text).toContain("DESC-OK");
    expect(text).not.toContain(BOX_BG);
    expect(text).not.toMatch(/FOO-LEAK|zoho/i);
  });
  test("box shown when one allowed key survives among blocked/unknown", () => {
    const text = renderMeta({ zoho_id: "z", foo: "FOO-LEAK", signerName: "Pat" });
    expect(text).toContain(BOX_BG);
    expect(text).toContain("signerName");
    expect(text).toContain("Pat");
    expect(text).not.toMatch(/FOO-LEAK|zoho/i);
  });
  test("multiple activities: each filtered independently", () => {
    const text = render([act({ zoho_id: "Z1-LEAK" }, { id: "a1" }), act({ toStatus: "done" }, { id: "a2" }), act(null, { id: "a3" })]);
    expect(text.split(BOX_BG).length - 1).toBe(1);
    expect(text).toContain("toStatus");
    expect(text).not.toContain("Z1-LEAK");
  });
});

describe("QA 0021 (c): every key useActivityLog writes still renders", () => {
  const hookSrc = fs.readFileSync(path.join(ROOT, "src/hooks/useActivityLog.js"), "utf8");
  // Metadata object literals passed by the log* helpers: `{ a, b, c }` (shorthand) as 3rd arg of logActivity.
  const hookKeys = new Set();
  for (const m of hookSrc.matchAll(/const log\w+ = \([^)]*\) => \{[\s\S]*?\{\s*([A-Za-z_,\s]+?)\s*\}\s*,?\s*\);/g))
    for (const k of m[1].split(",").map((s) => s.trim()).filter(Boolean)) hookKeys.add(k);
  test("hook source parse found the 7 helpers' keys", () => {
    expect([...hookKeys].sort()).toEqual(["action", "documentNumber", "documentType", "fromStatus", "itemName", "method",
      "notificationType", "photoType", "photoUrl", "quantity", "recipient", "signerName", "toStatus"]);
  });
  test("allowlist == hook keys exactly (no extras, nothing missing)", () => {
    expect([...ACTIVITY_METADATA_KEYS].sort()).toEqual([...hookKeys].filter((k) => k !== "photoUrl").sort());
  });
  test("each helper's metadata renders fully (key and value)", () => {
    const helperMeta = [
      { photoType: "before" },
      { action: "scan", itemName: "Item scanned by barcode", quantity: 1 },
      { action: "add_service", itemName: "Svc", quantity: 3 },
      { signerName: "Pat Doe" },
      { fromStatus: "scheduled", toStatus: "in_progress" },
      { documentType: "service-report", action: "created", documentNumber: "SR-0001" },
      { documentType: "invoice", method: "email", recipient: "Unknown" },
      { notificationType: "sms", recipient: "Shop" },
    ];
    for (const md of helperMeta) {
      expect(filterActivityMetadata(md)).toEqual(md);
      const text = renderMeta(md);
      expect(text).toContain(BOX_BG);
      for (const [k, v] of Object.entries(md)) { expect(text).toContain(k); expect(text).toContain(String(v)); }
    }
  });
  test("falsy-but-real values (0, false, '') are kept", () => {
    expect(filterActivityMetadata({ quantity: 0, recipient: "", action: false })).toEqual({ quantity: 0, recipient: "", action: false });
    expect(renderMeta({ quantity: 0 })).toContain("0");
  });
});

describe("QA 0021 (d): photoUrl hidden (Bryan, Nov 30: 'Hide photo links in the timeline')", () => {
  test("photoUrl is dropped and does not render", () => {
    expect(ACTIVITY_METADATA_KEYS).not.toContain("photoUrl");
    expect(filterActivityMetadata({ photoUrl: "file:///x.jpg" })).toEqual({});
    const text = renderMeta({ photoUrl: "file:///x.jpg" });
    expect(text).not.toContain("photoUrl");
    expect(text).not.toContain("file:///x.jpg");
  });
});

describe("QA 0021 (e): prototype-pollution / odd keys", () => {
  test("__proto__ (own, via JSON.parse), constructor, prototype, toString, hasOwnProperty: dropped, no crash, no pollution", () => {
    const md = JSON.parse('{"__proto__":{"polluted":"P-LEAK","zoho_id":"PZ"},"constructor":{"prototype":{"x":"C-LEAK"}},"prototype":"PR-LEAK","toString":"TS-LEAK","hasOwnProperty":"H-LEAK","valueOf":"V-LEAK","itemName":"Widget"}');
    const out = filterActivityMetadata(md);
    expect(Object.keys(out)).toEqual(["itemName"]);
    expect({}.polluted).toBeUndefined();
    expect(Object.prototype.polluted).toBeUndefined();
    const text = renderMeta(md);
    expect(text).toContain("Widget");
    expect(text).not.toMatch(/P-LEAK|PZ|C-LEAK|PR-LEAK|TS-LEAK|H-LEAK|V-LEAK|polluted|__proto__|constructor/);
    expect({}.polluted).toBeUndefined();
  });
  test("Object.create(null) metadata and inherited keys", () => {
    const bare = Object.create(null); bare.signerName = "Pat"; bare.zoho_id = "z";
    expect(filterActivityMetadata(bare)).toEqual({ signerName: "Pat" });
    const inherited = Object.create({ itemName: "INH-LEAK", zoho_id: "ZI" });
    expect(filterActivityMetadata(inherited)).toEqual({});
    expect(renderMeta(inherited)).not.toMatch(/INH-LEAK|ZI/);
  });
  test("Symbol keys, empty-string key, very long key, unicode look-alike: dropped, no crash", () => {
    const md = { [Symbol("zoho")]: "SYM", "": "EMPTY-LEAK", ["k".repeat(5000)]: "LONG-LEAK", "ｚoho_id": "FW-LEAK", "itemNam\u0435": "TYPO-LEAK" /* Cyrillic e look-alike */ };
    expect(filterActivityMetadata(md)).toEqual({});
    expect(renderMeta(md)).not.toMatch(/SYM|EMPTY-LEAK|LONG-LEAK|FW-LEAK|TYPO-LEAK/);
  });
  test("enumerable getter on a blocked key: value dropped", () => {
    const md = { itemName: "W" };
    Object.defineProperty(md, "zoho_id", { enumerable: true, get() { return "GET-LEAK"; } });
    expect(filterActivityMetadata(md)).toEqual({ itemName: "W" });
  });
});

describe("QA 0021 finding F1 (Low): nested Zoho/billing data inside an allowlisted key's value", () => {
  // Fixed in Mobile (QA F1): filterActivityMetadata keeps only string, boolean and finite-number
  // values, so objects/arrays under an allowlisted key are dropped and never rendered.
  test("allowlisted key with nested zoho/billing object or array is dropped and does not leak", () => {
    const md = { recipient: { name: "Shop", zoho_id: "NEST-LEAK", grand_total: 12.5 }, itemName: [{ zoho_item: "ARR-LEAK", billing_status: "B" }] };
    expect(filterActivityMetadata(md)).toEqual({});
    const text = renderMeta(md);
    expect(text).toContain("DESC-OK");
    expect(text).not.toContain(BOX_BG);
    expect(text).not.toMatch(/NEST-LEAK|ARR-LEAK|zoho|grand_total|billing_status/i);
  });
});
