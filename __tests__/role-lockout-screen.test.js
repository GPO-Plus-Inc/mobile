// Security (QA ruling 2): a locked-out or unknown role lands on a screen with a working Sign out and a
// delete-account path (in-app flow primary, https web page as fallback). The fail-closed role gate stays.
const mockSignOut = jest.fn();
jest.mock("expo-router", () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() } }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@/utils/auth/useAuth", () => ({ useAuth: () => ({ signOut: mockSignOut }) }));

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Linking } from "react-native";
import { router } from "expo-router";
import SignInRequiredScreen, { WEB_DELETE_ACCOUNT_URL } from "../src/app/sign-in-required";
import { useAuthStore } from "../src/utils/auth/store";
import { isStaffRole } from "../src/utils/staffAccess";

let tree;
const render = () => { if (tree) { act(() => tree.unmount()); tree = null; } act(() => { tree = renderer.create(<SignInRequiredScreen />); }); return tree.root; };
const byId = (root, id) => root.findAll((n) => n.props?.testID === id && typeof n.props.onPress === "function")[0];
afterEach(() => { if (tree) act(() => tree.unmount()); tree = null; jest.clearAllMocks(); });

describe("locked-out account (signed in, role not allowed)", () => {
  beforeEach(() => useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", role: "Warehouse Lead" } }));

  test("the role really is locked out (fail-closed gate unchanged)", () => {
    for (const r of ["Warehouse Lead", "Billing Manager2", "something-new", "Inactive", "", null, undefined]) {
      expect(isStaffRole(r)).toBe(false);
    }
  });

  test("shows the lockout screen with Sign out and Delete account", () => {
    const root = render();
    expect(root.findAll((n) => n.props?.testID === "role-lockout").length).toBeGreaterThan(0);
    expect(byId(root, "lockout-sign-out")).toBeTruthy();
    expect(byId(root, "lockout-delete-account")).toBeTruthy();
  });

  test("Sign out calls the real sign-out", () => {
    const root = render();
    act(() => byId(root, "lockout-sign-out").props.onPress());
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  test("Delete account opens the in-app delete screen", () => {
    const root = render();
    act(() => byId(root, "lockout-delete-account").props.onPress());
    expect(router.push).toHaveBeenCalledWith("/account/delete");
  });

  test("the web fallback opens the https delete page", () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    const root = render();
    act(() => { byId(root, "lockout-delete-account-web").props.onPress(); });
    expect(WEB_DELETE_ACCOUNT_URL).toBe("https://prismplus.ai/delete-account");
    expect(open).toHaveBeenCalledWith("https://prismplus.ai/delete-account");
    open.mockRestore();
  });
});

describe("signed-out session (no lockout controls)", () => {
  test("only the Sign in button, no delete or sign-out controls", () => {
    useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
    const root = render();
    expect(root.findAll((n) => n.props?.testID === "role-lockout")).toHaveLength(0);
    expect(byId(root, "lockout-delete-account")).toBeUndefined();
  });
});

describe("root layout lets a locked-out account reach only the delete screen", () => {
  const layout = fs.readFileSync(path.join(__dirname, "../src/app/_layout.jsx"), "utf8");
  test("non-staff redirect to the lockout screen is skipped for account/delete only", () => {
    const i = layout.indexOf("if (!isStaffRole(user?.role))");
    const block = layout.slice(i, i + 700);
    expect(block).toMatch(/!onAuthScreen && !onDeleteAccount/);
    expect(block).toMatch(/router\.replace\("\/sign-in-required"\)/);
    expect(layout).toMatch(/const onDeleteAccount = root === "account" && segments\[1\] === "delete"/);
  });
});
