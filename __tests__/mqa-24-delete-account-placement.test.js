// MQA-24 (Bryan, Dec 19 live vc11 QA): Delete account is tucked away in Settings so drivers cannot tap it by
// accident, while staying reachable in the app (Apple 5.1.1(v) / Google Play) with the same confirmation flow.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const mockSecureStore = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockSecureStore.has(k) ? mockSecureStore.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecureStore.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecureStore.delete(k); }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), dismissAll: jest.fn() },
  useLocalSearchParams: jest.fn(() => ({})),
}));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });
const mockUser = { data: { id: "u1", name: "Pat", email: "pat@example.invalid", role: "Technician" }, loading: false };
jest.mock("../src/utils/useUser", () => ({ __esModule: true, default: () => mockUser, useUser: () => mockUser }));
jest.mock("../src/utils/auth/useAuth", () => ({ useAuth: () => ({ signOut: jest.fn() }) }));
jest.mock("../src/utils/useBranding", () => ({ __esModule: true, default: () => ({ accent: "#123456" }) }));
jest.mock("../src/hooks/useLocationTracking", () => ({ useLocationTracking: () => ({}) }));
const mockSync = { isOnline: true, isSyncing: false, syncError: null, lastSyncTime: null, pendingCount: 0, syncIssues: [], forceSync: jest.fn(), clearOfflineData: jest.fn() };
jest.mock("../src/hooks/useOfflineSync", () => ({
  useOfflineSync: () => mockSync,
  SYNC_REFRESH_FAILED_MESSAGE: "Could not refresh.",
}));
jest.mock("../src/components/LocationControl", () => ({ LocationControl: () => null }));
jest.mock("../src/components/CrashTestPanel", () => ({ CrashTestPanel: () => null }));
jest.mock("../src/utils/wipeLocalData", () => ({ wipeLocalData: jest.fn(async () => ({ ok: true, steps: {}, failed: [] })) }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return { ...actual, v1: { ...actual.v1, headMe: jest.fn(), deleteMyAccount: jest.fn(), call: jest.fn() } };
});

const fs = require("fs");
const path = require("path");
const React = require("react");
const renderer = require("react-test-renderer");
const { router } = require("expo-router");
const SettingsScreen = require("../src/app/(tabs)/settings").default;
const DeleteAccountScreen = require("../src/app/account/delete").default;
const { useAuthStore } = require("../src/utils/auth/store");
const { v1 } = require("../src/api/v1");
const { wipeLocalData } = require("../src/utils/wipeLocalData");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const text = (n) => { const o = []; const w = (x) => { if (typeof x === "string") o.push(x); else if (x && x.children) x.children.forEach(w); }; w(n); return o.join(""); };
const allText = (tree) => text(tree.toJSON());
// TouchableOpacity renders a composite and a host node that both carry testID/onPress; keep the composite only.
const pressables = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.props.onPress === "function" && typeof n.type !== "string");
const hosts = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");
const flat = (style) => Object.assign({}, ...[].concat(style || []).filter(Boolean).flat(Infinity).filter(Boolean));

let tree;
beforeEach(() => {
  jest.clearAllMocks();
  mockSecureStore.clear();
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", role: "Technician" } });
});
afterEach(() => { if (tree) renderer.act(() => tree.unmount()); tree = null; });
function mountSettings(role = "Technician") {
  mockUser.data = { id: "u1", name: "Pat", email: "pat@example.invalid", role };
  renderer.act(() => { tree = renderer.create(React.createElement(SettingsScreen)); });
  return tree;
}
const tap = (id) => { const n = pressables(tree, id); expect(n.length).toBeGreaterThan(0); renderer.act(() => n[0].props.onPress()); };

describe("MQA-24: Delete account is hidden behind a collapsed Manage Account row", () => {
  test.each(["Technician", "DSD Driver", "Admin", "Dispatch Manager", "Billing Manager", "Sales Manager"])(
    "%s: initial Settings render shows Manage Account but no Delete account",
    (role) => {
      mountSettings(role);
      const out = allText(tree);
      expect(out).toContain("Manage Account");
      expect(out).not.toContain("Delete account");
      expect(pressables(tree, "settings-delete-account")).toHaveLength(0);
      const toggle = pressables(tree, "settings-manage-account");
      expect(toggle.length).toBeGreaterThan(0);
      expect(toggle[0].props.accessibilityState).toEqual({ expanded: false });
      expect(toggle[0].props.accessibilityRole).toBe("button");
      expect(toggle[0].props.accessibilityLabel).toBe("Manage Account");
    },
  );

  test("the old prominent Delete account row is gone from the Sign Out card", () => {
    mountSettings();
    const src = read("src/app/(tabs)/settings.jsx");
    const signOutCard = src.slice(src.indexOf("{/* Settings Options */}"), src.indexOf("{/* App Info */}"));
    expect(signOutCard).toContain("Sign Out");
    expect(signOutCard).not.toMatch(/Delete account|settings-delete-account|Trash2/);
    expect(src).not.toMatch(/Trash2/);
  });

  test("Manage Account sits below Sign Out, Sync Now and the app version, and is the last item on the screen", () => {
    mountSettings();
    const out = allText(tree);
    const iManage = out.indexOf("Manage Account");
    expect(out.indexOf("Sync Now")).toBeGreaterThan(-1);
    expect(out.indexOf("Sign Out")).toBeGreaterThan(out.indexOf("Sync Now"));
    expect(out.indexOf("Field Service Manager")).toBeGreaterThan(out.indexOf("Sign Out"));
    expect(iManage).toBeGreaterThan(out.indexOf("Field Service Manager"));
    // Nothing renders after the Manage Account section.
    const json = tree.toJSON();
    const scroll = (function find(n) { if (!n || typeof n === "string") return null; if (n.type === "RCTScrollView") return n; for (const c of n.children || []) { const f = find(c); if (f) return f; } return null; })(json);
    const content = scroll.children[0];
    const last = content.children[content.children.length - 1];
    expect(last.props.testID).toBe("settings-manage-account-section");
  });
});

describe("MQA-24: expanding Manage Account reveals a subtle Delete account link", () => {
  test("tapping Manage Account reveals the Delete account link; tapping again hides it", () => {
    mountSettings();
    tap("settings-manage-account");
    expect(allText(tree)).toContain("Delete account");
    expect(pressables(tree, "settings-delete-account").length).toBeGreaterThan(0);
    expect(pressables(tree, "settings-manage-account")[0].props.accessibilityState).toEqual({ expanded: true });
    tap("settings-manage-account");
    expect(allText(tree)).not.toContain("Delete account");
    expect(pressables(tree, "settings-delete-account")).toHaveLength(0);
  });

  test("the revealed link is a subtle low-contrast text link, not a red button or card row", () => {
    mountSettings();
    tap("settings-manage-account");
    const link = pressables(tree, "settings-delete-account")[0];
    expect(link.props.accessibilityRole).toBe("button");
    expect(link.props.accessibilityLabel).toBe("Delete account");
    const box = flat(link.props.style);
    expect(box.backgroundColor).toBeUndefined();
    expect(box.borderWidth).toBeUndefined();
    const label = link.findAll((n) => typeof n.type === "string" && text(n) === "Delete account").pop();
    const ls = flat(label.props.style);
    expect(ls.color).toBe("#9CA3AF");
    expect(ls.fontSize).toBeLessThanOrEqual(12);
    expect(ls.textDecorationLine).toBe("underline");
    expect(["#DC2626", "#EF4444"]).not.toContain(ls.color);
    // No trash / warning icon next to it.
    expect(link.findAll((n) => n.type === "Icon")).toHaveLength(0);
  });

  test("expanding does not navigate anywhere by itself", () => {
    mountSettings();
    tap("settings-manage-account");
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("MQA-24: the in-app deletion flow is unchanged", () => {
  test("tapping the revealed Delete account link opens the in-app /account/delete screen", () => {
    mountSettings();
    tap("settings-manage-account");
    tap("settings-delete-account");
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith("/account/delete");
  });

  test("the delete screen still requires the password and typing DELETE, then deletes and wipes local data", async () => {
    v1.headMe.mockResolvedValue({ ok: true, status: 200, data: {} });
    v1.deleteMyAccount.mockResolvedValue({ ok: true, status: 200, data: require("../__fixtures__/account-deletion-contract").responses[200] });
    wipeLocalData.mockResolvedValue({ ok: true, steps: {}, failed: [] });
    await renderer.act(async () => { tree = renderer.create(React.createElement(DeleteAccountScreen)); });
    expect(hosts(tree, "delete-account-screen").length).toBeGreaterThan(0);
    const submit = () => tree.root.findAll((n) => n.props && n.props.testID === "delete-account-submit" && typeof n.props.onPress === "function")[0];
    expect(submit().props.disabled).toBe(true);
    const change = (id, v) => renderer.act(() => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.props.onChangeText === "function")[0].props.onChangeText(v));
    change("delete-account-password", "Sup3r-secret-pw!");
    expect(submit().props.disabled).toBe(true); // password alone is not enough
    change("delete-account-confirm", "DELETE");
    expect(submit().props.disabled).toBe(false);
    await renderer.act(async () => { await submit().props.onPress(); });
    await renderer.act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(v1.deleteMyAccount).toHaveBeenCalledTimes(1);
    expect(wipeLocalData).toHaveBeenCalled();
  });

  test("source: settings still routes only to /account/delete and the delete screen is still registered", () => {
    const src = read("src/app/(tabs)/settings.jsx");
    expect(src.match(/router\.push\("\/account\/delete"\)/g)).toHaveLength(1);
    expect(read("src/app/_layout.jsx")).toMatch(/name="account\/delete"/);
  });
});
