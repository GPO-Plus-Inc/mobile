// QA 0031 r3 (1/3) - PR #29 (mobile/security-followups-dec1-r3 @ 361b58a; r1 was PR #24 @ 9f95ace) role UI gate fails closed (#5 / F8).
// Mounts the real root layout, tabs layout and index route with a recording expo-router and checks that an
// unknown / missing role can never leave Settings or /account/delete mounted-and-stable: deep link, restored
// navigation state, case variants, and a role that changes while the session is open.
// r3 re-pins (Security ruling: the lockout screen offers Sign out + Delete account; the fail-closed allowlist stays):
//  - an unknown role on /account/delete is NOT redirected (the lockout path), and on EVERY other route still is;
//  - M2 flips: 'Dispatch Manager' / 'Billing Manager' are allowed by EXACT name only; look-alikes stay locked out.
const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn() };
let mockSegments = [];
const mockRendered = [];
jest.mock("expo-router", () => {
  const R = require("react");
  const Stack = ({ children }) => R.createElement("Stack", null, children);
  Stack.Screen = ({ name }) => { mockRendered.push(`stack:${name}`); return null; };
  const Tabs = ({ children }) => R.createElement("Tabs", null, children);
  Tabs.Screen = ({ name, options }) => { mockRendered.push(`tab:${name}:${options && options.href === null ? "hidden" : "shown"}`); return null; };
  return { router: mockRouter, useSegments: () => mockSegments, Stack, Tabs, Redirect: ({ href }) => { mockRouter.replace(href); return null; } };
});
jest.mock("expo-splash-screen", () => ({ preventAutoHideAsync: jest.fn(), hideAsync: jest.fn() }));
jest.mock("react-native-gesture-handler", () => ({ GestureHandlerRootView: ({ children }) => children }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });
jest.mock("../../src/utils/auth/useAuthModal", () => ({ AuthModal: () => null }), { virtual: true });
jest.mock("../../src/api", () => ({ apiClient: { subscribeForcedSignOut: () => () => {}, probeRefresh: jest.fn(async () => ({ ok: true })) } }));
jest.mock("../../src/utils/crashReporting", () => ({ initCrashReporting: jest.fn(), setCrashUser: jest.fn(), wrapRoot: (C) => C }));
jest.mock("../../src/utils/pendingDeletion", () => ({ resolvePendingDeletion: jest.fn(async () => ({ action: "none" })) }));
jest.mock("../../src/utils/wipeLocalData", () => ({ wipeLocalData: jest.fn() }));
jest.mock("../../src/utils/wipeComplete", () => ({ markWipeComplete: jest.fn() }));
jest.mock("../../src/utils/onForcedSignOut", () => ({ onForcedSignOut: jest.fn() }));
jest.mock("../../src/utils/auth/useAuth", () => {
  const { useAuthStore } = require("../../src/utils/auth/store");
  return { useAuth: () => ({ initiate: () => {}, isReady: useAuthStore((s) => s.isReady), isAuthenticated: useAuthStore((s) => s.isAuthenticated), user: useAuthStore((s) => s.user) }) };
});
jest.mock("../../src/utils/useBranding", () => ({ __esModule: true, default: () => ({ accent: "#123456" }) }));
jest.mock("../../src/hooks/useLocationTracking", () => ({ useLocationTracking: () => ({}) }));
jest.mock("../../src/components/SwitchViewControl", () => ({ __esModule: true, default: () => null }));
const mockWorkStatus = jest.fn(async () => ({ ok: true, data: { isClockedIn: false } }));
jest.mock("../../src/api/v1", () => ({ v1: { getWorkStatus: (...a) => mockWorkStatus(...a) } }));

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const { useAuthStore } = require("../../src/utils/auth/store");
const { isStaffRole, getVisibleStaffTabs, getDefaultStaffHref, getTabHrefOption, normalizeRole } = require("../../src/utils/staffAccess");
const RootLayout = require("../../src/app/_layout").default;
const TabLayout = require("../../src/app/(tabs)/_layout").default;
const IndexRoute = require("../../src/app/index").default;

const KNOWN = ["Technician", "TECHNICIAN", " tech ", "DSD Driver", "dsd_driver", "DSD-DRIVER", "Dsd", "Sales Manager", "sales", "Admin", "ADMIN", "administrator", { name: "Admin" }, { role: "Technician" }, { title: "dsd driver" }];
const UNKNOWN = ["Office Dispatcher", "dispatcher", "office_dispatcher", "office-dispatcher", "Dispatcher", undefined, null, "", "   ", "Inactive", "INACTIVE", "pending", "Billing", "BILLING", "Manager", "customer", "Customer", "Admin2", "adminn", "ad min", "admin\u200b", "\u0430dmin" /* Cyrillic a */, "ADM\u0130N" /* Turkish dotted I */, "technician;admin", "admin,technician", "constructor", "__proto__", "hasOwnProperty", 0, 1, true, [], ["admin"], {}, { name: null }, { name: "Inactive" }, { role: "" }];
const label = (r) => { try { return JSON.stringify(r) ?? String(r); } catch { return String(r); } };

const signIn = (role, extra = {}) => useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", organizationId: "o1", role, permissions: ["sales", "photos", "dsd", "admin"], ...extra }, featureFlags: { dsd: true } });
const queryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
let tree;
async function mount(el) { await act(async () => { tree = renderer.create(React.createElement(QueryClientProvider, { client: queryClient() }, el)); }); }
async function update(el) { await act(async () => { tree.update(React.createElement(QueryClientProvider, { client: queryClient() }, el)); }); }
const replaced = () => mockRouter.replace.mock.calls.map((c) => c[0]);

beforeEach(() => {
  jest.clearAllMocks();
  mockRendered.length = 0;
  mockSegments = [];
  useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null, auth: null, featureFlags: {} });
});
afterEach(() => { if (tree) { act(() => tree.unmount()); tree = null; } });

describe("QA 0031 role gate: pure helpers", () => {
  test.each(UNKNOWN.map((r) => [label(r), r]))("unknown/missing role %s: not staff, zero tabs, sign-in-required, Settings href hidden", (_l, role) => {
    expect(isStaffRole(role)).toBe(false);
    const vis = getVisibleStaffTabs({ role, permissions: ["sales", "photos", "dsd", "scanner", "admin", "settings"], dsdEnabled: true });
    expect(Object.values(vis).every((v) => v === false)).toBe(true);
    expect(vis.settings).toBe(false);
    expect(getDefaultStaffHref(vis)).toBe("/sign-in-required");
    expect(getTabHrefOption(vis, "settings")).toBeNull();
  });
  test.each(KNOWN.map((r) => [label(r), r]))("known role / case variant %s stays staff with Settings and Jobs", (_l, role) => {
    expect(isStaffRole(role)).toBe(true);
    const vis = getVisibleStaffTabs({ role, permissions: [], dsdEnabled: false });
    expect(vis.settings && vis.home && vis.jobs).toBe(true);
    expect(vis.schedule).toBe(false);
  });
  test("normalizeRole never throws or yields a non-string/null for hostile inputs", () => {
    for (const r of [...UNKNOWN, ...KNOWN, Symbol.for("x").toString(), new Date(0), () => 1]) {
      const n = normalizeRole(r);
      expect(n === null || typeof n === "string").toBe(true);
    }
  });
});

describe("QA 0031 role gate: root layout redirect (deep link / restored navigation state)", () => {
  // r3: ["account","delete"] is NOT here any more (the lockout screen's in-app Delete path); see the next test.
  // Near-miss account routes and look-alike casings are added: only the exact delete route is exempt.
  const SENSITIVE = [["(tabs)", "settings"], ["(tabs)"], ["(tabs)", "job", "[id]"], ["(tabs)", "photos"], ["(tabs)", "scanner"], ["+not-found"], [],
    ["account"], ["account", "deleted"], ["account", "settings"], ["Account", "delete"], ["account", "Delete"], ["account", "delete-me"], ["acount", "delete"]];
  for (const segs of SENSITIVE) {
    test.each(UNKNOWN.map((r) => [label(r), r]))(`authenticated unknown role %s landing on /${segs.join("/")} is redirected to /sign-in-required`, async (_l, role) => {
      mockSegments = segs;
      signIn(role);
      await mount(React.createElement(RootLayout));
      expect(replaced()).toContain("/sign-in-required");
      expect(replaced().filter((p) => typeof p === "string" && p !== "/sign-in-required")).toEqual([]);
    });
  }
  test.each(UNKNOWN.map((r) => [label(r), r]))("r3 RE-PIN: authenticated unknown role %s on /account/delete is NOT redirected (lockout screen's in-app Delete path); no other navigation happens", async (_l, role) => {
    mockSegments = ["account", "delete"];
    signIn(role);
    await mount(React.createElement(RootLayout));
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
  test.each([["sign-in"], ["sign-in-required"], ["account-deleted"]])("an unknown role already on /%s is not bounced in a loop", async (seg) => {
    mockSegments = [seg];
    signIn("Inactive");
    await mount(React.createElement(RootLayout));
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
  test.each(KNOWN.map((r) => [label(r), r]))("known role %s on Settings and /account/delete is NOT redirected (Delete account stays reachable)", async (_l, role) => {
    for (const segs of [["(tabs)", "settings"], ["account", "delete"]]) {
      mockSegments = segs;
      signIn(role);
      mockRouter.replace.mockClear();
      await mount(React.createElement(RootLayout));
      expect(mockRouter.replace).not.toHaveBeenCalled();
      act(() => tree.unmount()); tree = null;
    }
  });
  test("unauthenticated user: /account/delete is left alone (wipe clears auth mid-flow), Settings goes to sign-in", async () => {
    mockSegments = ["account", "delete"];
    await mount(React.createElement(RootLayout));
    expect(mockRouter.replace).not.toHaveBeenCalled();
    act(() => tree.unmount()); tree = null;
    mockSegments = ["(tabs)", "settings"];
    await mount(React.createElement(RootLayout));
    expect(replaced()).toEqual(["/sign-in"]);
  });
  test("not ready yet: no redirect decisions are made (vc16: the startup loading screen is shown instead of a blank view)", async () => {
    mockSegments = ["(tabs)", "settings"];
    signIn("Inactive");
    useAuthStore.setState({ isReady: false });
    await mount(React.createElement(RootLayout));
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(tree.root.findAll((n) => n.props?.testID === "startup-loading-screen" && typeof n.type === "string").length).toBeGreaterThan(0);
    expect(mockRendered.filter((r) => r.startsWith("stack:"))).toEqual([]);
  });
});

describe("QA 0031 role gate: role changes mid-session", () => {
  test("Technician on Settings, role becomes Inactive: redirected to /sign-in-required", async () => {
    mockSegments = ["(tabs)", "settings"];
    signIn("Technician");
    await mount(React.createElement(RootLayout));
    expect(mockRouter.replace).not.toHaveBeenCalled();
    await act(async () => { signIn("Inactive"); });
    expect(replaced()).toEqual(["/sign-in-required"]);
  });
  test("r3 RE-PIN: Admin on /account/delete, role removed (null): stays on the delete screen (lockout path), not redirected", async () => {
    mockSegments = ["account", "delete"];
    signIn("Admin");
    await mount(React.createElement(RootLayout));
    expect(mockRouter.replace).not.toHaveBeenCalled();
    await act(async () => { signIn(null); });
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
  test("r3: ... but as soon as that locked-out user is anywhere except the delete screen (Settings, a tab, a job), they are redirected to /sign-in-required", async () => {
    for (const segs of [["(tabs)", "settings"], ["(tabs)", "job", "[id]"], ["(tabs)"]]) {
      mockSegments = segs;
      signIn("Admin");
      mockRouter.replace.mockClear();
      await mount(React.createElement(RootLayout));
      expect(mockRouter.replace).not.toHaveBeenCalled();
      await act(async () => { signIn(null); });
      expect(replaced()).toEqual(["/sign-in-required"]);
      act(() => tree.unmount()); tree = null;
    }
  });
  test("case flip of a known role mid-session (Technician -> TECHNICIAN) does not kick the user out", async () => {
    mockSegments = ["(tabs)", "settings"];
    signIn("Technician");
    await mount(React.createElement(RootLayout));
    await act(async () => { signIn("TECHNICIAN"); });
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
  test("known -> known (Technician -> Sales Manager) keeps Settings reachable", async () => {
    mockSegments = ["(tabs)", "settings"];
    signIn("Technician");
    await mount(React.createElement(RootLayout));
    await act(async () => { signIn("Sales Manager"); });
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
  test("unknown -> known restores access without navigating the user anywhere by itself", async () => {
    mockSegments = ["sign-in-required"];
    signIn("Inactive");
    await mount(React.createElement(RootLayout));
    await act(async () => { signIn("Technician"); });
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
  test("sign-out then sign-in as an unknown-role user while on Settings: redirected, not stuck", async () => {
    mockSegments = ["(tabs)", "settings"];
    signIn("Technician");
    await mount(React.createElement(RootLayout));
    await act(async () => { useAuthStore.getState().clearAuth(); });
    expect(replaced()).toEqual(["/sign-in"]);
    mockRouter.replace.mockClear();
    await act(async () => { signIn("Billing"); });
    expect(replaced()).toEqual(["/sign-in-required"]);
  });
});

describe("QA 0031 role gate: tabs layout and index route", () => {
  test.each(UNKNOWN.map((r) => [label(r), r]))("tabs layout renders no tabs (Settings never mounted) for %s and redirects", async (_l, role) => {
    signIn(role);
    await mount(React.createElement(TabLayout));
    expect(mockRendered.filter((r) => r.startsWith("tab:"))).toEqual([]);
    expect(tree.toJSON()).toBeNull();
    expect(replaced()).toContain("/sign-in-required");
    expect(mockWorkStatus).not.toHaveBeenCalled();
  });
  test("tabs layout for a known role shows Settings and does not redirect; role flips to unknown: tabs disappear", async () => {
    signIn("Technician");
    await mount(React.createElement(TabLayout));
    expect(mockRendered).toContain("tab:settings:shown");
    expect(mockRouter.replace).not.toHaveBeenCalled();
    mockRendered.length = 0;
    await act(async () => { signIn("Inactive"); });
    expect(tree.toJSON()).toBeNull();
    expect(replaced()).toContain("/sign-in-required");
  });
  test.each(UNKNOWN.map((r) => [label(r), r]))("index route sends %s to /sign-in-required, never to a tab", async (_l, role) => {
    signIn(role);
    await mount(React.createElement(IndexRoute));
    expect(replaced()).toEqual(["/sign-in-required"]);
  });
  test("index route for a known role goes to a tab (not sign-in-required)", async () => {
    signIn("Technician");
    await mount(React.createElement(IndexRoute));
    expect(replaced()).toHaveLength(1);
    expect(replaced()[0]).not.toBe("/sign-in-required");
  });
});

describe("QA 0031 role gate: residual - screens themselves are not role-gated (defense in depth)", () => {
  const fs = require("fs"); const path = require("path");
  const read = (p) => fs.readFileSync(path.join(__dirname, "../..", p), "utf8");
  test("PIN (finding L2): account/delete.jsx and settings.jsx contain no role check; the gate is the layouts' effect only", () => {
    for (const f of ["src/app/account/delete.jsx", "src/app/(tabs)/settings.jsx"]) expect(read(f)).not.toMatch(/isStaffRole|staffAccess|\.role\b/);
    // the gates that DO exist
    expect(read("src/app/_layout.jsx")).toMatch(/!isStaffRole\(user\?\.role\)/);
    expect(read("src/app/(tabs)/_layout.jsx")).toMatch(/!isStaffRole\(user\?\.role\)/);
  });
});

describe("QA 0031 r3 role gate: API seeded role names vs mobile roles (finding M2 RESOLVED by the optional roles commits)", () => {
  // apps/api/config/rolePermissions.js SEED_ROLE_NAMES (what /v1/me returns as role.name).
  test("seeded role names that map to v1 mobile roles stay staff", () => {
    for (const r of ["Admin", "Technician", "Sales Manager", "DSD Driver"]) expect(isStaffRole(r)).toBe(true);
  });
  test("r3 RE-PIN (finding M2): 'Dispatch Manager' and 'Billing Manager' are now staff by EXACT name, with Home/Jobs/Settings only (Settings = Delete account stays reachable)", () => {
    for (const r of ["Dispatch Manager", "Billing Manager", " Dispatch Manager ", "Billing Manager\n"]) {
      expect(isStaffRole(r)).toBe(true);
      const vis = getVisibleStaffTabs({ role: r, permissions: ["web.access", "job.view"], dsdEnabled: true });
      expect(vis.home && vis.jobs && vis.settings).toBe(true);
      expect(vis.photos || vis.sales || vis.scanner || vis.schedule).toBe(false);
      expect(getDefaultStaffHref(vis)).not.toBe("/sign-in-required");
    }
  });
  test("r3 PIN (finding R3-1, Low): the tab set is role-based EXCEPT that /v1/me permission strings 'photos*' / 'dsd*' / 'scanner*' (not seed keys of these roles) would add the Photos / Scanner tabs for Dispatch/Billing Manager; Sales and Schedule stay off", () => {
    for (const r of ["Dispatch Manager", "Billing Manager"]) {
      const vis = getVisibleStaffTabs({ role: r, permissions: ["sales", "photos", "dsd", "scanner"], dsdEnabled: true });
      expect(vis.photos).toBe(false); // 0037: R3-1 FIXED on role-lows-dec4 (was a pin: true)
      expect(vis.scanner).toBe(false); // 0037: R3-1 FIXED (was true)
      expect(vis.sales).toBe(false);
      expect(vis.schedule).toBe(false);
    }
  });
  const LOOKALIKES = ["dispatch manager", "DISPATCH MANAGER", "Dispatch  Manager", "Dispatch\u00a0Manager", "Dispatch Manager2", "Dispatch Manager\u200b", "Dispatch Manag\u0435r" /* Cyrillic e */,
    "Dispatch-Manager", "dispatch_manager", "dispatchManager", "Dispatch", "Manager", "Billing", "billing manager", "BILLING MANAGER", "Billing  Manager", "Billing Manager2",
    "Billing Manager\u200b", "Billing Manag\u0435r", "Billing_Manager", "billingManager", "Dispatch Manager,Admin", "Dispatch Manager;Billing Manager", "Billing Manager Dispatch Manager",
    "Dispatch Managers", "Office Manager", { name: "Dispatch Managerx" }, ["Dispatch Manager"]];
  test.each(LOOKALIKES.map((r) => [label(r), r]))("r3: look-alike / near-miss role %s stays locked out (fail closed)", (_l, role) => {
    expect(isStaffRole(role)).toBe(false);
    const vis = getVisibleStaffTabs({ role, permissions: ["sales", "photos", "dsd", "admin"], dsdEnabled: true });
    expect(Object.values(vis).every((v) => v === false)).toBe(true);
    expect(getDefaultStaffHref(vis)).toBe("/sign-in-required");
  });
  test("r3: Dispatch Manager / Billing Manager as {name} objects follow the same exact-match rule", () => {
    expect(isStaffRole({ name: "Dispatch Manager" })).toBe(true);
    expect(isStaffRole({ name: "dispatch manager" })).toBe(false);
  });
});
