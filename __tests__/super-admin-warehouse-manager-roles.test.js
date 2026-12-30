// Super Admin and Warehouse Manager are staff roles and must enter the app.
const mockRouter = { replace: jest.fn(), push: jest.fn(), back: jest.fn() };
let mockSegments = [];
jest.mock("expo-router", () => {
  const R = require("react");
  const Stack = ({ children }) => R.createElement("Stack", null, children);
  Stack.Screen = () => null;
  const Tabs = ({ children }) => R.createElement("Tabs", null, children);
  Tabs.Screen = ({ name, options }) => R.createElement("TabScreen", { name, testID: "tab-" + name, href: options && options.href });
  return {
    router: mockRouter,
    useSegments: () => mockSegments,
    usePathname: () => "/(tabs)/home",
    Stack,
    Tabs,
    Redirect: ({ href }) => {
      mockRouter.replace(href);
      return R.createElement("Redirect", { href });
    },
  };
});
jest.mock("expo-splash-screen", () => ({ preventAutoHideAsync: jest.fn(async () => true), hideAsync: jest.fn(async () => true) }));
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
jest.mock("../src/utils/useBranding", () => ({ __esModule: true, default: () => ({ accent: "#123456" }) }));
jest.mock("../src/hooks/useLocationTracking", () => ({ useLocationTracking: () => ({}) }));
jest.mock("../src/api/v1", () => ({ v1: { getWorkStatus: jest.fn(async () => ({ ok: true, data: { isClockedIn: false } })) } }));

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const { useAuthStore } = require("../src/utils/auth/store");
const { isStaffRole, normalizeRole, getVisibleStaffTabs, getDefaultStaffHref, VIEW_ONLY_ROLES } = require("../src/utils/staffAccess");
const { CAPABILITY_KEYS, getRoleCapabilities } = require("../src/utils/roleCapabilities");
const { getDsdCapabilities, dsdModesFor } = require("../src/utils/dsdAccess");
const { viewRoleFor } = require("../src/utils/viewMode");
const { getVehicleChecklistCapabilities } = require("../src/utils/vehicleChecklistAccess");
const { canEditPlanogram } = require("../src/components/JobDetail/PlanogramSection");
const { canUseDriverPhotoFilter, isAssignedOnlyPhotoRole } = require("../src/utils/photosGallery");
const { roleMaySeeHiddenServices } = require("../src/utils/serviceVisibility");
const { seesFullCustomerEmail } = require("../src/utils/sendDocument");
const RootLayout = require("../src/app/_layout").default;
const TabLayout = require("../src/app/(tabs)/_layout").default;
const IndexRoute = require("../src/app/index").default;
const SwitchViewControl = require("../src/components/SwitchViewControl").default;

const SUPER = ["super admin", "Super Admin", "SUPER ADMIN", "  Super Admin  ", "super_admin", "SUPER_ADMIN", "super-admin", "Super-Admin", "super  admin", { name: "Super Admin" }];
const WAREHOUSE = ["warehouse manager", "Warehouse Manager", "WAREHOUSE MANAGER", "  Warehouse Manager  ", "warehouse_manager", "WAREHOUSE_MANAGER", "warehouse-manager", "Warehouse-Manager", "warehouse  manager", { name: "Warehouse Manager" }];
const PERMISSIONS = ["job.view", "job.update", "inventory.view", "inventory.view.scoped", "stock.load", "stock.deliver", "stock.return", "attendance.clock", "tracking.report"];
const shown = (visible) => Object.keys(visible).filter((k) => visible[k]);
const label = (r) => JSON.stringify(r);
const replaced = () => mockRouter.replace.mock.calls.map((c) => c[0]);

let tree;
let client;
const signIn = (role) => useAuthStore.setState({
  isReady: true,
  isAuthenticated: true,
  user: { id: "u1", organizationId: "o1", role, permissions: PERMISSIONS },
  featureFlags: { dsd: true },
});
async function mount(el) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await act(async () => {
    tree = renderer.create(React.createElement(QueryClientProvider, { client }, el));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSegments = [];
  useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null, auth: null, featureFlags: {} });
});
afterEach(() => {
  if (tree) { act(() => tree.unmount()); tree = null; }
  if (client) { client.clear(); client = null; }
});

describe.each([
  ["super admin", SUPER],
  ["warehouse manager", WAREHOUSE],
])("%s", (canonical, variants) => {
  test.each(variants.map((v) => [label(v), v]))("%s normalizes and is a staff role", (_l, role) => {
    expect(normalizeRole(role)).toBe(canonical);
    expect(isStaffRole(role)).toBe(true);
    expect(VIEW_ONLY_ROLES.has(normalizeRole(role))).toBe(false);
  });

  test.each(["(tabs)", "vehicle"])("root and tab layouts admit the role (root segment %s)", async (segment) => {
    mockSegments = [segment];
    signIn(canonical);
    await mount(React.createElement(RootLayout));
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(tree.root.findAll((n) => n.type === "Stack").length).toBe(1);
    act(() => tree.unmount()); tree = null;

    await mount(React.createElement(TabLayout));
    expect(mockRouter.replace).not.toHaveBeenCalled();
    for (const name of ["home", "index", "photos", "scanner", "settings"]) {
      const tab = tree.root.findAll((n) => n.type === "TabScreen" && n.props.name === name)[0];
      expect(tab).toBeDefined();
      expect(tab.props.href).toBeUndefined();
    }
    for (const name of ["schedule", "sales"]) {
      const tab = tree.root.findAll((n) => n.type === "TabScreen" && n.props.name === name)[0];
      expect(tab.props.href).toBeNull();
    }
  });

  test("index route opens Home", async () => {
    signIn(canonical);
    await mount(React.createElement(IndexRoute));
    expect(replaced()).toEqual(["/(tabs)/home"]);
  });

  test("DSD, inventory and planogram access follow server permissions and feature flags", () => {
    expect(viewRoleFor(canonical)).toBe("dsd");
    const dsd = getDsdCapabilities({ role: canonical, permissions: PERMISSIONS, dsdEnabled: true });
    expect(dsd).toEqual({ load: true, deliver: true, remove: true, return: true, stock: true, any: true });
    expect(dsdModesFor(dsd)).toEqual(["lookup", "load", "deliver", "remove", "return", "stock"]);
    expect(getDsdCapabilities({ role: canonical, permissions: [], dsdEnabled: true }).any).toBe(false);
    expect(getDsdCapabilities({ role: canonical, permissions: PERMISSIONS, dsdEnabled: false }).any).toBe(false);
    expect(canEditPlanogram(PERMISSIONS, { status: "in_progress" })).toBe(true);
    expect(canEditPlanogram([], { status: "in_progress" })).toBe(false);
  });

  test("capabilities keep pricing, inventory editing, clock-in and gated GPS available", () => {
    const caps = getRoleCapabilities(canonical);
    for (const key of ["viewJobs", "startPauseJob", "completeJob", "editChecklist", "uploadPhotos", "captureSignature", "addNotes", "viewLineItems", "editLineItems", "sendDocument", "clockInOut", "gpsTracking"]) {
      expect([key, caps[key]]).toEqual([key, true]);
    }
  });

  test("driver-only vehicle checklist stays hidden because the API rejects non-driver roles", () => {
    expect(getVehicleChecklistCapabilities({ role: canonical, permissions: PERMISSIONS, dsdEnabled: true }))
      .toEqual({ canView: false, canSubmit: false });
  });

  test("scanner follows the DSD flag and global tab locks remain", () => {
    const off = shown(getVisibleStaffTabs({ role: canonical, permissions: [], dsdEnabled: false }));
    expect(off).toEqual(["home", "jobs", "photos", "settings"]);
  });
});

describe("tab sets and role-specific capabilities", () => {
  test("Super Admin sees every enabled tab and has every capability", () => {
    const visible = getVisibleStaffTabs({ role: "Super Admin", dsdEnabled: true });
    expect(shown(visible)).toEqual(["home", "jobs", "photos", "settings", "scanner"]);
    expect(getRoleCapabilities("Super Admin")).toEqual(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, true])));
    expect(canUseDriverPhotoFilter("Super Admin")).toBe(true);
    expect(roleMaySeeHiddenServices("Super Admin")).toBe(true);
    expect(seesFullCustomerEmail("Super Admin")).toBe(true);
  });

  test("Warehouse Manager matches the DSD Driver tabs and capabilities", () => {
    const visible = getVisibleStaffTabs({ role: "Warehouse Manager", dsdEnabled: true });
    expect(shown(visible)).toEqual(["home", "jobs", "photos", "settings", "scanner"]);
    expect(getRoleCapabilities("Warehouse Manager")).toEqual(getRoleCapabilities("DSD Driver"));
    expect(isAssignedOnlyPhotoRole("Warehouse Manager")).toBe(true);
    expect(canUseDriverPhotoFilter("Warehouse Manager")).toBe(false);
    expect(roleMaySeeHiddenServices("Warehouse Manager")).toBe(false);
    expect(seesFullCustomerEmail("Warehouse Manager")).toBe(false);
  });

  test.each([
    ["Super Admin", true],
    ["Admin", true],
    ["Warehouse Manager", false],
    ["DSD Driver", false],
  ])("view switcher for %s: visible=%s", async (role, expected) => {
    signIn(role);
    await mount(React.createElement(SwitchViewControl));
    expect(JSON.stringify(tree.toJSON() || "").includes("Switch View")).toBe(expected);
  });

  test.each([
    ["Technician", "technician", ["home", "jobs", "photos", "settings"], "technician"],
    ["DSD Driver", "dsd driver", ["home", "jobs", "photos", "settings", "scanner"], "dsd"],
    ["Sales Manager", "sales manager", ["home", "jobs", "settings"], "technician"],
    ["Admin", "admin", ["home", "jobs", "photos", "settings", "scanner"], "technician"],
    ["Dispatch Manager", "dispatchManager", ["home", "jobs", "settings"], "technician"],
    ["Billing Manager", "billingManager", ["home", "jobs", "settings"], "technician"],
  ])("existing role %s is unchanged", (role, normalized, tabs, view) => {
    expect(normalizeRole(role)).toBe(normalized);
    expect(shown(getVisibleStaffTabs({ role, dsdEnabled: true }))).toEqual(tabs);
    expect(viewRoleFor(role)).toBe(view);
  });

  test.each(["Warehouse Lead", "Warehouse", "warehouse", "super", "superadmin", "warehousemanager", "Super Admin2", "Warehouse Manager2", "Senior Super Admin", "customer", "Inactive", "", null, { name: "constructor" }])(
    "unknown role %j remains locked out and redirected",
    async (role) => {
      expect(isStaffRole(role)).toBe(false);
      expect(getDefaultStaffHref(getVisibleStaffTabs({ role, dsdEnabled: true }))).toBe("/sign-in-required");
      expect(Object.values(getRoleCapabilities(role)).some(Boolean)).toBe(false);
      mockSegments = ["(tabs)", "home"];
      signIn(role);
      await mount(React.createElement(RootLayout));
      expect(replaced()).toEqual(["/sign-in-required"]);
    },
  );

  test.each(["Super Admin", "Warehouse Manager"])("signed-out %s still goes to sign-in", async (role) => {
    useAuthStore.setState({ isReady: true, isAuthenticated: false, user: { id: "u1", role } });
    mockSegments = ["(tabs)", "home"];
    await mount(React.createElement(RootLayout));
    expect(replaced()).toEqual(["/sign-in"]);
  });
});
