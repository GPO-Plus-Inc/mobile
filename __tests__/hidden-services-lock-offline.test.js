// Security #62 N-1: locked hidden-service lines must never be queued offline, and must not be changed
// through the network-error fallback. Covers the lock checks in useJobInventory.js at about :258
// (network-error quantity), :299 (offline remove) and :315 (network-error remove). Tests only.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return {
    ...actual,
    v1: {
      listLineItems: jest.fn(),
      updateLineItem: jest.fn(),
      deleteLineItem: jest.fn(),
    },
  };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { SERVICE_HIDDEN_FROM_DRIVERS_FIELD as F, HIDDEN_LINE_LOCKED_MESSAGE } from "../src/utils/serviceVisibility";
import { useJobInventory } from "../src/hooks/useJobInventory";
import { useAuthStore } from "../src/utils/auth/store";

const { v1 } = require("../src/api/v1");

const UNAVAIL = { ok: false, status: 404, data: { success: false, error: { code: "SERVICE_UNAVAILABLE", message: "server text" } } };
const NET = () => new TypeError("Network request failed");
const trees = [];

let offline;
async function mount(role = "Technician") {
  useAuthStore.setState({ user: role === undefined ? { id: "u1" } : { id: "u1", role } });
  const ref = { current: null };
  function H() { ref.current = useJobInventory("j1", offline); return null; }
  let tree;
  await act(async () => { tree = renderer.create(<H />); });
  trees.push(tree);
  return ref;
}

// Lock l1 the way the app does today: an online change answered 404 SERVICE_UNAVAILABLE.
async function lockByServer(ref) {
  v1.updateLineItem.mockResolvedValueOnce(UNAVAIL);
  await act(async () => { await ref.current.updateQuantity("l1", 3); });
  expect(ref.current.isLineLocked({ id: "l1" })).toBe(true);
  v1.updateLineItem.mockReset();
  v1.deleteLineItem.mockReset();
}

// A line that carries the hidden flag (locks by flag, no server refusal needed).
const flaggedLines = () => ({ ok: true, status: 200, data: { lineItems: [
  { id: "l1", serviceId: "s1", itemType: "service", quantity: 2, description: "Hidden line", [F]: true },
  { id: "l2", inventoryItemId: "i2", itemType: "part", quantity: 1, description: "Part" },
] } });

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

let alertSpy, errSpy;
beforeEach(() => {
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  offline = { isOnline: true, queueLineItemUpdate: jest.fn(async () => {}), queueLineItemRemove: jest.fn(async () => {}) };
  v1.listLineItems.mockResolvedValue({ ok: true, status: 200, data: { lineItems: [
    { id: "l1", serviceId: "s1", itemType: "service", quantity: 2, description: "Hidden line" },
    { id: "l2", inventoryItemId: "i2", itemType: "part", quantity: 1, description: "Part" },
  ] } });
});
afterEach(() => {
  while (trees.length) { const t = trees.pop(); act(() => t.unmount()); }
  alertSpy.mockRestore();
  errSpy.mockRestore();
  useAuthStore.setState({ user: null });
  jest.clearAllMocks();
});

const ROLES = ["Technician", "DSD Driver", "Nobody", null];

describe.each(ROLES)("role %j: locked line, phone offline", (role) => {
  it("offline quantity change is refused and not queued", async () => {
    const ref = await mount(role);
    await lockByServer(ref);
    offline.isOnline = false;
    alertSpy.mockClear();
    let ok;
    await act(async () => { ok = await ref.current.updateQuantity("l1", 5); });
    expect(ok).toBe(false);
    expect(offline.queueLineItemUpdate).not.toHaveBeenCalled();
    expect(v1.updateLineItem).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls).toEqual([["Service Locked", HIDDEN_LINE_LOCKED_MESSAGE]]);
    expect(ref.current.lineItems.find((l) => l.id === "l1").quantity).toBe(2);
  });

  it("offline remove is refused and not queued (:299)", async () => {
    const ref = await mount(role);
    await lockByServer(ref);
    offline.isOnline = false;
    alertSpy.mockClear();
    let ok;
    await act(async () => { ok = await ref.current.removeItem("l1"); });
    expect(ok).toBe(false);
    expect(offline.queueLineItemRemove).not.toHaveBeenCalled();
    expect(v1.deleteLineItem).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls).toEqual([["Service Locked", HIDDEN_LINE_LOCKED_MESSAGE]]);
    expect(ref.current.lineItems.map((l) => l.id)).toEqual(["l1", "l2"]);
  });

  it("offline remove of a line locked by its flag is refused and not queued (:299)", async () => {
    v1.listLineItems.mockResolvedValue(flaggedLines());
    const ref = await mount(role);
    offline.isOnline = false;
    let ok;
    await act(async () => { ok = await ref.current.removeItem("l1"); });
    expect(ok).toBe(false);
    expect(offline.queueLineItemRemove).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledWith("Service Locked", HIDDEN_LINE_LOCKED_MESSAGE);
  });

  it("offline changes of an unlocked line are still queued (guards do not over-block)", async () => {
    const ref = await mount(role);
    offline.isOnline = false;
    await act(async () => { await ref.current.updateQuantity("l2", 4); await ref.current.removeItem("l2"); });
    expect(offline.queueLineItemUpdate).toHaveBeenCalledTimes(1);
    expect(offline.queueLineItemRemove).toHaveBeenCalledTimes(1);
  });
});

describe.each(ROLES)("role %j: line locked while its request is in flight, then network error", (role) => {
  it("quantity change: the network-error fallback does not queue it (:258)", async () => {
    const ref = await mount(role);
    const d = deferred();
    v1.updateLineItem.mockReturnValueOnce(d.promise);
    let p1;
    await act(async () => { p1 = ref.current.updateQuantity("l1", 5); });
    // Meanwhile a remove of the same line is refused by the server: the line is now locked.
    v1.deleteLineItem.mockResolvedValueOnce(UNAVAIL);
    await act(async () => { await ref.current.removeItem("l1"); });
    expect(ref.current.isLineLocked({ id: "l1" })).toBe(true);
    await act(async () => { d.reject(NET()); await p1; });
    expect(await p1).toBe(false);
    expect(offline.queueLineItemUpdate).not.toHaveBeenCalled();
    expect(ref.current.lineItems.find((l) => l.id === "l1").quantity).toBe(2);
  });

  it("remove: the network-error fallback does not queue it (:315)", async () => {
    const ref = await mount(role);
    const d = deferred();
    v1.deleteLineItem.mockReturnValueOnce(d.promise);
    let p1;
    await act(async () => { p1 = ref.current.removeItem("l1"); });
    v1.updateLineItem.mockResolvedValueOnce(UNAVAIL);
    await act(async () => { await ref.current.updateQuantity("l1", 3); });
    expect(ref.current.isLineLocked({ id: "l1" })).toBe(true);
    await act(async () => { d.reject(NET()); await p1; });
    expect(await p1).toBe(false);
    expect(offline.queueLineItemRemove).not.toHaveBeenCalled();
    expect(ref.current.lineItems.map((l) => l.id)).toEqual(["l1", "l2"]);
  });

  it("an unlocked line whose request fails with a network error is still queued", async () => {
    const ref = await mount(role);
    v1.updateLineItem.mockRejectedValueOnce(NET());
    v1.deleteLineItem.mockRejectedValueOnce(NET());
    await act(async () => { await ref.current.updateQuantity("l2", 4); await ref.current.removeItem("l2"); });
    expect(offline.queueLineItemUpdate).toHaveBeenCalledTimes(1);
    expect(offline.queueLineItemRemove).toHaveBeenCalledTimes(1);
  });
});

describe("office role: no lock, offline queue unchanged", () => {
  it("Admin: a line the server refused is not locked and offline remove queues", async () => {
    const ref = await mount("Admin");
    v1.updateLineItem.mockResolvedValueOnce(UNAVAIL);
    await act(async () => { await ref.current.updateQuantity("l1", 3); });
    offline.isOnline = false;
    await act(async () => { await ref.current.removeItem("l1"); });
    expect(offline.queueLineItemRemove).toHaveBeenCalledTimes(1);
  });
});
