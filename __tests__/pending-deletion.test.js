const mockStore = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockStore.has(k) ? mockStore.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockStore.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockStore.delete(k); }),
}));

import {
  PENDING_DELETION_KEY,
  markDeletionStarted,
  readDeletionMarker,
  recordWipeFailures,
  clearDeletionMarker,
  resolvePendingDeletion,
} from "../src/utils/pendingDeletion";
import { isLocalWipeInProgress, endLocalWipe } from "../src/utils/wipeGate";

beforeEach(() => {
  mockStore.clear();
  endLocalWipe();
});

describe("pending deletion marker (M1)", () => {
  it("stores only startedAt (no password, no key)", async () => {
    const marked = await markDeletionStarted();
    expect(marked.startedAt).toEqual(expect.any(String));
    const raw = JSON.parse(mockStore.get(PENDING_DELETION_KEY));
    expect(Object.keys(raw).sort()).toEqual(["failedSteps", "startedAt"]);
    expect(raw).not.toHaveProperty("password");
    expect(raw).not.toHaveProperty("idempotencyKey");
  });

  it("startup with a marker and a revoked session wipes and clears the marker", async () => {
    await markDeletionStarted();
    const wipe = jest.fn(async () => {
      await clearDeletionMarker();
    });
    const result = await resolvePendingDeletion({
      probeRefresh: async () => ({ ok: false, status: 401 }),
      wipe,
    });
    expect(wipe).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ action: "wiped" });
    expect(await readDeletionMarker()).toBeNull();
  });

  it("startup with a marker and a live session only clears the marker (does not wipe)", async () => {
    await markDeletionStarted();
    const wipe = jest.fn(async () => {});
    const result = await resolvePendingDeletion({
      probeRefresh: async () => ({ ok: true, status: 200 }),
      wipe,
    });
    expect(wipe).not.toHaveBeenCalled();
    expect(result).toEqual({ action: "cleared" });
    expect(await readDeletionMarker()).toBeNull();
    expect(isLocalWipeInProgress()).toBe(false);
  });

  it("S5: records failed step names on the marker", async () => {
    await markDeletionStarted();
    await recordWipeFailures(["secureStoreTokens", "asyncStorage"]);
    expect((await readDeletionMarker()).failedSteps).toEqual(["secureStoreTokens", "asyncStorage"]);
  });

  it("does nothing when no marker is present", async () => {
    const result = await resolvePendingDeletion({
      probeRefresh: async () => ({ ok: false, status: 401 }),
      wipe: jest.fn(),
    });
    expect(result).toEqual({ action: "none" });
  });
});

describe("M6-1: a 401 caused by our own token deletion is not proof of deletion", () => {
  it("clears the marker and does not wipe when the probe reports no refresh token", async () => {
    await markDeletionStarted();
    const wipe = jest.fn(async () => {});
    const result = await resolvePendingDeletion({
      probeRefresh: async () => ({ ok: false, status: 401, noRefreshToken: true }),
      wipe,
    });
    expect(wipe).not.toHaveBeenCalled();
    expect(result).toEqual({ action: "cleared" });
    expect(await readDeletionMarker()).toBeNull();
  });

  it("if a marker is planted and forceSignOut has already deleted tokens, the device is not wiped", async () => {
    await markDeletionStarted();
    const wipe = jest.fn(async () => {});
    // Same situation as layout previously saw: tokens already gone, probe 401
    // with noRefreshToken (probeRefresh's no-token path).
    const result = await resolvePendingDeletion({
      probeRefresh: async () => ({ ok: false, status: 401, noRefreshToken: true }),
      wipe,
    });
    expect(wipe).not.toHaveBeenCalled();
    expect(result.action).not.toBe("wiped");
    expect(await readDeletionMarker()).toBeNull();
  });

  it("a leftover marker plus a real refresh 401 (token still present) still wipes", async () => {
    await markDeletionStarted();
    const wipe = jest.fn(async () => {
      await clearDeletionMarker();
    });
    const result = await resolvePendingDeletion({
      probeRefresh: async () => ({ ok: false, status: 401 }),
      wipe,
    });
    expect(wipe).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ action: "wiped" });
  });
});

describe("M6-1: an in-flight deletion 401 must not false-wipe", () => {
  const { beginDeletionAttempt, endDeletionAttempt } = require("../src/utils/pendingDeletion");

  afterEach(() => endDeletionAttempt());

  it("defers when a deletion POST is still being classified", async () => {
    await markDeletionStarted();
    beginDeletionAttempt();
    const wipe = jest.fn(async () => {});
    const result = await resolvePendingDeletion({
      probeRefresh: async () => ({ ok: false, status: 401 }),
      wipe,
    });
    expect(wipe).not.toHaveBeenCalled();
    expect(result).toEqual({ action: "deferred" });
    expect(await readDeletionMarker()).not.toBeNull();
  });
});
