// Contract #44 v3 (API 49bb3290): batteryMode is z.enum(["balanced","high","low"]) on
// POST /v1/location-batches. The app used to send the Settings switch as a boolean,
// which the server now rejects. It must always be one of the three strings.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import { createV1Api, locationPoint } from "../src/api/v1";
import { toBatteryMode, readBatteryMode, BATTERY_MODES, DEFAULT_BATTERY_MODE } from "../src/utils/locationBattery";
import { handleBackgroundLocation, toPoints } from "../src/tasks/backgroundLocationTask";

function fakeRequest(status = 202, json = { accepted: 1 }) {
  const calls = [];
  const request = async (path, init = {}) => {
    calls.push({ path, method: init.method, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined });
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(json) };
  };
  return { request, calls };
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe("toBatteryMode", () => {
  test("the three contract strings, default high (normal mode)", () => {
    expect(BATTERY_MODES).toEqual(["balanced", "high", "low"]);
    expect(DEFAULT_BATTERY_MODE).toBe("high");
  });
  test.each([
    [true, "low"],
    [false, "high"],
    [undefined, "high"],
    [null, "high"],
    [0, "high"],
    [1, "high"],
    ["low", "low"],
    ["HIGH", "high"],
    [" balanced ", "balanced"],
    ["b", "high"],
    ["true", "high"],
    [{ lowBatteryMode: true }, "low"],
    [{ lowBatteryMode: false }, "high"],
    [{ batteryMode: "high" }, "high"],
    [{}, "high"],
  ])("%p -> %p", (input, out) => {
    expect(toBatteryMode(input)).toBe(out);
    expect(typeof toBatteryMode(input)).toBe("string");
  });
  test("readBatteryMode reads the saved Settings switch", async () => {
    expect(await readBatteryMode()).toBe("high");
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: true }));
    expect(await readBatteryMode()).toBe("low");
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: false }));
    expect(await readBatteryMode()).toBe("high");
    await AsyncStorage.setItem("locationSettings", "{not json");
    expect(await readBatteryMode()).toBe("high");
  });
});

describe("PM-7: normal mode reports high, low-power stays low", () => {
  test("switch off, unset, or unreadable settings -> high; switch on -> low; explicit strings pass through", async () => {
    expect(toBatteryMode({ lowBatteryMode: false })).toBe("high");
    expect(toBatteryMode(undefined)).toBe("high");
    expect(toBatteryMode(true)).toBe("low");
    expect(toBatteryMode({ lowBatteryMode: true })).toBe("low");
    for (const m of ["balanced", "high", "low"]) expect(toBatteryMode(m)).toBe(m);
    expect(await readBatteryMode({ getItem: async () => { throw new Error("x"); } })).toBe("high");
  });
  test("the background task stamps 'high' when the switch is off and 'low' when it is on", async () => {
    const api = { postLocationBatch: jest.fn(async () => ({ ok: true, status: 202 })) };
    const evt = { data: { locations: [{ coords: { latitude: 1, longitude: 2 }, timestamp: Date.now() }] } };
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: false }));
    await handleBackgroundLocation(evt, api);
    expect(api.postLocationBatch.mock.calls[0][0][0].batteryMode).toBe("high");
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: true }));
    await handleBackgroundLocation(evt, api);
    expect(api.postLocationBatch.mock.calls[1][0][0].batteryMode).toBe("low");
  });
});

describe("wire format never carries a boolean batteryMode", () => {
  test.each([true, false, undefined])("postLocationBatch with batteryMode %p", async (mode) => {
    const { request, calls } = fakeRequest();
    await createV1Api(request).postLocationBatch([{ latitude: 1, longitude: 2, timestamp: "2026-12-04T00:00:00.000Z", batteryMode: mode }], { idempotencyKey: "prism-test-key-1" });
    const p = calls[0].body.points[0];
    expect(p.batteryMode).toBe(mode === true ? "low" : "high");
    expect(typeof p.batteryMode).toBe("string");
  });
  test("postLocation (legacy) maps it too", async () => {
    const { request, calls } = fakeRequest(200, { success: true });
    await createV1Api(request).postLocation({ latitude: 1, longitude: 2, timestamp: "t", batteryMode: true });
    expect(calls[0].body.batteryMode).toBe("low");
  });
  test("locationPoint keeps only spec fields", () => {
    expect(locationPoint({ latitude: 1, longitude: 2, speed: 3, batteryMode: false, jobId: null })).toEqual({ latitude: 1, longitude: 2, batteryMode: "high" });
  });
  test("the background task stamps each point with the saved mode", async () => {
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ lowBatteryMode: true }));
    const api = { postLocationBatch: jest.fn(async () => ({ ok: true, status: 202 })) };
    await handleBackgroundLocation({ data: { locations: [{ coords: { latitude: 1, longitude: 2 }, timestamp: Date.now() }] } }, api);
    const [points] = api.postLocationBatch.mock.calls[0];
    expect(points[0].batteryMode).toBe("low");
    expect(toPoints([{ coords: { latitude: 1, longitude: 2 }, timestamp: 1 }])[0].batteryMode).toBe("high");
  });
  test("the foreground hook sends the mapped string, not the switch state", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../src/hooks/useLocationTracking.js"), "utf8");
    expect(src).toMatch(/batteryMode: toBatteryMode\(batteryMode\)/);
    expect(src).not.toMatch(/batteryMode: batteryMode,/);
  });
});
