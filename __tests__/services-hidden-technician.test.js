// Services flagged hiddenFromDrivers === true are hidden from Technicians too (Bryan, Dec 12), not only
// from DSD Drivers. Admin, Sales Manager, Dispatch Manager and Billing Manager are unchanged.
// Also pins Security P1 (bulk inventory add shows fixed copy, never the server's message).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("lucide-react-native", () => ({ X: () => null, Search: () => null, Plus: () => null }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return {
    ...actual,
    v1: {
      listServices: jest.fn(),
      createLineItem: jest.fn(),
      createLineItemsBulk: jest.fn(),
      listLineItems: jest.fn(async () => ({ ok: true, status: 200, data: { lineItems: [] } })),
    },
  };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, Text, TouchableOpacity } from "react-native";
import {
  SERVICE_HIDDEN_FROM_DRIVERS_FIELD as F,
  SERVICE_NOT_FOUND_TITLE,
  SERVICE_NOT_FOUND_MESSAGE,
  isTechnicianRole,
  roleHidesFlaggedServices,
  servicesVisibleToRole,
} from "../src/utils/serviceVisibility";
import { getRoleCapabilities } from "../src/utils/roleCapabilities";
import ServicePickerModal from "../src/components/JobDetail/ServicePickerModal";
import { useJobInventory } from "../src/hooks/useJobInventory";
import { useAuthStore } from "../src/utils/auth/store";
import { useViewMode } from "../src/utils/viewMode";

const { v1 } = require("../src/api/v1");

const svc = (id, extra = {}) => ({ id, name: `${id} Svc`, description: `about ${id}`, category: "cat", price: 10, ...extra });
const ODD = [false, null, undefined, "true", "TRUE", 1, "1", 0, "yes", [], [true], {}, new Boolean(true)];
const LIST = [svc("Hid", { [F]: true }), svc("Vis", { [F]: false }), svc("Nof")];
const TECH = ["Technician", "technician", "tech", "TECHNICIAN", { name: "Technician" }];
const DSD = ["DSD Driver", "dsd_driver", "DSD"];
const OFFICE = ["Admin", "Sales Manager", "Dispatch Manager", "Billing Manager"];

let tree;
const names = () => tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join("")).filter((s) => / Svc$/.test(s));
async function open(role, services, onSelect = () => {}) {
  useAuthStore.setState({ user: { id: "u1", organizationId: "o1", role } });
  v1.listServices.mockResolvedValue({ ok: true, status: 200, data: { services } });
  await act(async () => { tree = renderer.create(<ServicePickerModal visible onClose={() => {}} onSelect={onSelect} />); });
  await act(async () => {});
}
afterEach(() => {
  if (tree) act(() => tree.unmount());
  tree = null;
  useAuthStore.setState({ user: null });
  useViewMode.setState({ role: null });
  jest.clearAllMocks();
});

describe("helper: which roles hide flagged services", () => {
  // Re-pinned (Grokbot Dec 14): unknown, null and missing roles fail closed.
  it("Technician (any spelling), DSD Driver and unknown/null/missing roles are restricted; known office roles are not", () => {
    for (const r of TECH) { expect(isTechnicianRole(r)).toBe(true); expect(roleHidesFlaggedServices(r)).toBe(true); }
    for (const r of DSD) { expect(isTechnicianRole(r)).toBe(false); expect(roleHidesFlaggedServices(r)).toBe(true); }
    for (const r of OFFICE) expect(roleHidesFlaggedServices(r)).toBe(false);
    for (const r of ["Office Dispatcher", "customer", "", null, undefined]) expect(roleHidesFlaggedServices(r)).toBe(true);
  });
  // Re-pinned by mobile/hidden-services-followups (QA L-1 allowlist): a present value other than boolean false is hidden for DSD/Technician.
  it("Technician: servicesVisibleToRole keeps only false or absent, keeps order, does not mutate", () => {
    const a = [svc("A", { [F]: true }), svc("B"), ...ODD.map((v, i) => svc(`O${i}`, { [F]: v }))];
    const before = a.map((s) => s.id);
    expect(servicesVisibleToRole(a, "Technician").map((s) => s.id)).toEqual(["B", "O0"]);
    expect(a.map((s) => s.id)).toEqual(before);
  });
  it("office roles get the exact same array back", () => {
    for (const r of OFFICE) expect(servicesVisibleToRole(LIST, r)).toBe(LIST);
  });
});

describe("services picker (list and search)", () => {
  it.each(TECH)("Technician %j: the hidden service is not listed", async (r) => {
    await open(r, LIST);
    expect(names()).toEqual(["Vis Svc", "Nof Svc"]);
  });
  it.each(DSD)("DSD %j: unchanged, the hidden service is not listed", async (r) => {
    await open(r, LIST);
    expect(names()).toEqual(["Vis Svc", "Nof Svc"]);
  });
  it.each(OFFICE)("%s: unchanged, sees every service including the hidden one", async (r) => {
    await open(r, LIST);
    expect(names()).toEqual(["Hid Svc", "Vis Svc", "Nof Svc"]);
  });
  // Re-pinned by mobile/hidden-services-followups (QA L-1 allowlist): a present value other than boolean false is hidden for DSD/Technician.
  it.each(ODD.map((v) => [String(JSON.stringify(v) ?? v), v]))("Technician: present value %s is listed only when it is boolean false", async (_l, v) => {
    await open("Technician", [svc("X", { [F]: v })]);
    expect(names()).toEqual(v === false ? ["X Svc"] : []);
  });
  it("Technician: search by name, description or category never finds a hidden service", async () => {
    await open("Technician", [svc("Hid", { [F]: true, name: "Zebra Svc", description: "quokka", category: "marsupial" }), svc("Vis")]);
    const input = tree.root.findByProps({ placeholder: "Search services by name or description" });
    for (const q of ["zebra", "QUOKKA", "marsupial"]) {
      await act(async () => input.props.onChangeText(q));
      expect(names()).toEqual([]);
    }
    await act(async () => input.props.onChangeText("vis"));
    expect(names()).toEqual(["Vis Svc"]);
  });
  it.each(OFFICE)("%s: search still finds the hidden service", async (r) => {
    await open(r, [svc("Hid", { [F]: true, name: "Zebra Svc" }), svc("Vis")]);
    const input = tree.root.findByProps({ placeholder: "Search services by name or description" });
    await act(async () => input.props.onChangeText("zebra"));
    expect(names()).toEqual(["Zebra Svc"]);
  });
  it("Technician: the hidden service has no row to tap, so it can never reach onSelect (add service)", async () => {
    const onSelect = jest.fn();
    await open("Technician", [svc("Hid", { [F]: true }), svc("Vis")], onSelect);
    const rows = tree.root.findAllByType(TouchableOpacity).filter((t) => t.props.onPress && t.findAllByType(Text).some((x) => / Svc$/.test([].concat(x.props.children).join(""))));
    const labels = rows.map((t) => t.findAllByType(Text).map((x) => [].concat(x.props.children).join("")).find((s) => / Svc$/.test(s)));
    expect(labels).toEqual(["Vis Svc"]);
    for (const r of rows) await act(async () => r.props.onPress());
    expect(onSelect.mock.calls.map((c) => c[0].id)).toEqual(["Vis"]);
  });
  it("the signed-in role decides, not the demo view switch: Admin in 'technician' view still sees it; role change to Technician hides it live", async () => {
    useViewMode.setState({ role: "technician" });
    await open("Admin", LIST);
    expect(names()).toEqual(["Hid Svc", "Vis Svc", "Nof Svc"]);
    await act(async () => { useAuthStore.setState({ user: { id: "u2", organizationId: "o1", role: "Technician" } }); });
    expect(names()).toEqual(["Vis Svc", "Nof Svc"]);
    expect(v1.listServices).toHaveBeenCalledTimes(1);
  });
});

describe("add-service path (useJobInventory)", () => {
  let ref, alertSpy, errSpy;
  function H() { ref.current = useJobInventory("j1"); return null; }
  beforeEach(async () => {
    ref = { current: null };
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => { tree = renderer.create(<H />); });
  });
  afterEach(() => { alertSpy.mockRestore(); errSpy.mockRestore(); });

  it("a stale/forced add of a hidden service answered 404 SERVICE_UNAVAILABLE shows the not-found alert", async () => {
    v1.createLineItem.mockResolvedValue({ ok: false, status: 404, data: { success: false, error: { code: "SERVICE_UNAVAILABLE", message: "server text" } } });
    let ok; await act(async () => { ok = await ref.current.addService("s1", 1, "X"); });
    expect(ok).toBe(false);
    expect(alertSpy.mock.calls).toEqual([[SERVICE_NOT_FOUND_TITLE, SERVICE_NOT_FOUND_MESSAGE]]);
  });
  it("the request body is unchanged (no role or hidden flag sent)", async () => {
    v1.createLineItem.mockResolvedValue({ ok: true, status: 201, data: {} });
    await act(async () => { await ref.current.addService("s1", 2, "X"); });
    expect(v1.createLineItem).toHaveBeenCalledWith("j1", { serviceId: "s1", quantity: 2, description: "X", itemType: "service" });
  });
  it("[Security P1] a failed bulk inventory add shows fixed copy, never the server's message", async () => {
    for (const data of [{ error: "secret server detail" }, { success: false, error: { code: "VALIDATION", message: "secret server detail" } }, undefined]) {
      alertSpy.mockClear();
      v1.createLineItemsBulk.mockResolvedValue({ ok: false, status: 400, data });
      let ok; await act(async () => { ok = await ref.current.addMultipleInventoryItems([{ item: { id: "i1", name: "Thing" }, quantity: 1 }]); });
      expect(ok).toBe(false);
      expect(alertSpy.mock.calls).toEqual([["Error", "Failed to add inventory items"]]);
      expect(JSON.stringify(errSpy.mock.calls)).not.toMatch(/secret server detail/);
    }
  });
});

describe("office roles: line-item access unchanged (read-only prices)", () => {
  it.each(["Sales Manager", "Dispatch Manager", "Billing Manager"])("%s: viewLineItems on, editLineItems off", (r) => {
    const c = getRoleCapabilities(r);
    expect(c.viewLineItems).toBe(true);
    expect(c.editLineItems).toBe(false);
  });
  it("Technician and Admin can still edit line items (only the picker list changed)", () => {
    expect(getRoleCapabilities("Technician").editLineItems).toBe(true);
    expect(getRoleCapabilities("Admin").editLineItems).toBe(true);
  });
});
