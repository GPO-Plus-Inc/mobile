// vc16: startup loading indicator. The app used to keep the static native splash up (and render nothing)
// until the session bootstrap finished, which looked frozen on launch. Now the root layout renders a
// branded StartupLoadingScreen while the session is checked, and the native splash is dismissed as soon
// as that screen mounts / lays out.
const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn() };
let mockSegments = [];
jest.mock("expo-router", () => {
  const R = require("react");
  const Stack = ({ children }) => R.createElement("Stack", null, children);
  Stack.Screen = () => null;
  return {
    router: mockRouter,
    useSegments: () => mockSegments,
    Stack,
    Redirect: ({ href }) => {
      mockRouter.replace(href);
      return R.createElement("Redirect", { href });
    },
  };
});
jest.mock("expo-splash-screen", () => ({
  preventAutoHideAsync: jest.fn(async () => true),
  hideAsync: jest.fn(async () => true),
}));
jest.mock("react-native-gesture-handler", () => ({ GestureHandlerRootView: ({ children }) => children }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("../src/utils/auth/useAuthModal", () => ({ AuthModal: () => null }), { virtual: true });
jest.mock("../src/api", () => ({
  apiClient: { subscribeForcedSignOut: () => () => {}, probeRefresh: jest.fn(async () => ({ ok: true })) },
}));
jest.mock("../src/utils/crashReporting", () => ({ initCrashReporting: jest.fn(), setCrashUser: jest.fn(), wrapRoot: (C) => C }));
jest.mock("../src/utils/pendingDeletion", () => ({ resolvePendingDeletion: jest.fn(async () => ({ action: "none" })) }));
jest.mock("../src/utils/wipeLocalData", () => ({ wipeLocalData: jest.fn() }));
jest.mock("../src/utils/wipeComplete", () => ({ markWipeComplete: jest.fn() }));
jest.mock("../src/utils/onForcedSignOut", () => ({ onForcedSignOut: jest.fn() }));
jest.mock("../src/utils/auth/useAuth", () => {
  const { useAuthStore } = require("../src/utils/auth/store");
  return {
    useAuth: () => ({
      initiate: () => {},
      isReady: useAuthStore((s) => s.isReady),
      isAuthenticated: useAuthStore((s) => s.isAuthenticated),
      user: useAuthStore((s) => s.user),
    }),
  };
});
jest.mock("../src/utils/useVisibleStaffTabs", () => ({
  useVisibleStaffTabs: () => ({ home: true, jobs: true, settings: true }),
}));

const fs = require("fs");
const path = require("path");
const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const SplashScreen = require("expo-splash-screen");
const { useAuthStore } = require("../src/utils/auth/store");
const { BLEND } = require("../src/constants/brand");
const {
  StartupLoadingScreen,
  hideNativeSplashSafely,
  STARTUP_STATUS_BOOT,
  STARTUP_STATUS_SESSION,
  STARTUP_BOOT_TEXT_MS,
} = require("../src/components/StartupLoadingScreen");
const RootLayout = require("../src/app/_layout").default;
const IndexRoute = require("../src/app/index").default;

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

let tree;
async function mount(el) {
  await act(async () => {
    tree = renderer.create(el);
  });
  return tree;
}
async function update(el) {
  await act(async () => {
    tree.update(el);
  });
}
const byId = (id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const hostById = (id) => byId(id)[0];
const statusText = () => {
  const node = hostById("startup-loading-status");
  const kids = node ? node.children : [];
  return kids.filter((c) => typeof c === "string").join("");
};
const spinners = () => tree.root.findAll((n) => n.type === "ActivityIndicator" || (typeof n.type === "string" && n.type === "ActivityIndicator"));
const stacks = () => tree.root.findAll((n) => n.type === "Stack");

beforeEach(() => {
  jest.clearAllMocks();
  mockSegments = [];
  SplashScreen.hideAsync.mockImplementation(async () => true);
  useAuthStore.setState({ isReady: false, isAuthenticated: false, user: null, auth: null, featureFlags: {} });
});
afterEach(() => {
  if (tree) {
    act(() => tree.unmount());
    tree = null;
  }
  jest.useRealTimers();
});

describe("StartupLoadingScreen", () => {
  test("renders the spinner and 'Loading PRISM\u2026' immediately on mount, with progressbar accessibility", async () => {
    await mount(React.createElement(StartupLoadingScreen));
    expect(hostById("startup-loading-screen")).toBeTruthy();
    expect(hostById("startup-loading-spinner")).toBeTruthy();
    expect(hostById("startup-loading-spinner").props.color).toBe(BLEND.teal);
    expect(statusText()).toBe(STARTUP_STATUS_BOOT);
    expect(STARTUP_STATUS_BOOT).toBe("Loading PRISM+\u2026");
    const root = hostById("startup-loading-screen");
    expect(root.props.accessibilityRole).toBe("progressbar");
    expect(root.props.accessibilityLabel).toBe(STARTUP_STATUS_BOOT);
    expect(root.props.accessibilityState).toEqual({ busy: true });
    // Same background as the native splash, so no white flash.
    const flat = [].concat(root.props.style).reduce((a, s) => Object.assign(a, s || {}), {});
    expect(flat.backgroundColor).toBe("#1F2937");
    expect(JSON.parse(read("app.json")).expo.plugins.find((p) => Array.isArray(p) && p[0] === "expo-splash-screen")[1].backgroundColor).toBe("#1F2937");
    expect(byId("prism-brand-mark")).toHaveLength(1);
  });

  test("switches to 'Checking session\u2026' while the session check continues", async () => {
    jest.useFakeTimers();
    await mount(React.createElement(StartupLoadingScreen));
    expect(statusText()).toBe(STARTUP_STATUS_BOOT);
    await act(async () => {
      jest.advanceTimersByTime(STARTUP_BOOT_TEXT_MS);
    });
    expect(statusText()).toBe(STARTUP_STATUS_SESSION);
    expect(STARTUP_STATUS_SESSION).toBe("Checking session\u2026");
    expect(hostById("startup-loading-screen").props.accessibilityLabel).toBe(STARTUP_STATUS_SESSION);
    expect(hostById("startup-loading-spinner")).toBeTruthy();
  });

  test("an explicit status prop wins", async () => {
    await mount(React.createElement(StartupLoadingScreen, { status: "Checking session\u2026" }));
    expect(statusText()).toBe("Checking session\u2026");
  });

  test("dismisses the native splash on mount and on layout", async () => {
    await mount(React.createElement(StartupLoadingScreen));
    expect(SplashScreen.hideAsync).toHaveBeenCalled();
    SplashScreen.hideAsync.mockClear();
    const onReady = jest.fn();
    await update(React.createElement(StartupLoadingScreen, { onReady }));
    await act(async () => {
      hostById("startup-loading-screen").props.onLayout({ nativeEvent: { layout: {} } });
    });
    expect(SplashScreen.hideAsync).toHaveBeenCalledTimes(1);
    expect(onReady).toHaveBeenCalledTimes(1);
  });

  test("hideAsync rejection or throw never crashes startup", async () => {
    SplashScreen.hideAsync.mockImplementation(() => Promise.reject(new Error("already hidden")));
    await expect(mount(React.createElement(StartupLoadingScreen))).resolves.toBeTruthy();
    await act(async () => {
      await Promise.resolve();
    });
    expect(hostById("startup-loading-spinner")).toBeTruthy();

    SplashScreen.hideAsync.mockImplementation(() => {
      throw new Error("native module missing");
    });
    expect(() => hideNativeSplashSafely()).not.toThrow();

    SplashScreen.hideAsync.mockImplementation(() => undefined);
    expect(() => hideNativeSplashSafely()).not.toThrow();
  });

  test("clears its status timer on unmount (no leftover timers)", async () => {
    jest.useFakeTimers();
    const setSpy = jest.spyOn(global, "setTimeout");
    const clearSpy = jest.spyOn(global, "clearTimeout");
    await mount(React.createElement(StartupLoadingScreen));
    const statusTimers = setSpy.mock.results
      .filter((_r, i) => setSpy.mock.calls[i][1] === STARTUP_BOOT_TEXT_MS)
      .map((r) => r.value);
    expect(statusTimers).toHaveLength(1);
    act(() => tree.unmount());
    tree = null;
    expect(clearSpy).toHaveBeenCalledWith(statusTimers[0]);
    setSpy.mockRestore();
    clearSpy.mockRestore();
  });
});

describe("root layout startup", () => {
  test("while the session is not ready, shows the startup loading screen (not a blank view) and hides the splash", async () => {
    await mount(React.createElement(RootLayout));
    expect(tree.toJSON()).not.toBeNull();
    expect(hostById("startup-loading-screen")).toBeTruthy();
    expect(hostById("startup-loading-spinner")).toBeTruthy();
    expect(statusText()).toBe(STARTUP_STATUS_BOOT);
    expect(stacks()).toHaveLength(0);
    // Splash dismissed before the session bootstrap finishes.
    expect(SplashScreen.hideAsync).toHaveBeenCalled();
    // No redirect decisions while not ready (unchanged behavior).
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test("slow session bootstrap: splash is already gone and the loading screen stays visible", async () => {
    jest.useFakeTimers();
    await mount(React.createElement(RootLayout));
    expect(SplashScreen.hideAsync).toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(hostById("startup-loading-screen")).toBeTruthy();
    expect(statusText()).toBe(STARTUP_STATUS_SESSION);
    expect(stacks()).toHaveLength(0);
  });

  test("transitions cleanly to the app once the session is ready (signed in)", async () => {
    await mount(React.createElement(RootLayout));
    expect(hostById("startup-loading-screen")).toBeTruthy();
    await act(async () => {
      useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", role: "Technician" } });
    });
    expect(byId("startup-loading-screen")).toHaveLength(0);
    expect(stacks().length).toBeGreaterThan(0);
  });

  test("transitions cleanly to sign-in once the session is ready (signed out)", async () => {
    mockSegments = [];
    await mount(React.createElement(RootLayout));
    await act(async () => {
      useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
    });
    expect(byId("startup-loading-screen")).toHaveLength(0);
    expect(stacks().length).toBeGreaterThan(0);
    expect(mockRouter.replace).toHaveBeenCalledWith("/sign-in");
  });

  test("a hideAsync rejection during startup does not crash the root layout", async () => {
    SplashScreen.hideAsync.mockImplementation(() => Promise.reject(new Error("no splash")));
    await expect(mount(React.createElement(RootLayout))).resolves.toBeTruthy();
    expect(hostById("startup-loading-screen")).toBeTruthy();
    await act(async () => {
      useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", role: "Technician" } });
      await Promise.resolve();
    });
    expect(stacks().length).toBeGreaterThan(0);
  });

  test("source: root layout renders StartupLoadingScreen instead of null while not ready", () => {
    const layout = read("src/app/_layout.jsx");
    expect(layout).toMatch(/if \(!isReady\) \{[\s\S]*?<StartupLoadingScreen \/>/);
    expect(layout).toMatch(/SplashScreen\.preventAutoHideAsync\(\)/);
    expect(layout).not.toMatch(/SplashScreen\.hideAsync\(\)/);
  });
});

describe("index route", () => {
  test("shows the same startup loading screen while the session is not ready", async () => {
    await mount(React.createElement(IndexRoute));
    expect(hostById("startup-loading-screen")).toBeTruthy();
    expect(hostById("startup-loading-spinner")).toBeTruthy();
  });

  test("redirects once ready (signed in staff -> default tab)", async () => {
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", role: "Technician" } });
    await mount(React.createElement(IndexRoute));
    expect(byId("startup-loading-screen")).toHaveLength(0);
    expect(mockRouter.replace).toHaveBeenCalled();
  });
});
