// Security F1: app.json must keep #2's location permissions and iOS usage strings alongside
// #14's branding and blockedPermissions (union of PR #2 and PR #14).
const fs = require("fs");
const path = require("path");
const app = JSON.parse(fs.readFileSync(path.join(__dirname, "../app.json"), "utf8")).expo;

describe("app.json location + branding union (F1)", () => {
  test("Android declares foreground, background location and the location foreground service", () => {
    expect(app.android.permissions).toEqual(
      expect.arrayContaining([
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.ACCESS_BACKGROUND_LOCATION",
        "android.permission.FOREGROUND_SERVICE",
        "android.permission.FOREGROUND_SERVICE_LOCATION",
      ])
    );
  });
  test("iOS has non-empty NSLocation*UsageDescription strings and the location background mode", () => {
    const p = app.ios.infoPlist;
    for (const k of [
      "NSLocationWhenInUseUsageDescription",
      "NSLocationAlwaysAndWhenInUseUsageDescription",
      "NSLocationAlwaysUsageDescription",
    ]) {
      expect(typeof p[k]).toBe("string");
      expect(p[k].length).toBeGreaterThan(20);
      // clock-in-only wording
      expect(p[k]).toMatch(/clocked in|clock-in/i);
    }
    expect(p.UIBackgroundModes).toContain("location");
  });
  test("expo-location plugin enables Android background location and the foreground service", () => {
    const loc = app.plugins.find((x) => Array.isArray(x) && x[0] === "expo-location")[1];
    expect(loc.isAndroidBackgroundLocationEnabled).toBe(true);
    expect(loc.isAndroidForegroundServiceEnabled).toBe(true);
    expect(loc.isIosBackgroundLocationEnabled).toBe(true);
  });
  test("#14 branding and blockedPermissions are retained", () => {
    expect(app.slug).toBe("prismplus-technician");
    expect(app.scheme).toBe("prismplus");
    expect(app.android.adaptiveIcon.backgroundColor).toBe("#1F2937");
    expect(app.android.blockedPermissions).toContain("android.permission.RECORD_AUDIO");
    expect(app.android.permissions).not.toContain("android.permission.RECORD_AUDIO");
    expect(app.plugins.some((x) => (Array.isArray(x) ? x[0] : x) === "@sentry/react-native/expo")).toBe(true);
    expect(app.plugins.some((x) => (Array.isArray(x) ? x[0] : x) === "expo-video")).toBe(false);
  });
});

describe("shipped manifest carries no internal TODO text (#2 / F11)", () => {
  test("extra.prismIdentityTodos is gone and TODO notes live in docs/IDENTITY_TODOS.md", () => {
    expect((app.extra || {}).prismIdentityTodos).toBeUndefined();
    expect(JSON.stringify(app.extra || {})).not.toMatch(/TODO|Platform & DevOps/);
    expect(fs.existsSync(path.join(__dirname, "../docs/IDENTITY_TODOS.md"))).toBe(true);
  });
  test("extra.router is preserved", () => {
    expect(app.extra.router).toEqual({ origin: false });
  });
});
