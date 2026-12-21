/**
 * @jest-environment jsdom
 */
// vc15: in-app Android update notification (banner + Settings tab badge) and the Settings "App Update" card.
process.env.EXPO_PUBLIC_API_BASE_URL = "https://custom-api.example.test";
delete process.env.EXPO_PUBLIC_API_ENV;

jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => {
  const R = require("react");
  const Screen = (p) => {
    (global.__tabScreens = global.__tabScreens || []).push({ name: p.name, options: p.options || {} });
    const icon = p.options && p.options.tabBarIcon;
    return typeof icon === "function" ? icon({ color: "#000", size: 24, focused: false }) : null;
  };
  const Tabs = ({ children, screenLayout }) => {
    global.__screenLayout = screenLayout;
    const body = R.createElement(R.Fragment, null, children);
    return typeof screenLayout === "function" ? screenLayout({ children: body, route: {}, options: {}, navigation: {} }) : body;
  };
  Tabs.Screen = Screen;
  return {
    router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), dismissAll: jest.fn() },
    useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => ({}),
    Redirect: () => null,
    Link: ({ children }) => children,
    Tabs,
  };
});
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });
jest.mock("../src/utils/useUser", () => {
  const u = { data: { id: "u1", name: "Pat", email: "pat@example.invalid", role: "Technician" }, loading: false };
  return { __esModule: true, default: () => u, useUser: () => u };
});
jest.mock("../src/utils/auth/useAuth", () => ({ useAuth: () => ({ signOut: jest.fn() }) }));
jest.mock("../src/hooks/useLocationTracking", () => ({ useLocationTracking: () => ({}) }));
jest.mock("../src/hooks/useOfflineSync", () => ({
  useOfflineSync: () => ({ isOnline: true, isSyncing: false, syncError: null, lastSyncTime: null, pendingCount: 0, syncIssues: [], forceSync: jest.fn(), clearOfflineData: jest.fn() }),
  SYNC_REFRESH_FAILED_MESSAGE: "Could not refresh.",
}));
jest.mock("../src/components/LocationControl", () => ({ LocationControl: () => null }));
jest.mock("../src/components/CrashTestPanel", () => ({ CrashTestPanel: () => null }));
jest.mock("../src/components/SwitchViewControl", () => ({ __esModule: true, default: () => null }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return { ...actual, v1: { ...actual.v1, getWorkStatus: jest.fn(async () => ({ ok: true, data: { isClockedIn: false } })) } };
});

// Real Android expo-constants@18.0.8 shape (QA H-1): nativeBuildVersion absent, platform.android {}, and
// expoConfig.android.versionCode is app.json's static 1 even on EAS builds 10-15.
const mockConstants = { platform: { android: {} }, expoConfig: { version: "1.0.0", android: { versionCode: 1 } } };
jest.mock("expo-constants", () => ({ __esModule: true, default: mockConstants }));
const mockApplication = { nativeBuildVersion: "14", nativeApplicationVersion: "1.0.0" };
jest.mock("expo-application", () => mockApplication);

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { Platform, AppState, Linking } = require("react-native");
const fs = require("fs");
const path = require("path");

const appUpdate = require("../src/utils/appUpdate");
const {
  parseVersionCode, parseAndroidApp, validateStoreUrl, getInstalledVersionCode, getInstalledVersionName,
  formatInstalledLabel, isUpdateAvailable, openPlayStoreUpdate, fetchAndroidAppInfo, healthUrl,
  DEFAULT_PLAY_STORE_URL, PLAY_MARKET_URL,
} = appUpdate;

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const textOf = (node) => {
  if (node == null) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.children);
};
const allText = (tree) => textOf(tree.toJSON());
const hosts = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const press = async (tree, id) => {
  const n = tree.root.findAll((x) => x.props && x.props.testID === id && typeof x.props.onPress === "function" && typeof x.type !== "string")[0];
  if (!n) throw new Error("no pressable " + id);
  await act(async () => { await n.props.onPress(); });
};

const realFetch = globalThis.fetch;
const realOS = Platform.OS;
let appStateHandlers;
let addSpy;

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}
function health(latestVersionCode, extra = {}) {
  return jsonResponse({ status: "ok", androidApp: { latestVersionCode, latestVersionName: "1.0.0", storeUrl: DEFAULT_PLAY_STORE_URL, ...extra } });
}

const trees = [];
function render(el) {
  let t;
  act(() => { t = renderer.create(el); });
  trees.push(t);
  return t;
}
async function flush() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
}

function mountTabs() {
  const { useAuthStore } = require("../src/utils/auth/store");
  useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: "u1", role: "Technician", organizationId: "o1", permissions: [] } });
  const Layout = require("../src/app/(tabs)/_layout.jsx").default;
  const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Layout)));
}

function mountSettings() {
  const Settings = require("../src/app/(tabs)/settings.jsx").default;
  const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Settings)));
}

function mountSettingsInProvider() {
  const { AppUpdateProvider } = require("../src/hooks/useAppUpdateCheck");
  const Settings = require("../src/app/(tabs)/settings.jsx").default;
  const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(React.createElement(QueryClientProvider, { client: qc }, React.createElement(AppUpdateProvider, null, React.createElement(Settings))));
}

beforeEach(() => {
  Platform.OS = "android";
  mockConstants.expoConfig = { version: "1.0.0", android: { versionCode: 14 } };
  mockApplication.nativeBuildVersion = "14";
  mockApplication.nativeApplicationVersion = "1.0.0";
  global.__tabScreens = [];
  appStateHandlers = [];
  addSpy = jest.spyOn(AppState, "addEventListener").mockImplementation((type, handler) => {
    if (type === "change") appStateHandlers.push(handler);
    return { remove: jest.fn() };
  });
  globalThis.fetch = jest.fn(async () => health(14));
});

afterEach(() => {
  while (trees.length) { const t = trees.pop(); try { act(() => t.unmount()); } catch {} }
  addSpy.mockRestore();
  jest.restoreAllMocks();
  globalThis.fetch = realFetch;
  Platform.OS = realOS;
});

describe("vc15 app update: pure helpers", () => {
  test("parseVersionCode accepts positive integers (number or digit string) and rejects the rest", () => {
    expect(parseVersionCode(15)).toBe(15);
    expect(parseVersionCode("15")).toBe(15);
    for (const bad of [0, -1, 1.5, NaN, Infinity, "", "abc", "1.5", null, undefined, {}, [], true]) {
      expect(parseVersionCode(bad)).toBeNull();
    }
  });

  test("installed versionCode comes only from expo-application Application.nativeBuildVersion", () => {
    expect(getInstalledVersionCode({ application: { nativeBuildVersion: "15" } })).toBe(15);
    expect(getInstalledVersionCode({ application: { nativeBuildVersion: 15 } })).toBe(15);
    expect(getInstalledVersionCode()).toBe(14); // mocked module
    expect(formatInstalledLabel("1.0.0", 15)).toBe("1.0.0 (Build 15)");
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.dependencies["expo-application"]).toBe("~7.0.8");
  });

  describe("QA H-1: real expo-constants@18 Android shape never yields a false update", () => {
    const realShape = { platform: { android: {} }, expoConfig: { version: "1.0.0", android: { versionCode: 1 } } };
    test("real shape sanity: no nativeBuildVersion, platform.android empty, config versionCode 1", () => {
      expect(realShape.nativeBuildVersion).toBeUndefined();
      expect(realShape.platform.android).toEqual({});
      expect(realShape.expoConfig.android.versionCode).toBe(1);
    });
    test('Application.nativeBuildVersion "15" -> installed 15', () => {
      expect(getInstalledVersionCode({ application: { nativeBuildVersion: "15" }, constants: realShape })).toBe(15);
    });
    test('Application.nativeBuildVersion "14" -> installed 14', () => {
      expect(getInstalledVersionCode({ application: { nativeBuildVersion: "14" }, constants: realShape })).toBe(14);
    });
    test("Application.nativeBuildVersion missing/null/invalid -> null even though expoConfig.android.versionCode = 1", () => {
      for (const bad of [undefined, null, "", "abc", "0", 0, -1, "1.5"]) {
        expect(getInstalledVersionCode({ application: { nativeBuildVersion: bad }, constants: realShape })).toBeNull();
      }
      expect(getInstalledVersionCode({ application: null, constants: realShape })).toBeNull();
      expect(getInstalledVersionCode({ application: {}, constants: realShape })).toBeNull();
    });
    test("version name prefers Application.nativeApplicationVersion, falls back to expoConfig.version", () => {
      expect(getInstalledVersionName({ application: { nativeApplicationVersion: "1.0.1" }, constants: realShape })).toBe("1.0.1");
      expect(getInstalledVersionName({ application: { nativeApplicationVersion: null }, constants: realShape })).toBe("1.0.0");
      expect(getInstalledVersionName({ application: null, constants: null })).toBeNull();
    });
  });

  test("update available only when latest > current and both known", () => {
    expect(isUpdateAvailable(15, 14)).toBe(true);
    expect(isUpdateAvailable(14, 14)).toBe(false);
    expect(isUpdateAvailable(13, 14)).toBe(false);
    expect(isUpdateAvailable(15, null)).toBe(false);
    expect(isUpdateAvailable("x", 14)).toBe(false);
  });

  test("parseAndroidApp handles the contract payload and missing/malformed shapes", () => {
    expect(parseAndroidApp({ androidApp: { latestVersionCode: 15, latestVersionName: "1.0.0", storeUrl: DEFAULT_PLAY_STORE_URL } }))
      .toEqual({ latestVersionCode: 15, latestVersionName: "1.0.0", storeUrl: DEFAULT_PLAY_STORE_URL });
    for (const bad of [null, undefined, "str", 5, {}, { androidApp: null }, { androidApp: [] }, { androidApp: {} },
      { androidApp: { latestVersionCode: "abc" } }, { androidApp: { latestVersionCode: -3 } }]) {
      expect(parseAndroidApp(bad)).toBeNull();
    }
  });

  test("storeUrl: only https://play.google.com URLs are allowed, everything else falls back to the default", () => {
    expect(validateStoreUrl(DEFAULT_PLAY_STORE_URL)).toBe(DEFAULT_PLAY_STORE_URL);
    expect(validateStoreUrl("https://play.google.com/store/apps/details?id=ai.prismplus.technician")).toBe(DEFAULT_PLAY_STORE_URL);
    expect(validateStoreUrl("https://play.google.com/store/apps/details?id=other")).toBe(DEFAULT_PLAY_STORE_URL);
    for (const bad of ["http://play.google.com/store/apps/details?id=x", "https://evil.example/play.google.com",
      "https://play.google.com.evil.example/store", "https://play.google.com@evil.example/", "javascript:alert(1)",
      "intent://details?id=x", "market://details?id=x", "https://PLAY.GOOGLE.COM.evil.test/", "", null, 42,
      "https://play.google.com:8443/store", "https://notplay.google.com/store"]) {
      expect(validateStoreUrl(bad)).toBe(DEFAULT_PLAY_STORE_URL);
    }
    expect(parseAndroidApp({ androidApp: { latestVersionCode: 15, storeUrl: "https://evil.example/x" } }).storeUrl).toBe(DEFAULT_PLAY_STORE_URL);
  });

  test("Security L-1: storeUrl path must be exactly /store/apps/details and id must be ai.prismplus.technician", () => {
    for (const bad of [
      "https://play.google.com/store/apps/details/evil?id=ai.prismplus.technician",
      "https://play.google.com/store/apps/details/?id=ai.prismplus.technician",
      "https://play.google.com/store/apps/collection/topselling_free?id=ai.prismplus.technician",
      "https://play.google.com/store/apps/dev?id=ai.prismplus.technician",
      "https://play.google.com/?id=ai.prismplus.technician",
      "https://play.google.com/store/apps/details?id=com.evil.app",
      "https://play.google.com/store/apps/details",
      "https://play.google.com/store/apps/details?id=",
      "https://play.google.com/store/apps/details?id=ai.prismplus.technician.evil",
      "https://play.google.com/store/apps/details?ID=ai.prismplus.technician",
    ]) {
      expect(validateStoreUrl(bad)).toBe(DEFAULT_PLAY_STORE_URL);
    }
    expect(validateStoreUrl("https://play.google.com/store/apps/details?id=ai.prismplus.technician&hl=en"))
      .toBe("https://play.google.com/store/apps/details?id=ai.prismplus.technician&hl=en");
  });

  test("Security L-2: ASCII control characters are rejected and the normalized u.href is returned", () => {
    const ok = "https://play.google.com/store/apps/details?id=ai.prismplus.technician";
    for (const c of ["\r", "\n", "\0", "\t", "\u0001", "\u001F", "\u007F"]) {
      expect(validateStoreUrl(ok + c)).toBe(DEFAULT_PLAY_STORE_URL);
      expect(validateStoreUrl(c + ok)).toBe(DEFAULT_PLAY_STORE_URL);
      expect(validateStoreUrl("https://play.google.com/store/apps/" + c + "details?id=ai.prismplus.technician")).toBe(DEFAULT_PLAY_STORE_URL);
      expect(validateStoreUrl(ok.replace("?id=", "?id=" + c))).toBe(DEFAULT_PLAY_STORE_URL);
    }
    expect(validateStoreUrl("  " + ok + "  ")).toBe(ok);
    expect(validateStoreUrl("HTTPS://play.google.com/store/apps/details?id=ai.prismplus.technician")).toBe(ok);
    expect(validateStoreUrl("https://play.google.com/store/apps/details?id=ai.prismplus.technician&x=a b")).toBe(ok + "&x=a%20b");
  });

  test("/v1/health is requested on the configured API base URL", async () => {
    expect(healthUrl()).toBe("https://custom-api.example.test/v1/health");
    await fetchAndroidAppInfo();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(String(globalThis.fetch.mock.calls[0][0])).toBe("https://custom-api.example.test/v1/health");
  });

  test("fetch failures (network, HTTP error, invalid JSON, timeout) resolve safely", async () => {
    globalThis.fetch = jest.fn(async () => { throw new Error("offline"); });
    await expect(fetchAndroidAppInfo()).resolves.toMatchObject({ ok: false, info: null });
    globalThis.fetch = jest.fn(async () => jsonResponse({ androidApp: { latestVersionCode: 99 } }, 503));
    await expect(fetchAndroidAppInfo()).resolves.toMatchObject({ ok: false, reason: "http" });
    globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad json"); } }));
    await expect(fetchAndroidAppInfo()).resolves.toMatchObject({ ok: false, reason: "malformed" });
    globalThis.fetch = jest.fn(() => new Promise(() => {}));
    await expect(fetchAndroidAppInfo({ timeoutMs: 20 })).resolves.toMatchObject({ ok: false, reason: "timeout" });
    globalThis.fetch = undefined;
    await expect(fetchAndroidAppInfo()).resolves.toMatchObject({ ok: false });
  });
});

describe("vc15 app update: Play Store deep link + HTTPS fallback", () => {
  test("opens market://details?id=ai.prismplus.technician first", async () => {
    const linking = { openURL: jest.fn(async () => {}) };
    await expect(openPlayStoreUpdate(DEFAULT_PLAY_STORE_URL, linking)).resolves.toEqual({ opened: "market" });
    expect(PLAY_MARKET_URL).toBe("market://details?id=ai.prismplus.technician");
    expect(linking.openURL).toHaveBeenCalledTimes(1);
    expect(linking.openURL).toHaveBeenCalledWith("market://details?id=ai.prismplus.technician");
  });

  test("falls back to the https storeUrl when the market:// deep link rejects", async () => {
    const linking = { openURL: jest.fn(async (u) => { if (u.startsWith("market:")) throw new Error("no handler"); }) };
    const custom = "https://play.google.com/store/apps/details?id=ai.prismplus.technician&hl=en";
    await expect(openPlayStoreUpdate(custom, linking)).resolves.toEqual({ opened: "https" });
    expect(linking.openURL.mock.calls.map((c) => c[0])).toEqual([PLAY_MARKET_URL, custom]);
  });

  test("unsafe storeUrl falls back to the default Play URL; both failing resolves without throwing", async () => {
    const linking = { openURL: jest.fn(async (u) => { if (u.startsWith("market:")) throw new Error("no handler"); }) };
    await openPlayStoreUpdate("https://evil.example/phish", linking);
    expect(linking.openURL.mock.calls[1][0]).toBe(DEFAULT_PLAY_STORE_URL);
    const broken = { openURL: jest.fn(async () => { throw new Error("nope"); }) };
    await expect(openPlayStoreUpdate(undefined, broken)).resolves.toEqual({ opened: null });
    await expect(openPlayStoreUpdate(undefined, null)).resolves.toEqual({ opened: null });
  });
});

describe("vc15 app update: tabs banner + Settings badge + Settings card", () => {
  test("update available (latest 15 > installed 14): banner, Settings tab badge, card shows status + Update App", async () => {
    globalThis.fetch = jest.fn(async () => health(15));
    const tabs = mountTabs();
    await flush();
    expect(hosts(tabs, "app-update-banner")).toHaveLength(1);
    expect(allText(tabs)).toContain("Update available");
    expect(hosts(tabs, "app-update-banner-update").length).toBeGreaterThan(0);
    expect(hosts(tabs, "app-update-banner-dismiss").length).toBeGreaterThan(0);
    expect(hosts(tabs, "settings-tab-update-badge")).toHaveLength(1);
    const settingsTab = global.__tabScreens.find((s) => s.name === "settings");
    expect(typeof settingsTab.options.tabBarIcon).toBe("function");

    const settings = mountSettingsInProvider();
    await flush();
    expect(allText(settings)).toContain("Installed: 1.0.0 (Build 14)");
    expect(allText(settings)).toContain("Update available: v1.0.0 (Build 15)");
    expect(hosts(settings, "settings-app-update-update").length).toBeGreaterThan(0);
    expect(hosts(settings, "settings-app-update-check").length).toBeGreaterThan(0);
    expect(hosts(settings, "settings-app-update-open-store")).toHaveLength(0);

    const open = jest.spyOn(Linking, "openURL").mockResolvedValue();
    await press(settings, "settings-app-update-update");
    expect(open).toHaveBeenCalledWith("market://details?id=ai.prismplus.technician");
    open.mockClear();
    await press(tabs, "app-update-banner-update");
    expect(open).toHaveBeenCalledWith("market://details?id=ai.prismplus.technician");
  });

  test("up to date (latest 14 == installed 14): no banner, no badge, card shows Up to date + Check for Updates / Open Play Store", async () => {
    globalThis.fetch = jest.fn(async () => health(14));
    const tabs = mountTabs();
    await flush();
    expect(hosts(tabs, "app-update-banner")).toHaveLength(0);
    expect(hosts(tabs, "settings-tab-update-badge")).toHaveLength(0);

    const Settings = require("../src/app/(tabs)/settings.jsx").default;
    const settings = mountSettings();
    await flush();
    const t = allText(settings);
    expect(t).toContain("App Update");
    expect(t).toContain("Installed: 1.0.0 (Build 14)");
    expect(t).toContain("Up to date");
    expect(hosts(settings, "settings-app-update-check").length).toBeGreaterThan(0);
    expect(hosts(settings, "settings-app-update-open-store").length).toBeGreaterThan(0);
    expect(hosts(settings, "settings-app-update-update")).toHaveLength(0);
  });

  test('QA H-1 UI: Application.nativeBuildVersion "15" with latestVersionCode 15 -> up to date, no banner, no badge', async () => {
    mockApplication.nativeBuildVersion = "15";
    globalThis.fetch = jest.fn(async () => health(15));
    const tabs = mountTabs();
    await flush();
    expect(hosts(tabs, "app-update-banner")).toHaveLength(0);
    expect(hosts(tabs, "settings-tab-update-badge")).toHaveLength(0);
    const settings = mountSettings();
    await flush();
    expect(allText(settings)).toContain("Installed: 1.0.0 (Build 15)");
    expect(allText(settings)).toContain("Up to date");
    expect(allText(settings)).not.toContain("Update available");
  });

  test('QA H-1 UI: Application.nativeBuildVersion "14" with latestVersionCode 15 -> update available', async () => {
    mockApplication.nativeBuildVersion = "14";
    globalThis.fetch = jest.fn(async () => health(15));
    const tabs = mountTabs();
    await flush();
    expect(hosts(tabs, "app-update-banner")).toHaveLength(1);
    expect(hosts(tabs, "settings-tab-update-badge")).toHaveLength(1);
    const settings = mountSettings();
    await flush();
    expect(allText(settings)).toContain("Installed: 1.0.0 (Build 14)");
    expect(allText(settings)).toContain("Update available: v1.0.0 (Build 15)");
  });

  test.each([null, undefined, ""])("QA H-1 UI: Application.nativeBuildVersion %p (unknown) -> no false banner even with latest 15 and config versionCode 1", async (v) => {
    mockApplication.nativeBuildVersion = v;
    globalThis.fetch = jest.fn(async () => health(15));
    const tabs = mountTabs();
    await flush();
    expect(hosts(tabs, "app-update-banner")).toHaveLength(0);
    expect(hosts(tabs, "settings-tab-update-badge")).toHaveLength(0);
    const settings = mountSettings();
    await flush();
    expect(allText(settings)).not.toContain("Update available");
    expect(allText(settings)).not.toContain("Build 1)");
  });

  test("older server version (latest 13 < installed 14) is up to date", async () => {
    globalThis.fetch = jest.fn(async () => health(13));
    const tabs = mountTabs();
    await flush();
    expect(hosts(tabs, "app-update-banner")).toHaveLength(0);
    expect(hosts(tabs, "settings-tab-update-badge")).toHaveLength(0);
  });

  test.each([
    ["missing androidApp", async () => jsonResponse({ status: "ok" })],
    ["malformed latestVersionCode", async () => jsonResponse({ androidApp: { latestVersionCode: "soon" } })],
    ["androidApp not an object", async () => jsonResponse({ androidApp: "15" })],
    ["invalid JSON", async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad"); } })],
    ["HTTP 500", async () => jsonResponse({ error: "boom" }, 500)],
    ["network error", async () => { throw new Error("Network request failed"); }],
  ])("%s: safe fallback, no crash, no banner, app usable", async (_label, impl) => {
    globalThis.fetch = jest.fn(impl);
    const tabs = mountTabs();
    await flush();
    expect(hosts(tabs, "app-update-banner")).toHaveLength(0);
    expect(hosts(tabs, "settings-tab-update-badge")).toHaveLength(0);
    expect(global.__tabScreens.map((s) => s.name)).toContain("settings");

    const Settings = require("../src/app/(tabs)/settings.jsx").default;
    const settings = mountSettings();
    await flush();
    const t = allText(settings);
    expect(t).toContain("App Update");
    expect(t).toContain("Check for Updates");
    expect(t).not.toContain("Update available");
    expect(t).toContain("Manage Account");
  });

  test("unreadable installed version: never reports an update", async () => {
    mockApplication.nativeBuildVersion = null;
    globalThis.fetch = jest.fn(async () => health(99));
    const tabs = mountTabs();
    await flush();
    expect(hosts(tabs, "app-update-banner")).toHaveLength(0);
  });

  test("banner Dismiss hides the banner (badge stays), without crashing", async () => {
    globalThis.fetch = jest.fn(async () => health(15));
    const tabs = mountTabs();
    await flush();
    expect(hosts(tabs, "app-update-banner")).toHaveLength(1);
    await press(tabs, "app-update-banner-dismiss");
    expect(hosts(tabs, "app-update-banner")).toHaveLength(0);
    expect(hosts(tabs, "settings-tab-update-badge")).toHaveLength(1);
  });

  test("returning to the foreground (AppState -> active) re-checks /v1/health", async () => {
    globalThis.fetch = jest.fn(async () => health(14));
    const tabs = mountTabs();
    await flush();
    const launchCalls = globalThis.fetch.mock.calls.length;
    expect(launchCalls).toBeGreaterThanOrEqual(1);
    expect(hosts(tabs, "app-update-banner")).toHaveLength(0);
    expect(appStateHandlers.length).toBeGreaterThanOrEqual(1);

    await act(async () => { appStateHandlers.forEach((h) => h("background")); });
    await flush();
    expect(globalThis.fetch.mock.calls.length).toBe(launchCalls);

    globalThis.fetch = jest.fn(async () => health(15));
    await act(async () => { appStateHandlers.forEach((h) => h("active")); });
    await flush();
    expect(globalThis.fetch.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(hosts(tabs, "app-update-banner")).toHaveLength(1);
  });

  test("Settings 'Check for Updates' re-checks /v1/health and updates the status", async () => {
    globalThis.fetch = jest.fn(async () => health(14));
    const Settings = require("../src/app/(tabs)/settings.jsx").default;
    const settings = mountSettings();
    await flush();
    expect(allText(settings)).toContain("Up to date");
    const before = globalThis.fetch.mock.calls.length;
    globalThis.fetch = jest.fn(async () => health(16));
    await press(settings, "settings-app-update-check");
    await flush();
    expect(globalThis.fetch.mock.calls.length).toBeGreaterThan(0);
    expect(before).toBeGreaterThan(0);
    expect(allText(settings)).toContain("Update available: v1.0.0 (Build 16)");
  });

  test("non-Android: no /v1/health call, no card, no banner", async () => {
    Platform.OS = "ios";
    globalThis.fetch = jest.fn(async () => health(99));
    const tabs = mountTabs();
    await flush();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(hosts(tabs, "app-update-banner")).toHaveLength(0);
    const Settings = require("../src/app/(tabs)/settings.jsx").default;
    const settings = mountSettings();
    await flush();
    expect(hosts(settings, "settings-app-update-card")).toHaveLength(0);
  });

  test("MQA-24: App Update card sits above the tucked Manage Account section, which stays last", async () => {
    globalThis.fetch = jest.fn(async () => health(15));
    const Settings = require("../src/app/(tabs)/settings.jsx").default;
    const settings = mountSettings();
    await flush();
    const t = allText(settings);
    expect(t.indexOf("App Update")).toBeGreaterThan(t.indexOf("Sign Out"));
    expect(t.indexOf("Manage Account")).toBeGreaterThan(t.indexOf("App Update"));
    const json = settings.toJSON();
    const scroll = (function find(n) { if (!n || typeof n === "string") return null; if (n.type === "RCTScrollView") return n; for (const c of n.children || []) { const f = find(c); if (f) return f; } return null; })(json);
    const content = scroll.children[0];
    expect(content.children[content.children.length - 1].props.testID).toBe("settings-manage-account-section");
    expect(read("src/app/(tabs)/settings.jsx")).toContain("Delete account");
  });
});
