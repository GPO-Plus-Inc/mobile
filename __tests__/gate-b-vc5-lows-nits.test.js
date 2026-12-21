// QA Gate B vc5 lows (F-5, F-6, F-7) and Security #56 follow-ups (I-1 client.js key, #127 check).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: "AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("@/utils/locationBatchBuffer", () => ({ sendLocationPoints: jest.fn(async () => ({ ok: true })) }));
jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3, High: 4 },
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
}));
jest.mock("expo-router", () => ({ router: { replace: jest.fn(), push: jest.fn() } }));

import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";
import { router } from "expo-router";
import { createApiClient, newIdempotencyKey } from "../src/api/client";
import { createV1Api } from "../src/api/v1";
import { onForcedSignOut } from "../src/utils/onForcedSignOut";
import { useAuthStore } from "../src/utils/auth/store";
import { LocationControl } from "../src/components/LocationControl";
import {
  __resetLocationTrackingStatusForTests,
  isAnyLocationTracking,
  setLocationTrackingActive,
} from "../src/utils/locationTrackingStatus";
import { useLocationTracking } from "../src/hooks/useLocationTracking";

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const app = JSON.parse(read("app.json")).expo;
const BASE = "https://api.example.test";
const KEY_SHAPE = /^prism-[a-z0-9]+-[a-z0-9]{2,16}$/;
const SERVER_RULE = /^[A-Za-z0-9._:-]{8,128}$/;
const cryptoDesc = Object.getOwnPropertyDescriptor(globalThis, "crypto");
const flush = async (n = 10) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async getAccessToken() { return data.accessToken ?? null; },
    async getRefreshToken() { return data.refreshToken ?? null; },
    async saveTokenPair(p) { data.accessToken = p.accessToken; data.refreshToken = p.refreshToken; },
    async wipe() { delete data.accessToken; delete data.refreshToken; },
    async hasRefreshToken() { return Boolean(data.refreshToken); },
  };
}
afterEach(() => {
  if (cryptoDesc) Object.defineProperty(globalThis, "crypto", cryptoDesc);
  jest.restoreAllMocks();
  jest.clearAllMocks();
  __resetLocationTrackingStatusForTests();
});

describe("F-5: 'session ended' only after a real forced sign-out", () => {
  beforeEach(() => useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1" } }));

  test("onForcedSignOut: hadSession true -> reason=session-ended; false or unknown -> plain route", () => {
    onForcedSignOut({ action: "none" }, { hadSession: true });
    expect(router.replace).toHaveBeenLastCalledWith({ pathname: "/sign-in-required", params: { reason: "session-ended" } });
    onForcedSignOut({ action: "none" }, { hadSession: false });
    expect(router.replace).toHaveBeenLastCalledWith("/sign-in-required");
    onForcedSignOut({ action: "none" });
    expect(router.replace).toHaveBeenLastCalledWith("/sign-in-required");
  });

  test("fresh install / relaunch after Sign Out (no refresh token): a 401 forced sign-out reports hadSession=false", async () => {
    const listener = jest.fn();
    const client = createApiClient({ fetchImpl: async () => json({}, 401), storage: memoryStorage(), getBaseUrl: () => BASE, clearUserData: async () => {} });
    client.subscribeForcedSignOut(listener);
    await expect(client.request("/v1/me")).rejects.toThrow();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][1]).toEqual({ hadSession: false });
  });

  test("a refused refresh while signed in (refresh token present) reports hadSession=true", async () => {
    const listener = jest.fn();
    const storage = memoryStorage({ accessToken: "a", refreshToken: "r" });
    const client = createApiClient({ fetchImpl: async () => json({}, 401), storage, getBaseUrl: () => BASE, clearUserData: async () => {} });
    client.subscribeForcedSignOut(listener);
    await expect(client.request("/v1/me")).rejects.toThrow();
    expect(listener.mock.calls[0][1]).toEqual({ hadSession: true });
    expect(storage.data.refreshToken).toBeUndefined(); // the wipe still happens
  });

  test("the sign-in-required screen only says 'session ended' for that reason (unchanged from #56)", () => {
    const src = read("src/app/sign-in-required.jsx");
    expect(src).toContain('params.reason === "session-ended"');
    expect(read("src/app/_layout.jsx")).toMatch(/onForcedSignOut\(pending, info\)/);
  });
});

describe("F-6: the Settings Location Tracking card follows the real tracking state", () => {
  const statusText = (props) => {
    let tree;
    act(() => { tree = renderer.create(<LocationControl hasPermission isTracking={false} manualOverride={false} privacyMode={false} batteryMode={false} {...props} />); });
    const texts = tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join(""));
    act(() => tree.unmount());
    return texts;
  };
  test("trackingActive true shows Active even when this screen's own hook is not tracking", () => {
    expect(statusText({ trackingActive: true })).toContain("Active");
    expect(statusText({ trackingActive: true, batteryMode: true })).toContain("Active (Battery Save)");
    expect(statusText({ trackingActive: true })).not.toContain("Stopped");
  });
  test("not tracking anywhere still says Stopped; no trackingActive prop falls back to isTracking", () => {
    expect(statusText({ trackingActive: false })).toContain("Stopped");
    expect(statusText({})).toContain("Stopped");
    expect(statusText({ isTracking: true })).toContain("Active");
  });
  test("privacy mode and missing permission still win", () => {
    expect(statusText({ trackingActive: true, privacyMode: true })).toContain("Privacy Mode");
    expect(statusText({ trackingActive: true, hasPermission: false })).toContain("No Permission");
  });
  test("the shared flag is true while any hook is tracking", () => {
    expect(isAnyLocationTracking()).toBe(false);
    setLocationTrackingActive("a", true);
    setLocationTrackingActive("b", true);
    setLocationTrackingActive("a", false);
    expect(isAnyLocationTracking()).toBe(true);
    setLocationTrackingActive("b", false);
    expect(isAnyLocationTracking()).toBe(false);
  });
  test("the tracking hook publishes isTracking (same value the GPS badge reads) and clears it on unmount", async () => {
    function H() { useLocationTracking(null, true); return null; }
    let tree;
    await act(async () => { tree = renderer.create(<H />); await flush(40); });
    expect(isAnyLocationTracking()).toBe(true);
    act(() => tree.unmount());
    expect(isAnyLocationTracking()).toBe(false);
  });
  test("Settings passes trackingActive = own isTracking OR the shared flag", () => {
    const settings = read("src/app/(tabs)/settings.jsx");
    expect(settings).toContain("trackingActive={isTracking || anyTracking}");
    expect(settings).toContain("useAnyLocationTracking()");
  });
});

describe("F-7: monochrome notification icon wiring", () => {
  const plugin = require("../plugins/withNotificationIcon");
  const pngInfo = (file) => {
    const b = fs.readFileSync(file);
    expect(b.subarray(1, 4).toString()).toBe("PNG");
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), depth: b[24], colorType: b[25] };
  };
  // Minimal PNG decoder (8-bit RGBA, non-interlaced): every pixel must be white (255,255,255) wherever it is visible.
  const decodeRgba = (file) => {
    const b = fs.readFileSync(file);
    const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
    let pos = 8; const idat = [];
    while (pos < b.length) {
      const len = b.readUInt32BE(pos); const type = b.subarray(pos + 4, pos + 8).toString();
      if (type === "IDAT") idat.push(b.subarray(pos + 8, pos + 8 + len));
      pos += 12 + len;
    }
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const bpp = 4, stride = w * bpp; const out = Buffer.alloc(h * stride);
    for (let y = 0; y < h; y++) {
      const f = raw[y * (stride + 1)];
      for (let x = 0; x < stride; x++) {
        const v = raw[y * (stride + 1) + 1 + x];
        const a = x >= bpp ? out[y * stride + x - bpp] : 0;
        const up = y > 0 ? out[(y - 1) * stride + x] : 0;
        const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
        let r;
        if (f === 0) r = v; else if (f === 1) r = v + a; else if (f === 2) r = v + up; else if (f === 3) r = v + ((a + up) >> 1);
        else { const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c); }
        out[y * stride + x] = r & 255;
      }
    }
    return { w, h, px: out };
  };
  const SIZES = { mdpi: 24, hdpi: 36, xhdpi: 48, xxhdpi: 72, xxxhdpi: 96 };

  test("five densities, RGBA 8-bit, the right pixel sizes", () => {
    for (const [d, s] of Object.entries(SIZES)) {
      expect(pngInfo(plugin.sourcePath(ROOT, d))).toEqual({ w: s, h: s, depth: 8, colorType: 6 });
    }
  });
  test("white silhouette on transparent: every visible pixel is pure white, corners transparent, a real shape in the middle", () => {
    for (const d of Object.keys(SIZES)) {
      const { w, h, px } = decodeRgba(plugin.sourcePath(ROOT, d));
      let visible = 0;
      for (let i = 0; i < w * h; i++) {
        const a = px[i * 4 + 3];
        if (a > 0) { visible++; expect([px[i * 4], px[i * 4 + 1], px[i * 4 + 2]]).toEqual([255, 255, 255]); }
      }
      expect(px[3]).toBe(0); // top-left corner
      expect(px[(w * h - 1) * 4 + 3]).toBe(0); // bottom-right corner
      expect(visible / (w * h)).toBeGreaterThan(0.12); // not an empty or hairline icon
      expect(visible / (w * h)).toBeLessThan(0.6); // not a filled square
    }
  });
  test("the config plugin writes drawable-<density>/notification_icon.png (and a keep rule) into the Android project", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prism-icon-"));
    try {
      const cfg = plugin({ name: "t", slug: "t" });
      await cfg.mods.android.dangerous({ ...cfg, modRequest: { projectRoot: ROOT, platformProjectRoot: tmp, modName: "dangerous", platform: "android", introspect: true }, modResults: {}, modRawConfig: cfg });
      for (const d of Object.keys(SIZES)) {
        const f = path.join(tmp, "app/src/main/res", "drawable-" + d, "notification_icon.png");
        expect(fs.readFileSync(f).equals(fs.readFileSync(plugin.sourcePath(ROOT, d)))).toBe(true);
      }
      expect(fs.readFileSync(path.join(tmp, "app/src/main/res/raw/prism_notification_icon_keep.xml"), "utf8")).toContain('tools:keep="@drawable/notification_icon"');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
  test("app.json lists the plugin; no expo-notifications, no notification block, no updates, no new dependency", () => {
    expect(app.plugins).toContain("./plugins/withNotificationIcon");
    expect(app.plugins.map((p) => (Array.isArray(p) ? p[0] : p))).not.toContain("expo-notifications");
    expect(app).not.toHaveProperty("notification");
    expect(app).not.toHaveProperty("updates");
    expect(JSON.parse(read("package.json")).dependencies).not.toHaveProperty("expo-notifications");
  });
  test("expo-location patch: uses notification_icon when present, falls back to applicationInfo.icon, targets the installed version", () => {
    const patchFile = "patches/expo-location+19.0.6.patch";
    const patch = read(patchFile);
    expect(JSON.parse(read("node_modules/expo-location/package.json")).version).toBe("19.0.6");
    expect(patch).toContain('resources.getIdentifier("notification_icon", "drawable", packageName)');
    expect(patch).toContain("?: applicationInfo.icon");
    expect(patch).toContain("+      .setSmallIcon(smallIcon)");
    expect(patch).toContain("-      .setSmallIcon(applicationInfo.icon)");
    // The installed source is either untouched (the line the patch removes is there) or already patched.
    const kt = read("node_modules/expo-location/android/src/main/java/expo/modules/location/services/LocationTaskService.kt");
    expect(kt.includes(".setSmallIcon(applicationInfo.icon)") || kt.includes(".setSmallIcon(smallIcon)")).toBe(true);
  });
  test("the FGS notification text and colour are unchanged", () => {
    const src = read("src/hooks/useLocationTracking.js");
    // vc14 item 4 (rename to PRISM+): was 'notificationTitle: "PRISM+ Technician"'.
    expect(src).toContain('notificationTitle: "PRISM+"');
    expect(src).toContain('notificationBody: "Sharing your location while you are clocked in."');
    expect(src).toContain('notificationColor: "#1F2937"');
  });
});

describe("Security #56 I-1: auth refresh/logout keys use the secure source", () => {
  test("shape stays prism-<time>-<random>, fits the server rule, comes from getRandomValues, never Math.random", () => {
    const rnd = jest.spyOn(Math, "random");
    const grv = jest.spyOn(globalThis.crypto, "getRandomValues");
    const keys = new Set();
    for (let i = 0; i < 200; i++) {
      const k = newIdempotencyKey();
      expect(k).toMatch(KEY_SHAPE);
      expect(k).toMatch(SERVER_RULE);
      keys.add(k);
    }
    expect(keys.size).toBe(200);
    expect(grv).toHaveBeenCalled();
    expect(rnd).not.toHaveBeenCalled();
  });
  test("no global crypto: expo-crypto getRandomValues is used", () => {
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
    const nodeCrypto = require("crypto");
    jest.resetModules();
    const getRandomValues = jest.fn((a) => nodeCrypto.randomFillSync(a));
    jest.doMock("expo-crypto", () => ({ getRandomValues }));
    let mod;
    jest.isolateModules(() => { mod = require("../src/api/client"); });
    const rnd = jest.spyOn(Math, "random");
    expect(mod.newIdempotencyKey()).toMatch(KEY_SHAPE);
    expect(getRandomValues).toHaveBeenCalled();
    expect(rnd).not.toHaveBeenCalled();
    jest.dontMock("expo-crypto");
  });
  test("no secure source at all: refresh and logout keys still work (unique, valid shape, no Math.random)", () => {
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true, writable: true });
    jest.resetModules();
    jest.doMock("expo-crypto", () => ({}));
    let mod;
    jest.isolateModules(() => { mod = require("../src/api/client"); });
    const rnd = jest.spyOn(Math, "random");
    const keys = new Set();
    for (let i = 0; i < 500; i++) {
      const k = mod.newIdempotencyKey();
      expect(k).toMatch(KEY_SHAPE);
      expect(k).toMatch(SERVER_RULE);
      keys.add(k);
    }
    expect(keys.size).toBe(500);
    expect(rnd).not.toHaveBeenCalled();
    jest.dontMock("expo-crypto");
  });
  test("a refresh request carries such a key (end to end through createApiClient)", async () => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      if (String(url).includes("/v1/auth/refresh")) { seen.push(init.headers.get("Idempotency-Key")); return json({ access_token: "a2", refresh_token: "r2" }); }
      return init.headers.get("Authorization") === "Bearer a2" ? json({ ok: true }) : json({}, 401);
    };
    const client = createApiClient({ fetchImpl, storage: memoryStorage({ accessToken: "a", refreshToken: "r" }), getBaseUrl: () => BASE, clearUserData: async () => {} });
    const res = await client.request("/v1/me");
    expect(res.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(KEY_SHAPE);
  });
  test("api/client.js no longer calls Math.random", () => {
    expect(read("src/api/client.js")).not.toMatch(/Math\.random\(/); // comments may name it, calls may not
  });
});

describe("#127: completedAt / cancelledAt are server-owned; the app never sends them", () => {
  test("no source file mentions job completedAt / cancelledAt (only the account-deletion completed_at read)", () => {
    const hits = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(jsx?|tsx?)$/.test(e.name) && /(completedAt|cancelledAt|canceledAt|cancelled_at|canceled_at)/i.test(fs.readFileSync(p, "utf8"))) hits.push(path.relative(ROOT, p));
      }
    };
    walk(path.join(ROOT, "src"));
    // account-deleted / delete screens use completedAt for the account-deletion receipt only.
    expect(hits.sort()).toEqual(["src/api/v1.js", "src/app/account-deleted.jsx", "src/app/account/delete.jsx"]);
    // v1.js: only the account-deletion receipt helper (accountDeletionCompletedAt), nothing job-related.
    expect(read("src/api/v1.js").replace(/accountDeletionCompletedAt/g, "")).not.toMatch(/completedAt|cancelledAt|canceledAt/i);
  });
  test("updateJobStatus sends only status / actual_start / actual_end / notes, even if completedAt or cancelledAt are passed", async () => {
    const calls = [];
    const api = createV1Api(async (p, init) => { calls.push({ p, init }); return { ok: true, status: 200, text: async () => "{}" }; });
    await api.updateJobStatus("j1", { status: "cancelled", completedAt: "2026-01-01T00:00:00Z", cancelledAt: "2026-01-01T00:00:00Z", notes: "n" });
    const body = JSON.parse(calls[0].init.body);
    expect(Object.keys(body).sort()).toEqual(["notes", "status"]);
    await api.updateJobStatus("j1", { status: "completed", completedAt: "x" });
    expect(calls[1].p).toBe("/v1/jobs/j1/complete");
    expect(calls[1].init.body).toBeUndefined();
  });
});
