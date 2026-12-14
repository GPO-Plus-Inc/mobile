// Device Farm vc7 fix (item 2): clock-in asks for foreground location only; background location is asked
// separately afterwards, behind the existing disclosure; the notification prompt is asked once per install;
// permissions already granted or permanently denied are not asked again.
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

  test("already granted: clock-in asks for nothing and shows no disclosure", async () => {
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
