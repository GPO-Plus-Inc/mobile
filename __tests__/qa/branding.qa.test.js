// QA (Prism QA & Test) 0020 - PRISM+ branding gate: app config, assets, org color override.
// Known-defect tests use test.failing; flip to test() when fixed (IDs match /workspace/qa/branding-verify/report.md).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@/api/v1", () => ({ v1: { getOrganization: jest.fn() } }));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));

const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "../..");
const app = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8")).expo;

function png(rel) {
  const b = fs.readFileSync(path.join(ROOT, rel));
  expect(b.slice(1, 4).toString()).toBe("PNG");
  const colorType = b[25]; // 2 = RGB, 6 = RGBA
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), alpha: colorType === 6 || colorType === 4, bytes: b.length };
}

describe("QA 0020: app config", () => {
  test("name and approved IDs", () => {
    // vc14 item 4 (rename to PRISM+): was "PRISM+ Technician".
    expect(app.name).toBe("PRISM+");
    expect(app.android.package).toBe("ai.prismplus.technician");
    expect(app.ios.bundleIdentifier).toBe("ai.prismplus.technician");
  });
  test("no scaffold IDs or names left in app.json", () => {
    const s = JSON.stringify(app);
    expect(s).not.toMatch(/xyz\.create|CreateExpoEnvironment|Anything/i);
  });
  test("android permissions are exactly the PR #2 location+camera set; RECORD_AUDIO blocked and never granted", () => {
    // Integration reconcile: PR #14 pinned permissions to [] (branding-only); PR #2 adds the
    // declared location/camera permissions. Audio must still never be requested.
    expect(app.android.permissions).toEqual([
      "android.permission.ACCESS_COARSE_LOCATION",
      "android.permission.ACCESS_FINE_LOCATION",
      "android.permission.ACCESS_BACKGROUND_LOCATION",
      "android.permission.FOREGROUND_SERVICE",
      "android.permission.FOREGROUND_SERVICE_LOCATION",
      "android.permission.POST_NOTIFICATIONS", // Gate B F-1: the foreground-service notice (Android 13+)
      "android.permission.CAMERA",
    ]);
    expect(app.android.permissions).not.toContain("android.permission.RECORD_AUDIO");
    expect(app.android.blockedPermissions).toContain("android.permission.RECORD_AUDIO");
  });
  test("icon/adaptive/splash/favicon point at existing PNGs with the expected shape", () => {
    const splash = app.plugins.find((p) => Array.isArray(p) && p[0] === "expo-splash-screen")[1];
    const icon = png(app.icon);
    expect(icon).toMatchObject({ w: 1024, h: 1024, alpha: false });
    expect(png(app.android.adaptiveIcon.foregroundImage)).toMatchObject({ w: 1024, h: 1024, alpha: true });
    expect(png(splash.image)).toMatchObject({ w: 1024, h: 1024, alpha: true });
    expect(png(app.web.favicon)).toMatchObject({ w: 48, h: 48 });
    expect(app.android.adaptiveIcon.backgroundColor).toBe("#1F2937");
    expect(splash.backgroundColor).toBe("#1F2937");
  });
  test("approved slug and scheme (42b06ef)", () => {
    expect(app.slug).toBe("prismplus-technician");
    expect(app.scheme).toBe("prismplus");
  });
});

describe("QA 0020: brand constants", () => {
  test("brand.js placeholder palette", () => {
    const { BRAND } = require("../../src/constants/brand");
    expect(BRAND).toMatchObject({ appName: "PRISM+", header: "#1F2937", accent: "#DC2626", onBackground: "#FFFFFF" });
    expect(Object.isFrozen(BRAND)).toBe(true);
  });
});

describe("QA 0020: useBranding org override", () => {
  const React = require("react");
  const renderer = require("react-test-renderer");
  const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
  const AsyncStorage = require("@react-native-async-storage/async-storage");

  async function run(orgResponse) {
    const { v1 } = require("@/api/v1");
    v1.getOrganization.mockReset();
    v1.getOrganization.mockResolvedValue(orgResponse);
    await AsyncStorage.clear();
    const useBranding = require("../../src/utils/useBranding").default;
    let result;
    function Probe() { result = useBranding(); return null; }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    let t;
    await renderer.act(async () => { t = renderer.create(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Probe))); });
    await renderer.act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    renderer.act(() => t.unmount());
    qc.clear();
    return result;
  }

  test("org header_color / accent_color override brand defaults", async () => {
    const r = await run({ ok: true, data: { header_color: "#112233", accent_color: "#ABCDEF" } });
    expect(r.header).toBe("#112233");
    expect(r.accent).toBe("#ABCDEF");
  });
  test("falls back to brand.js when the org has no colors", async () => {
    const r = await run({ ok: true, data: { name: "Acme" } });
    expect(r.header).toBe("#1F2937");
    expect(r.accent).toBe("#DC2626");
  });
  test("falls back to brand.js when the org call fails", async () => {
    const r = await run({ ok: false, data: null });
    expect(r.header).toBe("#1F2937");
    expect(r.accent).toBe("#DC2626");
  });
  test("empty-string colors fall back", async () => {
    const r = await run({ ok: true, data: { header_color: "", accent_color: "" } });
    expect([r.header, r.accent]).toEqual(["#1F2937", "#DC2626"]);
  });
  // B1: no validation; invalid/non-string org colors are passed straight into styles.
  test("[B1] invalid or non-string org colors fall back to brand.js", async () => {
    const r = await run({ ok: true, data: { header_color: "not-a-color", accent_color: { r: 1 } } });
    expect([r.header, r.accent]).toEqual(["#1F2937", "#DC2626"]);
  });
});

describe("QA 0020: R2-2 boundary (Bearer/Basic/Token)", () => {
  let m;
  beforeAll(() => { jest.isolateModules(() => { m = require("../../src/utils/crashReporting"); }); });
  test("16+ char credentials after Bearer, Basic and Token are filtered", () => {
    for (const scheme of ["Bearer", "Basic", "Token", "bearer"]) {
      expect(m.scrubString(`${scheme} abcdEFGH12345678`)).toBe(`${scheme} [Filtered]`);
      expect(m.scrubString(`Authorization: ${scheme} qaFAKE0123456789abcdefXYZ==`)).not.toContain("qaFAKE0123456789abcdefXYZ");
      expect(m.scrubString(`retry ${scheme} qaFAKE0123456789abcdefXYZ== now`)).toBe(`retry ${scheme} [Filtered] now`);
    }
  });
  test("prose survives", () => {
    expect(m.scrubString("Token refresh failed (401)")).toBe("Token refresh failed (401)");
    expect(m.scrubString("Basic plan selected")).toBe("Basic plan selected");
  });
});

describe("QA 0020: leftover scaffold UI text", () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
  test("no Anything/create.xyz/createanything branding in app source (excluding scaffold internals listed below)", () => {
    const hits = [];
    const walk = (d) => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const rel = path.join(d, e.name);
      if (e.isDirectory()) { if (!["legacy", "__create"].includes(e.name)) walk(rel); continue; }
      if (/\.(jsx?|tsx?)$/.test(e.name) && /create\.xyz|createanything|CreateExpoEnvironment|xyz\.create/i.test(read(rel))) hits.push(rel);
    } };
    walk("src");
    expect(hits).toEqual([]);
  });
  // B2: the native +not-found screen is scaffold developer UI ("isn't part of your project", route list).
  // With scheme "prismplus" any unknown prismplus:// link reaches it.
  test("[B2] +not-found has no scaffold developer copy or route list", () => {
    const s = read("src/app/+not-found.tsx");
    expect(s).not.toMatch(/isn't part of your|Check out all your project's routes|useSitemap/);
  });
  // B3: dev-only error boundary text points at createanything.com and "the AI agent".
  test("[B3] DeviceErrorBoundary has no createanything.com / AI-agent copy", () => {
    expect(read("__create/DeviceErrorBoundary.tsx")).not.toMatch(/createanything\.com|AI agent/);
  });
});
