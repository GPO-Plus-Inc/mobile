// Security #56 N-1 (useUser: flat Me wins) and N-2 (Settings shows the session profile only while /v1/me loads).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() } }));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });
const mockCall = jest.fn();
jest.mock("@/api/v1", () => ({ v1: { call: (...a) => mockCall(...a) } }));
const mockUserHook = { data: null, loading: false };
jest.mock("../src/utils/useUser", () => {
  const actual = jest.requireActual("../src/utils/useUser");
  return { __esModule: true, default: actual.default, useUser: () => (global.__useRealUser ? actual.useUser() : mockUserHook) };
});
jest.mock("../src/utils/auth/useAuth", () => ({ useAuth: () => ({ signOut: jest.fn() }) }));
jest.mock("../src/utils/useBranding", () => ({ __esModule: true, default: () => ({ accent: "#123456" }) }));
jest.mock("../src/hooks/useLocationTracking", () => ({ useLocationTracking: () => ({}) }));
jest.mock("../src/hooks/useOfflineSync", () => ({ useOfflineSync: () => ({ isOnline: true, isSyncing: false, syncError: null, lastSyncTime: null, pendingCount: 0, forceSync: jest.fn(), clearOfflineData: jest.fn() }) }));
jest.mock("../src/components/LocationControl", () => ({ LocationControl: () => null }));
jest.mock("../src/components/OfflineSyncStatus", () => ({ OfflineSyncStatus: () => null }));
jest.mock("../src/components/CrashTestPanel", () => ({ CrashTestPanel: () => null }));

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Text } from "react-native";
import SettingsScreen from "../src/app/(tabs)/settings";
import { useUser } from "../src/utils/useUser";
import { useAuthStore } from "../src/utils/auth/store";

const flush = async (n = 10) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const texts = (tree) => tree.root.findAllByType(Text).map((t) => [].concat(t.props.children).join(""));
afterEach(() => { global.__useRealUser = false; jest.clearAllMocks(); });

describe("N-2: Settings name", () => {
  const mount = (hook) => {
    Object.assign(mockUserHook, hook);
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", name: "Session Name", role: "Technician" } });
    let tree;
    act(() => { tree = renderer.create(<SettingsScreen />); });
    const t = texts(tree);
    act(() => tree.unmount());
    return t;
  };
  test("while /v1/me is loading: the session profile name stands in", () => {
    const t = mount({ data: null, loading: true });
    expect(t).toContain("Session Name");
  });
  test("after /v1/me loaded and failed: no session-profile name, the placeholder shows", () => {
    const t = mount({ data: null, loading: false });
    expect(t).not.toContain("Session Name");
    expect(t).toContain("User");
  });
  test("after /v1/me loaded: its own name wins", () => {
    const t = mount({ data: { id: "u1", name: "Me Name", email: "me@example.invalid" }, loading: false });
    expect(t).toContain("Me Name");
    expect(t).toContain("me@example.invalid");
    expect(t).not.toContain("Session Name");
  });
});

describe("N-1: useUser merge", () => {
  async function run(body) {
    global.__useRealUser = true;
    mockCall.mockResolvedValue({ ok: true, status: 200, data: body });
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1" } });
    const ref = {};
    function H() { ref.v = useUser(); return null; }
    let tree;
    await act(async () => { tree = renderer.create(<H />); await flush(); });
    const data = ref.v.data;
    act(() => tree.unmount());
    return data;
  }
  test("flat role, organization and permissions are never overridden by a nested user", async () => {
    const data = await run({
      id: "u1", name: "Flat", role: "Technician", organization_id: "o1", permissions: ["jobs.read"],
      user: { id: "evil", name: "Nested", role: "Admin", organization_id: "o2", organizationId: "o2", permissions: ["*"], email: "n@example.invalid" },
    });
    expect(data).toMatchObject({ id: "u1", name: "Flat", role: "Technician", organization_id: "o1", permissions: ["jobs.read"] });
    expect(data.organizationId).toBeUndefined();
    expect(data.user).toBeUndefined();
  });
  test("nested only fills a missing name / email / phone", async () => {
    const data = await run({ id: "u1", role: "Technician", user: { name: "Nested Name", email: "n@example.invalid", phone: "555", role: "Admin" } });
    expect(data).toMatchObject({ id: "u1", role: "Technician", name: "Nested Name", email: "n@example.invalid", phone: "555" });
  });
  test("a nested-only profile supplies no role, organization or permissions", async () => {
    const data = await run({ user: { id: "u9", name: "Only Nested", role: "Admin", organization_id: "o9", permissions: ["*"] } });
    expect(data).toEqual({ name: "Only Nested" }); // only the display name is taken
  });
});
