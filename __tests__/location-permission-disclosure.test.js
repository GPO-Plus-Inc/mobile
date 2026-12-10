// Grokbot ruling, Dec 7: the location permission alert must match what the app does. Location is shared
// while the user is clocked in (with or without a job), so it no longer says "during jobs".
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3, High: 4 },
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
}));

import React from "react";
import fs from "fs";
import path from "path";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { useLocationTracking } from "../src/hooks/useLocationTracking";

const NEW_TEXT =
  "This app needs location access to track your position while you're clocked in. While your account is active, your location history is kept for 1 year, then deleted. It is also deleted when your account is deleted.";

test("a denied permission shows the clocked-in disclosure, not 'during jobs'", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const ref = {};
  function H() { ref.v = useLocationTracking(null, false); return null; }
  let tree;
  await act(async () => { tree = renderer.create(<H />); });
  let granted;
  await act(async () => { granted = await ref.v.requestPermissions(); });
  expect(granted).toBe(false);
  expect(alert).toHaveBeenCalledWith("Location Permission Required", NEW_TEXT, [{ text: "OK" }]);
  act(() => tree.unmount());
  alert.mockRestore();
});

test("no app-code location disclosure says 'during jobs' any more", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/hooks/useLocationTracking.js"), "utf8");
  expect(src).not.toMatch(/during jobs/);
  expect(src).toContain(NEW_TEXT);
});
