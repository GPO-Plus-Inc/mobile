jest.setTimeout(20000); // QA L-1: cold-cache runs of this suite can exceed the 5s default
/**
 * @jest-environment jsdom
 */
// vc20: Settings "App Update" card polish: "Check for Updates" on the left, visible "Checking…" state on a manual
// re-check (even when already Up to date / Update available), and a "Last checked" timestamp in the status line.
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
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), dismissAll: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Redirect: () => null,
  Link: ({ children }) => children,
}));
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

const mockConstants = { platform: { android: {} }, expoConfig: { version: "1.0.0", android: { versionCode: 1 } } };
jest.mock("expo-constants", () => ({ __esModule: true, default: mockConstants }));
const mockApplication = { nativeBuildVersion: "14", nativeApplicationVersion: "1.0.0" };
jest.mock("expo-application", () => mockApplication);

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { Platform, AppState } = require("react-native");
const fs = require("fs");
const path = require("path");

const { DEFAULT_PLAY_STORE_URL, UPDATE_STATUS } = require("../src/utils/appUpdate");
const { formatLastChecked, appUpdateStatusText } = require("../src/components/AppUpdate.jsx");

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
const pressables = (tree, id) =>
  tree.root.findAll((x) => x.props && x.props.testID === id && typeof x.props.onPress === "function" && typeof x.type !== "string");
const statusText = (tree) => {
  const n = hosts(tree, "settings-app-update-status");
  return n.length ? textOf(n[0]) : "";
};

/** Document-order list of the card's button testIDs. */
function buttonOrder(tree) {
  const ids = [];
  (function walk(n) {
    if (!n || typeof n === "string") return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    const id = n.props && n.props.testID;
    if (["settings-app-update-check", "settings-app-update-open-store", "settings-app-update-update"].includes(id)) ids.push(id);
    (n.children || []).forEach(walk);
  })(tree.toJSON());
  return ids;
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}
function health(latestVersionCode, extra = {}) {
  return jsonResponse({ status: "ok", androidApp: { latestVersionCode, latestVersionName: "1.0.0", storeUrl: DEFAULT_PLAY_STORE_URL, ...extra } });
}
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

const realFetch = globalThis.fetch;
const realOS = Platform.OS;
let addSpy;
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
function mountSettings() {
  const Settings = require("../src/app/(tabs)/settings.jsx").default;
  const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Settings)));
}

/** Press without awaiting completion (so the in-flight state can be inspected). */
async function startPress(tree, id) {
  const n = pressables(tree, id)[0];
  if (!n) throw new Error("no pressable " + id);
  let p;
  await act(async () => {
    p = n.props.onPress();
    await Promise.resolve();
    await Promise.resolve();
  });
  // Wrapped: returning p directly would make `await startPress()` wait for the deferred check.
  return { promise: p };
}

beforeEach(() => {
  Platform.OS = "android";
  mockApplication.nativeBuildVersion = "14";
  mockApplication.nativeApplicationVersion = "1.0.0";
  addSpy = jest.spyOn(AppState, "addEventListener").mockImplementation(() => ({ remove: jest.fn() }));
  globalThis.fetch = jest.fn(async () => health(14));
});

afterEach(() => {
  while (trees.length) { const t = trees.pop(); try { act(() => t.unmount()); } catch {} }
  addSpy.mockRestore();
  jest.restoreAllMocks();
  globalThis.fetch = realFetch;
  Platform.OS = realOS;
});

describe("vc20 formatLastChecked (pure)", () => {
  const t0 = new Date(2026, 11, 22, 13, 5, 0).getTime(); // local Dec 22, 2026 1:05 PM
  test('"Checked just now" under 60 s (and for a slightly future clock)', () => {
    expect(formatLastChecked(t0, t0)).toBe("Checked just now");
    expect(formatLastChecked(t0, t0 + 59_999)).toBe("Checked just now");
    expect(formatLastChecked(t0, t0 - 5_000)).toBe("Checked just now");
  });
  test("local time at 60 s or older on the same day", () => {
    const expected = "Checked " + new Date(t0).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    expect(formatLastChecked(t0, t0 + 60_000)).toBe(expected);
    expect(formatLastChecked(t0, t0 + 3 * 60 * 60_000)).toBe(expected);
    expect(expected).not.toContain("just now");
  });
  test("earlier day includes a short date", () => {
    const later = t0 + 26 * 60 * 60_000;
    const s = formatLastChecked(t0, later);
    expect(s.startsWith("Checked ")).toBe(true);
    expect(s).toContain(new Date(t0).toLocaleDateString(undefined, { month: "short", day: "numeric" }));
  });
  test("never checked / invalid -> empty string", () => {
    for (const bad of [null, undefined, 0, -1, NaN, Infinity, "123", {}]) expect(formatLastChecked(bad, t0)).toBe("");
  });
});

describe("vc20 appUpdateStatusText", () => {
  const now = Date.now();
  test("confirmed results append the last-checked time", () => {
    expect(appUpdateStatusText({ status: UPDATE_STATUS.UP_TO_DATE, lastCheckedAt: now }))
      .toBe("Up to date \u00b7 Checked just now");
    expect(appUpdateStatusText({ updateAvailable: true, status: UPDATE_STATUS.AVAILABLE, latestVersionName: "1.0.0", latestVersionCode: 20, lastCheckedAt: now }))
      .toBe("Update available: v1.0.0 (Build 20) \u00b7 Checked just now");
  });
  test("no timestamp before any successful check; failures keep their fixed copy", () => {
    expect(appUpdateStatusText({ status: UPDATE_STATUS.UP_TO_DATE, lastCheckedAt: null })).toBe("Up to date");
    expect(appUpdateStatusText({ status: UPDATE_STATUS.UNKNOWN, lastCheckedAt: null })).toBe("Couldn\u2019t check for updates");
    expect(appUpdateStatusText({ status: UPDATE_STATUS.CHECKING, lastCheckedAt: null })).toBe("Checking for updates\u2026");
    expect(appUpdateStatusText({ status: UPDATE_STATUS.IDLE })).toBe("");
  });
});

describe("vc20 Settings App Update card: button order", () => {
  test("up to date: Check for Updates is left of Open Play Store", async () => {
    globalThis.fetch = jest.fn(async () => health(14));
    const s = mountSettings();
    await flush();
    expect(statusText(s)).toBe("Up to date \u00b7 Checked just now");
    expect(buttonOrder(s)).toEqual(["settings-app-update-check", "settings-app-update-open-store"]);
  });

  test("check failed (unknown): Check for Updates is left of Open Play Store", async () => {
    globalThis.fetch = jest.fn(async () => { throw new Error("offline"); });
    const s = mountSettings();
    await flush();
    expect(statusText(s)).toBe("Couldn\u2019t check for updates");
    expect(buttonOrder(s)).toEqual(["settings-app-update-check", "settings-app-update-open-store"]);
  });

  test("initial check still in flight (idle/checking): Check for Updates is left of Open Play Store", async () => {
    const d = deferred();
    globalThis.fetch = jest.fn(() => d.promise);
    const s = mountSettings();
    await flush();
    expect(buttonOrder(s)).toEqual(["settings-app-update-check", "settings-app-update-open-store"]);
    // launch check in flight -> button already shows the checking state
    expect(hosts(s, "settings-app-update-check-spinner").length).toBeGreaterThan(0);
    await act(async () => { d.resolve(health(14)); });
    await flush();
    expect(hosts(s, "settings-app-update-check-spinner")).toHaveLength(0);
  });

  test("update available: Check for Updates is left of Update App", async () => {
    globalThis.fetch = jest.fn(async () => health(20));
    const s = mountSettings();
    await flush();
    expect(statusText(s)).toBe("Update available: v1.0.0 (Build 20) \u00b7 Checked just now");
    expect(buttonOrder(s)).toEqual(["settings-app-update-check", "settings-app-update-update"]);
    expect(hosts(s, "settings-app-update-open-store")).toHaveLength(0);
  });
});

describe("vc20 Settings App Update card: manual check feedback", () => {
  test.each([
    ["UP_TO_DATE", 14, "Up to date \u00b7 Checked just now"],
    ["AVAILABLE", 20, "Update available: v1.0.0 (Build 20) \u00b7 Checked just now"],
  ])("tapping Check for Updates while already %s shows Checking… + spinner, disables the button, then restores", async (_label, latest, expectedStatus) => {
    globalThis.fetch = jest.fn(async () => health(latest));
    const s = mountSettings();
    await flush();
    expect(statusText(s)).toBe(expectedStatus);
    expect(pressables(s, "settings-app-update-check")[0].props.disabled).toBeFalsy();

    const d = deferred();
    globalThis.fetch = jest.fn(() => d.promise);
    const pending = await startPress(s, "settings-app-update-check");

    const btn = pressables(s, "settings-app-update-check")[0];
    expect(btn.props.disabled).toBe(true);
    expect(btn.props.accessibilityState).toEqual({ disabled: true, busy: true });
    expect(hosts(s, "settings-app-update-check-spinner").length).toBeGreaterThan(0);
    expect(allText(s)).toContain("Checking\u2026");
    expect(textOf(hosts(s, "settings-app-update-check")[0])).not.toContain("Check for Updates");
    // Confirmed status stays visible while re-checking.
    expect(statusText(s)).toBe(expectedStatus);
    const flat = [].concat(pressables(s, "settings-app-update-check")[0].props.style).flat(Infinity).filter(Boolean);
    expect(flat.some((st) => st.opacity === 0.7)).toBe(true);

    // A second tap while checking does not start another request.
    const calls = globalThis.fetch.mock.calls.length;
    // Fire a second tap without awaiting it: it must join the in-flight request, not start a new one.
    let second;
    act(() => { second = btn.props.onPress ? btn.props.onPress() : null; });
    await new Promise((r) => setTimeout(r, 0));
    expect(globalThis.fetch.mock.calls.length).toBe(calls);

    await act(async () => { d.resolve(health(latest)); await pending.promise; });
    await flush();
    const after = pressables(s, "settings-app-update-check")[0];
    expect(after.props.disabled).toBeFalsy();
    expect(after.props.accessibilityState).toEqual({ disabled: false, busy: false });
    expect(hosts(s, "settings-app-update-check-spinner")).toHaveLength(0);
    expect(textOf(hosts(s, "settings-app-update-check")[0])).toBe("Check for Updates");
    expect(statusText(s)).toBe(expectedStatus);
  });

  test("manual re-check that fails keeps the confirmed status and its previous last-checked time; button restored", async () => {
    globalThis.fetch = jest.fn(async () => health(14));
    const s = mountSettings();
    await flush();
    expect(statusText(s)).toBe("Up to date \u00b7 Checked just now");
    globalThis.fetch = jest.fn(async () => { throw new Error("offline"); });
    await startPress(s, "settings-app-update-check");
    await flush();
    expect(statusText(s)).toBe("Up to date \u00b7 Checked just now");
    expect(pressables(s, "settings-app-update-check")[0].props.disabled).toBeFalsy();
    expect(hosts(s, "settings-app-update-check-spinner")).toHaveLength(0);
  });

  test("status line shows the local time for an older check and returns to 'just now' after a new manual check", async () => {
    const realNow = Date.now;
    let offset = 0;
    jest.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
    globalThis.fetch = jest.fn(async () => health(14));
    const s = mountSettings();
    await flush();
    expect(statusText(s)).toBe("Up to date \u00b7 Checked just now");

    // 5 minutes later a re-render (manual check that fails) shows the older check's local time.
    offset = 5 * 60_000;
    globalThis.fetch = jest.fn(async () => { throw new Error("offline"); });
    await startPress(s, "settings-app-update-check");
    await flush();
    const older = statusText(s);
    expect(older.startsWith("Up to date \u00b7 Checked ")).toBe(true);
    expect(older).not.toContain("just now");

    // A successful manual check updates the timestamp back to "just now".
    globalThis.fetch = jest.fn(async () => health(14));
    await startPress(s, "settings-app-update-check");
    await flush();
    expect(statusText(s)).toBe("Up to date \u00b7 Checked just now");
  });

  test("source: Blend palette only, no new timers or native modules, no completedAt/cancelledAt writes", () => {
    for (const f of ["src/components/AppUpdate.jsx", "src/hooks/useAppUpdateCheck.js"]) {
      const src = read(f);
      // Only hex literal allowed is the pre-existing white badge glyph text; everything else uses BLEND.*
      const hexes = (src.match(/#[0-9a-fA-F]{3,8}\b/g) || []).filter((h) => h.toUpperCase() !== "#FFFFFF");
      expect(hexes).toEqual([]);
      if (f.endsWith(".jsx")) expect(src).toContain("BLEND.primary");
      expect(src).not.toMatch(/#(2563EB|3B82F6|4F46E5|1D4ED8)/i);
      expect(src).not.toMatch(/completedAt|cancelledAt/);
      expect(src).not.toMatch(/setInterval|setTimeout/);
    }
  });
});
