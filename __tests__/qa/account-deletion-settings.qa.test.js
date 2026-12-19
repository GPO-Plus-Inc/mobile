// QA (Prism QA & Test) 0024 r3 (3/3) - mobile-6: Settings entry + copy + account-deleted variants.
// r3: contract-key inventory includes 409-open-jobs, 409-open-jobs-both, 409-open-jobs-series.
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() } }));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });
const mockUser = { data: null };
jest.mock("../../src/utils/useUser", () => ({ __esModule: true, default: () => mockUser, useUser: () => mockUser }));
jest.mock("../../src/utils/auth/useAuth", () => ({ useAuth: () => ({ signOut: jest.fn() }) }));
jest.mock("../../src/utils/useBranding", () => ({ __esModule: true, default: () => ({ accent: "#123456" }) }));
jest.mock("../../src/hooks/useLocationTracking", () => ({ useLocationTracking: () => ({}) }));
jest.mock("../../src/hooks/useOfflineSync", () => ({ useOfflineSync: () => ({ isOnline: true, isSyncing: false, syncError: null, lastSyncTime: null, pendingCount: 0, forceSync: jest.fn(), clearOfflineData: jest.fn() }) }));
jest.mock("../../src/components/LocationControl", () => ({ LocationControl: () => null }));
jest.mock("../../src/components/OfflineSyncStatus", () => ({ OfflineSyncStatus: () => null }));
jest.mock("../../src/components/CrashTestPanel", () => ({ CrashTestPanel: () => null }));

const fs = require("fs");
const path = require("path");
const React = require("react");
const renderer = require("react-test-renderer");
const { router } = require("expo-router");
const { getVisibleStaffTabs, getDefaultStaffHref, isStaffRole } = require("../../src/utils/staffAccess");
const SettingsScreen = require("../../src/app/(tabs)/settings").default;
const ROOT = path.join(__dirname, "../..");

const ROLES = [
  ["Admin", ["Admin", "admin", "administrator"]],
  ["Technician", ["Technician", "technician", "tech"]],
  ["DSD Driver", ["DSD Driver", "dsd_driver", "dsd-driver", "dsd"]],
  ["Sales", ["Sales Manager", "sales_manager", "sales"]],
];
// Security #5 / F8 (secfix): the role gate fails closed. "Billing" is not a seeded role (Spec 2.2), so it is
// no longer treated as staff; the Settings screen itself still renders the Delete row for any user (see the
// "unknown role" test below), and web deletion at prismplus.ai/delete-account covers a user the app gates out.
// Dec 4 (Grokbot ruling): "Office Dispatcher" / "dispatcher" are not API roles, so they are unknown too.
const UNKNOWN_ROLES = ["Billing", "billing", "Billing Clerk", "something-new", "Office Dispatcher", "office_dispatcher", "Dispatcher", "dispatcher"];
const text = (n) => { const o = []; const w = (x) => { if (typeof x === "string") o.push(x); else if (x && x.children) x.children.forEach(w); }; w(n); return o.join(""); };
const hosts = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.props.onPress === "function").slice(0, 1);
const countText = (tree, s) => text(tree.toJSON()).split(s).length - 1;
// MQA-24 (Dec 19): the Delete account row moved off the main Settings card into a collapsed-by-default
// "Manage Account" disclosure at the very bottom of Settings. It is still one tap away and opens the same
// /account/delete screen, so these checks expand "Manage Account" first, then assert the same things as before.
const expandManageAccount = (t) => {
  const rows = t.root.findAll((n) => n.props && n.props.testID === "settings-manage-account" && typeof n.props.onPress === "function");
  expect(rows.length).toBeGreaterThan(0);
  renderer.act(() => rows[0].props.onPress());
};

let tree;
afterEach(() => { if (tree) renderer.act(() => tree.unmount()); tree = null; jest.clearAllMocks(); });
function mount(role) {
  mockUser.data = role ? { id: "u1", name: "Pat", email: "pat@example.invalid", role } : null;
  renderer.act(() => { tree = renderer.create(React.createElement(SettingsScreen)); });
}

describe("QA 0024 (1) Settings row for every role", () => {
  describe.each(ROLES)("%s", (_label, spellings) => {
    test.each(spellings)("role spelling %j: Settings tab is visible (dsd on and off) and the Delete account row opens the delete screen", (role) => {
      for (const dsdEnabled of [true, false]) {
        expect(isStaffRole(role)).toBe(true);
        const vis = getVisibleStaffTabs({ role, permissions: [], dsdEnabled });
        expect(vis.settings).toBe(true);
      }
      mount(role);
      expandManageAccount(tree);
      const rows = hosts(tree, "settings-delete-account");
      expect(rows).toHaveLength(1);
      expect(countText(tree, "Delete account")).toBe(1);
      expect(rows[0].props.accessibilityLabel).toBe("Delete account");
      expect(rows[0].props.accessibilityRole).toBe("button");
      expect(text(rows[0].parent ? rows[0] : rows[0])).toContain("Delete account");
      renderer.act(() => rows[0].props.onPress());
      expect(router.push).toHaveBeenCalledTimes(1);
      expect(router.push).toHaveBeenCalledWith("/account/delete");
    });
  });
  test("row shows even before /v1/me has loaded (no user) and with an unknown role", () => {
    for (const role of [null, "something-new"]) {
      mount(role);
      expandManageAccount(tree);
      expect(hosts(tree, "settings-delete-account")).toHaveLength(1);
      expect(countText(tree, "Delete account")).toBe(1);
      renderer.act(() => tree.unmount()); tree = null;
    }
  });
  // MQA-24: was "row sits directly after Sign Out"; the row now sits at the very bottom, after "Manage Account".
  test("row sits at the very bottom after Manage Account, not next to Sign Out (and is not inside any role condition in the source)", () => {
    mount("technician");
    expect(text(tree.toJSON()).indexOf("Delete account")).toBe(-1);
    expandManageAccount(tree);
    const out = text(tree.toJSON());
    expect(out.indexOf("Sign Out")).toBeGreaterThan(-1);
    expect(out.indexOf("Manage Account")).toBeGreaterThan(out.indexOf("Sign Out"));
    expect(out.indexOf("Delete account")).toBeGreaterThan(out.indexOf("Manage Account"));
    const src = fs.readFileSync(path.join(ROOT, "src/app/(tabs)/settings.jsx"), "utf8");
    const i = src.indexOf('testID="settings-delete-account"');
    const before = src.slice(Math.max(0, i - 400), i);
    expect(before).not.toMatch(/role\s*(===|==|!==)|isAdmin|hasPermission\(|\?\s*\(\s*<TouchableOpacity/);
  });
  test("default hrefs and the settings tab never hide for any known role (so the row is always reachable)", () => {
    for (const [, spellings] of ROLES) for (const role of spellings) {
      const vis = getVisibleStaffTabs({ role, permissions: [], dsdEnabled: false });
      expect(vis.settings).toBe(true);
      expect(getDefaultStaffHref(vis)).not.toBe("/sign-in-required");
    }
  });
  test("secfix #5: an unknown role fails closed (no tabs, sign-in-required) instead of getting staff tabs", () => {
    for (const role of UNKNOWN_ROLES) {
      expect(isStaffRole(role)).toBe(false);
      const vis = getVisibleStaffTabs({ role, permissions: ["sales", "photos", "dsd"], dsdEnabled: true });
      expect(Object.values(vis).every((v) => v === false)).toBe(true);
      expect(getDefaultStaffHref(vis)).toBe("/sign-in-required");
    }
  });
});

describe("QA 0024 route wiring", () => {
  test("/account/delete and /account-deleted exist as route files and are registered in the root Stack", () => {
    expect(fs.existsSync(path.join(ROOT, "src/app/account/delete.jsx"))).toBe(true);
    expect(fs.existsSync(path.join(ROOT, "src/app/account-deleted.jsx"))).toBe(true);
    const layout = fs.readFileSync(path.join(ROOT, "src/app/_layout.jsx"), "utf8");
    expect(layout).toMatch(/name="account\/delete"/);
    expect(layout).toMatch(/name="account-deleted"/);
  });
  test("root layout does not bounce the delete screen to sign-in while it clears auth, but still guards other unauthenticated routes", () => {
    const layout = fs.readFileSync(path.join(ROOT, "src/app/_layout.jsx"), "utf8");
    expect(layout).toMatch(/onDeleteAccount = root === "account" && segments\[1\] === "delete"/);
    expect(layout).toMatch(/if \(!isAuthenticated\) \{\s*if \(onDeleteAccount\) return;\s*if \(!onAuthScreen\)/);
  });
  test("only the Settings row links to the delete screen (no stray entry points)", () => {
    const hits = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(jsx?|tsx?)$/.test(e.name) && /account\/delete["'`]/.test(fs.readFileSync(p, "utf8"))) hits.push(path.relative(ROOT, p)); } };
    walk(path.join(ROOT, "src"));
    // settings.jsx pushes the route; _layout.jsx only registers the Stack.Screen (and lets a locked-out
    // account through); sign-in-required.jsx is the lockout screen's Delete account button (secfix:
    // a locked-out role must be able to delete its account).
    expect(hits.sort()).toEqual(["src/app/(tabs)/settings.jsx", "src/app/_layout.jsx", "src/app/sign-in-required.jsx"]);
  });
  test("contract fixture and src/api/v1.js agree on path, confirm word and body fields", () => {
    const c = require("../../__fixtures__/account-deletion-contract");
    const v = require("../../src/api/v1");
    expect(c.path).toBe(v.ACCOUNT_DELETION_PATH);
    expect(c.request.body.confirm).toBe(v.ACCOUNT_DELETION_CONFIRM_WORD);
    expect(Object.keys(c.request.body).sort()).toEqual([...v.BODY_FIELDS.accountDeletion].sort());
    expect(Object.keys(c.responses).map(String).sort()).toEqual(["200", "200-alt", "202", "400", "401", "403", "409-last-admin", "409-open-jobs", "409-open-jobs-both", "409-open-jobs-series", "409-sso", "422", "429", "500"].sort());
  });
});
