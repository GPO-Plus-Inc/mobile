// QA (Prism QA & Test) 0028 - mobile integration gate (PR #20, 502f7d5): resolved app.json / eas.json.
// Pins the integration calls (a) expo-video dropped, (b) six Android permissions, RECORD_AUDIO blocked,
// (c) eas.json profiles + SENTRY_DISABLE_AUTO_UPLOAD, and Security F1 (location perms + iOS strings).
// Known-defect tests use test.failing; flip to test() when fixed (IDs match /workspace/qa/mobile-integration-verify/report.md).
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "../..");
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8"));
const app = read("app.json").expo;
const eas = read("eas.json");
const pkg = read("package.json");
const pluginNames = app.plugins.map((p) => (Array.isArray(p) ? p[0] : p));
const plugin = (n) => { const p = app.plugins.find((x) => Array.isArray(x) && x[0] === n); return p && p[1]; };

describe("QA 0028 (a): expo-video", () => {
  test("no expo-video plugin, dependency or import", () => {
    expect(pluginNames).not.toContain("expo-video");
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty("expo-video");
    const hits = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (!/node_modules|^\./.test(e.name)) walk(p); }
      else if (/\.(js|jsx|ts|tsx)$/.test(e.name) && /from ["']expo-video["']|require\(["']expo-video["']\)/.test(fs.readFileSync(p, "utf8"))) hits.push(p);
    } };
    ["src", "app", "polyfills"].filter((d) => fs.existsSync(path.join(ROOT, d))).forEach((d) => walk(path.join(ROOT, d)));
    expect(hits).toEqual([]);
  });
  test("every plugin in app.json is an installed dependency (no dangling plugin)", () => {
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const n of pluginNames) {
      // secfix: local config plugins ("./plugins/x") must exist on disk instead of being a dependency.
      if (n.startsWith("./")) { expect(fs.existsSync(path.join(ROOT, n + ".js"))).toBe(true); continue; }
      expect([n, n.replace(/\/expo$/, "")].some((k) => k in deps)).toBe(true);
    }
  });
});

describe("QA 0028 (b): Android permissions", () => {
  const FORBIDDEN = /RECORD_AUDIO|MODIFY_AUDIO_SETTINGS|READ_CONTACTS|READ_SMS|SEND_SMS|READ_PHONE|CALL_PHONE|SYSTEM_ALERT_WINDOW|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|READ_MEDIA|BLUETOOTH|READ_CALENDAR|BODY_SENSORS|ACTIVITY_RECOGNITION/;
  test("no forbidden permission declared; RECORD_AUDIO blocked; mic off in the picker plugin (expo-camera removed, secfix N3)", () => {
    for (const p of app.android.permissions) expect(p).not.toMatch(FORBIDDEN);
    expect(app.android.blockedPermissions).toContain("android.permission.RECORD_AUDIO");
    // secfix N3: expo-camera is unused and was removed (plugin and package); the picker handles the camera.
    expect(plugin("expo-camera")).toBeUndefined();
    expect(plugin("expo-image-picker")).toMatchObject({ microphonePermission: false });
    expect(app.ios.infoPlist).not.toHaveProperty("NSMicrophoneUsageDescription");
  });
});

describe("QA 0028 F1: location permissions and iOS strings survive", () => {
  const UNION = "/workspace/prism-sec/reviews/mobile/resolved/app.json.union-2-and-14";
  const union = fs.existsSync(UNION) ? JSON.parse(fs.readFileSync(UNION, "utf8")).expo : null;
  const testIfUnion = union ? test : test.skip;
  test("location + background permissions, UIBackgroundModes and expo-location config", () => {
    expect(app.android.permissions).toEqual(expect.arrayContaining([
      "android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION",
      "android.permission.ACCESS_BACKGROUND_LOCATION", "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_LOCATION"]));
    expect(app.ios.infoPlist.UIBackgroundModes).toContain("location");
    expect(plugin("expo-location")).toMatchObject({ isAndroidBackgroundLocationEnabled: true, isIosBackgroundLocationEnabled: true, isAndroidForegroundServiceEnabled: true });
  });
  testIfUnion("iOS usage strings, android block and identity equal Security's union file", () => {
    // secfix N3: NSCameraUsageDescription intentionally differs from the union (no barcode text).
    for (const k of ["NSLocationWhenInUseUsageDescription", "NSLocationAlwaysAndWhenInUseUsageDescription", "NSLocationAlwaysUsageDescription", "NSPhotoLibraryUsageDescription", "NSPhotoLibraryAddUsageDescription"]) {
      expect(app.ios.infoPlist[k]).toBe(union.ios.infoPlist[k]);
      expect(app.ios.infoPlist[k]).toMatch(/\S{3,}/);
    }
    expect(app.ios.infoPlist.NSCameraUsageDescription).toBe("PRISM+ Technician uses the camera to take photos for job documentation.");
    expect(app.ios.infoPlist.NSCameraUsageDescription).not.toMatch(/barcode/i);
    const { NSCameraUsageDescription: _a, ...iosPlist } = app.ios.infoPlist;
    const { NSCameraUsageDescription: _b, ...unionPlist } = union.ios.infoPlist;
    expect(iosPlist).toEqual(unionPlist);
    expect({ ...app.ios, infoPlist: undefined }).toEqual({ ...union.ios, infoPlist: undefined });
    // secfix: blockedPermissions may only grow beyond the union (storage, SYSTEM_ALERT_WINDOW); everything else is equal.
    expect(app.android.blockedPermissions).toEqual(expect.arrayContaining(union.android.blockedPermissions));
    // secfix N1: allowBackup is pinned to false in app.json (the union file leaves it unset).
    expect(app.android.allowBackup).toBe(false);
    // Gate B F-1: permissions may only grow by POST_NOTIFICATIONS (foreground-service notice on Android 13+).
    expect(app.android.permissions).toEqual(expect.arrayContaining(union.android.permissions));
    expect(app.android.permissions.filter((p) => !union.android.permissions.includes(p))).toEqual(["android.permission.POST_NOTIFICATIONS"]);
    expect({ ...app.android, allowBackup: undefined, blockedPermissions: undefined, permissions: undefined }).toEqual({ ...union.android, allowBackup: undefined, blockedPermissions: undefined, permissions: undefined });
    expect(plugin("expo-location")).toEqual(union.plugins.find((x) => Array.isArray(x) && x[0] === "expo-location")[1]);
    // vc14 item 4 (rename to PRISM+): the display name is now "PRISM+" (was union.name "PRISM+ Technician");
    // slug and scheme are unchanged, as is android.package.
    expect([app.slug, app.scheme]).toEqual([union.slug, union.scheme]);
    expect(app.name).toBe("PRISM+");
  });
});

describe("QA 0028 (c): eas.json", () => {
  // Item 91 (Dec 12): internal-stage added (store AAB, stage API, Play internal track, draft).
  const profiles = ["development", "preview", "internal-stage", "production"];
  test("four profiles, Sentry auto-upload off in all, remote credentials, #4 build types and submit track", () => {
    expect(Object.keys(eas.build).sort()).toEqual([...profiles].sort());
    for (const p of profiles) {
      expect(eas.build[p].env.SENTRY_DISABLE_AUTO_UPLOAD).toBe("true");
      expect(eas.build[p].credentialsSource).toBe("remote");
    }
    expect(eas.build.preview.android.buildType).toBe("apk");
    expect(eas.build.production.android.buildType).toBe("app-bundle");
    // item 91: eas-cli 28.3.1 rejects "versionCode" (must be boolean); true + appVersionSource remote bumps versionCode.
    expect(eas.build.production.autoIncrement).toBe(true);
    expect(eas.cli.appVersionSource).toBe("remote");
    expect(eas.submit.production.android).toEqual({ track: "internal", releaseStatus: "draft" });
    expect(eas.build["internal-stage"].android.buildType).toBe("app-bundle");
    expect(eas.build["internal-stage"].distribution).toBe("store");
    expect(eas.build["internal-stage"].autoIncrement).toBe(true);
    expect(eas.submit["internal-stage"].android).toEqual({ track: "internal", releaseStatus: "draft" });
  });
  test("no secrets in eas.json (only public EXPO_PUBLIC_* URLs and the Sentry flag in env)", () => {
    const s = JSON.stringify(eas);
    expect(s).not.toMatch(/token|secret|password|dsn|apiKey|api_key|serviceAccount|\.p8|\.p12|keystore|@sentry\.io/i);
    for (const p of profiles) for (const k of Object.keys(eas.build[p].env)) expect(k).toMatch(/^(SENTRY_DISABLE_AUTO_UPLOAD|EXPO_PUBLIC_API_BASE_URL|EXPO_PUBLIC_API_ENV)$/);
  });
  // INT-1: the client joins "/v1/..." paths onto EXPO_PUBLIC_API_BASE_URL (src/api/config.js
  // resolveApiUrl), and the API serves /v1/* at the origin (web uses https://api.prismplus.ai).
  // Bases are bare origins so requests do not become .../v1/v1/... . INT-1 flipped from known-defect to a passing test after the eas.json origin fix.
  test("INT-1: preview/production API base URLs are origins, so /v1 paths do not double", () => {
    const { resolveApiUrl } = require("../../src/api/config");
    for (const p of ["preview", "internal-stage", "production"]) {
      const base = eas.build[p].env.EXPO_PUBLIC_API_BASE_URL;
      expect(base).toMatch(/^https:\/\/[^/]+$/);
      expect(resolveApiUrl("/v1/me/account-deletion", base)).not.toMatch(/\/v1\/.*\/?v1\//);
    }
  });
  test("INT-1 evidence: the URLs the current bases actually produce", () => {
    const { resolveApiUrl } = require("../../src/api/config");
    expect(eas.build.production.env.EXPO_PUBLIC_API_BASE_URL).toBe("https://api.prismplus.ai");
    expect(eas.build.preview.env.EXPO_PUBLIC_API_BASE_URL).toBe("https://stage-api.prismplus.ai");
    expect(eas.build.preview.env.EXPO_PUBLIC_API_BASE_URL).not.toBe("https://stage.prismplus.ai");
    expect(resolveApiUrl("/v1/me", eas.build.production.env.EXPO_PUBLIC_API_BASE_URL)).toBe("https://api.prismplus.ai/v1/me");
    expect(resolveApiUrl("/v1/me", eas.build.preview.env.EXPO_PUBLIC_API_BASE_URL)).toBe("https://stage-api.prismplus.ai/v1/me");
  });
});
