// Hidden-services follow-ups: QA L-1 (allowlist, fail safe), QA L-2 + Security P1/N-3 (no raw server
// text in logs), #106 Low-2 (existing hidden-service lines greyed out and locked for Technician/DSD).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return {
    ...actual,
    v1: {
      listLineItems: jest.fn(async () => ({ ok: true, status: 200, data: { lineItems: [] } })),
      createLineItem: jest.fn(),
      createLineItemsBulk: jest.fn(),
      updateLineItem: jest.fn(),
      deleteLineItem: jest.fn(),
    },
  };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, Text, TouchableOpacity } from "react-native";
import {
  SERVICE_HIDDEN_FROM_DRIVERS_FIELD as F,
  HIDDEN_LINE_LOCKED_MESSAGE,
  isServicePositivelyVisible,
  isServiceHiddenFromDrivers,
  isHiddenLineLocked,
  servicesVisibleToRole,
} from "../src/utils/serviceVisibility";
import { useJobInventory, inventoryLogReason } from "../src/hooks/useJobInventory";
import { InventorySection } from "../src/components/JobDetail/InventorySection";
import { useAuthStore } from "../src/utils/auth/store";

const { v1 } = require("../src/api/v1");
const trees = [];
const unmountAll = () => { while (trees.length) { const t = trees.pop(); act(() => t.unmount()); } };

const TECH_DSD = ["Technician", "technician", "tech", "DSD Driver", "dsd_driver", "DSD"];
const OFFICE = ["Admin", "admin", "Sales Manager", "Dispatch Manager", "Billing Manager"];
const UNKNOWN = [null, undefined, "Nobody"];
const MALFORMED = [null, undefined, "true", "false", "TRUE", "", 1, 0, "1", "yes", [], [true], [false], {}, { v: false }, NaN, new Boolean(false), new Boolean(true)];

describe("QA L-1: allowlist, fail safe", () => {
  it("positively visible = field absent or exactly boolean false", () => {
    expect(isServicePositivelyVisible({ id: "a" })).toBe(true);
    expect(isServicePositivelyVisible({ id: "a", [F]: false })).toBe(true);
    expect(isServicePositivelyVisible({ id: "a", [F]: true })).toBe(false);
  });

  it.each(MALFORMED.map((v, i) => [i, v]))("present malformed value #%i is NOT positively visible", (_i, v) => {
    expect(isServicePositivelyVisible({ id: "a", [F]: v })).toBe(false);
    expect(isServiceHiddenFromDrivers({ id: "a", [F]: v })).toBe(true);
  });

  it("a non-object list entry is not positively visible", () => {
    for (const s of [null, undefined, "svc", 3, true, []]) expect(isServicePositivelyVisible(s)).toBe(false);
  });

  it.each(TECH_DSD)("%s sees only absent/false; true and malformed are hidden", (role) => {
    const list = [
      { id: "absent" },
      { id: "false", [F]: false },
      { id: "true", [F]: true },
      ...MALFORMED.map((v, i) => ({ id: "m" + i, [F]: v })),
      null,
    ];
    expect(servicesVisibleToRole(list, role).map((s) => s.id)).toEqual(["absent", "false"]);
  });

  it.each(UNKNOWN)("unknown/null/missing role %j is restricted like Tech/DSD", (role) => {
    const list = [{ id: "absent" }, { id: "false", [F]: false }, { id: "t", [F]: true }, { id: "n", [F]: null }];
    expect(servicesVisibleToRole(list, role).map((s) => s.id)).toEqual(["absent", "false"]);
  });

  it.each(OFFICE)("other role %j is unchanged (same array)", (role) => {
    const list = [{ id: "t", [F]: true }, { id: "n", [F]: null }, { id: "s", [F]: "x" }];
    expect(servicesVisibleToRole(list, role)).toBe(list);
  });

  it("an inherited (prototype) field does not count as present; own absent stays visible", () => {
    const s = Object.create({ [F]: true });
    s.id = "p";
    expect(isServicePositivelyVisible(s)).toBe(true);
  });
});

const RAW = "RAW SERVER TEXT do-not-log";
const fail = (status, code) => ({ ok: false, status, data: { success: false, error: { code, message: RAW } } });
const UNAVAIL = { ok: false, status: 404, data: { success: false, error: { code: "SERVICE_UNAVAILABLE", message: RAW } } };

function allLogged(spies) {
  return JSON.stringify(spies.flatMap((s) => s.mock.calls.map((c) => c.map((x) => (x instanceof Error ? x.message + " " + x.stack : x)))));
}

async function mountHook() {
  const ref = { current: null };
  function H() { ref.current = useJobInventory("j1"); return null; }
  let tree;
  await act(async () => { tree = renderer.create(<H />); });
  trees.push(tree);
  return { ref, tree };
}

describe("QA L-2 / Security P1, N-3: useJobInventory logs only fixed strings keyed on error codes", () => {
  let spies, alertSpy;
  beforeEach(() => {
    spies = ["error", "warn", "log", "info", "debug"].map((m) => jest.spyOn(console, m).mockImplementation(() => {}));
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    useAuthStore.setState({ user: { id: "u1", role: "Technician" } });
    v1.listLineItems.mockResolvedValue({ ok: true, status: 200, data: { lineItems: [{ id: "l1", quantity: 2, description: "d" }] } });
  });
  afterEach(() => {
    unmountAll();
    spies.forEach((s) => s.mockRestore());
    alertSpy.mockRestore();
    useAuthStore.setState({ user: null });
    jest.clearAllMocks();
  });

  const bodies = [
    { error: RAW },
    { message: RAW },
    { success: false, error: { code: "VALIDATION_ERROR", message: RAW } },
    { success: false, error: { code: RAW, message: RAW } },
    { errorCode: RAW },
    RAW,
    undefined,
  ];

  it("every failing path logs no raw server text and shows only fixed alerts", async () => {
    const { ref } = await mountHook();
    for (const data of bodies) {
      const res = { ok: false, status: 500, data };
      v1.listLineItems.mockResolvedValueOnce(res);
      v1.createLineItemsBulk.mockResolvedValue(res);
      v1.createLineItem.mockResolvedValue(res);
      v1.updateLineItem.mockResolvedValue(res);
      v1.deleteLineItem.mockResolvedValue(res);
      await act(async () => {
        await ref.current.fetchLineItems();
        await ref.current.addMultipleInventoryItems([{ item: { id: "i1", name: "n" }, quantity: 1 }]);
        await ref.current.addService("s1", 1, "x");
        await ref.current.addInventoryByBarcode("12345678");
        await ref.current.addInventoryItem("i1", 1, "x");
        await ref.current.updateQuantity("l1", 3);
        await ref.current.removeItem("l1");
      });
    }
    const boom = new Error(RAW);
    for (const fn of ["listLineItems", "createLineItemsBulk", "createLineItem", "updateLineItem", "deleteLineItem"]) v1[fn].mockRejectedValue(boom);
    await act(async () => {
      await ref.current.fetchLineItems();
      await ref.current.addMultipleInventoryItems([{ item: { id: "i1", name: "n" }, quantity: 1 }]);
      await ref.current.addService("s1", 1, "x");
      await ref.current.addInventoryByBarcode("12345678");
      await ref.current.addInventoryItem("i1", 1, "x");
      await ref.current.updateQuantity("l1", 3);
      await ref.current.removeItem("l1");
    });
    expect(allLogged(spies)).not.toContain(RAW);
    expect(JSON.stringify(alertSpy.mock.calls)).not.toContain(RAW);
    expect(spies[0]).toHaveBeenCalled();
  });

  it("the logged reason is a fixed string chosen by the error code", () => {
    expect(inventoryLogReason(fail(422, "VALIDATION_ERROR"))).toBe("validation error");
    expect(inventoryLogReason(UNAVAIL)).toBe("service unavailable (hidden for this role)");
    expect(inventoryLogReason(fail(500, RAW))).toBe("request failed");
    expect(inventoryLogReason(new Error(RAW))).toBe("request failed");
    expect(inventoryLogReason(undefined)).toBe("request failed");
  });

  it("a failed update logs the fixed action and reason", async () => {
    const { ref } = await mountHook();
    v1.updateLineItem.mockResolvedValue(fail(422, "VALIDATION_ERROR"));
    await act(async () => { await ref.current.updateQuantity("l1", 3); });
    expect(spies[0].mock.calls).toContainEqual(["Error updating quantity:", "validation error"]);
    expect(alertSpy).toHaveBeenCalledWith("Error", "Failed to update quantity");
  });
});

describe("#106 Low-2: hidden-service lines locked for Technician and DSD", () => {
  let alertSpy, errSpy;
  beforeEach(() => {
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    v1.listLineItems.mockResolvedValue({ ok: true, status: 200, data: { lineItems: [
      { id: "l1", serviceId: "s1", itemType: "service", quantity: 2, description: "Hidden line" },
      { id: "l2", inventoryItemId: "i2", itemType: "part", quantity: 1, description: "Part" },
    ] } });
  });
  afterEach(() => {
    unmountAll();
    alertSpy.mockRestore();
    errSpy.mockRestore();
    useAuthStore.setState({ user: null });
    jest.clearAllMocks();
  });

  it("the locked message is the fixed suggested text", () => {
    expect(HIDDEN_LINE_LOCKED_MESSAGE).toBe("This service can't be changed from the app. Ask the office for help.");
  });

  it("a line carrying the flag locks for field roles only when not positively visible", () => {
    for (const role of TECH_DSD) {
      expect(isHiddenLineLocked({ id: "a", [F]: true }, role)).toBe(true);
      expect(isHiddenLineLocked({ id: "a", [F]: null }, role)).toBe(true);
      expect(isHiddenLineLocked({ id: "a", [F]: "false" }, role)).toBe(true);
      expect(isHiddenLineLocked({ id: "a", service: { [F]: true } }, role)).toBe(true);
      expect(isHiddenLineLocked({ id: "a", [F]: false }, role)).toBe(false);
      expect(isHiddenLineLocked({ id: "a" }, role)).toBe(false);
    }
    for (const role of OFFICE) expect(isHiddenLineLocked({ id: "a", [F]: true }, role)).toBe(false);
    expect(isHiddenLineLocked({ id: "a" }, "Technician", new Set(["a"]))).toBe(true);
    expect(isHiddenLineLocked({ id: "a" }, "Admin", new Set(["a"]))).toBe(false);
  });

  it.each(["Technician", "DSD Driver"])("%s: 404 SERVICE_UNAVAILABLE on quantity change locks the line, fixed message, no raw text", async (role) => {
    useAuthStore.setState({ user: { id: "u1", role } });
    const { ref } = await mountHook();
    expect(ref.current.isLineLocked({ id: "l1" })).toBe(false);
    v1.updateLineItem.mockResolvedValue(UNAVAIL);
    let ok;
    await act(async () => { ok = await ref.current.updateQuantity("l1", 3); });
    expect(ok).toBe(false);
    expect(alertSpy.mock.calls).toEqual([["Service Locked", HIDDEN_LINE_LOCKED_MESSAGE]]);
    expect(ref.current.isLineLocked({ id: "l1" })).toBe(true);
    expect(ref.current.isLineLocked({ id: "l2" })).toBe(false);
    expect(ref.current.lineItems.find((l) => l.id === "l1").quantity).toBe(2);
    v1.updateLineItem.mockClear();
    v1.deleteLineItem.mockClear();
    await act(async () => { await ref.current.updateQuantity("l1", 4); await ref.current.removeItem("l1"); });
    expect(v1.updateLineItem).not.toHaveBeenCalled();
    expect(v1.deleteLineItem).not.toHaveBeenCalled();
    expect(JSON.stringify(errSpy.mock.calls)).not.toContain(RAW);
  });

  it("Technician: 404 SERVICE_UNAVAILABLE on remove locks the line and keeps it", async () => {
    useAuthStore.setState({ user: { id: "u1", role: "Technician" } });
    const { ref } = await mountHook();
    v1.deleteLineItem.mockResolvedValue(UNAVAIL);
    await act(async () => { await ref.current.removeItem("l1"); });
    expect(alertSpy).toHaveBeenCalledWith("Service Locked", HIDDEN_LINE_LOCKED_MESSAGE);
    expect(ref.current.lineItems.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(ref.current.isLineLocked({ id: "l1" })).toBe(true);
  });

  it("Technician: a plain 404 NOT_FOUND keeps the generic error and does not lock", async () => {
    useAuthStore.setState({ user: { id: "u1", role: "Technician" } });
    const { ref } = await mountHook();
    v1.updateLineItem.mockResolvedValue(fail(404, "NOT_FOUND"));
    await act(async () => { await ref.current.updateQuantity("l1", 3); });
    expect(alertSpy).toHaveBeenCalledWith("Error", "Failed to update quantity");
    expect(ref.current.isLineLocked({ id: "l1" })).toBe(false);
  });

  it("Admin: 404 SERVICE_UNAVAILABLE is not treated as a hidden line", async () => {
    useAuthStore.setState({ user: { id: "u1", role: "Admin" } });
    const { ref } = await mountHook();
    v1.deleteLineItem.mockResolvedValue(UNAVAIL);
    await act(async () => { await ref.current.removeItem("l1"); });
    expect(alertSpy).toHaveBeenCalledWith("Error", "Failed to remove item");
    expect(ref.current.isLineLocked({ id: "l1" })).toBe(false);
  });

  async function renderSection(props) {
    let tree;
    await act(async () => {
      tree = renderer.create(
        <InventorySection
          lineItems={[{ id: "l1", description: "Hidden line", quantity: 2, unit_price: 5, total: 10 }, { id: "l2", description: "Part", quantity: 1 }]}
          onUpdateQuantity={props.onUpdateQuantity}
          onRemoveItem={props.onRemoveItem}
          {...props}
        />,
      );
    });
    trees.push(tree);
    return tree;
  }
  const byId = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
  const texts = (tree) => tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join(""));

  it("InventorySection greys out a locked line, shows Qty text and the fixed message, no +/- or remove", async () => {
    const tree = await renderSection({ isLineLocked: (l) => l.id === "l1", onUpdateQuantity: jest.fn(), onRemoveItem: jest.fn() });
    const lockedRow = byId(tree, "line-item-l1")[0];
    const openRow = byId(tree, "line-item-l2")[0];
    expect(lockedRow.props.style.opacity).toBe(0.6);
    expect(lockedRow.props.style.backgroundColor).toBe("#F3F4F6");
    expect(openRow.props.style.opacity).toBe(1);
    expect(byId(tree, "line-item-locked-l1")).toHaveLength(1);
    expect(byId(tree, "line-item-locked-l2")).toHaveLength(0);
    expect(byId(tree, "line-item-qty-l1")).toHaveLength(1);
    expect(byId(tree, "line-item-qty-l2")).toHaveLength(0);
    expect(texts(tree)).toContain(HIDDEN_LINE_LOCKED_MESSAGE);
    expect(texts(tree)).toContain("$5.00 each");
    // locked row: 0 controls; open row: minus, plus, remove; plus Add Inventory
    expect(tree.root.findAllByType(TouchableOpacity)).toHaveLength(4);
  });

  it("InventorySection without isLineLocked renders every line editable (unchanged)", async () => {
    const tree = await renderSection({ onUpdateQuantity: jest.fn(), onRemoveItem: jest.fn() });
    expect(byId(tree, "line-item-qty-l1")).toHaveLength(0);
    expect(texts(tree)).not.toContain(HIDDEN_LINE_LOCKED_MESSAGE);
    expect(tree.root.findAllByType(TouchableOpacity)).toHaveLength(7);
  });

  it("read-only roles keep the read-only rendering, no locked message", async () => {
    const tree = await renderSection({ readOnly: true, isLineLocked: () => true });
    expect(texts(tree)).not.toContain(HIDDEN_LINE_LOCKED_MESSAGE);
    expect(byId(tree, "line-item-qty-l1")).toHaveLength(1);
  });
});

// Grokbot ruling (Dec 14): the role check is an allowlist of known office roles. Unknown, null, missing
// or unrecognized roles fail closed and get the same service allowlist and hidden-line lock as Tech/DSD.
describe("role allowlist: unknown, null or missing roles fail closed", () => {
  const RESTRICTED = [null, undefined, "", "   ", "Nobody", "Stock Clerk", "customer", "dispatch", "dispatch manager", "DISPATCH MANAGER", "billing manager", "Office Dispatcher", 42, {}, { name: "Nobody" }];
  const OFFICE_OK = ["Admin", "ADMIN", " admin ", "Administrator", "Sales Manager", "SALES MANAGER", "sales_manager", "Dispatch Manager", " Dispatch Manager ", "Billing Manager", { name: "Admin" }];
  const MIXED_FIELD = ["Technician", "TECHNICIAN", "TeCh", "DSD Driver", "dsd DRIVER", "Dsd_Driver"];
  const list = () => [{ id: "absent" }, { id: "false", [F]: false }, { id: "true", [F]: true }, { id: "null", [F]: null }, { id: "str", [F]: "false" }];

  it.each(RESTRICTED.map((r, i) => [i, r]))("restricted role #%i sees only absent/false services", (_i, role) => {
    expect(servicesVisibleToRole(list(), role).map((s) => s.id)).toEqual(["absent", "false"]);
  });

  it("a user with no role property at all is restricted", () => {
    expect(servicesVisibleToRole(list(), {}.role).map((s) => s.id)).toEqual(["absent", "false"]);
  });

  it.each(MIXED_FIELD)("mixed-case field role %j stays restricted", (role) => {
    expect(servicesVisibleToRole(list(), role).map((s) => s.id)).toEqual(["absent", "false"]);
  });

  it.each(OFFICE_OK.map((r, i) => [i, r]))("known office role #%i keeps the list unchanged", (_i, role) => {
    const l = list();
    expect(servicesVisibleToRole(l, role)).toBe(l);
  });

  it.each(RESTRICTED.map((r, i) => [i, r]))("restricted role #%i: hidden lines lock by flag and by remembered id", (_i, role) => {
    expect(isHiddenLineLocked({ id: "a", [F]: true }, role)).toBe(true);
    expect(isHiddenLineLocked({ id: "a", [F]: "x" }, role)).toBe(true);
    expect(isHiddenLineLocked({ id: "a" }, role, new Set(["a"]))).toBe(true);
    expect(isHiddenLineLocked({ id: "a", [F]: false }, role)).toBe(false);
    expect(isHiddenLineLocked({ id: "a" }, role)).toBe(false);
  });

  it.each(OFFICE_OK.map((r, i) => [i, r]))("known office role #%i: lines never lock", (_i, role) => {
    expect(isHiddenLineLocked({ id: "a", [F]: true }, role)).toBe(false);
    expect(isHiddenLineLocked({ id: "a" }, role, new Set(["a"]))).toBe(false);
  });

  describe("hook", () => {
    let alertSpy, errSpy;
    beforeEach(() => {
      alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
      errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
      v1.listLineItems.mockResolvedValue({ ok: true, status: 200, data: { lineItems: [
        { id: "l1", serviceId: "s1", itemType: "service", quantity: 2, description: "Hidden line" },
      ] } });
    });
    afterEach(() => {
      unmountAll();
      alertSpy.mockRestore();
      errSpy.mockRestore();
      useAuthStore.setState({ user: null });
      jest.clearAllMocks();
    });

    const CASES = [["null role", null], ["missing role", undefined], ["empty role", ""], ["unknown role", "Nobody"], ["mixed-case unknown", "nObOdY"], ["lowercase dispatch manager", "dispatch manager"]];
    it.each(CASES)("%s: 404 SERVICE_UNAVAILABLE on update locks the line with the fixed message", async (_l, role) => {
      useAuthStore.setState({ user: role === undefined ? { id: "u1" } : { id: "u1", role } });
      const { ref } = await mountHook();
      v1.updateLineItem.mockResolvedValue(UNAVAIL);
      let ok;
      await act(async () => { ok = await ref.current.updateQuantity("l1", 3); });
      expect(ok).toBe(false);
      expect(alertSpy.mock.calls).toEqual([["Service Locked", HIDDEN_LINE_LOCKED_MESSAGE]]);
      expect(ref.current.isLineLocked({ id: "l1" })).toBe(true);
      v1.deleteLineItem.mockClear();
      await act(async () => { await ref.current.removeItem("l1"); });
      expect(v1.deleteLineItem).not.toHaveBeenCalled();
      expect(JSON.stringify(errSpy.mock.calls)).not.toContain(RAW);
    });

    it.each(CASES)("%s: 404 SERVICE_UNAVAILABLE on remove locks the line and keeps it", async (_l, role) => {
      useAuthStore.setState({ user: role === undefined ? { id: "u1" } : { id: "u1", role } });
      const { ref } = await mountHook();
      v1.deleteLineItem.mockResolvedValue(UNAVAIL);
      await act(async () => { await ref.current.removeItem("l1"); });
      expect(alertSpy).toHaveBeenCalledWith("Service Locked", HIDDEN_LINE_LOCKED_MESSAGE);
      expect(ref.current.lineItems.map((l) => l.id)).toEqual(["l1"]);
      expect(ref.current.isLineLocked({ id: "l1" })).toBe(true);
    });

    it("signed out (no user): restricted, locked line refused", async () => {
      useAuthStore.setState({ user: null });
      const { ref } = await mountHook();
      expect(ref.current.isLineLocked({ id: "l1", [F]: true })).toBe(true);
    });

    it.each(["Admin", "Dispatch Manager"])("%s: 404 SERVICE_UNAVAILABLE keeps the generic error, no lock", async (role) => {
      useAuthStore.setState({ user: { id: "u1", role } });
      const { ref } = await mountHook();
      v1.updateLineItem.mockResolvedValue(UNAVAIL);
      await act(async () => { await ref.current.updateQuantity("l1", 3); });
      expect(alertSpy).toHaveBeenCalledWith("Error", "Failed to update quantity");
      expect(ref.current.isLineLocked({ id: "l1" })).toBe(false);
    });
  });
});
