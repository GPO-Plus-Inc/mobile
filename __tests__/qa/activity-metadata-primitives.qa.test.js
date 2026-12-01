// QA (Prism QA & Test) 0022 - F1 re-check (mobile 9c91d72): primitive-only metadata values.
jest.mock("lucide-react-native", () => {
  const React = require("react");
  return new Proxy({}, { get: () => () => React.createElement("Icon") });
});
const React = require("react");
const renderer = require("react-test-renderer");
const { filterActivityMetadata, isRenderableActivityMetadataValue, ACTIVITY_METADATA_KEYS } = require("../../src/utils/activityMetadata");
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
function renderMeta(metadata) {
  let tree;
  renderer.act(() => {
    tree = renderer.create(React.createElement(ActivityTimeline, {
      activities: [{ id: "a1", activity_type: "note", activity_description: "DESC-OK", timestamp_occurred: "2026-11-30T10:00:00Z", metadata }],
      totalCount: 1, formatActivityTime: () => "now",
      getActivityDisplay: () => ({ icon: "Activity", color: "#000", label: "Note" }),
    }));
  });
  const toggles = tree.root.findAll((n) => n.props && typeof n.props.onPress === "function");
  if (toggles.length) renderer.act(() => toggles[0].props.onPress());
  const text = collect(tree.toJSON()).join("\n");
  renderer.act(() => tree.unmount());
  return text;
}

describe("QA 0022: non-primitive values under allowed keys are dropped", () => {
  const BAD = {
    "nested object": { name: "Shop", zoho_id: "N-LEAK", grand_total: 9 },
    "nested deep": { a: { b: { billing_status: "N-LEAK" } } },
    "array of objects": [{ zoho_item: "N-LEAK" }],
    "array of strings": ["N-LEAK"],
    "empty array": [],
    "empty object": {},
    "null-proto object": Object.assign(Object.create(null), { zoho_id: "N-LEAK" }),
    "object with toString": { toString: () => "N-LEAK", zoho_id: "z" },
    "Map": new Map([["zoho_id", "N-LEAK"]]),
    "Set": new Set(["N-LEAK"]),
    "NaN": NaN, "Infinity": Infinity, "-Infinity": -Infinity,
    "BigInt": BigInt(9007199254740993),
    "Date": new Date(0),
    "RegExp": /N-LEAK/,
    "function": () => "N-LEAK",
    "Symbol": Symbol("N-LEAK"),
    "null": null, "undefined": undefined,
    "boxed String": new String("N-LEAK"),
    "boxed Number": new Number(42),
    "boxed Boolean": new Boolean(true),
    "Promise": Promise.resolve("N-LEAK"),
    "Error": new Error("N-LEAK"),
  };
  test.each(Object.entries(BAD))("%s under every allowed key: dropped, no box, no crash", (_n, v) => {
    for (const k of ACTIVITY_METADATA_KEYS) {
      expect(isRenderableActivityMetadataValue(v)).toBe(false);
      expect(filterActivityMetadata({ [k]: v })).toEqual({});
      const text = renderMeta({ [k]: v });
      expect(text).toContain("DESC-OK");
      expect(text).not.toContain(BOX_BG);
      expect(text).not.toMatch(/N-LEAK|zoho|grand_total|billing_status|\[object|NaN|Infinity/);
    }
  });
  test("mix: bad values dropped, good survive and render", () => {
    const md = { recipient: { zoho_id: "N-LEAK" }, itemName: ["N-LEAK"], quantity: NaN, photoType: new String("N-LEAK"), signerName: "Pat", toStatus: "done" };
    expect(filterActivityMetadata(md)).toEqual({ signerName: "Pat", toStatus: "done" });
    const text = renderMeta(md);
    expect(text).toContain(BOX_BG);
    expect(text).toMatch(/signerName/); expect(text).toMatch(/Pat/); expect(text).toMatch(/done/);
    expect(text).not.toMatch(/N-LEAK|zoho|NaN|recipient|itemName|quantity|photoType/);
  });
});

describe("QA 0022: primitives kept", () => {
  test("0, -0, false, '', negative/fractional numbers, MAX_SAFE_INTEGER are kept and render", () => {
    const md = { quantity: 0, action: false, recipient: "", documentNumber: -1.5, method: true, itemName: "W" };
    expect(filterActivityMetadata(md)).toEqual(md);
    expect(filterActivityMetadata({ quantity: -0 })).toEqual({ quantity: -0 });
    expect(filterActivityMetadata({ quantity: Number.MAX_SAFE_INTEGER })).toEqual({ quantity: Number.MAX_SAFE_INTEGER });
    const text = renderMeta(md);
    expect(text).toContain(BOX_BG);
    for (const s of ["quantity", "0", "action", "false", "recipient", "documentNumber", "-1.5", "method", "true", "itemName", "W"]) expect(text).toContain(s);
  });
  test("box shown for a single empty-string value (key still renders)", () => {
    const text = renderMeta({ recipient: "" });
    expect(text).toContain(BOX_BG);
    expect(text).toContain("recipient");
  });
  test("value rendered with String(), not JSON (no braces/quotes introduced)", () => {
    const text = renderMeta({ itemName: "Widget" });
    expect(text).not.toMatch(/["{}]/);
  });
});

describe("QA 0022: photoUrl hidden (Bryan, Nov 30: 'Hide photo links in the timeline')", () => {
  test("string photoUrl dropped and not rendered; non-string photoUrl dropped", () => {
    expect(ACTIVITY_METADATA_KEYS).not.toContain("photoUrl");
    expect(filterActivityMetadata({ photoUrl: "file:///p.jpg" })).toEqual({});
    const text = renderMeta({ photoUrl: "file:///p.jpg", photoType: "before" });
    expect(text).not.toContain("photoUrl");
    expect(text).not.toContain("file:///p.jpg");
    expect(filterActivityMetadata({ photoUrl: { uri: "file:///p.jpg", zoho_id: "z" } })).toEqual({});
  });
});
