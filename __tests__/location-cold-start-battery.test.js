// QA-B1: the auto-start effect must wait for the saved location settings, so a cold start with Low Battery
// Mode saved samples at Balanced (2 min / 50 m foreground, 5 min / 100 m background) and never at High first.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5 },
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: {} })),
}));

import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { useLocationTracking } from "../src/hooks/useLocationTracking";

const LOW_FG = { accuracy: 3, timeInterval: 120000, distanceInterval: 50 };
const HIGH_FG = { accuracy: 4, timeInterval: 30000, distanceInterval: 10 };

// AsyncStorage's jest mock is already a jest.fn, so spyOn would not undo an override: restore it by hand.
const realGetItem = AsyncStorage.getItem.getMockImplementation();
beforeEach(async () => {
  AsyncStorage.getItem.mockImplementation(realGetItem);
  await AsyncStorage.clear();
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { AsyncStorage.getItem.mockImplementation(realGetItem); jest.restoreAllMocks(); });

const flush = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
async function mount(enabled = true) {
  const ref = {};
  function H() { ref.v = useLocationTracking("job-1", enabled); return null; }
  let tree;
  await act(async () => { tree = renderer.create(<H />); });
  await act(async () => { await flush(); });
  return { ref, unmount: () => act(() => tree.unmount()) };
}

test("Low Battery Mode saved: the FIRST watch is Balanced 2 min / 50 m, background Balanced 5 min / 100 m, and there is only one start", async () => {
  await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: true }));
  const { ref, unmount } = await mount();
  expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
  expect(Location.watchPositionAsync.mock.calls[0][0]).toEqual(LOW_FG);
  expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
  expect(Location.startLocationUpdatesAsync.mock.calls[0][1]).toMatchObject({ accuracy: 3, timeInterval: 300000, distanceInterval: 100 });
  expect(ref.v.batteryMode).toBe(true);
  expect(ref.v.isTracking).toBe(true);
  unmount();
});

test("nothing starts until the saved settings have loaded", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  AsyncStorage.getItem.mockImplementation(async (k) => {
    await gate;
    return k === "locationSettings" ? JSON.stringify({ lowBatteryMode: true }) : null;
  });
  const { ref, unmount } = await mount();
  expect(Location.watchPositionAsync).not.toHaveBeenCalled();
  expect(Location.startLocationUpdatesAsync).not.toHaveBeenCalled();
  expect(ref.v.isTracking).toBe(false);
  await act(async () => { release(); await flush(); });
  expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
  expect(Location.watchPositionAsync.mock.calls[0][0]).toEqual(LOW_FG);
  unmount();
});

test("normal mode (nothing saved, or the switch off) still starts at High 30 s / 10 m after the load", async () => {
  let m = await mount();
  expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
  expect(Location.watchPositionAsync.mock.calls[0][0]).toEqual(HIGH_FG);
  m.unmount();
  Location.watchPositionAsync.mockClear();
  await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: false }));
  m = await mount();
  expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
  expect(Location.watchPositionAsync.mock.calls[0][0]).toEqual(HIGH_FG);
  m.unmount();
});

test("unreadable settings do not block tracking: it starts with the defaults", async () => {
  AsyncStorage.getItem.mockRejectedValue(new Error("storage down"));
  const { ref, unmount } = await mount();
  expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
  expect(Location.watchPositionAsync.mock.calls[0][0]).toEqual(HIGH_FG);
  expect(ref.v.isTracking).toBe(true);
  unmount();
});

test("tracking not enabled: no start, before or after the load", async () => {
  await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: true }));
  const { ref, unmount } = await mount(false);
  expect(Location.watchPositionAsync).not.toHaveBeenCalled();
  expect(ref.v.isTracking).toBe(false);
  unmount();
});

test("manual override saved: still no auto-start", async () => {
  await AsyncStorage.setItem("locationSettings", JSON.stringify({ manualControlEnabled: true, lowBatteryMode: true }));
  const { unmount } = await mount();
  expect(Location.watchPositionAsync).not.toHaveBeenCalled();
  unmount();
});
