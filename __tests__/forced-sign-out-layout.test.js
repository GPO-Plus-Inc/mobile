const mockStore = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockStore.has(k) ? mockStore.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockStore.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockStore.delete(k); }),
}));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), dismissAll: jest.fn() },
}));

import fs from "fs";
import path from "path";
import { router } from "expo-router";
import { useAuthStore } from "../src/utils/auth/store";
import { markWipeComplete, hasWipeComplete, clearWipeComplete } from "../src/utils/wipeComplete";
import {
  markDeletionStarted,
  readDeletionMarker,
  resolvePendingDeletion,
} from "../src/utils/pendingDeletion";
import { onForcedSignOut } from "../src/utils/onForcedSignOut";

beforeEach(() => {
  mockStore.clear();
  clearWipeComplete();
  jest.clearAllMocks();
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1" } });
});

describe("S7-1: the forced-sign-out listener honours forceSignOut's result", () => {
  it("'deferred' from forceSignOut leaves the marker in place and does not wipe or navigate to account-deleted", async () => {
    await markDeletionStarted();
    const wipe = jest.fn(async () => {});
    onForcedSignOut({ action: "deferred" }, { hadSession: true });
    expect(await readDeletionMarker()).not.toBeNull();
    expect(wipe).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith({ pathname: "/sign-in-required", params: { reason: "session-ended" } });
    expect(router.replace).not.toHaveBeenCalledWith(
      expect.objectContaining({ pathname: "/account-deleted" }),
    );
    expect(hasWipeComplete()).toBe(false);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it("the layout listener does not call resolvePendingDeletion again after forceSignOut", async () => {
    const layout = fs.readFileSync(path.join(__dirname, "../src/app/_layout.jsx"), "utf8");
    const start = layout.indexOf("subscribeForcedSignOut");
    const end = layout.indexOf("if a deletion request was in flight");
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const listener = layout.slice(start, end);
    expect(listener).toMatch(/onForcedSignOut\(pending, info\)/);
    expect(listener).not.toMatch(/resolvePendingDeletion/);

    const resolve = jest.spyOn(require("../src/utils/pendingDeletion"), "resolvePendingDeletion");
    await markDeletionStarted();
    onForcedSignOut({ action: "deferred" });
    onForcedSignOut({ action: "cleared" });
    onForcedSignOut({ action: "none" });
    onForcedSignOut({ action: "pending" });
    onForcedSignOut(undefined);
    expect(resolve).not.toHaveBeenCalled();
    expect(await readDeletionMarker()).not.toBeNull();
    resolve.mockRestore();
  });

  it("'wiped' still navigates to the probably-deleted screen", () => {
    onForcedSignOut({ action: "wiped" });
    expect(hasWipeComplete()).toBe(true);
    expect(router.replace).toHaveBeenCalledWith({
      pathname: "/account-deleted",
      params: { variant: "probably" },
    });
  });
});

describe("S7-1: only the app-start path may resolve independently", () => {
  it("the isReady effect still calls resolvePendingDeletion (tokens may still be present)", () => {
    const layout = fs.readFileSync(path.join(__dirname, "../src/app/_layout.jsx"), "utf8");
    const start = layout.indexOf("if a deletion request was in flight");
    const startup = layout.slice(start);
    expect(startup).toMatch(/resolvePendingDeletion/);
    expect(startup).toMatch(/if \(!isReady\) return/);
  });
});
