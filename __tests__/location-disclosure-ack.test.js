// mobile #51 follow-up: Security N-1 / N-2 copy, Security L-1 (per-user acknowledgement in SecureStore,
// cleared on sign-out and wipe) and QA I-1 (a foreground-only user is not shown the disclosure again on
// every clock-in). Play: the disclosure still comes before any OS prompt not yet requested after it.
jest.unmock("../src/utils/locationDisclosure");
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const mockStore = new Map();
const mockSecure = { failGet: false };
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => { if (mockSecure.failGet) throw new Error("locked"); return mockStore.has(k) ? mockStore.get(k) : null; }),
  setItemAsync: jest.fn(async (k, v) => { mockStore.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockStore.delete(k); }),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("@/api/v1", () => ({ v1: { post: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })), get: jest.fn() } }));
jest.mock("@/utils/locationBatchBuffer", () => ({ sendLocationPoints: jest.fn(async () => ({ ok: true })), clearLocationBatches: jest.fn(async () => {}) }));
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
import * as SecureStore from "expo-secure-store";
import { useLocationTracking, __resetForegroundSenderForTests } from "../src/hooks/useLocationTracking";
import { __resetLocationDisclosureForTests, ensureLocationDisclosure, recordLocationDisclosureAck } from "../src/utils/locationDisclosure";
import {
  LOCATION_DISCLOSURE_ACK_KEY,
  hasLocationDisclosureAck,
  saveLocationDisclosureAck,
  clearLocationDisclosureAck,
} from "../src/utils/locationDisclosureAck";
import { LOCATION_DISCLOSURE_TITLE, LOCATION_DISCLOSURE_BODY } from "../src/constants/locationDisclosure";
import { LOCATION_HISTORY_DISCLOSURE } from "../src/constants/accountDeletion";
import { useAuthStore } from "../src/utils/auth/store";

const ROOT = path.join(__dirname, "..");
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
let alertSpy;
let order;
function grants({ fg = "undetermined", bg = "undetermined" } = {}) {
  Location.getForegroundPermissionsAsync.mockImplementation(async () => ({ status: fg }));
  Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: bg }));
}
const signIn = (id) => useAuthStore.getState().setAuth({ user: { id }, isAuthenticated: true });
const disclosureCalls = () => alertSpy.mock.calls.filter((c) => c[0] === LOCATION_DISCLOSURE_TITLE);
const answer = async (label) => {
  const calls = disclosureCalls();
  const btn = calls[calls.length - 1][2].find((b) => b.text === label);
  await act(async () => { btn.onPress(); await flush(20); });
};
function mountClockedIn() {
  function H() { useLocationTracking(null, true); return null; }
  let tree;
  return {
    mount: async () => { await act(async () => { tree = renderer.create(<H />); await flush(20); }); },
    unmount: () => act(() => tree.unmount()),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.clear();
  mockSecure.failGet = false;
  __resetLocationDisclosureForTests();
  __resetForegroundSenderForTests();
  useAuthStore.getState().clearAuth();
  order = [];
  Location.requestForegroundPermissionsAsync.mockImplementation(async () => { order.push("reqFg"); return { status: "granted" }; });
  Location.requestBackgroundPermissionsAsync.mockImplementation(async () => { order.push("reqBg"); return { status: "denied" }; });
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation((title) => { order.push("alert:" + title); });
});
afterEach(() => alertSpy.mockRestore());

describe("#51 Security N-1 / N-2: fixed disclosure text", () => {
  test("exact body", () => {
    expect(LOCATION_DISCLOSURE_BODY).toBe(
      "PRISM+ Technician collects your location in the background while you're clocked in, even when the app is closed or not in use, so your company's admins and dispatch team can see your position on the route. " +
      "They see it on a map in the PRISM+ web dashboard. " +
      "When a dispatcher opens your marker, an approximate location is sent to Google Maps to show the map. " +
      "Location is collected only between clock-in and clock-out. " +
      "A notification shows while location is tracked in the background. " +
      "Tracking stops when you clock out. " +
      LOCATION_HISTORY_DISCLOSURE,
    );
    expect(LOCATION_DISCLOSURE_BODY).not.toMatch(/your company's dispatch team/);
    expect(LOCATION_DISCLOSURE_BODY).not.toMatch(/while your location is being tracked/);
  });
});

describe("QA I-1: a foreground-only user is not shown the disclosure on every clock-in", () => {
  test("first clock-in: disclosure, Continue, both OS requests, then the ack is saved for this user", async () => {
    signIn("tech-1");
    grants({ fg: "undetermined", bg: "undetermined" });
    const h = mountClockedIn();
    await h.mount();
    expect(disclosureCalls()).toHaveLength(1);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    await answer("Continue");
    expect(order.indexOf("reqFg")).toBeGreaterThan(order.indexOf("alert:" + LOCATION_DISCLOSURE_TITLE));
    expect(order.indexOf("reqBg")).toBeGreaterThan(order.indexOf("reqFg"));
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(LOCATION_DISCLOSURE_ACK_KEY, JSON.stringify({ u: "tech-1" }), expect.any(Object));
    h.unmount();
  });

  // Security #65 (Grokbot ruling): flipped. A background OS prompt follows, so the disclosure comes first
  // again even though this user acknowledged it (it used to expect no disclosure, QA I-1).
  test("next session / clock-in with foreground only granted: disclosure shows before the background prompt, then tracking starts", async () => {
    signIn("tech-1");
    await saveLocationDisclosureAck("tech-1");
    grants({ fg: "granted", bg: "denied" });
    const h = mountClockedIn();
    await h.mount();
    expect(disclosureCalls()).toHaveLength(1);
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled(); // disclosure before the prompt
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    await answer("Continue");
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled(); // already granted: never re-asked
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  test("Not now saves no ack, so the disclosure shows again at the next clock-in", async () => {
    signIn("tech-1");
    grants({ fg: "granted", bg: "denied" });
    const h = mountClockedIn();
    await h.mount();
    await answer("Not now");
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(await hasLocationDisclosureAck("tech-1")).toBe(false);
    h.unmount();
  });

  test("foreground denied by the OS after Continue: background was never requested, so no ack", async () => {
    signIn("tech-1");
    grants();
    Location.requestForegroundPermissionsAsync.mockImplementation(async () => ({ status: "denied" }));
    const h = mountClockedIn();
    await h.mount();
    await answer("Continue");
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("Play: with an ack but the foreground grant revoked, the disclosure shows again before any OS prompt", async () => {
    signIn("tech-1");
    await saveLocationDisclosureAck("tech-1");
    grants({ fg: "denied", bg: "denied" });
    const h = mountClockedIn();
    await h.mount();
    expect(disclosureCalls()).toHaveLength(1);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    h.unmount();
  });
});

// Security #53 N-2: the ack belongs to the user who was current when the dialog opened.
describe("Security #53 N-2: the ack is saved for the user captured when the dialog opened", () => {
  test("the user changes while the dialog is open: the ack is saved for the original user only, none for the new one", async () => {
    grants({ fg: "granted", bg: "denied" });
    signIn("tech-1");
    const h = mountClockedIn();
    await h.mount();
    expect(disclosureCalls()).toHaveLength(1);
    signIn("tech-2"); // another user becomes current while the dialog is still open
    await answer("Continue");
    expect(await hasLocationDisclosureAck("tech-2")).toBe(false);
    expect(await hasLocationDisclosureAck("tech-1")).toBe(true);
    expect(mockStore.get(LOCATION_DISCLOSURE_ACK_KEY)).toBe(JSON.stringify({ u: "tech-1" }));
    h.unmount();
  });

  test("no user id when the dialog opened, a profile arrives while it is open: no ack is saved for anyone", async () => {
    grants({ fg: "granted", bg: "denied" });
    const h = mountClockedIn();
    await h.mount();
    expect(disclosureCalls()).toHaveLength(1);
    signIn("tech-2");
    await answer("Continue");
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(await hasLocationDisclosureAck("tech-2")).toBe(false);
    h.unmount();
  });

  test("recordLocationDisclosureAck saves against the id it is given, not the current user", async () => {
    signIn("tech-2");
    expect(await recordLocationDisclosureAck("tech-1")).toBe(true);
    expect(await hasLocationDisclosureAck("tech-1")).toBe(true);
    expect(await hasLocationDisclosureAck("tech-2")).toBe(false);
  });

  test("the hook captures the id before the dialog opens (source check)", () => {
    const hook = fs.readFileSync(path.join(ROOT, "src/hooks/useLocationTracking.js"), "utf8");
    const iCap = hook.indexOf("const ackUserId = captureLocationDisclosureUserId()");
    const iEnsure = hook.indexOf("await ensureLocationDisclosure()");
    expect(iCap).toBeGreaterThan(0);
    expect(iEnsure).toBeGreaterThan(iCap);
  });
});

describe("Security L-1: the acknowledgement is per user", () => {
  test("a second user on a shared phone sees the disclosure even with both OS grants held", async () => {
    await saveLocationDisclosureAck("tech-1");
    signIn("tech-2");
    grants({ fg: "granted", bg: "granted" });
    const p = ensureLocationDisclosure();
    await act(async () => { await flush(10); });
    expect(disclosureCalls()).toHaveLength(1);
    await answer("Continue");
    await expect(p).resolves.toBe(true);
  });

  test("an install that already holds both grants still shows it once to a signed-in user without an ack", async () => {
    signIn("tech-1");
    grants({ fg: "granted", bg: "granted" });
    const p = ensureLocationDisclosure();
    await act(async () => { await flush(10); });
    expect(disclosureCalls()).toHaveLength(1);
    await answer("Not now");
    await expect(p).resolves.toBe(false);
  });

  test("the same user with an ack and the grants held skips it", async () => {
    signIn(42);
    await recordLocationDisclosureAck("42");
    expect(mockStore.get(LOCATION_DISCLOSURE_ACK_KEY)).toBe(JSON.stringify({ u: "42" }));
    grants({ fg: "granted", bg: "granted" });
    await expect(ensureLocationDisclosure()).resolves.toBe(true);
    expect(disclosureCalls()).toHaveLength(0);
  });

  test("an unreadable or malformed ack fails toward showing the disclosure", async () => {
    signIn("tech-1");
    grants({ fg: "granted", bg: "denied" });
    mockStore.set(LOCATION_DISCLOSURE_ACK_KEY, "not json");
    expect(await hasLocationDisclosureAck("tech-1")).toBe(false);
    mockSecure.failGet = true;
    expect(await hasLocationDisclosureAck("tech-1")).toBe(false);
    ensureLocationDisclosure();
    await act(async () => { await flush(10); });
    expect(disclosureCalls()).toHaveLength(1);
  });

  // Security #53 L-1: with no user id known (cold start before /v1/me, or offline with /v1/me failing)
  // the disclosure is never skipped on OS grants alone, and nothing is stored without a user id.
  test("no user id known, both OS grants held: the disclosure is shown (fails closed) and no ack is saved", async () => {
    grants({ fg: "granted", bg: "granted" });
    const p = ensureLocationDisclosure();
    await act(async () => { await flush(10); });
    expect(disclosureCalls()).toHaveLength(1);
    await answer("Continue");
    await expect(p).resolves.toBe(true);
    expect(await recordLocationDisclosureAck(null)).toBe(false);
    expect(await recordLocationDisclosureAck(undefined)).toBe(false);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });

  test("no user id known: Not now resolves false, so the caller asks the OS for nothing", async () => {
    grants({ fg: "granted", bg: "granted" });
    const p = ensureLocationDisclosure();
    await act(async () => { await flush(10); });
    await answer("Not now");
    await expect(p).resolves.toBe(false);
  });

  test("a known user with an ack and both grants held skips; a known user without an ack is shown it", async () => {
    grants({ fg: "granted", bg: "granted" });
    await saveLocationDisclosureAck("tech-1");
    signIn("tech-1");
    await expect(ensureLocationDisclosure()).resolves.toBe(true);
    expect(disclosureCalls()).toHaveLength(0);
    signIn("tech-2");
    ensureLocationDisclosure();
    await act(async () => { await flush(10); });
    expect(disclosureCalls()).toHaveLength(1);
  });

  test("cold start: the hook with no user id and both grants held still shows the disclosure, then saves no ack", async () => {
    grants({ fg: "granted", bg: "granted" });
    const h = mountClockedIn();
    await h.mount();
    expect(disclosureCalls()).toHaveLength(1);
    await answer("Continue");
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("clearLocationDisclosureAck deletes the entry and never throws", async () => {
    await saveLocationDisclosureAck("tech-1");
    await clearLocationDisclosureAck();
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(LOCATION_DISCLOSURE_ACK_KEY, expect.any(Object));
    expect(await hasLocationDisclosureAck("tech-1")).toBe(false);
    SecureStore.deleteItemAsync.mockImplementationOnce(async () => { throw new Error("locked"); });
    await expect(clearLocationDisclosureAck()).resolves.toBe(false);
  });

  test("sign-out cleanup clears it", async () => {
    await saveLocationDisclosureAck("tech-1");
    const { clearUserDataOnSignOut } = require("../src/utils/signOutCleanup");
    await clearUserDataOnSignOut();
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(LOCATION_DISCLOSURE_ACK_KEY, expect.any(Object));
    expect(mockStore.has(LOCATION_DISCLOSURE_ACK_KEY)).toBe(false);
  });

  test("the account-deletion wipe clears it too (source check; the 9 named wipe steps are unchanged)", () => {
    const wipe = fs.readFileSync(path.join(ROOT, "src/utils/wipeLocalData.js"), "utf8");
    expect(wipe).toMatch(/await clearLocationDisclosureAck\(\);/);
    const steps = wipe.slice(wipe.indexOf("export const WIPE_STEPS"), wipe.indexOf("];", wipe.indexOf("export const WIPE_STEPS")));
    expect(steps).not.toMatch(/Disclosure/);
  });

  test("the hook saves the ack only right after the background request (source check)", () => {
    const hook = fs.readFileSync(path.join(ROOT, "src/hooks/useLocationTracking.js"), "utf8");
    const iBg = hook.indexOf("requestBackgroundPermissionsAsync()");
    const iAck = hook.indexOf("await recordLocationDisclosureAck(ackUserId)");
    expect(iBg).toBeGreaterThan(0);
    expect(iAck).toBeGreaterThan(iBg);
    // One call in the clock-in background step, one in the Settings flow; both after the background request.
    // Security #65 M-1 adds a third call: the clock-in background step saves the ack when background was
    // already granted and this user answered Continue on the disclosure.
    // Security #65 D-2 adds a fourth call: a Continue on a clock-in disclosure while the signed-in user
    // changed still records the ack for the user the dialog was opened for, and tracks nothing.
    // Follow-up D-4 adds a fifth call: a Continue on a Settings disclosure while the signed-in user changed
    // records the ack for the user the dialog was opened for, the same as clock-in.
    expect(hook.split("recordLocationDisclosureAck(").length - 1).toBe(5);
    // The same call text appears earlier, in the background-already-granted branch; check the one in the
    // branch that requests background.
    const iClockInAck = hook.indexOf("await recordLocationDisclosureAck(clockInAckUserRef.current.id)", iBg);
    expect(iClockInAck).toBeGreaterThan(iBg);
  });
});
