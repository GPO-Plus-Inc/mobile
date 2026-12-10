// QA B14 (stage readiness phase 2d): location history retention copy. Bryan's ruling: while the
// account is active, location history is kept for 1 year, then deleted (matches the web
// /delete-account page). No user-facing copy may say it has "no expiry".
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
import * as Location from "expo-location";
import { useLocationTracking } from "../src/hooks/useLocationTracking";
import { LOCATION_HISTORY_DISCLOSURE } from "../src/constants/accountDeletion";

const ROOT = path.join(__dirname, "..");
const RETENTION =
  "While your account is active, your location history is kept for 1 year, then deleted. It is also deleted when your account is deleted.";
const NO_EXPIRY = /no expiry|never expires|does not expire|indefinitely|forever/i;

async function requestWithHook() {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const ref = {};
  function H() { ref.v = useLocationTracking(null, false); return null; }
  let tree;
  await act(async () => { tree = renderer.create(<H />); });
  let granted;
  await act(async () => { granted = await ref.v.requestPermissions(); });
  act(() => tree.unmount());
  const calls = alert.mock.calls.slice();
  alert.mockRestore();
  return { granted, calls };
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(jsx?|tsx?|json)$/.test(e.name)) out.push(p);
  }
  return out;
}

beforeEach(() => jest.clearAllMocks());

describe("QA B14: location history is kept for 1 year", () => {
  test("LOCATION_HISTORY_DISCLOSURE (delete-account, account-deleted, location control) says 1 year", () => {
    expect(LOCATION_HISTORY_DISCLOSURE).toBe(RETENTION);
    expect(LOCATION_HISTORY_DISCLOSURE).toMatch(/kept for 1 year/);
    expect(LOCATION_HISTORY_DISCLOSURE).toMatch(/deleted when your account is deleted/);
    expect(LOCATION_HISTORY_DISCLOSURE).not.toMatch(NO_EXPIRY);
  });

  test("foreground permission denied: the alert says 1 year, not 'no expiry'", async () => {
    const { granted, calls } = await requestWithHook();
    expect(granted).toBe(false);
    expect(calls).toHaveLength(1);
    const [title, body, buttons] = calls[0];
    expect(title).toBe("Location Permission Required");
    expect(body).toMatch(/^This app needs location access to track your position /);
    expect(body.endsWith(` ${RETENTION}`)).toBe(true);
    expect(body).not.toMatch(NO_EXPIRY);
    expect(buttons).toEqual([{ text: "OK" }]);
  });

  test("background permission denied: the 'Always' alert says 1 year, not 'no expiry'", async () => {
    Location.requestForegroundPermissionsAsync.mockResolvedValueOnce({ status: "granted" });
    const { granted, calls } = await requestWithHook();
    expect(granted).toBe(true);
    const bg = calls.find((c) => c[0] === "Background Location");
    expect(bg).toBeDefined();
    expect(bg[1]).toMatch(/allow location access "Always"/);
    expect(bg[1].endsWith(` ${RETENTION}`)).toBe(true);
    expect(bg[1]).not.toMatch(NO_EXPIRY);
  });

  test("no app source, route or config says location history has no expiry", () => {
    const files = [
      ...walk(path.join(ROOT, "src")),
      path.join(ROOT, "app.json"),
      path.join(ROOT, "index.tsx"),
      path.join(ROOT, "index.web.tsx"),
    ].filter((f) => fs.existsSync(f));
    expect(files.length).toBeGreaterThan(20);
    const hits = files.filter((f) => /no expiry/i.test(fs.readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
    const hook = fs.readFileSync(path.join(ROOT, "src/hooks/useLocationTracking.js"), "utf8");
    expect(hook.split(RETENTION).length - 1).toBe(2);
  });
});
