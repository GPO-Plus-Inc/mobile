// ActivityTimeline metadata allowlist (v1): no Zoho/billing fields, no unknown keys.
jest.mock("lucide-react-native", () => {
  const React = require("react");
  return new Proxy({}, { get: () => () => React.createElement("Icon") });
});
const React = require("react");
const renderer = require("react-test-renderer");
const {
  ACTIVITY_METADATA_KEYS,
  filterActivityMetadata,
  isHiddenActivityMetadataKey,
} = require("../src/utils/activityMetadata");

const HIDDEN = {
  zoho_work_order: { id: "zw1", total: 99 },
  zoho_id: "z-123",
  zohoId: "z-456",
  zohoWorkOrder: "zw2",
  ZOHO_CUSTOMER: "c1",
  zohocrm: "x",
  import_batch_id: "b1",
  importBatchId: "b2",
  grand_total: 1234.5,
  grandTotal: 1234.5,
  billing_status: "billed",
  billingStatus: "billed",
};

describe("filterActivityMetadata", () => {
  it("passes allowlisted keys through unchanged", () => {
    const input = { photoType: "before", itemName: "Shelf", quantity: 2, fromStatus: "scheduled", toStatus: "in_progress", signerName: "Pat" };
    expect(filterActivityMetadata(input)).toEqual(input);
  });

  it("allowlist covers every key the useActivityLog helpers write", () => {
    expect([...ACTIVITY_METADATA_KEYS].sort()).toEqual(
      ["action", "documentNumber", "documentType", "fromStatus", "itemName", "method", "notificationType", "photoType", "photoUrl", "quantity", "recipient", "signerName", "toStatus"].sort(),
    );
  });

  it("removes Zoho and billing keys (snake_case and camelCase)", () => {
    const out = filterActivityMetadata({ ...HIDDEN, action: "scan" });
    expect(out).toEqual({ action: "scan" });
    for (const k of Object.keys(HIDDEN)) expect(isHiddenActivityMetadataKey(k)).toBe(true);
  });

  it("never treats allowlisted keys as hidden", () => {
    for (const k of ACTIVITY_METADATA_KEYS) expect(isHiddenActivityMetadataKey(k)).toBe(false);
  });

  it("removes unknown keys", () => {
    expect(filterActivityMetadata({ foo: 1, invoice_total: 5, customer_email: "a@b.c", recipient: "Shop" })).toEqual({ recipient: "Shop" });
  });

  it("handles empty, null and non-object metadata", () => {
    expect(filterActivityMetadata(undefined)).toEqual({});
    expect(filterActivityMetadata(null)).toEqual({});
    expect(filterActivityMetadata({})).toEqual({});
    expect(filterActivityMetadata("zoho_id")).toEqual({});
    expect(filterActivityMetadata(["photoType"])).toEqual({});
    expect(filterActivityMetadata({ photoType: null, itemName: undefined })).toEqual({});
  });
});

describe("ActivityTimeline renders filtered metadata only", () => {
  const { ActivityTimeline } = require("../src/components/JobDetail/ActivityTimeline");

  // Gather rendered strings plus background colours (to detect the metadata box).
  function collect(node, out = []) {
    if (node == null) return out;
    if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
    if (Array.isArray(node)) { node.forEach((n) => collect(n, out)); return out; }
    const styles = [].concat(node.props && node.props.style ? node.props.style : []).flat(Infinity);
    for (const st of styles) if (st && st.backgroundColor) out.push(st.backgroundColor);
    collect(node.children, out);
    return out;
  }

  function renderTimeline(metadata) {
    let tree;
    renderer.act(() => {
      tree = renderer.create(
        React.createElement(ActivityTimeline, {
          activities: [{ id: "a1", activity_type: "note", activity_description: "Did a thing", timestamp_occurred: "2026-11-30T10:00:00Z", metadata }],
          totalCount: 1,
          formatActivityTime: () => "now",
          getActivityDisplay: () => ({ icon: "Activity", color: "#000", label: "Note" }),
        }),
      );
    });
    // Expand the timeline if it starts collapsed.
    const toggles = tree.root.findAll((n) => n.props && typeof n.props.onPress === "function");
    if (toggles.length) renderer.act(() => toggles[0].props.onPress());
    const text = collect(tree.toJSON()).join("\n");
    renderer.act(() => tree.unmount());
    return text;
  }

  it("shows allowlisted keys and hides Zoho/billing/unknown keys", () => {
    const text = renderTimeline({ ...HIDDEN, itemName: "Widget", mystery: "secret-value" });
    expect(text).toContain("Did a thing");
    expect(text).toContain("itemName");
    expect(text).toContain("Widget");
    for (const k of [...Object.keys(HIDDEN), "mystery", "secret-value", "z-123", "zw1", "1234.5", "billed"]) {
      expect(text).not.toContain(k);
    }
  });

  it("renders no metadata box when nothing is left", () => {
    const withMeta = renderTimeline({ itemName: "Widget" });
    const filteredAway = renderTimeline({ zoho_id: "z-1", grand_total: 5 });
    const none = renderTimeline(null);
    expect(withMeta).toContain("#F9FAFB");
    expect(filteredAway).not.toContain("#F9FAFB");
    expect(none).not.toContain("#F9FAFB");
  });
});
