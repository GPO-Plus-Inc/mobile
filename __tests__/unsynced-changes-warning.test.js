// PM-7 (2): warn before sign-out or a user switch while offline changes are still queued.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-router", () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false } }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
const mockLogout = jest.fn(async () => {});
const mockSignIn = jest.fn(async () => ({ profile: { id: "u1" }, flags: {} }));
jest.mock("@/api", () => ({
  apiClient: {
    logout: (...a) => mockLogout(...a),
    signIn: (...a) => mockSignIn(...a),
    subscribeForcedSignOut: () => () => {},
    loadSession: jest.fn(),
  },
  isAuthRequiredError: () => false,
  tokenStorage: { hasRefreshToken: jest.fn(async () => true) },
}));

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  countUnsyncedChanges,
  confirmDiscardUnsynced,
  unsyncedWarning,
} from "../src/utils/unsyncedChanges";
import { useAuth } from "../src/utils/auth/useAuth";
import { useAuthStore } from "../src/utils/auth/store";
import SignInScreen from "../src/app/sign-in";

const KEY = "offlineSync_pendingOperations";
const queueOps = (n) => AsyncStorage.setItem(KEY, JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: `op${i}`, type: "checklist_update" }))));
// Press a button of the last Alert.alert by its label.
const press = (label) => {
  const buttons = Alert.alert.mock.calls.at(-1)[2];
  buttons.find((b) => b.text === label).onPress();
};
const flush = () => act(async () => { await new Promise((r) => setImmediate(r)); });

let alertSpy;
beforeEach(async () => {
  await AsyncStorage.clear();
  mockLogout.mockClear();
  mockSignIn.mockClear();
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1" } });
});
afterEach(() => alertSpy.mockRestore());

describe("countUnsyncedChanges", () => {
  test("0 for an empty, missing, corrupt or non-array queue; N for N queued ops", async () => {
    expect(await countUnsyncedChanges()).toBe(0);
    await AsyncStorage.setItem(KEY, "{not json");
    expect(await countUnsyncedChanges()).toBe(0);
    await AsyncStorage.setItem(KEY, JSON.stringify({ a: 1 }));
    expect(await countUnsyncedChanges()).toBe(0);
    await AsyncStorage.setItem(KEY, "[]");
    expect(await countUnsyncedChanges()).toBe(0);
    await queueOps(3);
    expect(await countUnsyncedChanges()).toBe(3);
  });
  test("a storage failure counts as 0 (never blocks sign-out)", async () => {
    expect(await countUnsyncedChanges({ getItem: async () => { throw new Error("boom"); } })).toBe(0);
  });
});

describe("confirmDiscardUnsynced", () => {
  test("nothing queued: resolves true and shows no dialog", async () => {
    await expect(confirmDiscardUnsynced()).resolves.toBe(true);
    expect(Alert.alert).not.toHaveBeenCalled();
  });
  test("queued: shows a confirm dialog with the count; Cancel resolves false, the confirm button true", async () => {
    await queueOps(2);
    let p = confirmDiscardUnsynced();
    await flush();
    const [title, message, buttons] = Alert.alert.mock.calls[0];
    expect(title).toBe("Sign out with unsynced changes?");
    expect(message).toContain("2 changes that haven't synced");
    expect(buttons.map((b) => b.text)).toEqual(["Cancel", "Sign out anyway"]);
    press("Cancel");
    await expect(p).resolves.toBe(false);
    p = confirmDiscardUnsynced();
    await flush();
    press("Sign out anyway");
    await expect(p).resolves.toBe(true);
  });
  test("dismissing the dialog (Android back) counts as cancel", async () => {
    await queueOps(1);
    const p = confirmDiscardUnsynced();
    await flush();
    expect(Alert.alert.mock.calls[0][1]).toContain("1 change that hasn't synced");
    Alert.alert.mock.calls[0][3].onDismiss();
    await expect(p).resolves.toBe(false);
  });
  test("wording for the user switch (sign-in) case", () => {
    const w = unsyncedWarning(4, "signIn");
    expect(w.message).toContain("4 changes that haven't synced");
    expect(w.message).toContain("different user");
    expect(w.confirmLabel).toBe("Sign in anyway");
  });
});

describe("useAuth.signOut", () => {
  let api;
  function Probe() { api = useAuth(); return null; }
  const mount = async () => { let t; await act(async () => { t = renderer.create(<Probe />); }); return t; };

  test("nothing queued: signs out straight away, no dialog", async () => {
    const t = await mount();
    let r; await act(async () => { r = await api.signOut(); });
    expect(r).toBe(true);
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    act(() => t.unmount());
  });
  test("queued + Cancel: stays signed in, logout is never called", async () => {
    await queueOps(2);
    const t = await mount();
    let p; await act(async () => { p = api.signOut(); await flush(); });
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    await act(async () => { press("Cancel"); });
    await expect(p).resolves.toBe(false);
    expect(mockLogout).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    act(() => t.unmount());
  });
  test("queued + Sign out anyway: signs out once", async () => {
    await queueOps(2);
    const t = await mount();
    let p; await act(async () => { p = api.signOut(); await flush(); });
    await act(async () => { press("Sign out anyway"); });
    await expect(p).resolves.toBe(true);
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    act(() => t.unmount());
  });
});

describe("sign-in screen (user switch)", () => {
  const fillAndSubmit = async (t) => {
    const root = t.root;
    const inputs = root.findAll((n) => n.props?.onChangeText);
    await act(async () => { inputs[0].props.onChangeText("a@b.co"); inputs[1].props.onChangeText("pw"); });
    const submit = root.findAll((n) => typeof n.props?.onPress === "function" && n.props.onPress.length === 0 && n.findAll((c) => c.children?.includes?.("Sign in")).length)[0];
    return submit;
  };
  const render = async () => { let t; await act(async () => { t = renderer.create(<SignInScreen />); }); return t; };

  test("source: the sign-in screen asks before signing in over a leftover queue", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/app/sign-in.jsx"), "utf8");
    expect(src).toMatch(/confirmDiscardUnsynced\(\{ kind: "signIn" \}\)/);
    expect(src.indexOf("confirmDiscardUnsynced({")).toBeLessThan(src.indexOf("apiClient.signIn("));
  });
  test("empty queue: signs in without a dialog", async () => {
    useAuthStore.setState({ isAuthenticated: false, user: null });
    const t = await render();
    const submit = await fillAndSubmit(t);
    await act(async () => { await submit.props.onPress(); });
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(mockSignIn).toHaveBeenCalledTimes(1);
    act(() => t.unmount());
  });
  test("leftover queue + Cancel: no sign-in request; + Sign in anyway: signs in", async () => {
    useAuthStore.setState({ isAuthenticated: false, user: null });
    await queueOps(3);
    const t = await render();
    const submit = await fillAndSubmit(t);
    let p; await act(async () => { p = submit.props.onPress(); await flush(); });
    expect(Alert.alert.mock.calls[0][1]).toContain("3 changes that haven't synced");
    await act(async () => { press("Cancel"); });
    await act(async () => { await p; });
    expect(mockSignIn).not.toHaveBeenCalled();
    Alert.alert.mockClear();
    await act(async () => { p = submit.props.onPress(); await flush(); });
    await act(async () => { press("Sign in anyway"); });
    await act(async () => { await p; });
    expect(mockSignIn).toHaveBeenCalledTimes(1);
    act(() => t.unmount());
  });
});
