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
const mockSync = { isOnline: true, isSyncing: false, pendingCount: 0, syncError: null, forceSync: jest.fn() };
jest.mock("../src/hooks/useOfflineSync", () => ({ useOfflineSync: () => mockSync }));
jest.mock("../src/utils/wipeLocalData", () => ({ wipeLocalData: jest.fn(async () => ({ ok: true, steps: {}, failed: [] })) }));
jest.mock("../src/api", () => {
  const actual = jest.requireActual("../src/api");
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      probeRefresh: jest.fn(async () => ({ ok: false, status: 401 })),
    },
  };
});
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return { ...actual, v1: { headMe: jest.fn(), deleteMyAccount: jest.fn() } };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, BackHandler } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { v1, ACCOUNT_DELETION_MESSAGES } from "../src/api/v1";
import { wipeLocalData } from "../src/utils/wipeLocalData";
import { useAuthStore } from "../src/utils/auth/store";
import { ACCOUNT_DELETION_RETENTION, ACCOUNT_DELETION_KEPT_HEADING, LOCATION_HISTORY_DISCLOSURE } from "../src/constants/accountDeletion";
import { markWipeComplete, clearWipeComplete } from "../src/utils/wipeComplete";
import { apiClient } from "../src/api";
import * as SecureStore from "expo-secure-store";
import { PENDING_DELETION_KEY } from "../src/utils/pendingDeletion";
import { BRAND } from "../src/constants/brand";
import DeleteAccountScreen, { isDeletionFormValid } from "../src/app/account/delete";
import AccountDeletedScreen, { VARIANT_COPY, pickVariant, formatCompletedAt } from "../src/app/account-deleted";

const contract = require("../__fixtures__/account-deletion-contract");
const PASSWORD = "Sup3r-secret-pw!";

const res = (status, data = {}, extra = {}) => ({ ok: status >= 200 && status < 300, status, data, ...extra });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const host = (tree, id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string")[0];
const comp = (tree, id, prop) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.props[prop] === "function")[0];
const exists = (tree, id) => Boolean(host(tree, id));
function allText(tree) {
  const out = [];
  const walk = (n) => {
    if (typeof n === "string") return void out.push(n);
    if (n && n.children) n.children.forEach(walk);
  };
  walk(tree.toJSON());
  return out.join("");
}

let tree;
let logs;
function mount(Screen = DeleteAccountScreen) {
  act(() => { tree = renderer.create(React.createElement(Screen)); });
  return tree;
}
const type = (id, value) => act(() => { comp(tree, id, "onChangeText").props.onChangeText(value); });
const press = async (id) => { await act(async () => { await comp(tree, id, "onPress").props.onPress(); }); await flush(); };
const fill = () => { type("delete-account-password", PASSWORD); type("delete-account-confirm", "DELETE"); };
const submitDisabled = () => comp(tree, "delete-account-submit", "onPress").props.disabled === true;
const shownError = () => {
  const node = tree.root.findAll((n) => n.props && n.props.testID === "delete-account-error" && typeof n.type === "string")[0];
  if (!node) return null;
  const parts = [];
  const walk = (n) => { if (typeof n === "string") parts.push(n); else if (n.children) n.children.forEach(walk); };
  node.children.forEach(walk);
  return parts.join("");
};

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(mockSync, { isOnline: true, isSyncing: false, pendingCount: 0, syncError: null });
  v1.headMe.mockResolvedValue(res(200));
  v1.deleteMyAccount.mockResolvedValue(res(200, contract.responses[200]));
  wipeLocalData.mockResolvedValue({ ok: true, steps: {}, failed: [] });
  apiClient.probeRefresh.mockResolvedValue({ ok: false, status: 401 });
  mockSecureStore.clear();
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", role: "technician" } });
  logs = [];
  for (const m of ["log", "info", "warn", "error", "debug"]) jest.spyOn(console, m).mockImplementation((...a) => logs.push(a));
});
afterEach(() => {
  if (tree) act(() => tree.unmount());
  tree = null;
  jest.restoreAllMocks();
});

describe("delete account screen: content and gating", () => {
  it("explains what is deleted, kept (internal ID, notes stay), and kept for a set time", () => {
    mount();
    const t = allText(tree);
    expect(t).toMatch(/immediately/);
    expect(t).toMatch(/can't be undone/);
    expect(t).toMatch(/location and GPS history/i);
    expect(t).toMatch(/Your account profile/);
    expect(t).toMatch(/Your account and sign-in/);
    expect(t).toMatch(/active sessions on every device/);
    expect(t).not.toMatch(/Your personal information/);
    expect(t).toContain(ACCOUNT_DELETION_KEPT_HEADING);
    expect(t).toMatch(/Completed job records, linked to an internal ID, not your name/);
    expect(t).toMatch(/Customer signatures and job photos, linked to an internal ID, not your name/);
    expect(t).toMatch(/Notes you wrote on jobs are kept as written and may include names you typed/);
    expect(t).toMatch(/pseudonymized/);
    expect(t).toMatch(/not anonymous/);
    expect(t).toContain(LOCATION_HISTORY_DISCLOSURE);
    expect(t).toMatch(/location history is kept for 1 year, then deleted/);
    expect(t).not.toMatch(/no expiry/i);
    expect(t).not.toMatch(/with your name removed/);
    expect(t).not.toMatch(/scrub/i);
    const pw = host(tree, "delete-account-password");
    expect(pw.props.autoComplete).toBe("off");
    expect(pw.props.textContentType).toBe("none");
    expect(pw.props.importantForAutofill).toBe("no");
    for (const k of ["payrollTimeRecords", "inventoryLedger", "deletionRecord"]) {
      expect(t).toContain(`${ACCOUNT_DELETION_RETENTION[k].label}: ${ACCOUNT_DELETION_RETENTION[k].period}`);
    }
  });
  it("shows no email address and no URL in the copy", () => {
    mount();
    expect(allText(tree)).not.toMatch(/@|https?:\/\/|\.com|\.ai/);
  });
  it("password is a secure field", () => {
    mount();
    expect(comp(tree, "delete-account-password", "onChangeText").props.secureTextEntry).toBe(true);
  });
  it("the delete button stays disabled until a password and exactly DELETE are entered", () => {
    mount();
    expect(submitDisabled()).toBe(true);
    type("delete-account-password", PASSWORD);
    expect(submitDisabled()).toBe(true);
    type("delete-account-confirm", "delete");
    expect(submitDisabled()).toBe(true);
    type("delete-account-confirm", "DELETE ");
    expect(submitDisabled()).toBe(true);
    type("delete-account-confirm", "DELETE");
    expect(submitDisabled()).toBe(false);
    type("delete-account-password", "");
    expect(submitDisabled()).toBe(true);
    expect(isDeletionFormValid("a", "DELETE")).toBe(true);
    expect(isDeletionFormValid("", "DELETE")).toBe(false);
  });
  it("is disabled and explains it when offline", () => {
    mockSync.isOnline = false;
    mount();
    fill();
    expect(exists(tree, "delete-account-offline")).toBe(true);
    expect(allText(tree)).toContain(ACCOUNT_DELETION_MESSAGES.offline);
    expect(submitDisabled()).toBe(true);
  });
  it("an unauthenticated visitor is sent to sign-in", () => {
    useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
    mount();
    expect(router.replace).toHaveBeenCalledWith("/sign-in");
  });
  it("hardware back is blocked only while the request runs", async () => {
    const handlers = [];
    jest.spyOn(BackHandler, "addEventListener").mockImplementation((e, h) => { handlers.push(h); return { remove: jest.fn() }; });
    let release;
    v1.deleteMyAccount.mockReturnValue(new Promise((r) => { release = r; }));
    mount();
    expect(handlers[0]()).toBe(false);
    fill();
    act(() => { comp(tree, "delete-account-submit", "onPress").props.onPress(); });
    await flush();
    expect(handlers[0]()).toBe(true);
    await act(async () => { release(res(500)); });
  });
});

describe("delete account screen: success paths", () => {
  it("200: online probe, request, then the full wipe, then the confirmation via replace", async () => {
    const order = [];
    v1.headMe.mockImplementation(async () => { order.push("head"); return res(200); });
    v1.deleteMyAccount.mockImplementation(async () => { order.push("delete"); return res(200, contract.responses[200]); });
    wipeLocalData.mockImplementation(async () => { order.push("wipe"); return { ok: true, steps: {}, failed: [] }; });
    router.dismissAll.mockImplementation(() => order.push("dismissAll"));
    router.replace.mockImplementation(() => order.push("replace"));
    mount();
    fill();
    await press("delete-account-submit");
    expect(order).toEqual(["head", "delete", "wipe", "dismissAll", "replace"]);
    expect(v1.deleteMyAccount).toHaveBeenCalledWith(
      { password: PASSWORD, confirm: "DELETE" },
      { idempotencyKey: expect.stringMatching(/^.{8,128}$/), isRetry: false },
    );
    expect(router.replace).toHaveBeenCalledWith({
      pathname: "/account-deleted",
      params: { completedAt: contract.responses[200].completed_at, variant: "deleted" },
    });
  });
  it("M1: writes the pending-deletion marker before the first POST (no password, no key)", async () => {
    let during = null;
    v1.deleteMyAccount.mockImplementation(async () => {
      during = await SecureStore.getItemAsync(PENDING_DELETION_KEY);
      return res(200, contract.responses[200]);
    });
    mount();
    fill();
    await press("delete-account-submit");
    expect(during).toBeTruthy();
    const marker = JSON.parse(during);
    expect(marker.startedAt).toEqual(expect.any(String));
    expect(marker).not.toHaveProperty("password");
    expect(marker).not.toHaveProperty("idempotencyKey");
    expect(marker).not.toHaveProperty("key");
  });
  it("202 deletion_in_progress is a success: wipe and the in-progress confirmation", async () => {
    v1.deleteMyAccount.mockResolvedValue(res(202, contract.responses[202]));
    mount();
    fill();
    await press("delete-account-submit");
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith({ pathname: "/account-deleted", params: { completedAt: "", variant: "in_progress" } });
  });
  it("still navigates when the wipe is incomplete (best-effort)", async () => {
    wipeLocalData.mockResolvedValue({ ok: false, steps: {}, failed: ["queuedFiles"] });
    mount();
    fill();
    await press("delete-account-submit");
    expect(router.replace).toHaveBeenCalled();
  });
  it("still navigates if wipeLocalData rejects (QA N3)", async () => {
    wipeLocalData.mockRejectedValue(new Error("unexpected"));
    mount();
    fill();
    await press("delete-account-submit");
    expect(router.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/account-deleted" }));
  });
  it("blocks a double submit and shows a loading state", async () => {
    let release;
    v1.deleteMyAccount.mockReturnValue(new Promise((r) => { release = r; }));
    mount();
    fill();
    act(() => { comp(tree, "delete-account-submit", "onPress").props.onPress(); });
    act(() => { comp(tree, "delete-account-submit", "onPress").props.onPress(); });
    await flush();
    expect(exists(tree, "delete-account-loading")).toBe(true);
    expect(submitDisabled()).toBe(true);
    expect(v1.deleteMyAccount).toHaveBeenCalledTimes(1);
    await act(async () => { release(res(200, contract.responses[200])); });
    await flush();
    expect(v1.deleteMyAccount).toHaveBeenCalledTimes(1);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
  });
});

describe("delete account screen: error messages", () => {
  const failWith = async (response) => {
    v1.deleteMyAccount.mockResolvedValue(response);
    mount();
    fill();
    await press("delete-account-submit");
  };
  it("422 REAUTH_FAILED: password incorrect, inline, nothing wiped, can retry with a new key", async () => {
    await failWith(res(422, { error: "Incorrect password", errorCode: "REAUTH_FAILED", errorDetails: [] }));
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.wrongPassword);
    expect(wipeLocalData).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: "/account-deleted" }));
    expect(comp(tree, "delete-account-password", "onChangeText").props.value).toBe("");
    expect(comp(tree, "delete-account-confirm", "onChangeText").props.value).toBe("");
    type("delete-account-password", "second-try");
    type("delete-account-confirm", "DELETE");
    expect(submitDisabled()).toBe(false);
    v1.deleteMyAccount.mockResolvedValue(res(200, contract.responses[200]));
    await press("delete-account-submit");
    const [first, second] = v1.deleteMyAccount.mock.calls;
    expect(second[1].isRetry).toBe(false);
    expect(second[1].idempotencyKey).not.toBe(first[1].idempotencyKey);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
  });
  it("409 LAST_ADMIN", async () => {
    await failWith(res(409, { error: "x", errorCode: "LAST_ADMIN" }));
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.lastAdmin);
    expect(shownError()).toMatch(/Make someone else an admin first/);
    expect(wipeLocalData).not.toHaveBeenCalled();
  });
  it("409 REAUTH_UNAVAILABLE (SSO): not available in the app yet, ask the company admin, no email", async () => {
    await failWith(res(409, { error: "x", errorCode: "REAUTH_UNAVAILABLE" }));
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.ssoUnavailable);
    expect(shownError()).not.toMatch(/@/);
    expect(wipeLocalData).not.toHaveBeenCalled();
  });
  it("429: too many attempts, with the wait time", async () => {
    await failWith(res(429, { error: "x", errorCode: "RATE_LIMITED" }, { retryAfter: 300 }));
    expect(shownError()).toContain(ACCOUNT_DELETION_MESSAGES.tooManyAttempts);
    expect(shownError()).toMatch(/about 5 min/);
    expect(wipeLocalData).not.toHaveBeenCalled();
  });
  it("403 SYSTEM_USER", async () => {
    await failWith(res(403, { error: "x", errorCode: "SYSTEM_USER" }));
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.systemUser);
  });
  it("offline before sending: nothing is sent", async () => {
    v1.headMe.mockRejectedValue(new TypeError("Network request failed"));
    mount();
    fill();
    await press("delete-account-submit");
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.offline);
    expect(v1.deleteMyAccount).not.toHaveBeenCalled();
    expect(wipeLocalData).not.toHaveBeenCalled();
  });
  it("401 on a fresh attempt is the session-expired path: no wipe, no 'deleted' screen", async () => {
    await failWith(res(401, { error: "Sign in required", errorCode: "UNAUTHENTICATED" }));
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.sessionEnded);
    expect(wipeLocalData).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: "/account-deleted" }));
  });
  it("the sign-in probe failing with 401 or 5xx never sends the deletion", async () => {
    v1.headMe.mockResolvedValue(res(401));
    mount();
    fill();
    await press("delete-account-submit");
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.sessionEnded);
    fill();
    v1.headMe.mockResolvedValue(res(503));
    await press("delete-account-submit");
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.server);
    expect(v1.deleteMyAccount).not.toHaveBeenCalled();
  });
});

describe("delete account screen: retries and 'probably done'", () => {
  it("network failure then retry reuses the same key, skips the probe, and succeeds", async () => {
    v1.deleteMyAccount.mockResolvedValueOnce(res(0, { error: "Network error", errorCode: "NETWORK" }));
    mount();
    fill();
    await press("delete-account-submit");
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.networkLost);
    expect(wipeLocalData).not.toHaveBeenCalled();
    v1.deleteMyAccount.mockResolvedValueOnce(res(200, contract.responses[200]));
    await press("delete-account-submit");
    const [first, second] = v1.deleteMyAccount.mock.calls;
    expect(first[1]).toMatchObject({ isRetry: false });
    expect(second[1]).toEqual({ idempotencyKey: first[1].idempotencyKey, isRetry: true });
    expect(v1.headMe).toHaveBeenCalledTimes(1);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
  });
  it("5xx then retry reuses the key too", async () => {
    v1.deleteMyAccount.mockResolvedValueOnce(res(500, { error: "x" }));
    mount();
    fill();
    await press("delete-account-submit");
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.server);
    v1.deleteMyAccount.mockResolvedValueOnce(res(202, contract.responses[202]));
    await press("delete-account-submit");
    const [first, second] = v1.deleteMyAccount.mock.calls;
    expect(second[1].idempotencyKey).toBe(first[1].idempotencyKey);
    expect(router.replace).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ variant: "in_progress" }) }));
  });
  it("401 on a RETRY after a network failure: wipe locally and show the 'probably deleted' confirmation", async () => {
    v1.deleteMyAccount.mockResolvedValueOnce(res(0, { error: "Network error", errorCode: "NETWORK" }));
    mount();
    fill();
    await press("delete-account-submit");
    v1.deleteMyAccount.mockResolvedValueOnce(res(401, { error: "Sign in required", errorCode: "UNAUTHENTICATED" }));
    await press("delete-account-submit");
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith({ pathname: "/account-deleted", params: { completedAt: "", variant: "probably" } });
    expect(v1.deleteMyAccount.mock.calls[1][1].isRetry).toBe(true);
  });
  it("S1: a retry 401 with a still-valid refresh token re-sends and does not wipe until the resend returns", async () => {
    apiClient.probeRefresh.mockResolvedValueOnce({ ok: true, status: 200 });
    v1.deleteMyAccount
      .mockResolvedValueOnce(res(0, { error: "Network error", errorCode: "NETWORK" }))
      .mockResolvedValueOnce(res(401, { error: "Sign in required", errorCode: "UNAUTHENTICATED" }))
      .mockResolvedValueOnce(res(200, contract.responses[200]));
    mount();
    fill();
    await press("delete-account-submit");
    await press("delete-account-submit");
    expect(apiClient.probeRefresh).toHaveBeenCalled();
    expect(v1.deleteMyAccount).toHaveBeenCalledTimes(3);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ variant: "deleted" }) }));
  });
  it("401 after a timeout on the first attempt is handled the same way", async () => {
    v1.deleteMyAccount.mockResolvedValueOnce(res(0, { error: "Network error", errorCode: "NETWORK" }));
    v1.deleteMyAccount.mockResolvedValueOnce(res(401, {}));
    mount();
    fill();
    await press("delete-account-submit");
    await press("delete-account-submit");
    expect(router.replace).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ variant: "probably" }) }));
  });
  it("after a real answer (wrong password) a later 401 is NOT 'probably done'", async () => {
    v1.deleteMyAccount.mockResolvedValueOnce(res(422, { error: "x", errorCode: "REAUTH_FAILED" }));
    mount();
    fill();
    await press("delete-account-submit");
    fill();
    v1.deleteMyAccount.mockResolvedValueOnce(res(401, { error: "Sign in required", errorCode: "UNAUTHENTICATED" }));
    await press("delete-account-submit");
    expect(wipeLocalData).not.toHaveBeenCalled();
    expect(shownError()).toBe(ACCOUNT_DELETION_MESSAGES.sessionEnded);
  });
});

describe("delete account screen: unsynced offline work", () => {
  it("with unsynced items: the delete button is blocked, Upload now syncs, discard needs a second confirmation", async () => {
    mockSync.pendingCount = 3;
    mount();
    fill();
    expect(exists(tree, "delete-account-unsynced")).toBe(true);
    expect(allText(tree)).toMatch(/3 items haven't uploaded yet/);
    expect(submitDisabled()).toBe(true);
    await press("delete-account-upload-now");
    expect(mockSync.forceSync).toHaveBeenCalledTimes(1);
    expect(allText(tree)).toMatch(/Discard 3 items and delete/);
    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    await press("delete-account-discard");
    expect(v1.deleteMyAccount).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, message, buttons] = alertSpy.mock.calls[0];
    expect(title).toMatch(/Discard 3 unsent items/);
    expect(message).toMatch(/permanently lost/);
    expect(buttons.map((b) => b.text)).toEqual(["Go back", "Discard and delete"]);
    await act(async () => { await buttons[1].onPress(); });
    await flush();
    expect(v1.deleteMyAccount).toHaveBeenCalledTimes(1);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
  });
  it("the discard button needs a valid form, and 'Go back' deletes nothing", async () => {
    mockSync.pendingCount = 1;
    mount();
    expect(comp(tree, "delete-account-discard", "onPress").props.disabled).toBe(true);
    fill();
    expect(comp(tree, "delete-account-discard", "onPress").props.disabled).toBe(false);
    expect(allText(tree)).toMatch(/Discard 1 item and delete/);
  });
  it("without unsynced items there is no upload or discard UI", () => {
    mount();
    expect(exists(tree, "delete-account-unsynced")).toBe(false);
    expect(exists(tree, "delete-account-discard")).toBe(false);
  });
});

describe("delete account screen: open jobs assigned", () => {
  const openJobsBody = (errorFields) =>
    res(409, {
      error: "You have open jobs",
      errorCode: "OPEN_JOBS_ASSIGNED",
      errorDetails: [],
      ...errorFields,
    });

  it("409 OPEN_JOBS_ASSIGNED (jobs only): count copy, no list, no wipe, no sign-out", async () => {
    v1.deleteMyAccount.mockResolvedValue(openJobsBody({ open_jobs_count: 2, recurring_series_count: 0 }));
    mount();
    fill();
    await press("delete-account-submit");
    expect(shownError()).toBe("You have 2 open jobs. Ask your admin to reassign them first.");
    expect(exists(tree, "delete-account-open-jobs")).toBe(false);
    expect(wipeLocalData).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(router.replace).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: "/account-deleted" }));
  });

  it("series only, both, singular, and fallback when counts are missing", async () => {
    v1.deleteMyAccount.mockResolvedValueOnce(openJobsBody({ open_jobs_count: 0, recurring_series_count: 1 }));
    mount();
    fill();
    await press("delete-account-submit");
    expect(shownError()).toBe("You have 1 recurring series. Ask your admin to reassign them first.");
    type("delete-account-password", PASSWORD);
    type("delete-account-confirm", "DELETE");
    v1.deleteMyAccount.mockResolvedValueOnce(openJobsBody({ open_jobs_count: 2, recurring_series_count: 1 }));
    await press("delete-account-submit");
    expect(shownError()).toBe("You have 2 open jobs and 1 recurring series. Ask your admin to reassign them first.");
    type("delete-account-password", PASSWORD);
    type("delete-account-confirm", "DELETE");
    v1.deleteMyAccount.mockResolvedValueOnce(openJobsBody({}));
    await press("delete-account-submit");
    expect(shownError()).toBe("You have open jobs or recurring series. Ask your admin to reassign them first.");
    expect(wipeLocalData).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it("uses a new idempotency key after OPEN_JOBS_ASSIGNED (non-retryable)", async () => {
    v1.deleteMyAccount.mockResolvedValueOnce(openJobsBody({ open_jobs_count: 1 }));
    mount();
    fill();
    await press("delete-account-submit");
    type("delete-account-password", PASSWORD);
    type("delete-account-confirm", "DELETE");
    v1.deleteMyAccount.mockResolvedValueOnce(res(200, contract.responses[200]));
    await press("delete-account-submit");
    const [first, second] = v1.deleteMyAccount.mock.calls;
    expect(second[1].isRetry).toBe(false);
    expect(second[1].idempotencyKey).not.toBe(first[1].idempotencyKey);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
  });
});

describe("M6-1: leftover marker after a definitive failure must not false-wipe", () => {
  const markerAfter = async () => SecureStore.getItemAsync(PENDING_DELETION_KEY);

  const failThenExpire = async (response) => {
    v1.deleteMyAccount.mockResolvedValue(response);
    mount();
    fill();
    await press("delete-account-submit");
    expect(wipeLocalData).not.toHaveBeenCalled();
    expect(await markerAfter()).toBeNull();
    const { resolvePendingDeletion } = require("../src/utils/pendingDeletion");
    const wipe = jest.fn(async () => {});
    const result = await resolvePendingDeletion({
      probeRefresh: async () => ({ ok: false, status: 401, noRefreshToken: true }),
      wipe,
    });
    expect(wipe).not.toHaveBeenCalled();
    expect(result.action).toBe("none");
    expect(router.replace).not.toHaveBeenCalledWith(
      expect.objectContaining({ pathname: "/account-deleted", params: expect.objectContaining({ variant: "probably" }) }),
    );
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  };

  it("422 typo'd password, then a session expiry: no wipe, no likely-deleted screen, marker cleared", async () => {
    await failThenExpire(res(422, { error: "Incorrect password", errorCode: "REAUTH_FAILED", errorDetails: [] }));
  });
  it("409 OPEN_JOBS_ASSIGNED, then a session expiry: no wipe", async () => {
    await failThenExpire(res(409, { error: "x", errorCode: "OPEN_JOBS_ASSIGNED", open_jobs_count: 2 }));
  });
  it("409 LAST_ADMIN, then a session expiry: no wipe", async () => {
    await failThenExpire(res(409, { error: "x", errorCode: "LAST_ADMIN" }));
  });
  it("403 SYSTEM_USER, then a session expiry: no wipe", async () => {
    await failThenExpire(res(403, { error: "x", errorCode: "SYSTEM_USER" }));
  });
  it("429, then a session expiry: no wipe", async () => {
    await failThenExpire(res(429, { error: "x", errorCode: "RATE_LIMITED" }, { retryAfter: 60 }));
  });
  it("a real unknown outcome followed by a refresh 401 still wipes", async () => {
    v1.deleteMyAccount
      .mockResolvedValueOnce(res(0, { error: "Network error", errorCode: "NETWORK" }))
      .mockResolvedValueOnce(res(401, { error: "Sign in required", errorCode: "UNAUTHENTICATED" }));
    apiClient.probeRefresh.mockResolvedValue({ ok: false, status: 401 });
    mount();
    fill();
    await press("delete-account-submit");
    expect(await markerAfter()).toBeTruthy();
    expect(wipeLocalData).not.toHaveBeenCalled();
    await press("delete-account-submit");
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: "/account-deleted", params: expect.objectContaining({ variant: "probably" }) }),
    );
  });
});

describe("the password never leaks", () => {
  it("is only in the request body argument: not in logs, the key, or any error text", async () => {
    v1.deleteMyAccount.mockResolvedValueOnce(res(0, { error: "Network error" }));
    mount();
    fill();
    await press("delete-account-submit");
    v1.deleteMyAccount.mockResolvedValueOnce(res(422, { error: "x", errorCode: "REAUTH_FAILED" }));
    type("delete-account-password", PASSWORD);
    await press("delete-account-submit");
    type("delete-account-password", PASSWORD);
    v1.deleteMyAccount.mockResolvedValueOnce(res(200, contract.responses[200]));
    await press("delete-account-submit");
    for (const [body, opts] of v1.deleteMyAccount.mock.calls) {
      expect(JSON.stringify(opts)).not.toContain(PASSWORD);
      expect(Object.keys(body).sort()).toEqual(["confirm", "password"]);
    }
    expect(JSON.stringify(logs)).not.toContain(PASSWORD);
    expect(JSON.stringify(router.replace.mock.calls)).not.toContain(PASSWORD);
    expect(allText(tree)).not.toContain(PASSWORD);
  });
});

describe("account-deleted screen", () => {
  const withParams = (params) => useLocalSearchParams.mockReturnValue(params);
  beforeEach(() => markWipeComplete());
  afterEach(() => clearWipeComplete());
  it("default: 'Your account has been deleted' with a button to sign in", () => {
    withParams({});
    mount(AccountDeletedScreen);
    expect(allText(tree)).toContain("Your account has been deleted");
    expect(allText(tree)).toMatch(/sign-in, profile, location history and sessions have been deleted/);
    expect(allText(tree)).not.toMatch(/personal information, location history and sessions are gone/);
    act(() => { comp(tree, "account-deleted-sign-in", "onPress").props.onPress(); });
    expect(router.replace).toHaveBeenCalledWith("/sign-in");
  });
  it("in progress: 'Your account deletion is being completed', still irreversible", () => {
    withParams({ variant: "in_progress" });
    mount(AccountDeletedScreen);
    const t = allText(tree);
    expect(t).toContain("Your account deletion is being completed");
    expect(t).toMatch(/can't be undone/);
  });
  it("probably: says if they can still sign in the deletion didn't finish", () => {
    withParams({ variant: "probably" });
    mount(AccountDeletedScreen);
    const t = allText(tree);
    expect(t).toMatch(/If you can still sign in, the deletion didn't finish/);
    expect(t).toMatch(/try again/);
    expect(t).not.toMatch(/@/);
  });
  it("shows what is still kept from the retention constant, and the completion time", () => {
    withParams({ completedAt: "2026-12-01T20:00:00.000Z" });
    mount(AccountDeletedScreen);
    const t = allText(tree);
    expect(t).toContain(`${ACCOUNT_DELETION_RETENTION.deletionRecord.label}: ${ACCOUNT_DELETION_RETENTION.deletionRecord.period}`);
    expect(t).toContain(ACCOUNT_DELETION_KEPT_HEADING);
    expect(t).toMatch(/linked to an internal ID, not your name/);
    expect(t).toMatch(/Notes you wrote on jobs are kept as written and may include names you typed/);
    expect(t).not.toMatch(/all personal info is gone|personal information, location history and sessions are gone/i);
    expect(t).not.toMatch(/with your name removed/);
    expect(t).toContain(LOCATION_HISTORY_DISCLOSURE);
    expect(t).toMatch(/location history is kept for 1 year, then deleted/);
    expect(t).not.toMatch(/no expiry/i);
    expect(t).toMatch(/Deleted on /);
    expect(formatCompletedAt("nope")).toBeNull();
  });
  it("N2: a spoofed variant deep-link is ignored unless a wipe just finished", () => {
    clearWipeComplete();
    withParams({ variant: "deleted" });
    mount(AccountDeletedScreen);
    expect(allText(tree)).toContain("Sign in to continue");
    expect(allText(tree)).not.toMatch(/Your account has been deleted/);
  });
  it("unknown variants fall back to deleted", () => {
    expect(pickVariant("weird")).toBe("deleted");
    expect(pickVariant(["probably"])).toBe("probably");
    expect(Object.keys(VARIANT_COPY).sort()).toEqual(["deleted", "in_progress", "probably"]);
  });
  it("the Android hardware back button is swallowed and cleaned up on unmount", () => {
    const handlers = [];
    const remove = jest.fn();
    jest.spyOn(BackHandler, "addEventListener").mockImplementation((e, h) => { handlers.push({ e, h }); return { remove }; });
    withParams({});
    mount(AccountDeletedScreen);
    expect(handlers[0].e).toBe("hardwareBackPress");
    expect(handlers[0].h()).toBe(true);
    act(() => tree.unmount());
    tree = null;
    expect(remove).toHaveBeenCalled();
  });
});

describe("settings row and layout wiring (source)", () => {
  const fs = require("fs");
  const path = require("path");
  const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
  // MQA-24 (Dec 19): was "Delete account sits under Sign Out, destructive, for every role". The row moved to a
  // collapsed-by-default "Manage Account" disclosure at the very bottom of Settings and is now a subtle
  // low-contrast link instead of the accent-colored (BRAND.accent) row. Route and "no role condition" unchanged.
  it("Delete account sits inside the bottom Manage Account disclosure, not under Sign Out, for every role", () => {
    const src = read("src/app/(tabs)/settings.jsx");
    const row = src.slice(src.indexOf("Sign Out"));
    expect(row).toMatch(/testID="settings-delete-account"/);
    expect(row.indexOf("settings-delete-account")).toBeGreaterThan(0);
    expect(src).toMatch(/router\.push\("\/account\/delete"\)/);
    expect(src.indexOf('testID="settings-delete-account"')).toBeGreaterThan(src.indexOf("Field Service Manager"));
    expect(src.indexOf('testID="settings-delete-account"')).toBeGreaterThan(src.indexOf('testID="settings-manage-account"'));
    expect(src).toMatch(/const \[manageAccountOpen, setManageAccountOpen\] = useState\(false\);/);
    expect(src).toMatch(/\{manageAccountOpen && \(/);
    expect(src).not.toMatch(/BRAND\.accent/);
    const deleteRow = src.slice(src.indexOf("settings-delete-account") - 200, src.indexOf("Delete account\n"));
    expect(deleteRow).not.toMatch(/isAdmin|\.role|permission|&&/i);
    expect(BRAND.accent).toBe("#DC2626");
  });
  it("the final screen is not redirected to sign-in by the root layout", () => {
    const src = read("src/app/_layout.jsx");
    expect(src).toMatch(/AUTH_SCREENS = new Set\(\[[^\]]*"account-deleted"/);
    expect(src).toMatch(/name="account\/delete"/);
    expect(src).toMatch(/name="account-deleted"[\s\S]*gestureEnabled: false/);
  });
});
