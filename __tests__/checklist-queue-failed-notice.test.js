// PM-7 (3): when an offline checklist tick cannot be queued (no signed-in identity), it is rolled back AND the
// user is told. Before this, the box un-ticked itself with only a console.error.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return { ...actual, v1: { updateJobStatus: jest.fn(), putChecklist: jest.fn(), getJob: jest.fn() } };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { useJobActions } from "../src/hooks/useJobActions";

const { v1 } = require("../src/api/v1");
const ITEM = { id: "i1", type: "item", title: "Take before photo", required: true, completed: false };
const CHECKLIST = { items: [ITEM] };
const JOB = { id: "j1", status: "in_progress" };

let api, tree, errSpy, alertSpy;
function P({ controls }) { api = useJobActions(JOB, jest.fn(async () => {}), controls); return null; }
const mount = async (controls) => { await act(async () => { tree = renderer.create(<P controls={controls} />); }); };
beforeEach(() => {
  jest.clearAllMocks();
  errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
});
afterEach(() => { if (tree) act(() => tree.unmount()); tree = null; errSpy.mockRestore(); alertSpy.mockRestore(); });

const noIdentity = jest.fn(async () => { throw new Error("Sign in before queueing offline work"); });

describe("no-identity offline tick", () => {
  test("offline (isOnline false): rolled back, and the user sees a 'not saved' message", async () => {
    await mount({ isOnline: false, queueChecklistUpdate: noIdentity });
    const setChecklist = jest.fn();
    await act(async () => { await api.toggleChecklistItem("i1", CHECKLIST, setChecklist); });
    expect(setChecklist).toHaveBeenCalledTimes(2);
    expect(setChecklist.mock.calls[1][0]).toBe(CHECKLIST); // rolled back
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    const [title, message] = Alert.alert.mock.calls[0];
    expect(title).toBe("Checklist not saved");
    expect(message).toMatch(/undone/);
    expect(message).toMatch(/signed in/);
    expect(v1.putChecklist).not.toHaveBeenCalled();
  });

  test("network error while online: queue refused -> rolled back, and the same message", async () => {
    v1.putChecklist.mockRejectedValue(Object.assign(new TypeError("Network request failed"), { name: "TypeError" }));
    await mount({ isOnline: true, queueChecklistUpdate: noIdentity });
    const setChecklist = jest.fn();
    await act(async () => { await api.toggleChecklistItem("i1", CHECKLIST, setChecklist); });
    expect(noIdentity).toHaveBeenCalledTimes(1);
    expect(setChecklist.mock.calls.at(-1)[0]).toBe(CHECKLIST);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert.mock.calls[0][0]).toBe("Checklist not saved");
  });

  test("a tick that DOES queue stays ticked and shows no message", async () => {
    const queue = jest.fn(async () => "op1");
    await mount({ isOnline: false, queueChecklistUpdate: queue });
    const setChecklist = jest.fn();
    await act(async () => { await api.toggleChecklistItem("i1", CHECKLIST, setChecklist); });
    expect(queue).toHaveBeenCalledTimes(1);
    expect(setChecklist).toHaveBeenCalledTimes(1);
    expect(setChecklist.mock.calls[0][0].items[0].completed).toBe(true);
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});
