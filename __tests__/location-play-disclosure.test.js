// Play background-location policy: an in-app disclosure is shown before the first OS location prompt
// on the clock-in path. Continue goes on to the prompts; Not now asks the OS for nothing and leaves
// clock-in alone; already granted (foreground + background) skips the disclosure.
jest.unmock("../src/utils/locationDisclosure");
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("@/api/v1", () => ({ v1: { post: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })), get: jest.fn() } }));
jest.mock("@/utils/locationBatchBuffer", () => ({ sendLocationPoints: jest.fn(async () => ({ ok: true })) }));
jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3, High: 4 },
  getForegroundPermissionsAsync: jest.fn(),
  getBackgroundPermissionsAsync: jest.fn(),
  requestForegroundPermissionsAsync: jest.fn(),
  requestBackgroundPermissionsAsync: jest.fn(),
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
import { useLocationTracking, __resetForegroundSenderForTests } from "../src/hooks/useLocationTracking";
import { __resetLocationDisclosureForTests, ensureLocationDisclosure } from "../src/utils/locationDisclosure";
import {
  LOCATION_DISCLOSURE_TITLE,
  LOCATION_DISCLOSURE_BODY,
  LOCATION_DISCLOSURE_CONTINUE,
  LOCATION_DISCLOSURE_NOT_NOW,
} from "../src/constants/locationDisclosure";
import { LOCATION_HISTORY_DISCLOSURE } from "../src/constants/accountDeletion";

const flush = async (n = 6) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

let alertSpy;
let order;
function grants({ fg = "undetermined", bg = "undetermined" } = {}) {
  Location.getForegroundPermissionsAsync.mockImplementation(async () => { order.push("getFg"); return { status: fg }; });
  Location.getBackgroundPermissionsAsync.mockImplementation(async () => { order.push("getBg"); return { status: bg }; });
}

beforeEach(() => {
  jest.clearAllMocks();
  __resetLocationDisclosureForTests();
  __resetForegroundSenderForTests();
  order = [];
  Location.requestForegroundPermissionsAsync.mockImplementation(async () => { order.push("reqFg"); return { status: "granted" }; });
  Location.requestBackgroundPermissionsAsync.mockImplementation(async () => { order.push("reqBg"); return { status: "granted" }; });
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation((title) => { order.push("alert:" + title); });
});
afterEach(() => alertSpy.mockRestore());

const disclosureCall = () => alertSpy.mock.calls.find((c) => c[0] === LOCATION_DISCLOSURE_TITLE);
const press = async (label) => {
  const btn = disclosureCall()[2].find((b) => b.text === label);
  await act(async () => { btn.onPress(); await flush(); });
};

function mountClockedIn(enabled = true) {
  const ref = {};
  function H({ on }) { ref.v = useLocationTracking(null, on); return null; }
  let tree;
  return { ref, mount: async () => { await act(async () => { tree = renderer.create(<H on={enabled} />); await flush(); }); },
    set: async (on) => { await act(async () => { tree.update(<H on={on} />); await flush(); }); },
    unmount: () => act(() => tree.unmount()) };
}

describe("disclosure copy", () => {
  test("fixed strings, consistent with the approved copy", () => {
    expect(LOCATION_DISCLOSURE_TITLE).toBe("Location use while you're clocked in");
    expect(LOCATION_DISCLOSURE_BODY).toContain("while you're clocked in");
    expect(LOCATION_DISCLOSURE_BODY).toContain("collects your location in the background while you're clocked in, even when the app is closed or not in use");
    expect(LOCATION_DISCLOSURE_BODY).toContain("only between clock-in and clock-out");
    expect(LOCATION_DISCLOSURE_BODY).toContain("so your company's admins and dispatch team can see your position on the route"); // #51 Security N-1
    expect(LOCATION_DISCLOSURE_BODY).toContain("see your position on the route. They see it on a map in the PRISM+ web dashboard. When a dispatcher opens your marker, an approximate location is sent to Google Maps to show the map. Location is collected only"); // #113 Security L-2, #55 N-1
    expect(LOCATION_DISCLOSURE_BODY).not.toContain("which uses Google Maps");
    expect(LOCATION_DISCLOSURE_BODY).toContain("A notification shows while location is tracked in the background."); // #51 Security N-2
    expect(LOCATION_DISCLOSURE_BODY).toContain("Tracking stops when you clock out.");
    expect(LOCATION_DISCLOSURE_BODY.endsWith(LOCATION_HISTORY_DISCLOSURE)).toBe(true);
    expect(LOCATION_DISCLOSURE_BODY).toContain("kept for 1 year");
    expect(LOCATION_DISCLOSURE_CONTINUE).toBe("Continue");
    expect(LOCATION_DISCLOSURE_NOT_NOW).toBe("Not now");
  });
});

describe("clock-in path", () => {
  test("the disclosure shows before requestForegroundPermissionsAsync", async () => {
    grants();
    const h = mountClockedIn(true);
    await h.mount();
    expect(disclosureCall()).toBeTruthy();
    expect(disclosureCall()[1]).toBe(LOCATION_DISCLOSURE_BODY);
    expect(disclosureCall()[2].map((b) => b.text)).toEqual(["Not now", "Continue"]);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("Continue goes on to the OS prompts and starts tracking", async () => {
    grants();
    const h = mountClockedIn(true);
    await h.mount();
    await press("Continue");
    await act(async () => { await flush(20); });
    const iAlert = order.indexOf("alert:" + LOCATION_DISCLOSURE_TITLE);
    const iFg = order.indexOf("reqFg");
    const iBg = order.indexOf("reqBg");
    expect(iAlert).toBeGreaterThanOrEqual(0);
    expect(iFg).toBeGreaterThan(iAlert);
    expect(iBg).toBeGreaterThan(iFg);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  test("Not now asks the OS for nothing, shows no other alert, and is not re-asked until the next clock-in", async () => {
    grants();
    const h = mountClockedIn(true);
    await h.mount();
    await press("Not now");
    await act(async () => { await flush(20); });
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(Location.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1); // the disclosure only, no "permission required" alert
    expect(h.ref.v.isTracking).toBe(false);
    expect(h.ref.v.trackingState).toBe("idle");
    expect(h.ref.v.error).toBe(null);
    // a re-render while still clocked in does not nag again
    await h.set(true);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    // clock out, clock in again: the disclosure shows again
    await h.set(false);
    await h.set(true);
    expect(alertSpy).toHaveBeenCalledTimes(2);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  // QA 0042 (mobile #51): a plain re-render with the same props does not re-run the auto-start effect,
  // so the re-render check above cannot catch a missing "declined" guard. A retry tick does re-run it.
  test("Not now: a retry tick while still clocked in does not show the disclosure again", async () => {
    grants();
    const h = mountClockedIn(true);
    await h.mount();
    await press("Not now");
    await act(async () => { await flush(20); });
    expect(alertSpy).toHaveBeenCalledTimes(1);
    await act(async () => { await h.ref.v.retryTracking(); await flush(20); });
    await act(async () => { await h.ref.v.retryTracking(); await flush(20); });
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(h.ref.v.isTracking).toBe(false);
    await h.set(false);
    await h.set(true);
    expect(alertSpy).toHaveBeenCalledTimes(2); // next clock-in asks again
    h.unmount();
  });

  test("Continue, then the OS denies foreground: the existing permission alert follows, no background prompt, tracking idle", async () => {
    grants();
    Location.requestForegroundPermissionsAsync.mockImplementation(async () => { order.push("reqFg"); return { status: "denied" }; });
    const h = mountClockedIn(true);
    await h.mount();
    await press("Continue");
    await act(async () => { await flush(20); });
    const titles = alertSpy.mock.calls.map((c) => c[0]);
    expect(titles).toEqual([LOCATION_DISCLOSURE_TITLE, "Location Permission Required"]);
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(h.ref.v.isTracking).toBe(false);
    h.unmount();
  });

  test("Continue, foreground granted, background denied or blocked: background alert, foreground tracking still starts", async () => {
    grants();
    Location.requestBackgroundPermissionsAsync.mockImplementation(async () => { order.push("reqBg"); return { status: "denied" }; });
    const h = mountClockedIn(true);
    await h.mount();
    await press("Continue");
    await act(async () => { await flush(20); });
    const titles = alertSpy.mock.calls.map((c) => c[0]);
    expect(titles).toEqual([LOCATION_DISCLOSURE_TITLE, "Background Location"]);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  test("dismissing the dialog counts as Not now", async () => {
    grants();
    const h = mountClockedIn(true);
    await h.mount();
    await act(async () => { disclosureCall()[3].onDismiss(); await flush(20); });
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  // Security #53 L-1: with no user id known (no signed-in profile loaded) the OS grants alone never skip
  // the disclosure. The per-user skip (known user with an ack) is covered in location-disclosure-ack.test.js.
  test("shown even when foreground and background are already granted, if no user id is known (Security #53 L-1)", async () => {
    grants({ fg: "granted", bg: "granted" });
    const h = mountClockedIn(true);
    await h.mount();
    await act(async () => { await flush(20); });
    expect(disclosureCall()).toBeDefined();
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(Location.startLocationUpdatesAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("shown when only foreground is granted (background still to ask)", async () => {
    grants({ fg: "granted", bg: "denied" });
    const h = mountClockedIn(true);
    await h.mount();
    expect(disclosureCall()).toBeTruthy();
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("not clocked in: no disclosure, no prompts", async () => {
    grants();
    const h = mountClockedIn(false);
    await h.mount();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    h.unmount();
  });
});

describe("manual request (Settings)", () => {
  test("Not now returns false with no OS prompt; Continue returns the grant", async () => {
    grants();
    const h = mountClockedIn(false);
    await h.mount();
    let p;
    await act(async () => { p = h.ref.v.requestPermissions(); await flush(); });
    await press("Not now");
    await expect(p).resolves.toBe(false);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    await act(async () => { p = h.ref.v.requestPermissions(); await flush(); });
    expect(alertSpy).toHaveBeenCalledTimes(2); // Settings always shows it again
    await act(async () => { alertSpy.mock.calls[1][2].find((b) => b.text === "Continue").onPress(); await flush(); });
    await expect(p).resolves.toBe(true);
    expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  test("two callers at once share one dialog", async () => {
    grants();
    const a = ensureLocationDisclosure();
    const b = ensureLocationDisclosure();
    await flush(10);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    disclosureCall()[2].find((x) => x.text === "Continue").onPress();
    await expect(a).resolves.toBe(true);
    await expect(b).resolves.toBe(true);
  });
});

test("source: clock-in code neither imports the location hook nor the disclosure (clock-in cannot be gated on it)", () => {
  const root = path.join(__dirname, "..");
  for (const rel of ["src/hooks/useTimeTracking.js", "src/hooks/useJobActions.js", "src/utils/workSession.js", "src/utils/clockInPrompt.js"]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    expect([rel, /useLocationTracking|locationDisclosure/.test(src)]).toEqual([rel, false]);
  }
});

test("source: the disclosure runs before the first OS prompt, plain JS only", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/hooks/useLocationTracking.js"), "utf8");
  // The foreground OS request lives in ensureForegroundPermission; on the clock-in path the disclosure
  // call comes before that helper is used.
  const clockIn = src.slice(src.indexOf("// Clock-in: disclosure first"));
  const iDisc = clockIn.indexOf("await ensureLocationDisclosure()");
  expect(iDisc).toBeGreaterThan(0);
  expect(iDisc).toBeLessThan(clockIn.indexOf("await ensureForegroundPermission(stale)"));
  expect(src.indexOf("Location.requestForegroundPermissionsAsync()", src.indexOf("const ensureForegroundPermission"))).toBeGreaterThan(0);
  const util = fs.readFileSync(path.join(__dirname, "../src/utils/locationDisclosure.js"), "utf8");
  expect(util).not.toMatch(/requireNativeModule|NativeModules/);
  expect(util).not.toMatch(/request(Foreground|Background)PermissionsAsync/);
});

// Security #55 N-2 (copy only): the background-denied alert says why "Always" is asked, without "track your progress".
describe("background-denied alert copy (#55 N-2)", () => {
  it("uses the clocked-in wording and keeps the 1-year retention sentence", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../src/hooks/useLocationTracking.js"), "utf8");
    expect(src).toContain("To keep sharing your location while you\\'re clocked in and the app is in the background, allow location access \"Always\". While your account is active, your location history is kept for 1 year, then deleted.");
    expect(src).not.toMatch(/track your progress/);
  });
});
