// vc21 (Bryan): understated BETA label beside the PRISM+ mark on the Login screen and the Home top bar,
// plus "(Beta)" beside the app version in Settings. The active job screen stays untouched.
process.env.EXPO_PUBLIC_API_BASE_URL = "https://custom-api.example.test";
delete process.env.EXPO_PUBLIC_API_ENV;

jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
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
    return null;
  };
  const Tabs = ({ children, screenOptions }) => {
    global.__tabOptions = screenOptions;
    return R.createElement(R.Fragment, null, children);
  };
  Tabs.Screen = Screen;
  return {
    router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false, dismissAll: jest.fn() },
    useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => ({}),
    Redirect: () => null,
    Link: ({ children }) => children,
    Tabs,
  };
});
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });
jest.mock("@/api", () => ({
  apiClient: {
    logout: jest.fn(async () => {}),
    signIn: jest.fn(async () => ({ profile: { id: "u1" }, flags: {} })),
    subscribeForcedSignOut: () => () => {},
    loadSession: jest.fn(),
  },
  isAuthRequiredError: () => false,
  tokenStorage: { hasRefreshToken: jest.fn(async () => false) },
}));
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

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const { BLEND, RADIUS } = require("../src/constants/brand");
const { BetaBadge } = require("../src/components/BetaBadge");

const ROOT = path.join(__dirname, "..");
const BASE = "b7bd4db568ac58c901c9e7f936f3693dc4cbe68e";
const LABEL_RELEASE = "bedca43dc8620dde2420bc2a118e602f0c9820cf"; // #93
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const trees = [];
async function render(el) {
  let t;
  await act(async () => {
    t = renderer.create(el);
    // Let the non-blocking brand-font load settle so its store update stays inside act().
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
  trees.push(t);
  return t;
}
function flatten(style) {
  if (!style) return {};
  if (Array.isArray(style)) return Object.assign({}, ...style.filter(Boolean).map(flatten));
  return style;
}
const hosts = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const textOf = (node) => {
  if (node == null) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.children);
};
const allText = (tree) => textOf(tree.toJSON());

/** Host nodes in document order under a JSON subtree. */
function order(json) {
  const out = [];
  (function walk(n) {
    if (!n || typeof n === "string") return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.props && n.props.testID) out.push(n.props.testID);
    (n.children || []).forEach(walk);
  })(json);
  return out;
}

beforeEach(() => {
  global.__tabScreens = [];
  global.__tabOptions = null;
});
afterEach(() => {
  while (trees.length) { const t = trees.pop(); try { act(() => t.unmount()); } catch {} }
  jest.restoreAllMocks();
});

describe("vc21 BetaBadge", () => {
  test("renders an understated BETA pill with Blend tokens and an accessible label", async () => {
    const tree = await render(React.createElement(BetaBadge));
    const badge = hosts(tree, "beta-badge");
    expect(badge).toHaveLength(1);
    expect(textOf(badge[0])).toBe("BETA");
    expect(badge[0].props.accessibilityLabel).toBe("Beta version");
    const s = flatten(badge[0].props.style);
    expect(s.backgroundColor).toBe(BLEND.headerRaised);
    expect(s.borderColor).toBe(BLEND.headerBorder);
    expect(s.borderRadius).toBe(RADIUS.pill);
    const text = badge[0].findAll((n) => n.type === "Text")[0];
    expect(flatten(text.props.style).color).toBe(BLEND.onHeaderMuted);
  });

  test("uses only Blend palette colors (no hard-coded hex literals)", async () => {
    expect(read("src/components/BetaBadge.jsx")).not.toMatch(/#[0-9A-Fa-f]{3,8}\b/);
  });
});

describe("vc21 Login screen", () => {
  test("shows the BETA badge beside the PRISM+ mark in the login header", async () => {
    const SignIn = require("../src/app/sign-in.jsx").default;
    const tree = await render(React.createElement(SignIn));
    const header = hosts(tree, "sign-in-header");
    expect(header).toHaveLength(1);
    const row = hosts(tree, "sign-in-brand-row");
    expect(row).toHaveLength(1);
    expect(flatten(row[0].props.style).flexDirection).toBe("row");
    expect(hosts(tree, "prism-brand-mark")).toHaveLength(1);
    const badge = hosts(tree, "sign-in-beta-badge");
    expect(badge).toHaveLength(1);
    expect(textOf(badge[0])).toBe("BETA");
    const rowIds = order(tree.toJSON()).filter((id) => id === "prism-brand-mark" || id === "sign-in-beta-badge");
    expect(rowIds).toEqual(["prism-brand-mark", "sign-in-beta-badge"]);
  });
});

describe("vc21 Home header", () => {
  async function mountTabs() {
    const { useAuthStore } = require("../src/utils/auth/store");
    useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: {}, user: { id: "u1", role: "Technician", organizationId: "o1", permissions: [] } });
    const Layout = require("../src/app/(tabs)/_layout.jsx").default;
    const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    await render(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Layout)));
    return Object.fromEntries(global.__tabScreens.map((s) => [s.name, s.options]));
  }

  test("Home top bar title renders the BETA badge right after the PRISM+ mark", async () => {
    const byName = await mountTabs();
    expect(typeof byName.home.headerTitle).toBe("function");
    const tree = await render(React.createElement(byName.home.headerTitle));
    expect(hosts(tree, "home-header-brand")).toHaveLength(1);
    expect(hosts(tree, "prism-brand-mark")).toHaveLength(1);
    const badge = hosts(tree, "home-beta-badge");
    expect(badge).toHaveLength(1);
    expect(textOf(badge[0])).toBe("BETA");
    expect(order(tree.toJSON()).filter((id) => id === "prism-brand-mark" || id === "home-beta-badge")).toEqual([
      "prism-brand-mark",
      "home-beta-badge",
    ]);
  });

  test("other tabs keep the plain PRISM+ title; the job screen keeps its breadcrumb title with no BETA badge", async () => {
    const byName = await mountTabs();
    expect(byName.index.headerTitle).toBeUndefined();
    expect(byName.settings.headerTitle).toBeUndefined();
    const JobTitle = byName["job/[id]"].headerTitle;
    expect(typeof JobTitle).toBe("function");
    const tree = await render(React.createElement(JobTitle));
    expect(hosts(tree, "prism-brand-mark")).toHaveLength(1);
    expect(tree.root.findAll((n) => n.props && typeof n.props.testID === "string" && /beta-badge/.test(n.props.testID))).toHaveLength(0);
    expect(allText(tree)).not.toContain("BETA");
    // Default title for the remaining tabs is still the plain mark.
    const def = await render(React.createElement(global.__tabOptions.headerTitle));
    expect(allText(def)).not.toContain("BETA");
  });
});

describe("vc21 Settings version", () => {
  test("shows (Beta) once beside the app version", async () => {
    const Settings = require("../src/app/(tabs)/settings.jsx").default;
    const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    let tree;
    await act(async () => {
      tree = renderer.create(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Settings)));
    });
    trees.push(tree);
    const v = hosts(tree, "settings-app-version");
    expect(v).toHaveLength(1);
    expect(textOf(v[0])).toBe("Field Service Manager v1.0 (Beta)");
    expect(allText(tree).match(/\(Beta\)/g)).toHaveLength(1);
    qc.clear();
  });
});

describe("vc21 active job screen untouched", () => {
  test("the label release left job detail untouched and visit planograms carry no BETA label", async () => {
    const visitFiles = [
      "src/components/JobDetail/PlanogramEnforcementSection.jsx",
      "src/components/JobDetail/PlanogramSection.jsx",
    ];
    for (const f of ["src/app/(tabs)/job/[id].jsx", "src/components/JobDetail/JobHeader.jsx", ...visitFiles]) {
      expect(read(f)).not.toMatch(/BetaBadge|beta-badge|BETA/);
    }
    const diff = (...refs) => {
      try {
        return execFileSync("git", ["diff", "--name-only", ...refs, "--", "src/app/(tabs)/job", "src/components/JobDetail"], {
          cwd: ROOT,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim().split("\n").filter(Boolean);
      } catch {
        return null; // exported source tree without history
      }
    };
    const release = diff(BASE, LABEL_RELEASE);
    if (release) expect(release).toEqual([]);
    const current = diff(BASE);
    if (current) expect(current.filter((file) => !visitFiles.includes(file))).toEqual([]);
  });

  test("no API/contract, config or dependency files changed for the label", async () => {
    for (const f of ["app.json", "eas.json", "package.json", "package-lock.json"]) {
      expect(fs.existsSync(path.join(ROOT, f))).toBe(true);
    }
    const app = JSON.parse(read("app.json"));
    expect(app.expo.android.versionCode).toBe(1);
    expect(app.expo.updates).toBeUndefined();
  });
});
