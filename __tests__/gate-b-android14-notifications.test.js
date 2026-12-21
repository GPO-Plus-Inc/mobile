// Gate B (Android 14, vc4) findings: F-1 POST_NOTIFICATIONS (manifest + runtime request in the disclosure flow),
// F-2 Settings permission status, F-3 GPS badge, F-4 first-launch wording + user name, #54 I-1 lunch/break keys.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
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
jest.mock("expo-router", () => {
  const params = {};
  return { router: { replace: jest.fn(), push: jest.fn() }, useLocalSearchParams: () => params, __params: params };
});
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@/utils/auth/useAuth", () => ({ useAuth: () => ({ signOut: jest.fn() }) }));

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, Linking, PermissionsAndroid, Platform, Text } from "react-native";
import * as Location from "expo-location";
import * as ExpoRouter from "expo-router";
import { useLocationTracking } from "../src/hooks/useLocationTracking";
import { ensureLocationDisclosure } from "../src/utils/locationDisclosure";
import {
  NOTIFICATION_PERMISSION,
  NOTIFICATIONS_OFF_TITLE,
  NOTIFICATIONS_OFF_BODY,
  alertNotificationsOff,
  requestNotificationPermission,
  __resetNotificationPermissionForTests,
} from "../src/utils/notificationPermission";
import SignInRequiredScreen from "../src/app/sign-in-required";
import { createV1Api } from "../src/api/v1";
import { runWorkAction, WORK_ACTION_ERROR_MESSAGES } from "../src/utils/clockAttempt";

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const app = JSON.parse(read("app.json")).expo;
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

let alertSpy;
let order;
let restore = [];
function asAndroid(version) {
  restore.push(jest.replaceProperty(Platform, "OS", "android"));
  jest.spyOn(Platform, "Version", "get").mockReturnValue(version);
}
function notif({ checked = false, result = "granted" } = {}) {
  jest.spyOn(PermissionsAndroid, "check").mockImplementation(async () => { order.push("checkNotif"); return checked; });
  return jest.spyOn(PermissionsAndroid, "request").mockImplementation(async (p) => { order.push("reqNotif:" + p); return result; });
}
beforeEach(async () => {
  jest.clearAllMocks();
  // Security #65 N-1: Settings now uses the once-per-install notification flag, so each test starts
  // with notifications never asked.
  await require("@react-native-async-storage/async-storage").clear();
  __resetNotificationPermissionForTests();
  order = [];
  Location.getForegroundPermissionsAsync.mockImplementation(async () => ({ status: "undetermined" }));
  Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "undetermined" }));
  Location.requestForegroundPermissionsAsync.mockImplementation(async () => { order.push("reqFg"); return { status: "granted" }; });
  Location.requestBackgroundPermissionsAsync.mockImplementation(async () => { order.push("reqBg"); return { status: "granted" }; });
  ensureLocationDisclosure.mockImplementation(async () => { order.push("disclosure"); return true; });
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation((title) => { order.push("alert:" + title); });
});
afterEach(() => {
  restore.forEach((r) => r.restore());
  restore = [];
  jest.restoreAllMocks();
});

async function mountHook(tracking = false) {
  const ref = {};
  function H() { ref.v = useLocationTracking(null, tracking); return null; }
  let tree;
  await act(async () => { tree = renderer.create(<H />); await flush(); });
  return { ref, tree };
}

describe("F-1: POST_NOTIFICATIONS in the manifest config", () => {
  test("app.json declares it next to the existing Android permissions, which are unchanged", () => {
    expect(app.android.permissions).toEqual([
      "android.permission.ACCESS_COARSE_LOCATION",
      "android.permission.ACCESS_FINE_LOCATION",
      "android.permission.ACCESS_BACKGROUND_LOCATION",
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_LOCATION",
      "android.permission.POST_NOTIFICATIONS",
      "android.permission.CAMERA",
    ]);
    expect(app.android.blockedPermissions).not.toContain("android.permission.POST_NOTIFICATIONS");
  });
  test("no new native module and OTA stays off: no expo-notifications, no updates.url", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.dependencies).not.toHaveProperty("expo-notifications");
    expect(app.plugins.map((p) => (Array.isArray(p) ? p[0] : p))).not.toContain("expo-notifications");
    expect(app).not.toHaveProperty("updates");
    expect(read("src/utils/notificationPermission.js")).not.toMatch(/from ["']expo-notifications["']/);
  });
  test("the foreground-service notification text is unchanged", () => {
    const src = read("src/hooks/useLocationTracking.js");
    // vc14 item 4 (rename to PRISM+): was 'notificationTitle: "PRISM+ Technician"'.
    expect(src).toContain('notificationTitle: "PRISM+"');
    expect(src).toContain('notificationBody: "Sharing your location while you are clocked in."');
  });
});

describe("F-1: runtime request (src/utils/notificationPermission.js)", () => {
  test("iOS and Android before 13 (API 33): nothing is asked", async () => {
    const req = notif();
    expect(await requestNotificationPermission()).toBe("not_needed");
    asAndroid(32);
    expect(await requestNotificationPermission()).toBe("not_needed");
    expect(req).not.toHaveBeenCalled();
  });
  test("Android 14, already allowed: no prompt", async () => {
    asAndroid(34);
    const req = notif({ checked: true });
    expect(await requestNotificationPermission()).toBe("granted");
    expect(req).not.toHaveBeenCalled();
  });
  test("Android 14, not allowed: asks for android.permission.POST_NOTIFICATIONS", async () => {
    asAndroid(34);
    const req = notif({ result: "granted" });
    expect(await requestNotificationPermission()).toBe("granted");
    expect(req).toHaveBeenCalledWith("android.permission.POST_NOTIFICATIONS");
    expect(NOTIFICATION_PERMISSION).toBe("android.permission.POST_NOTIFICATIONS");
  });
  test("denied and never_ask_again are reported; a throwing OS call is a denial, never a throw", async () => {
    asAndroid(34);
    notif({ result: "denied" });
    expect(await requestNotificationPermission()).toBe("denied");
    jest.restoreAllMocks();
    asAndroid(34);
    notif({ result: "never_ask_again" });
    expect(await requestNotificationPermission()).toBe("never_ask_again");
    jest.restoreAllMocks();
    asAndroid(34);
    jest.spyOn(PermissionsAndroid, "check").mockRejectedValue(new Error("boom"));
    expect(await requestNotificationPermission()).toBe("denied");
  });
  test("denial alert: fixed text, once per app run, Open Settings only when Android will not ask again", () => {
    const open = jest.spyOn(Linking, "openSettings").mockResolvedValue();
    expect(alertNotificationsOff("denied")).toBe(true);
    expect(alertSpy).toHaveBeenCalledWith(NOTIFICATIONS_OFF_TITLE, NOTIFICATIONS_OFF_BODY, [{ text: "OK" }]);
    expect(alertNotificationsOff("denied")).toBe(false); // once per run
    expect(alertSpy).toHaveBeenCalledTimes(1);
    __resetNotificationPermissionForTests();
    alertNotificationsOff("never_ask_again");
    const buttons = alertSpy.mock.calls[1][2];
    expect(buttons.map((b) => b.text)).toEqual(["OK", "Open Settings"]);
    buttons[1].onPress();
    expect(open).toHaveBeenCalledTimes(1);
    expect(NOTIFICATIONS_OFF_TITLE).toBe("Notifications are off");
    expect(NOTIFICATIONS_OFF_BODY).toBe(
      "Location sharing still works while you're clocked in, but the notice that says PRISM+ is sharing your location can't show. Allow notifications for PRISM+ so that notice can appear.",
    );
  });
});

describe("F-1: where the request sits in the disclosure / location flow", () => {
  test("order: disclosure (Continue), foreground, notifications, background; tracking is not blocked", async () => {
    asAndroid(34);
    notif({ result: "granted" });
    const { ref, tree } = await mountHook();
    order.length = 0;
    let ok;
    await act(async () => { ok = await ref.v.requestPermissions(); });
    expect(ok).toBe(true);
    expect(order).toEqual(["disclosure", "reqFg", "checkNotif", "reqNotif:android.permission.POST_NOTIFICATIONS", "reqBg"]);
    expect(alertSpy).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });
  test("Not now on the disclosure: no notification prompt and no OS prompt", async () => {
    asAndroid(34);
    const req = notif();
    ensureLocationDisclosure.mockImplementation(async () => false);
    const { ref, tree } = await mountHook();
    let ok;
    await act(async () => { ok = await ref.v.requestPermissions(); });
    expect(ok).toBe(false);
    expect(req).not.toHaveBeenCalled();
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });
  test("foreground location refused: no notification prompt (nothing would be tracked)", async () => {
    asAndroid(34);
    const req = notif();
    Location.requestForegroundPermissionsAsync.mockImplementation(async () => ({ status: "denied" }));
    const { ref, tree } = await mountHook();
    let ok;
    await act(async () => { ok = await ref.v.requestPermissions(); });
    expect(ok).toBe(false);
    expect(req).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });
  test("notifications denied: location still goes on (returns true, background still asked) and one fixed alert shows", async () => {
    asAndroid(34);
    notif({ result: "denied" });
    const { ref, tree } = await mountHook();
    let ok;
    await act(async () => { ok = await ref.v.requestPermissions(); });
    expect(ok).toBe(true);
    expect(Location.requestBackgroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0].slice(0, 2)).toEqual([NOTIFICATIONS_OFF_TITLE, NOTIFICATIONS_OFF_BODY]);
    act(() => tree.unmount());
  });
  test("notifications denied AND background refused: only the existing background alert shows (no foreground service runs)", async () => {
    asAndroid(34);
    notif({ result: "denied" });
    Location.requestBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "denied" }));
    const { ref, tree } = await mountHook();
    await act(async () => { await ref.v.requestPermissions(); });
    expect(alertSpy.mock.calls.map((c) => c[0])).toEqual(["Background Location"]);
    act(() => tree.unmount());
  });
  test("clock-in auto start asks for notifications too (disclosure first), then starts tracking", async () => {
    asAndroid(34);
    const req = notif({ result: "granted" });
    Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "granted" }));
    const { ref, tree } = await mountHook(true);
    await act(async () => { await flush(30); });
    expect(req).toHaveBeenCalledWith("android.permission.POST_NOTIFICATIONS");
    expect(order.indexOf("disclosure")).toBeLessThan(order.findIndex((o) => o.startsWith("reqNotif")));
    expect(Location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    expect(ref.v.isTracking).toBe(true);
    act(() => tree.unmount());
  });
});

describe("F-2: Settings permission status follows the OS grant", () => {
  test("foreground granted at mount: hasPermission is true without asking anything", async () => {
    Location.getForegroundPermissionsAsync.mockImplementation(async () => ({ status: "granted" }));
    const { ref, tree } = await mountHook();
    expect(ref.v.hasPermission).toBe(true);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });
  test("not granted (or the read fails): still false", async () => {
    const a = await mountHook();
    expect(a.ref.v.hasPermission).toBe(false);
    act(() => a.tree.unmount());
    Location.getForegroundPermissionsAsync.mockImplementation(async () => { throw new Error("x"); });
    const b = await mountHook();
    expect(b.ref.v.hasPermission).toBe(false);
    act(() => b.tree.unmount());
  });
  test("an OS grant read at mount never skips the disclosure on clock-in", async () => {
    Location.getForegroundPermissionsAsync.mockImplementation(async () => ({ status: "granted" }));
    Location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ status: "granted" }));
    const { tree } = await mountHook(true);
    await act(async () => { await flush(30); });
    expect(ensureLocationDisclosure).toHaveBeenCalled();
    act(() => tree.unmount());
  });
});

describe("F-3: the GPS badge means location is being collected", () => {
  const layout = read("src/app/(tabs)/_layout.jsx");
  test("On needs clocked in AND a running watch / task; the old clocked-in-only label is gone", () => {
    expect(layout).toMatch(/const { isTracking: gpsCollecting } = useLocationTracking\(null, isClockedIn && caps\.gpsTracking\)/);
    expect(layout).toMatch(/const gpsOn = isClockedIn && gpsCollecting;/);
    expect(layout).toMatch(/gpsOn \? "GPS On" : "GPS Off"/);
    expect(layout).not.toMatch(/isClockedIn \? "GPS On"/);
  });
});

describe("F-4: first launch wording and the name in Settings", () => {
  const render = (params) => {
    Object.keys(ExpoRouter.__params).forEach((k) => delete ExpoRouter.__params[k]);
    Object.assign(ExpoRouter.__params, params);
    let tree;
    act(() => { tree = renderer.create(<SignInRequiredScreen />); });
    const texts = tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join(""));
    act(() => tree.unmount());
    return texts;
  };
  test("no reason (first launch, or any other way here): a plain sign-in line, no 'session ended'", () => {
    const texts = render({});
    expect(texts).toContain("Sign in required");
    expect(texts).toContain("Sign in to continue.");
    expect(texts.join(" ")).not.toMatch(/session ended/);
  });
  test("a forced sign-out says the session ended", () => {
    expect(render({ reason: "session-ended" })).toContain("Your session ended or is no longer valid. Sign in again to continue.");
  });
  test("the forced sign-out handler is the only caller that sends the reason", () => {
    expect(read("src/utils/onForcedSignOut.js")).toContain('params: { reason: "session-ended" }');
    expect(read("src/utils/auth/useAuth.js")).not.toContain("session-ended");
  });
  test("Settings falls back to the session profile; useUser accepts a profile nested under user", () => {
    const settings = read("src/app/(tabs)/settings.jsx");
    // Security #56 N-2: the fallback is only while /v1/me is loading (vc5 test below renders it).
    expect(settings).toMatch(/const user = fetchedUser \|\| \(userLoading \? sessionUser : null\);/);
    expect(read("src/utils/useUser.js")).toMatch(/NESTED_PROFILE_FIELDS/);
  });
});

describe("#54 I-1: lunch and break keys are CSPRNG UUIDs, not Math.random", () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const SERVER_RULE = /^[A-Za-z0-9._:-]{8,128}$/;
  function server(status = 200) {
    const calls = [];
    const request = async (p, init = {}) => {
      calls.push({ path: p, headers: init.headers || {}, body: init.body });
      return { ok: status < 300, status, text: async () => JSON.stringify(status < 300 ? { success: true } : { code: "X", message: "RAW SERVER TEXT" }) };
    };
    return { api: createV1Api(request), calls };
  }
  for (const [action, p] of [["start_lunch", "/v1/lunch/start"], ["end_lunch", "/v1/lunch/end"], ["start_break", "/v1/break/start"], ["end_break", "/v1/break/end"]]) {
    test(action + ": one UUID key per tap, matches the server rule, Math.random never called", async () => {
      const { api, calls } = server();
      const rnd = jest.spyOn(Math, "random");
      await runWorkAction(api, action);
      await runWorkAction(api, action);
      expect(calls.map((c) => c.path)).toEqual([p, p]);
      const [k1, k2] = calls.map((c) => c.headers["Idempotency-Key"]);
      expect(k1).toMatch(UUID);
      expect(k1).toMatch(SERVER_RULE);
      expect(k2).toMatch(UUID);
      expect(k1).not.toBe(k2);
      expect(calls[0].body).toBeUndefined(); // bodies stay empty: no deviceTime on lunch/break
      expect(rnd).not.toHaveBeenCalled();
    });
  }
  test("a failure throws the fixed string, never the server text", async () => {
    const { api } = server(500);
    await expect(runWorkAction(api, "start_lunch")).rejects.toThrow(WORK_ACTION_ERROR_MESSAGES.start_lunch);
  });
  test("no secure random source: nothing is sent and the fixed CSPRNG message is thrown", async () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
    jest.resetModules();
    jest.doMock("expo-crypto", () => ({}));
    try {
      let mods;
      jest.isolateModules(() => { mods = { v1: require("../src/api/v1"), clock: require("../src/utils/clockAttempt") }; });
      const calls = [];
      const api = mods.v1.createV1Api(async (p) => { calls.push(p); return { ok: true, status: 200, text: async () => "{}" }; });
      await expect(mods.clock.runWorkAction(api, "start_break")).rejects.toThrow(
        "This phone couldn't secure your request. Restart the app and try again, or ask the office to add it.",
      );
      expect(calls).toEqual([]);
    } finally {
      if (desc) Object.defineProperty(globalThis, "crypto", desc);
      jest.dontMock("expo-crypto");
    }
  });
  test("the shared client.js helper keeps the shape QA pinned", () => {
    expect(require("../src/api/client").newIdempotencyKey()).toMatch(/^prism-[a-z0-9]+-[a-z0-9]{2,16}$/);
    expect(read("src/hooks/useWorkStatus.js")).not.toMatch(/v1\.workAction\(action\)/);
  });
});
