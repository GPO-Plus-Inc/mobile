// #37 follow-up (API #77 / contract 1.2.11+):
//  1. The services picker shows `price` (the contract field), not `unit_price`, so it no longer shows $0.00.
//  2. Adding a service: only 404 SERVICE_UNAVAILABLE says "This service is no longer available."; any other 404
//     (NOT_FOUND, e.g. the job is missing, QA L-1 on #37) shows a generic not-found alert.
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
      listLineItems: jest.fn(async () => ({ ok: true, status: 200, data: { lineItems: [] } })),
    },
  };
});

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, Text } from "react-native";
import ServicePickerModal, { servicePriceText } from "../src/components/JobDetail/ServicePickerModal";
import { useJobInventory } from "../src/hooks/useJobInventory";
import { useAuthStore } from "../src/utils/auth/store";
import {
  SERVICE_UNAVAILABLE_CODE,
  SERVICE_NOT_FOUND_TITLE,
  SERVICE_NOT_FOUND_MESSAGE,
  GENERIC_NOT_FOUND_TITLE,
  GENERIC_NOT_FOUND_MESSAGE,
  serviceAdd404Alert,
} from "../src/utils/serviceVisibility";

const { v1 } = require("../src/api/v1");

describe("services picker shows the contract `price` field", () => {
  let tree;
  const texts = () => tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join(""));
  async function open(services, role = "technician") {
    useAuthStore.setState({ user: { id: "u1", organizationId: "o1", role } });
    v1.listServices.mockResolvedValue({ ok: true, status: 200, data: { services } });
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

  it("a service shaped {id, name, price} shows its price, not $0.00", async () => {
    await open([{ id: "s1", name: "Gutter Clean", price: 49.5 }]);
    expect(texts()).toContain("$49.50");
    expect(texts()).not.toContain("$0.00");
  });

  it("DSD Driver sees the price too; a string price is formatted", async () => {
    await open([{ id: "s1", name: "Pallet Drop", price: "12" }], "DSD Driver");
    expect(texts()).toContain("$12.00");
  });

  it("unit_price is not read (it is not a /v1/services field)", async () => {
    await open([{ id: "s1", name: "Legacy", unit_price: 99 }]);
    expect(texts()).toContain("$0.00");
    expect(texts()).not.toContain("$99.00");
  });

  it("servicePriceText: numbers, numeric strings, missing and junk", () => {
    expect(servicePriceText({ price: 0 })).toBe("0.00");
    expect(servicePriceText({ price: 7 })).toBe("7.00");
    expect(servicePriceText({ price: 1234.567 })).toBe("1234.57");
    expect(servicePriceText({ price: "3.5" })).toBe("3.50");
    expect(servicePriceText({})).toBe("0.00");
    expect(servicePriceText({ price: null })).toBe("0.00");
    expect(servicePriceText({ price: "abc" })).toBe("0.00");
    expect(servicePriceText(undefined)).toBe("0.00");
  });
});

describe("adding a service: 404 copy depends on the error code", () => {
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
    v1.listLineItems.mockClear();
  });
  afterEach(() => {
    act(() => tree.unmount());
    alertSpy.mockRestore();
    errSpy.mockRestore();
    jest.clearAllMocks();
  });
  const add = async (res) => {
    v1.createLineItem.mockResolvedValue(res);
    let ok;
    await act(async () => {
      ok = await ref.current.addService("s1", 1, "Svc");
    });
    return ok;
  };

  it("404 SERVICE_UNAVAILABLE shows 'This service is no longer available.'", async () => {
    const body = { success: false, error: { code: "SERVICE_UNAVAILABLE", message: "Service unavailable", details: [{ code: "service_unavailable", path: "serviceId" }] } };
    expect(await add({ ok: false, status: 404, data: body })).toBe(false);
    expect(alertSpy.mock.calls).toEqual([["Item Not Found", "This service is no longer available."]]);
    expect(v1.listLineItems).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("404 NOT_FOUND (e.g. the job is missing) shows the generic not-found message", async () => {
    expect(await add({ ok: false, status: 404, data: { success: false, error: { code: "NOT_FOUND", message: "That record was not found." } } })).toBe(false);
    expect(alertSpy.mock.calls).toEqual([[GENERIC_NOT_FOUND_TITLE, GENERIC_NOT_FOUND_MESSAGE]]);
    expect(GENERIC_NOT_FOUND_MESSAGE).not.toMatch(/service/i);
    expect(v1.listLineItems).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("404 with no code also gets the generic message", async () => {
    expect(await add({ ok: false, status: 404, data: {} })).toBe(false);
    expect(alertSpy.mock.calls).toEqual([[GENERIC_NOT_FOUND_TITLE, GENERIC_NOT_FOUND_MESSAGE]]);
  });

  it("SERVICE_UNAVAILABLE on a non-404 status keeps the generic error", async () => {
    expect(await add({ ok: false, status: 409, data: { error: { code: "SERVICE_UNAVAILABLE" } } })).toBe(false);
    expect(alertSpy.mock.calls).toEqual([["Error", "Failed to add service"]]);
  });

  it("serviceAdd404Alert keys on the exact code", () => {
    expect(SERVICE_UNAVAILABLE_CODE).toBe("SERVICE_UNAVAILABLE");
    expect(serviceAdd404Alert("SERVICE_UNAVAILABLE")).toEqual([SERVICE_NOT_FOUND_TITLE, SERVICE_NOT_FOUND_MESSAGE]);
    for (const c of ["NOT_FOUND", "service_unavailable", undefined, ""]) {
      expect(serviceAdd404Alert(c)).toEqual([GENERIC_NOT_FOUND_TITLE, GENERIC_NOT_FOUND_MESSAGE]);
    }
  });
});

describe("source", () => {
  it("the stale 'not confirmed by API' comment is gone", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "src", "utils", "serviceVisibility.js"), "utf8");
    expect(src).not.toMatch(/not confirmed/i);
  });
});
