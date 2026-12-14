// Services hidden from drivers (Bryan, Dec 7). Prism API filters flagged services out for DSD Drivers;
// the app filters them again in the services picker (defense in depth) and maps a 404 on a service
// to the not-found alert. The field name lives only in src/utils/serviceVisibility.js.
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
// Only the network boundary is stubbed.
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return {
    ...actual,
    v1: {
      listServices: jest.fn(),
      createLineItem: jest.fn(),
      listLineItems: jest.fn(async () => ({ ok: true, status: 200, data: { lineItems: [] } })),
    },
  };
});

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, Text } from "react-native";
import {
  SERVICE_HIDDEN_FROM_DRIVERS_FIELD,
  SERVICE_NOT_FOUND_TITLE,
  SERVICE_NOT_FOUND_MESSAGE,
  isServiceHiddenFromDrivers,
  isDsdDriverRole,
  servicesVisibleToRole,
} from "../src/utils/serviceVisibility";
import ServicePickerModal from "../src/components/JobDetail/ServicePickerModal";
import { useJobInventory } from "../src/hooks/useJobInventory";
import { useAuthStore } from "../src/utils/auth/store";

const { v1 } = require("../src/api/v1");
const F = SERVICE_HIDDEN_FROM_DRIVERS_FIELD;

const HIDDEN = { id: "s1", name: "Hidden Svc", price: 10, [F]: true };
const SHOWN = { id: "s2", name: "Shown Svc", price: 20, [F]: false };
const NO_FIELD = { id: "s3", name: "No Field Svc", price: 30 };
const ODD = [
  { id: "s4", name: "String True Svc", [F]: "true" },
  { id: "s5", name: "One Svc", [F]: 1 },
  { id: "s6", name: "Null Svc", [F]: null },
];
const ALL = [HIDDEN, SHOWN, NO_FIELD, ...ODD];

describe("serviceVisibility helper", () => {
  it("the field name is one constant (hiddenFromDrivers until API confirms)", () => {
    expect(F).toBe("hiddenFromDrivers");
  });

  // Re-pinned by mobile/hidden-services-followups (QA L-1 allowlist): a present value other than boolean false is hidden for DSD/Technician.
  it("true, null entry and present non-false values are hidden; false and missing are visible", () => {
    expect(isServiceHiddenFromDrivers(HIDDEN)).toBe(true);
    expect(isServiceHiddenFromDrivers(SHOWN)).toBe(false);
    expect(isServiceHiddenFromDrivers(NO_FIELD)).toBe(false);
    for (const s of ODD) expect(isServiceHiddenFromDrivers(s)).toBe(true);
    expect(isServiceHiddenFromDrivers(null)).toBe(true);
    expect(isServiceHiddenFromDrivers(undefined)).toBe(true);
  });

  it("detects DSD Driver with the app's role normalization", () => {
    for (const r of ["DSD Driver", "dsd driver", "dsd_driver", "dsd-driver", "DSD", { name: "DSD Driver" }]) {
      expect(isDsdDriverRole(r)).toBe(true);
    }
    for (const r of ["technician", "admin", "Dispatch Manager", "Billing Manager", "sales manager", "", null, undefined]) {
      expect(isDsdDriverRole(r)).toBe(false);
    }
  });

  it("filters for DSD Driver and Technician only (Bryan, Dec 12)", () => {
    // Re-pinned by mobile/hidden-services-followups (QA L-1 allowlist): a present value other than boolean false is hidden for DSD/Technician.
    expect(servicesVisibleToRole(ALL, "DSD Driver").map((s) => s.id)).toEqual(["s2", "s3"]);
    expect(servicesVisibleToRole(ALL, "technician").map((s) => s.id)).toEqual(["s2", "s3"]);
    // Re-pinned by mobile/hidden-services-followups (Grokbot Dec 14): unknown, null, missing and unrecognized roles fail closed like Tech/DSD.
    for (const r of ["admin", "Dispatch Manager", "Billing Manager", "Sales Manager"]) {
      expect(servicesVisibleToRole(ALL, r)).toEqual(ALL);
    }
    expect(servicesVisibleToRole(ALL, null).map((s) => s.id)).toEqual(["s2", "s3"]);
    expect(servicesVisibleToRole(undefined, "DSD Driver")).toEqual([]);
    expect(servicesVisibleToRole({ services: ALL }, "technician")).toEqual([]);
  });

  it("the field name appears in no other app source file", () => {
    const root = path.join(__dirname, "..", "src");
    const hits = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(js|jsx|ts|tsx)$/.test(e.name) && /hiddenFromDrivers|hidden_from_drivers/.test(fs.readFileSync(p, "utf8"))) hits.push(path.relative(root, p));
      }
    };
    walk(root);
    expect(hits).toEqual([path.join("utils", "serviceVisibility.js")]);
  });
});

describe("ServicePickerModal applies the filter for the signed-in role", () => {
  let tree;
  const names = () =>
    tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join("")).filter((s) => / Svc$/.test(s));

  async function open(role) {
    useAuthStore.setState({ user: role === undefined ? null : { id: "u1", organizationId: "o1", role } });
    v1.listServices.mockResolvedValue({ ok: true, status: 200, data: { services: ALL } });
    await act(async () => {
      tree = renderer.create(<ServicePickerModal visible onClose={() => {}} onSelect={() => {}} />);
    });
    await act(async () => {});
  }

  afterEach(() => {
    act(() => tree?.unmount());
    tree = null;
    useAuthStore.setState({ user: null });
    jest.clearAllMocks();
  });

  // Re-pinned by mobile/hidden-services-followups (QA L-1 allowlist): a present value other than boolean false is hidden for DSD/Technician.
  it("DSD Driver: only false and missing are listed; hidden and present non-false values are not", async () => {
    await open("DSD Driver");
    expect(v1.listServices).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(["Shown Svc", "No Field Svc"]);
  });

  // Re-pinned by mobile/hidden-services-followups (QA L-1 allowlist): a present value other than boolean false is hidden for DSD/Technician.
  it("technician: only false and missing are listed (Bryan, Dec 12)", async () => {
    await open("technician");
    expect(names()).toEqual(["Shown Svc", "No Field Svc"]);
  });

  it.each(["admin", "Dispatch Manager"])("%s: the list is unchanged", async (role) => {
    await open(role);
    expect(names()).toEqual(["Hidden Svc", "Shown Svc", "No Field Svc", "String True Svc", "One Svc", "Null Svc"]);
  });

  it("DSD Driver: the search box still works on the filtered list", async () => {
    await open("dsd_driver");
    const input = tree.root.findByProps({ placeholder: "Search services by name or description" });
    await act(async () => input.props.onChangeText("hidden"));
    expect(names()).toEqual([]);
    await act(async () => input.props.onChangeText("shown"));
    expect(names()).toEqual(["Shown Svc"]);
  });
});

describe("adding a service: a 404 is not found", () => {
  let ref, tree, alertSpy, errSpy;
  function H() {
    ref.current = useJobInventory("j1");
    return null;
  }
  beforeEach(async () => {
    ref = { current: null };
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => {
      tree = renderer.create(<H />);
    });
    v1.listLineItems.mockClear(); // the hook loads line items on mount
  });
  afterEach(() => {
    act(() => tree.unmount());
    alertSpy.mockRestore();
    errSpy.mockRestore();
    jest.clearAllMocks();
  });

  it("404 SERVICE_UNAVAILABLE (hidden from this driver or gone) shows the not-found alert and returns false", async () => {
    v1.createLineItem.mockResolvedValue({ ok: false, status: 404, data: { success: false, error: { code: "SERVICE_UNAVAILABLE" } } });
    let ok;
    await act(async () => {
      ok = await ref.current.addService("s1", 1, "Hidden Svc");
    });
    expect(ok).toBe(false);
    expect(v1.createLineItem).toHaveBeenCalledWith("j1", { serviceId: "s1", quantity: 1, description: "Hidden Svc", itemType: "service" });
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledWith(SERVICE_NOT_FOUND_TITLE, SERVICE_NOT_FOUND_MESSAGE);
    expect(SERVICE_NOT_FOUND_TITLE).toBe("Item Not Found");
    expect(v1.listLineItems).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("other failures keep the generic error", async () => {
    v1.createLineItem.mockResolvedValue({ ok: false, status: 500, data: {} });
    let ok;
    await act(async () => {
      ok = await ref.current.addService("s2", 1, "Shown Svc");
    });
    expect(ok).toBe(false);
    expect(alertSpy).toHaveBeenCalledWith("Error", "Failed to add service");
  });

  it("success still refreshes the line items", async () => {
    v1.createLineItem.mockResolvedValue({ ok: true, status: 201, data: {} });
    let ok;
    await act(async () => {
      ok = await ref.current.addService("s2", 1, "Shown Svc");
    });
    expect(ok).toBe(true);
    expect(v1.listLineItems).toHaveBeenCalledWith("j1");
    expect(alertSpy).not.toHaveBeenCalled();
  });
});
