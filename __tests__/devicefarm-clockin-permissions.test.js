// Device Farm vc7 fix (item 2): clock-in asks for foreground location only; background location is asked
// separately afterwards, behind the existing disclosure; the notification prompt is asked once per install;
// permissions already granted or permanently denied are not asked again.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const mockSecure = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockSecure.has(k) ? mockSecure.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecure.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecure.delete(k); }),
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
jest.unmock("../src/utils/locationDisclosure");

import React from "react";
import fs from "fs";
import path from "path";
import renderer, { act } from "react-test-renderer";
import { Alert, PermissionsAndroid, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { useLocationTracking, __resetForegroundSenderForTests } from "../src/hooks/useLocationTracking";
import { __resetLocationDisclosureForTests } from "../src/utils/locationDisclosure";
import { LOCATION_DISCLOSURE_TITLE } from "../src/constants/locationDisclosure";
import { NOTIFICATION_ASKED_FLAG } from "../src/utils/notificationPermissionAsked";
import { saveLocationDisclosureAck, hasLocationDisclosureAck } from "../src/utils/locationDisclosureAck";
import { useAuthStore } from "../src/utils/auth/store";

const flush = async (n = 30) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
let alertSpy;
let order;
let notifRequest;
let restore = [];

// fg/bg: { status, canAskAgain }
function grants({ fg = { status: "undetermined" }, bg = { status: "undetermined" } } = {}) {
  const state = { fg: { ...fg }, bg: { ...bg } };
  Location.getForegroundPermissionsAsync.mockImplementation(async () => ({ ...state.fg }));
  Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ ...state.bg }));
  Location.requestForegroundPermissionsAsync.mockImplementation(async () => { order.push("reqFg"); state.fg = { status: "granted", canAskAgain: true }; return { ...state.fg }; });
  Location.requestBackgroundPermissionsAsync.mockImplementation(async () => { order.push("reqBg"); state.bg = { status: "granted", canAskAgain: true }; return { ...state.bg }; });
  return state;
}

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockSecure.clear();
  __resetLocationDisclosureForTests();
  __resetForegroundSenderForTests();
  useAuthStore.getState().setAuth({ user: { id: "tech-1" }, isAuthenticated: true });
  order = [];
  restore.push(jest.replaceProperty(Platform, "OS", "android"));
  jest.spyOn(Platform, "Version", "get").mockReturnValue(34);
  jest.spyOn(PermissionsAndroid, "check").mockImplementation(async () => false);
  notifRequest = jest.spyOn(PermissionsAndroid, "request").mockImplementation(async () => { order.push("reqNotif"); return PermissionsAndroid.RESULTS.GRANTED; });
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation((title) => { order.push("alert:" + title); });
});
afterEach(() => {
  alertSpy.mockRestore();
  restore.forEach((r) => r.restore());
  restore = [];
});

const disclosures = () => alertSpy.mock.calls.filter((c) => c[0] === LOCATION_DISCLOSURE_TITLE);
const answer = async (label) => {
  const calls = disclosures();
  const btn = calls[calls.length - 1][2].find((b) => b.text === label);
  await act(async () => { btn.onPress(); await flush(); });
};

function mount(enabled = true) {
  const ref = {};
  function H({ on }) { ref.v = useLocationTracking(null, on); return null; }
  let tree;
  return {
    ref,
    mount: async () => { await act(async () => { tree = renderer.create(React.createElement(H, { on: enabled })); await flush(); }); },
    set: async (on) => { await act(async () => { tree.update(React.createElement(H, { on })); await flush(); }); },
    unmount: () => act(() => tree.unmount()),
  };
}

describe("clock-in permission prompts", () => {
  test("disclosure first, then foreground; background waits for the separate step after tracking starts", async () => {
    grants();
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(1);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled(); // disclosure before the first prompt
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    await answer("Continue");
    expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(order.indexOf("alert:" + LOCATION_DISCLOSURE_TITLE)).toBeLessThan(order.indexOf("reqFg"));
    expect(disclosures()).toHaveLength(1); // not shown again for the background step
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    expect(notifRequest).toHaveBeenCalledTimes(1);
    expect(Location.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(order.indexOf("alert:" + LOCATION_DISCLOSURE_TITLE)).toBeLessThan(order.indexOf("reqBg"));
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1); // background-while-clocked-in kept
    h.unmount();
  });

  test("Not now on the disclosure: the OS is asked for nothing (no foreground, background or notification prompt) and tracking does not start", async () => {
    grants();
    const h = mount(true);
    await h.mount();
    await answer("Not now");
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(notifRequest).not.toHaveBeenCalled();
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(h.ref.v.isTracking).toBe(false);
    h.unmount();
  });

  test("already granted and this user acknowledged: clock-in asks for nothing and shows no disclosure", async () => {
    await saveLocationDisclosureAck("tech-1");
    grants({ fg: { status: "granted" }, bg: { status: "granted" } });
    PermissionsAndroid.check.mockImplementation(async () => true);
    const h = mount(true);
    await h.mount();
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(notifRequest).not.toHaveBeenCalled();
    expect(disclosures()).toHaveLength(0);
    h.unmount();
  });

  test("permanently denied foreground: disclosure first, then no OS prompt and no alert loop", async () => {
    grants({ fg: { status: "denied", canAskAgain: false } });
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(1);
    await answer("Continue");
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(disclosures()).toHaveLength(1);
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("permanently denied background: disclosure first (background not granted), then no background prompt; foreground tracking runs", async () => {
    grants({ fg: { status: "granted" }, bg: { status: "denied", canAskAgain: false } });
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(1);
    await answer("Continue");
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  test("notification permission is asked once per install, not again on the next clock-in", async () => {
    await saveLocationDisclosureAck("tech-1");
    grants({ fg: { status: "granted" }, bg: { status: "granted" } });
    notifRequest.mockImplementation(async () => { order.push("reqNotif"); return PermissionsAndroid.RESULTS.DENIED; });
    const h = mount(true);
    await h.mount();
    expect(notifRequest).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(NOTIFICATION_ASKED_FLAG)).toBe("1");
    await h.set(false);
    await h.set(true);
    expect(notifRequest).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  test("notification permission denied earlier (flag saved): a new clock-in does not ask again", async () => {
    await AsyncStorage.setItem(NOTIFICATION_ASKED_FLAG, "1");
    grants();
    const h = mount(true);
    await h.mount();
    await answer("Continue");
    expect(notifRequest).not.toHaveBeenCalled();
    expect(Location.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(1);
    h.unmount();
  });
});

test("source: notification permission uses PermissionsAndroid only; expo-notifications is not used", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/utils/notificationPermission.js"), "utf8");
  expect(src).toMatch(/PermissionsAndroid\.request/);
  expect(src).not.toMatch(/from "expo-notifications"/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));
  expect(pkg.dependencies["expo-notifications"]).toBeUndefined();
});

// Security #65 M-1 and Grokbot's disclosure ruling: at clock-in the disclosure shows when EITHER the
// current user has not acknowledged it, OR an OS location prompt is about to follow.
describe("Security #65: clock-in disclosure is per user and comes before any OS location prompt", () => {
  const signIn = (id) => useAuthStore.getState().setAuth({ user: { id }, isAuthenticated: true });

  test("a second user with both grants already held sees the disclosure, and nothing is tracked until Continue", async () => {
    await saveLocationDisclosureAck("tech-1");
    signIn("tech-2");
    grants({ fg: { status: "granted" }, bg: { status: "granted" } });
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(1);
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(Location.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(h.ref.v.isTracking).toBe(false);
    await answer("Continue");
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    expect(await hasLocationDisclosureAck("tech-2")).toBe(true);
    h.unmount();
  });

  test("a second user with both grants held: Not now tracks nothing", async () => {
    await saveLocationDisclosureAck("tech-1");
    signIn("tech-2");
    grants({ fg: { status: "granted" }, bg: { status: "granted" } });
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(1);
    await answer("Not now");
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(Location.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(await hasLocationDisclosureAck("tech-2")).toBe(false);
    h.unmount();
  });

  test("signed-in user without an ack, both grants held: the disclosure shows", async () => {
    grants({ fg: { status: "granted" }, bg: { status: "granted" } });
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(1);
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    await answer("Continue");
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  for (const fgStatus of ["undetermined", "denied"]) {
    test(`background granted while foreground is ${fgStatus}: the disclosure comes before the foreground prompt`, async () => {
      await saveLocationDisclosureAck("tech-1");
      grants({ fg: { status: fgStatus, canAskAgain: true }, bg: { status: "granted" } });
      const h = mount(true);
      await h.mount();
      expect(disclosures()).toHaveLength(1);
      expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
      expect(Location.watchPositionAsync).not.toHaveBeenCalled();
      await answer("Continue");
      expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
      expect(order.indexOf("alert:" + LOCATION_DISCLOSURE_TITLE)).toBeLessThan(order.indexOf("reqFg"));
      expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
      h.unmount();
    });
  }

  test("acknowledged user, foreground granted, background not granted: the disclosure shows again because a background prompt follows", async () => {
    await saveLocationDisclosureAck("tech-1");
    grants({ fg: { status: "granted" }, bg: { status: "denied", canAskAgain: true } });
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(1);
    await answer("Continue");
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(order.indexOf("alert:" + LOCATION_DISCLOSURE_TITLE)).toBeLessThan(order.indexOf("reqBg"));
    h.unmount();
  });

  test("acknowledged user, foreground granted, background permanently denied: no OS prompt follows, so no disclosure", async () => {
    await saveLocationDisclosureAck("tech-1");
    grants({ fg: { status: "granted" }, bg: { status: "denied", canAskAgain: false } });
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(0);
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  test("acknowledged user, both grants held: skipped on the next clock-in too (ack saved after Continue)", async () => {
    grants({ fg: { status: "granted" }, bg: { status: "granted" } });
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(1);
    await answer("Continue");
    expect(await hasLocationDisclosureAck("tech-1")).toBe(true);
    await h.set(false);
    await h.set(true);
    expect(disclosures()).toHaveLength(1);
    h.unmount();
  });
});

// Security #65 N-1 / QA Low: Settings uses the same once-per-install notification flag.
describe("Security #65 N-1: Settings notification request respects the once-per-install flag", () => {
  test("Settings after a denial at clock-in does not ask for notifications again", async () => {
    grants({ fg: { status: "granted" }, bg: { status: "granted" } });
    notifRequest.mockImplementation(async () => { order.push("reqNotif"); return PermissionsAndroid.RESULTS.DENIED; });
    const h = mount(true);
    await h.mount();
    await answer("Continue"); // tech-1 has no ack yet, both grants held
    expect(notifRequest).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(NOTIFICATION_ASKED_FLAG)).toBe("1");
    await act(async () => { await h.ref.v.requestPermissions(); await flush(); });
    expect(notifRequest).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  test("Settings asks once when notifications were never asked, then not again", async () => {
    await saveLocationDisclosureAck("tech-1");
    grants({ fg: { status: "granted" }, bg: { status: "granted" } });
    notifRequest.mockImplementation(async () => { order.push("reqNotif"); return PermissionsAndroid.RESULTS.DENIED; });
    const h = mount(false);
    await h.mount();
    await act(async () => { await h.ref.v.requestPermissions(); await flush(); });
    expect(notifRequest).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(NOTIFICATION_ASKED_FLAG)).toBe("1");
    await act(async () => { await h.ref.v.requestPermissions(); await flush(); });
    expect(notifRequest).toHaveBeenCalledTimes(1);
    h.unmount();
  });
});

// QA #65 M-2: the tabs layout stays mounted across clock-out and clock-in, and hasPermission never went
// back to false, so later clock-ins in the same mount skipped the disclosure rule.
describe("QA #65 M-2: the disclosure rule runs on every clock-in in the same mount", () => {
  const signIn = (id) => useAuthStore.getState().setAuth({ user: { id }, isAuthenticated: true });

  test("second clock-in in the same mount: acknowledged user, background denied but askable, disclosure shows before the OS prompt", async () => {
    await saveLocationDisclosureAck("tech-1");
    const state = grants({ fg: { status: "granted" }, bg: { status: "denied", canAskAgain: true } });
    // The user does not grant background, so the prompt can follow again on the next clock-in.
    Location.requestBackgroundPermissionsAsync.mockImplementation(async () => { order.push("reqBg"); return { ...state.bg }; });
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(1); // first clock-in
    await answer("Continue");
    expect(Location.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);

    await h.set(false); // clock out, same mount
    order = [];
    await h.set(true); // second clock-in
    expect(disclosures()).toHaveLength(2);
    expect(Location.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(1); // not before the disclosure
    await answer("Continue");
    expect(Location.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(2);
    expect(order.indexOf("alert:" + LOCATION_DISCLOSURE_TITLE)).toBeLessThan(order.indexOf("reqBg"));
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("second clock-in in the same mount: Not now on the second disclosure asks the OS for nothing", async () => {
    await saveLocationDisclosureAck("tech-1");
    const state = grants({ fg: { status: "granted" }, bg: { status: "denied", canAskAgain: true } });
    Location.requestBackgroundPermissionsAsync.mockImplementation(async () => { order.push("reqBg"); return { ...state.bg }; });
    const h = mount(true);
    await h.mount();
    await answer("Continue");
    await h.set(false);
    await h.set(true);
    expect(disclosures()).toHaveLength(2);
    await answer("Not now");
    expect(Location.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(h.ref.v.isTracking).toBe(false);
    h.unmount();
  });

  test("user switch without an unmount: tech-1 acknowledged, clocked in and out, then tech-2 sees the disclosure and nothing is tracked until Continue", async () => {
    await saveLocationDisclosureAck("tech-1");
    grants({ fg: { status: "granted" }, bg: { status: "granted" } });
    const h = mount(true);
    await h.mount();
    expect(disclosures()).toHaveLength(0); // tech-1 acknowledged, nothing to prompt
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    await h.set(false);

    await act(async () => { signIn("tech-2"); await flush(); });
    await h.set(true);
    expect(disclosures()).toHaveLength(1);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1); // no new watch before Continue
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1); // none from tech-2 yet
    expect(h.ref.v.isTracking).toBe(false);
    await answer("Continue");
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(2);
    expect(await hasLocationDisclosureAck("tech-2")).toBe(true);
    h.unmount();
  });

  test("sign-out and tech-2 sign-in without an unmount: tech-2 sees the disclosure, and Not now tracks nothing", async () => {
    await saveLocationDisclosureAck("tech-1");
    grants({ fg: { status: "granted" }, bg: { status: "granted" } });
    const h = mount(true);
    await h.mount();
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    await h.set(false);
    await act(async () => { useAuthStore.getState().clearAuth(); await flush(); });
    await act(async () => { signIn("tech-2"); await flush(); });
    await h.set(true);
    expect(disclosures()).toHaveLength(1);
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    await answer("Not now");
    expect(Location.watchPositionAsync).toHaveBeenCalledTimes(1);
    expect(h.ref.v.isTracking).toBe(false);
    h.unmount();
  });
});
