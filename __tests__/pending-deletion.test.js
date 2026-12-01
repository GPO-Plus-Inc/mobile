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
