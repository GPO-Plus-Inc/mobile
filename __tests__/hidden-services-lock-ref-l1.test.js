// QA #66 L-1: refuseLocked's "line no longer in the list" branch must read the locked-ids ref, so an
// in-flight remove of a line that is not in the list is not queued when it fails with a network error.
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
import { HIDDEN_LINE_LOCKED_MESSAGE } from "../src/utils/serviceVisibility";
import { useJobInventory } from "../src/hooks/useJobInventory";
import { useAuthStore } from "../src/utils/auth/store";

const { v1 } = require("../src/api/v1");

const UNAVAIL = { ok: false, status: 404, data: { success: false, error: { code: "SERVICE_UNAVAILABLE", message: "server text" } } };
const NET = () => new TypeError("Network request failed");
const trees = [];
let offline, alertSpy, errSpy;

async function mount(role = "Technician") {
  useAuthStore.setState({ user: { id: "u1", role } });
  const ref = { current: null };
  function H() { ref.current = useJobInventory("j1", offline); return null; }
  let tree;
  await act(async () => { tree = renderer.create(<H />); });
  trees.push(tree);
  return ref;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  offline = { isOnline: true, queueLineItemUpdate: jest.fn(async () => {}), queueLineItemRemove: jest.fn(async () => {}) };
  // l1 is not in the list (for example removed from the list by a refresh), but its id is still used.
  v1.listLineItems.mockResolvedValue({ ok: true, status: 200, data: { lineItems: [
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

describe.each(["Technician", "DSD Driver", null])("role %j: remove in flight for a line no longer in the list", (role) => {
  it("a network error after the id was locked meanwhile does not queue the remove", async () => {
    const ref = await mount(role);
    const d = deferred();
    v1.deleteLineItem.mockReturnValueOnce(d.promise);
    let p1;
    await act(async () => { p1 = ref.current.removeItem("l1"); });
    // A second remove of the same id is refused by the server as a hidden service: the id is now locked.
    v1.deleteLineItem.mockResolvedValueOnce(UNAVAIL);
    await act(async () => { await ref.current.removeItem("l1"); });
    expect(alertSpy).toHaveBeenCalledWith("Service Locked", HIDDEN_LINE_LOCKED_MESSAGE);
    alertSpy.mockClear();
    await act(async () => { d.reject(NET()); await p1; });
    expect(await p1).toBe(false);
    expect(offline.queueLineItemRemove).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledWith("Service Locked", HIDDEN_LINE_LOCKED_MESSAGE);
  });

  it("a later remove of that locked id (not in the list) is refused before any request", async () => {
    const ref = await mount(role);
    v1.deleteLineItem.mockResolvedValueOnce(UNAVAIL);
    await act(async () => { await ref.current.removeItem("l1"); });
    v1.deleteLineItem.mockClear();
    let ok;
    await act(async () => { ok = await ref.current.removeItem("l1"); });
    expect(ok).toBe(false);
    expect(v1.deleteLineItem).not.toHaveBeenCalled();
  });

  it("an id that was never locked is still queued after a network error", async () => {
    const ref = await mount(role);
    v1.deleteLineItem.mockRejectedValueOnce(NET());
    await act(async () => { await ref.current.removeItem("l3"); });
    expect(offline.queueLineItemRemove).toHaveBeenCalledTimes(1);
  });
});

describe("Admin: ids are not locked", () => {
  it("a network error on a remove of an id not in the list still queues", async () => {
    const ref = await mount("Admin");
    v1.deleteLineItem.mockResolvedValueOnce(UNAVAIL);
    await act(async () => { await ref.current.removeItem("l1"); });
    v1.deleteLineItem.mockRejectedValueOnce(NET());
    await act(async () => { await ref.current.removeItem("l1"); });
    expect(offline.queueLineItemRemove).toHaveBeenCalledTimes(1);
  });
});
