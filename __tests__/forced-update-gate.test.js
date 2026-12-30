// Android forced-update gate: compare installed versionCode with
// /v1/health androidApp.minVersionCode, fail open, Android only.
process.env.EXPO_PUBLIC_API_BASE_URL = "https://custom-api.example.test";
delete process.env.EXPO_PUBLIC_API_ENV;

jest.mock("expo-application", () => ({
  nativeBuildVersion: "24",
  nativeApplicationVersion: "1.0.0",
}));

import { Platform } from "react-native";
import {
  FORCED_UPDATE_TIMEOUT_MS,
  evaluateForcedUpdate,
  fetchMinVersionCode,
  forcedUpdateHealthUrl,
  isBelowMinVersion,
  parseMinVersionCode,
  shouldBlockForForcedUpdate,
} from "../src/utils/forcedUpdate";
import { PRODUCTION_API_ORIGIN } from "../src/api/environments";

const prevOS = Platform.OS;
function setOS(os) {
  Object.defineProperty(Platform, "OS", { configurable: true, get: () => os });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  setOS(prevOS);
});

describe("minVersionCode parsing and comparison", () => {
  test("reads a numeric or digit-string minVersionCode next to latestVersionCode", () => {
    expect(parseMinVersionCode({ androidApp: { latestVersionCode: 30, minVersionCode: 25 } })).toBe(25);
    expect(parseMinVersionCode({ androidApp: { minVersionCode: "25" } })).toBe(25);
  });

  test("missing or non-numeric minVersionCode is null (fail open)", () => {
    for (const body of [
      null,
      {},
      { androidApp: null },
      { androidApp: [] },
      { androidApp: { latestVersionCode: 30 } },
      { androidApp: { minVersionCode: "soon" } },
      { androidApp: { minVersionCode: 0 } },
      { androidApp: { minVersionCode: -1 } },
      { androidApp: { minVersionCode: 1.5 } },
      { androidApp: { minVersionCode: null } },
    ]) {
      expect(parseMinVersionCode(body)).toBeNull();
    }
  });

  test("blocks only when the installed versionCode is strictly below minVersionCode", () => {
    expect(isBelowMinVersion(24, 25)).toBe(true);
    expect(isBelowMinVersion("24", 25)).toBe(true);
    expect(isBelowMinVersion(25, 25)).toBe(false);
    expect(isBelowMinVersion(26, 25)).toBe(false);
    expect(isBelowMinVersion(null, 25)).toBe(false);
    expect(isBelowMinVersion(24, null)).toBe(false);
    expect(isBelowMinVersion(24, "nope")).toBe(false);
  });

  test("shouldBlockForForcedUpdate is Android-only and fails open on a bad health result", () => {
    const ok = { ok: true, minVersionCode: 25 };
    expect(shouldBlockForForcedUpdate({ platformOs: "android", installedVersionCode: 24, health: ok })).toBe(true);
    expect(shouldBlockForForcedUpdate({ platformOs: "ios", installedVersionCode: 24, health: ok })).toBe(false);
    expect(shouldBlockForForcedUpdate({ platformOs: "web", installedVersionCode: 24, health: ok })).toBe(false);
    expect(shouldBlockForForcedUpdate({ platformOs: "android", installedVersionCode: 24, health: { ok: false } })).toBe(false);
    expect(shouldBlockForForcedUpdate({ platformOs: "android", installedVersionCode: 25, health: ok })).toBe(false);
  });
});

describe("health fetch fail-open", () => {
  test("timeout is about 5 seconds", () => {
    expect(FORCED_UPDATE_TIMEOUT_MS).toBe(5000);
  });

  test("a production API origin resolves /v1/health on that origin", () => {
    process.env.EXPO_PUBLIC_API_ENV = "production";
    process.env.EXPO_PUBLIC_API_BASE_URL = PRODUCTION_API_ORIGIN;
    expect(forcedUpdateHealthUrl()).toBe(`${PRODUCTION_API_ORIGIN}/v1/health`);
    process.env.EXPO_PUBLIC_API_BASE_URL = "https://custom-api.example.test";
    delete process.env.EXPO_PUBLIC_API_ENV;
  });

  test("a successful payload with minVersionCode resolves ok", async () => {
    const fetchImpl = jest.fn(async () => jsonResponse({ androidApp: { latestVersionCode: 30, minVersionCode: 25 } }));
    await expect(fetchMinVersionCode({ fetchImpl })).resolves.toEqual({ ok: true, minVersionCode: 25 });
  });

  test.each([
    ["network error", async () => { throw new Error("offline"); }, "network"],
    ["HTTP error", async () => jsonResponse({ androidApp: { minVersionCode: 99 } }, 503), "http"],
    ["non-JSON", async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad json"); } }), "malformed"],
    ["missing minVersionCode", async () => jsonResponse({ androidApp: { latestVersionCode: 30 } }), "malformed"],
    ["non-numeric minVersionCode", async () => jsonResponse({ androidApp: { minVersionCode: "soon" } }), "malformed"],
  ])("%s fails open", async (_label, impl, reason) => {
    await expect(fetchMinVersionCode({ fetchImpl: jest.fn(impl) })).resolves.toMatchObject({
      ok: false,
      minVersionCode: null,
      reason,
    });
  });

  test("timeout fails open", async () => {
    const fetchImpl = jest.fn(() => new Promise(() => {}));
    await expect(fetchMinVersionCode({ fetchImpl, timeoutMs: 20 })).resolves.toMatchObject({
      ok: false,
      reason: "timeout",
    });
  });
});

describe("evaluateForcedUpdate", () => {
  test("Android install below minVersionCode blocks", async () => {
    setOS("android");
    const fetchImpl = jest.fn(async () => jsonResponse({ androidApp: { minVersionCode: 25 } }));
    await expect(evaluateForcedUpdate({
      platform: Platform,
      fetchImpl,
      installedVersionCode: "24",
    })).resolves.toMatchObject({ block: true, reason: "below_min" });
  });

  test("Android install at or above minVersionCode does not block", async () => {
    setOS("android");
    const fetchImpl = jest.fn(async () => jsonResponse({ androidApp: { minVersionCode: 24 } }));
    await expect(evaluateForcedUpdate({
      platform: Platform,
      fetchImpl,
      installedVersionCode: 24,
    })).resolves.toMatchObject({ block: false });
  });

  test("iOS never blocks and never fetches", async () => {
    setOS("ios");
    const fetchImpl = jest.fn(async () => jsonResponse({ androidApp: { minVersionCode: 99 } }));
    await expect(evaluateForcedUpdate({
      platform: Platform,
      fetchImpl,
      installedVersionCode: 1,
    })).resolves.toMatchObject({ block: false, reason: "not_android" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("unknown installed version fails open", async () => {
    setOS("android");
    const fetchImpl = jest.fn(async () => jsonResponse({ androidApp: { minVersionCode: 99 } }));
    await expect(evaluateForcedUpdate({
      platform: Platform,
      fetchImpl,
      installedVersionCode: null,
    })).resolves.toMatchObject({ block: false, reason: "unknown_installed" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("a failed health check fails open even when the install is old", async () => {
    setOS("android");
    const fetchImpl = jest.fn(async () => { throw new Error("offline"); });
    await expect(evaluateForcedUpdate({
      platform: Platform,
      fetchImpl,
      installedVersionCode: 1,
    })).resolves.toMatchObject({ block: false });
  });
});

describe("blocking screen wiring", () => {
  test("the root layout replaces the whole app, including sign-in, while the gate is blocked", () => {
    const fs = require("fs");
    const path = require("path");
    const layout = fs.readFileSync(path.join(__dirname, "../src/app/_layout.jsx"), "utf8");
    expect(layout).toMatch(/if \(forcedUpdate\.blocked\) \{[\s\S]*?<ForcedUpdateScreen/);
    expect(layout.indexOf("forcedUpdate.blocked")).toBeLessThan(layout.indexOf("<Stack"));
    expect(layout).not.toMatch(/AsyncStorage|SecureStore|localStorage/);
  });

  test("the update-required screen shows the required copy and an Update button", async () => {
    const React = require("react");
    const renderer = require("react-test-renderer");
    const { act } = renderer;
    jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
    const ForcedUpdateScreen = require("../src/components/ForcedUpdateScreen").default;
    let tree;
    await act(async () => {
      tree = renderer.create(React.createElement(ForcedUpdateScreen, { onUpdate: jest.fn() }));
    });
    const text = [];
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      if (n.type === "Text") text.push((n.children || []).filter((c) => typeof c === "string").join(""));
      (n.children || []).forEach(walk);
    };
    walk(tree.toJSON());
    expect(text.join("\n")).toContain("Update required");
    expect(tree.root.findAll((n) => n.props?.testID === "forced-update-button").length).toBeGreaterThan(0);
    act(() => tree.unmount());
  });
});
