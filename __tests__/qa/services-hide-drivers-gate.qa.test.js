// QA gate for mobile PR #37 (services hide-from-drivers) @ dd73310e. Test-side only; builder tests untouched.
// Spec (Bryan, Dec 7): DSD Drivers keep the services list, but a service with hiddenFromDrivers === true is hidden from
// them in the job's Add Services picker. Only boolean true hides. Other roles see everything. A 404 on add shows the
// "no longer available" alert. The field name lives in one constant. Client side only (server filter is a later API PR).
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
jest.mock("../../src/api/v1", () => {
  const actual = jest.requireActual("../../src/api/v1");
  return { ...actual, v1: { listServices: jest.fn(), createLineItem: jest.fn(), listLineItems: jest.fn(async () => ({ ok: true, status: 200, data: { lineItems: [] } })) } };
});

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, Text, TouchableOpacity } from "react-native";
import { SERVICE_HIDDEN_FROM_DRIVERS_FIELD as F, SERVICE_NOT_FOUND_TITLE, SERVICE_NOT_FOUND_MESSAGE, GENERIC_NOT_FOUND_TITLE, GENERIC_NOT_FOUND_MESSAGE, servicesVisibleToRole } from "../../src/utils/serviceVisibility";
import ServicePickerModal from "../../src/components/JobDetail/ServicePickerModal";
import { useJobInventory } from "../../src/hooks/useJobInventory";
import { useAuthStore } from "../../src/utils/auth/store";
import { useViewMode } from "../../src/utils/viewMode";

const { v1 } = require("../../src/api/v1");
const SRC = path.join(__dirname, "..", "..", "src");
const svc = (id, extra = {}) => ({ id, name: `${id} Svc`, description: `desc of ${id}`, category: "cat", unit_price: 5, ...extra });

let tree;
const names = () => tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join("")).filter((s) => / Svc$/.test(s));
async function open(role, services, visible = true, onSelect = () => {}) {
  useAuthStore.setState({ user: role === undefined ? null : { id: "u1", organizationId: "o1", role } });
  v1.listServices.mockResolvedValue({ ok: true, status: 200, data: { services } });
  await act(async () => { tree = renderer.create(<ServicePickerModal visible={visible} onClose={() => {}} onSelect={onSelect} />); });
  await act(async () => {});
}
afterEach(() => {
  if (tree) act(() => tree.unmount());
  tree = null;
  useAuthStore.setState({ user: null });
  useViewMode.setState({ role: "technician" });
  jest.clearAllMocks();
});

describe("G1 role matrix: only a signed-in DSD Driver is filtered", () => {
  const LIST = [svc("Hid", { [F]: true }), svc("Vis", { [F]: false }), svc("Nof")];
  it.each(["DSD Driver", "dsd driver", "DSD_DRIVER", "dsd-driver", " DSD Driver ", "DSD", "Dsd"])("DSD spelling %j: hidden service is not listed", async (r) => {
    await open(r, LIST);
    expect(names()).toEqual(["Vis Svc", "Nof Svc"]);
  });
  // Re-pinned by mobile/hidden-services-technician (Bryan, Dec 12): Technicians are filtered like DSD Drivers.
  it.each(["Technician", "technician", "tech", " TECHNICIAN "])("Technician spelling %j: hidden service is not listed", async (r) => {
    await open(r, LIST);
    expect(names()).toEqual(["Vis Svc", "Nof Svc"]);
  });
  it.each(["Admin", "admin", "Sales Manager", "Billing Manager", "Dispatch Manager"])("role %j sees every service, hidden or not", async (r) => {
    await open(r, LIST);
    expect(names()).toEqual(["Hid Svc", "Vis Svc", "Nof Svc"]);
  });
  // Re-pinned (Grokbot Dec 14): unknown, null and missing roles fail closed like Tech/DSD.
  it.each(["dispatch", "customer", "Stock Clerk", "Office Lead", "", null, "Nobody"])("unrecognized role %j is restricted: hidden service not listed", async (r) => {
    await open(r, LIST);
    expect(names()).toEqual(["Vis Svc", "Nof Svc"]);
  });
  // Re-pinned (Grokbot Dec 14): a missing role fails closed.
  it("signed-out (no user): restricted, hidden service not listed", async () => {
    await open(undefined, LIST);
    expect(names()).toEqual(["Vis Svc", "Nof Svc"]);
  });
  it("object role shapes from the store ({name}) are still detected as DSD", async () => {
    await open({ name: "DSD Driver" }, LIST);
    expect(names()).toEqual(["Vis Svc", "Nof Svc"]);
  });
});

  // Re-pinned by mobile/hidden-services-followups (QA L-1 allowlist): a present value other than boolean false is hidden for DSD/Technician.
describe("G2 strictness: only boolean true hides", () => {
  const VALUES = [["false", false], ["undefined", undefined], ["null", null], ["'true'", "true"], ["'TRUE'", "TRUE"], ["1", 1], ["'1'", "1"], ["0", 0], ["'yes'", "yes"], ["[]", []], ["[true]", [true]], ["{}", {}], ["NaN", NaN], ["new Boolean(true)", new Boolean(true)]];
  it.each(VALUES)("DSD: present %s is visible only when it is boolean false", async (_l, v) => {
    await open("DSD Driver", [svc("X", { [F]: v })]);
    expect(names()).toEqual(v === false ? ["X Svc"] : []);
  });
  it("DSD: boolean true is hidden", async () => {
    await open("DSD Driver", [svc("X", { [F]: true })]);
    expect(names()).toEqual([]);
  });
  it("DSD: snake_case hidden_from_drivers:true is NOT honoured (the constant is the only field name; known condition until API confirms)", async () => {
    await open("DSD Driver", [svc("Snake", { hidden_from_drivers: true }), svc("Nested", { flags: { hiddenFromDrivers: true } })]);
    expect(names()).toEqual(["Snake Svc", "Nested Svc"]);
  });
  it("DSD: archived/inactive flags are not this filter's job (only the hidden flag filters)", async () => {
    await open("DSD Driver", [svc("Arch", { archived: true }), svc("Inact", { active: false })]);
    expect(names()).toEqual(["Arch Svc", "Inact Svc"]);
  });
  it("helper does not mutate or reorder its input, and returns the same array for non-DSD", () => {
    const a = [svc("A", { [F]: true }), svc("B")];
    const copy = JSON.parse(JSON.stringify(a));
    expect(servicesVisibleToRole(a, "DSD Driver").map((s) => s.id)).toEqual(["B"]);
    expect(a).toEqual(copy);
    expect(servicesVisibleToRole(a, "admin")).toBe(a);
  });
});

describe("G3 search, refresh, role change", () => {
  it("DSD: a hidden service cannot be found by name, description or category search", async () => {
    await open("DSD Driver", [svc("Hid", { [F]: true, name: "Zebra Wash Svc", description: "quokka", category: "marsupial" }), svc("Vis")]);
    const input = tree.root.findByProps({ placeholder: "Search services by name or description" });
    for (const q of ["zebra", "QUOKKA", "marsupial", "Hid"]) {
      await act(async () => input.props.onChangeText(q));
      expect(names()).toEqual([]);
    }
    await act(async () => input.props.onChangeText("vis"));
    expect(names()).toEqual(["Vis Svc"]);
  });
  // Re-pinned by mobile/hidden-services-technician (Bryan, Dec 12): a Technician no longer finds it; Admin does.
  it("technician cannot find the hidden service by search; admin finds it", async () => {
    await open("technician", [svc("Hid", { [F]: true, name: "Zebra Wash Svc" })]);
    let input = tree.root.findByProps({ placeholder: "Search services by name or description" });
    await act(async () => input.props.onChangeText("zebra"));
    expect(names()).toEqual([]);
    act(() => tree.unmount()); tree = null;
    await open("Admin", [svc("Hid", { [F]: true, name: "Zebra Wash Svc" })]);
    input = tree.root.findByProps({ placeholder: "Search services by name or description" });
    await act(async () => input.props.onChangeText("zebra"));
    expect(names()).toEqual(["Zebra Wash Svc"]);
  });
  it("DSD: closing and reopening the modal refetches, and the new payload is filtered again (service flipped to hidden, new hidden service)", async () => {
    await open("DSD Driver", [svc("A"), svc("B")], false);
    expect(v1.listServices).not.toHaveBeenCalled();
    v1.listServices.mockResolvedValue({ ok: true, status: 200, data: { services: [svc("A"), svc("B", { [F]: true }), svc("C", { [F]: true }), svc("D")] } });
    await act(async () => { tree.update(<ServicePickerModal visible onClose={() => {}} onSelect={() => {}} />); });
    await act(async () => {});
    expect(v1.listServices).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(["A Svc", "D Svc"]);
    await act(async () => { tree.update(<ServicePickerModal visible={false} onClose={() => {}} onSelect={() => {}} />); });
    v1.listServices.mockResolvedValue({ ok: true, status: 200, data: { services: [svc("A", { [F]: true }), svc("B"), svc("D")] } });
    await act(async () => { tree.update(<ServicePickerModal visible onClose={() => {}} onSelect={() => {}} />); });
    await act(async () => {});
    expect(v1.listServices).toHaveBeenCalledTimes(2);
    expect(names()).toEqual(["B Svc", "D Svc"]);
  });
  // Re-pinned by mobile/hidden-services-technician (Bryan, Dec 12): starts from Admin (Technician now hides).
  it("the filter follows the signed-in role live: admin -> DSD hides, DSD -> admin shows (no refetch needed)", async () => {
    await open("Admin", [svc("Hid", { [F]: true }), svc("Vis")]);
    expect(names()).toEqual(["Hid Svc", "Vis Svc"]);
    await act(async () => { useAuthStore.setState({ user: { id: "u2", organizationId: "o1", role: "DSD Driver" } }); });
    expect(names()).toEqual(["Vis Svc"]);
    await act(async () => { useAuthStore.setState({ user: { id: "u3", organizationId: "o1", role: "Admin" } }); });
    expect(names()).toEqual(["Hid Svc", "Vis Svc"]);
    expect(v1.listServices).toHaveBeenCalledTimes(1);
  });
  it("the admin demo view switch (useViewMode 'dsd') does not hide anything; the signed-in role decides", async () => {
    useViewMode.setState({ role: "dsd" });
    await open("Admin", [svc("Hid", { [F]: true }), svc("Vis")]);
    expect(names()).toEqual(["Hid Svc", "Vis Svc"]);
    useViewMode.setState({ role: "technician" });
    await act(async () => { useAuthStore.setState({ user: { id: "u1", organizationId: "o1", role: "DSD Driver" } }); });
    expect(names()).toEqual(["Vis Svc"]);
  });
  it("DSD: tapping a listed service passes that exact service object to onSelect", async () => {
    const onSelect = jest.fn();
    const vis = svc("Vis", { extra: 1 });
    await open("DSD Driver", [svc("Hid", { [F]: true }), vis], true, onSelect);
    const rows = tree.root.findAllByType(TouchableOpacity).filter((t) => t.props.onPress && t.findAllByType(Text).some((x) => [].concat(x.props.children).join("") === "Vis Svc"));
    expect(rows).toHaveLength(1);
    await act(async () => rows[0].props.onPress());
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toMatchObject({ id: "Vis", extra: 1 });
  });
  it("DSD: failed or malformed list responses give an empty list, no crash", async () => {
    for (const res of [{ ok: false, status: 500, data: {} }, { ok: true, status: 200, data: {} }, { ok: true, status: 200, data: { services: "x" } }, { ok: true, status: 200, data: { services: null } }]) {
      v1.listServices.mockResolvedValue(res);
      useAuthStore.setState({ user: { id: "u1", organizationId: "o1", role: "DSD Driver" } });
      await act(async () => { tree = renderer.create(<ServicePickerModal visible onClose={() => {}} onSelect={() => {}} />); });
      await act(async () => {});
      expect(names()).toEqual([]);
      act(() => tree.unmount()); tree = null;
    }
  });
  it("DSD: a list where every service is hidden shows the empty state, not an error", async () => {
    await open("DSD Driver", [svc("A", { [F]: true }), svc("B", { [F]: true })]);
    expect(names()).toEqual([]);
    expect(tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join("")).join("|")).not.toMatch(/Failed|Error/);
  });
});

describe("G4 source pins: one field constant, one picker, no cache", () => {
  const files = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|jsx|ts|tsx)$/.test(e.name)) files.push(p); } })(SRC);
  const rel = (p) => path.relative(SRC, p);
  it("the field name (any case/spelling) appears only in utils/serviceVisibility.js", () => {
    const code = (f) => fs.readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""); // comments may name the feature
    const hits = files.filter((f) => /hidden[_-]?from[_-]?drivers/i.test(code(f))).map(rel);
    expect(hits).toEqual([path.join("utils", "serviceVisibility.js")]);
    const consts = fs.readFileSync(path.join(SRC, "utils/serviceVisibility.js"), "utf8").match(/"hiddenFromDrivers"|'hiddenFromDrivers'/g) || [];
    expect(consts).toHaveLength(1);
  });
  it("the only reach to the services list is ServicePickerModal (+ the v1 route table); no storage cache of services", () => {
    const hits = files.filter((f) => /listServices|\/v1\/services/.test(fs.readFileSync(f, "utf8"))).map(rel).sort();
    expect(hits).toEqual([path.join("api", "v1.js"), path.join("components", "JobDetail", "ServicePickerModal.jsx")].sort());
    const users = files.filter((f) => /ServicePickerModal/.test(fs.readFileSync(f, "utf8"))).map(rel).sort();
    expect(users).toEqual([path.join("app", "(tabs)", "job", "[id].jsx"), path.join("components", "JobDetail", "ServicePickerModal.jsx")].sort());
    const cached = files.filter((f) => /AsyncStorage|SecureStore|offlineQueue/.test(fs.readFileSync(f, "utf8").split("\n").filter((l) => /services?Cache|cachedServices|CACHE.*SERVICE|SERVICES?_KEY/i.test(l)).join("\n"))).map(rel);
    expect(cached).toEqual([]);
  });
  it("the picker filters the full list before search, using the signed-in role (useAuthStore), not the demo view switch", () => {
    const src = fs.readFileSync(path.join(SRC, "components/JobDetail/ServicePickerModal.jsx"), "utf8");
    expect(src).toMatch(/useAuthStore\(\(st\) => st\.user\?\.role\)/);
    expect(src).toMatch(/servicesVisibleToRole\(services, role\)\.filter\(/);
    expect(src).not.toMatch(/useViewMode/);
  });
  it("hidden filter and DSD check are the only logic in the helper (no role string literals elsewhere in the picker)", () => {
    const src = fs.readFileSync(path.join(SRC, "components/JobDetail/ServicePickerModal.jsx"), "utf8");
    expect(src.replace(/\/\/.*$/gm, "")).not.toMatch(/dsd/i);
  });
});

describe("G5 add service: 404 handling (pinned, incl. conflation with a missing job)", () => {
  let ref, alertSpy, errSpy;
  function H() { ref.current = useJobInventory("j1"); return null; }
  beforeEach(async () => {
    ref = { current: null };
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => { tree = renderer.create(<H />); });
    v1.listLineItems.mockClear();
  });
  afterEach(() => { alertSpy.mockRestore(); errSpy.mockRestore(); });
  const add = async (res) => { v1.createLineItem.mockResolvedValue(res); let ok; await act(async () => { ok = await ref.current.addService("s1", 1, "X"); }); return ok; };

  // Re-pinned by mobile/service-picker-price-404 (API #77): only 404 SERVICE_UNAVAILABLE says "no longer available";
  // a 404 with any other body (incl. NOT_FOUND) gets the generic not-found alert.
  it("404 with any body shape (empty, null, string, no data) shows exactly one not-found alert, returns false, no refresh, no console.error", async () => {
    for (const data of [undefined, null, {}, "Not Found", { error: "boom" }, { error: { code: "NOT_FOUND", message: "That record was not found." } }]) {
      alertSpy.mockClear(); errSpy.mockClear(); v1.listLineItems.mockClear();
      expect(await add({ ok: false, status: 404, data })).toBe(false);
      expect(alertSpy.mock.calls).toEqual([[GENERIC_NOT_FOUND_TITLE, GENERIC_NOT_FOUND_MESSAGE]]);
      expect(v1.listLineItems).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    }
    for (const data of [{ success: false, error: { code: "SERVICE_UNAVAILABLE", message: "x" } }, { errorCode: "SERVICE_UNAVAILABLE" }]) {
      alertSpy.mockClear(); errSpy.mockClear(); v1.listLineItems.mockClear();
      expect(await add({ ok: false, status: 404, data })).toBe(false);
      expect(alertSpy.mock.calls).toEqual([[SERVICE_NOT_FOUND_TITLE, SERVICE_NOT_FOUND_MESSAGE]]);
      expect(v1.listLineItems).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    }
    expect(SERVICE_NOT_FOUND_MESSAGE).toBe("This service is no longer available.");
  });
  it("only 404 maps to not-found: 400, 401, 403, 409, 422, 500, 503 and a thrown network error keep the generic alert", async () => {
    for (const status of [400, 401, 403, 409, 422, 500, 503]) {
      alertSpy.mockClear();
      expect(await add({ ok: false, status, data: { error: { code: "X" } } })).toBe(false);
      expect(alertSpy.mock.calls).toEqual([["Error", "Failed to add service"]]);
    }
    alertSpy.mockClear();
    v1.createLineItem.mockRejectedValue(new Error("net"));
    let ok; await act(async () => { ok = await ref.current.addService("s1", 1, "X"); });
    expect(ok).toBe(false);
    expect(alertSpy.mock.calls).toEqual([["Error", "Failed to add service"]]);
  });
  it("sends only serviceId/quantity/description/itemType for the service line (no hidden flag or role echoed to the API)", async () => {
    await add({ ok: true, status: 201, data: {} });
    expect(v1.createLineItem).toHaveBeenCalledWith("j1", { serviceId: "s1", quantity: 1, description: "X", itemType: "service" });
  });
  it("[L-1 fixed, re-pinned] a 404 NOT_FOUND for a job that is missing/not accessible no longer says 'This service is no longer available.'", async () => {
    // API (lineItemsController) answers 404 NOT_FOUND for a job the caller cannot see; a hidden service answers 404 SERVICE_UNAVAILABLE (#77).
    expect(await add({ ok: false, status: 404, data: { success: false, error: { code: "NOT_FOUND", message: "That record was not found." } } })).toBe(false);
    expect(alertSpy.mock.calls).toEqual([[GENERIC_NOT_FOUND_TITLE, GENERIC_NOT_FOUND_MESSAGE]]);
  });
  it("the barcode/inventory not-found alerts are unchanged", async () => {
    v1.createLineItem.mockResolvedValue({ ok: false, status: 404, data: {} });
    await act(async () => { await ref.current.addInventoryByBarcode("123"); });
    expect(alertSpy.mock.calls).toEqual([["Item Not Found", "No inventory item found for this barcode"]]);
  });
});
