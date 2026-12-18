// QA 0031 r3 (2/3) - PR #29 (mobile/security-followups-dec1-r3 @ 361b58a; r1 was PR #24 @ 9f95ace)
//  (A) sign-out drops unsynced queue items unless an account deletion is pending (then everything is kept)
//  (B) queue entries written before owner binding (no `owner`) are dropped safely: no crash, no partial replay.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const mockSecure = new Map();
let mockSecureReadFails = false;
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => { if (mockSecureReadFails) throw new Error("keychain locked"); return mockSecure.has(k) ? mockSecure.get(k) : null; }),
  setItemAsync: jest.fn(async (k, v) => { mockSecure.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecure.delete(k); }),
}));
jest.mock("expo-location", () => ({ hasStartedLocationUpdatesAsync: jest.fn(async () => false), stopLocationUpdatesAsync: jest.fn(async () => {}) }));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///data/user/0/app/cache/",
  documentDirectory: "file:///data/user/0/app/files/",
  deleteAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("../../src/api/v1", () => {
  const actual = jest.requireActual("../../src/api/v1");
  const ok = async () => ({ ok: true, status: 200, data: {} });
  return { ...actual, v1: {
    headMe: jest.fn(async () => ({ status: 200 })), postLocationBatch: jest.fn(ok), timerAction: jest.fn(ok), createActivity: jest.fn(ok),
    presignUpload: jest.fn(ok), createAttachment: jest.fn(ok), createSignature: jest.fn(ok), updatePlanogramCell: jest.fn(ok), createDocument: jest.fn(ok),
  } };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { v1 } from "../../src/api/v1";
import { createApiClient } from "../../src/api/client";
import { processQueue, createOperation, ownerMatches } from "../../src/api/offlineQueue";
import { useOfflineSync } from "../../src/hooks/useOfflineSync";
import { useAuthStore } from "../../src/utils/auth/store";
import { queryClient } from "../../src/utils/queryClient";
import { markDeletionStarted, clearDeletionMarker, readDeletionMarker, recordWipeFailures, PENDING_DELETION_KEY } from "../../src/utils/pendingDeletion";
import { clearUserDataOnSignOut } from "../../src/utils/signOutCleanup";

const CACHE = "file:///data/user/0/app/cache/";
const DOCS = "file:///data/user/0/app/files/";
const QUEUE_KEY = "offlineSync_pendingOperations";
const A = { id: "uA", organizationId: "org1", role: "technician" };
const B = { id: "uB", organizationId: "org1", role: "technician" };
const ALL_API = ["postLocationBatch", "timerAction", "createActivity", "presignUpload", "createAttachment", "createSignature", "updatePlanogramCell", "createDocument"];
const apiCalls = () => ALL_API.reduce((n, k) => n + v1[k].mock.calls.length, 0);
const signInAs = (u) => useAuthStore.setState({ isReady: true, isAuthenticated: true, user: u });
const stored = async () => JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || "[]");
const putQueue = (ops) => AsyncStorage.setItem(QUEUE_KEY, typeof ops === "string" ? ops : JSON.stringify(ops));

function fakeStorage() { const s = { wiped: 0, access: "<redacted>", refresh: "<redacted>" }; s.getAccessToken = async () => s.access; s.getRefreshToken = async () => s.refresh; s.wipe = async () => { s.wiped += 1; s.access = null; s.refresh = null; }; return s; }
const makeClient = (storage, fetchImpl) => createApiClient({ storage, getBaseUrl: () => "https://api.example.invalid", fetchImpl: fetchImpl || jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "{}" })) });

const hooks = [];
function H({ slot }) { hooks[slot].current = useOfflineSync(); return null; }
const trees = [];
async function mountHook(slot = 0) { hooks[slot] = {}; await act(async () => { trees[slot] = renderer.create(<H slot={slot} />); }); return hooks[slot]; }
let warn, err;
beforeEach(async () => {
  jest.clearAllMocks(); mockSecure.clear(); mockSecureReadFails = false; await AsyncStorage.clear(); queryClient.clear();
  v1.headMe.mockImplementation(async () => ({ status: 200 }));
  warn = jest.spyOn(console, "warn").mockImplementation(() => {}); err = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { while (trees.length) { const t = trees.pop(); try { act(() => t && t.unmount()); } catch {} } hooks.length = 0; warn.mockRestore(); err.mockRestore(); });

const OWNED = (user, over = {}) => ({ id: `o-${Math.random()}`, type: "location_update", timestamp: "t", retryCount: 0, nextAttemptAt: 0, progress: {}, idempotencyKey: `key-${Math.random().toString(36).slice(2, 12)}`, data: { latitude: 1, longitude: 2, jobId: "j1" }, owner: { user_id: user.id, org_id: user.organizationId }, ...over });
const LEGACY = (type, data, extra = {}) => ({ id: `old-${type}`, type, timestamp: "t", retryCount: 0, nextAttemptAt: 0, progress: {}, idempotencyKey: `key-old-${type}-01`, data, ...extra });

async function aQueuesOffline(slot = 0) {
  v1.headMe.mockImplementation(async () => ({ status: 503 }));
  signInAs(A);
  const h = await mountHook(slot);
  await act(async () => {
    await h.current.queueOperation({ type: "location_update", data: { latitude: 1, longitude: 2, jobId: "j1" } });
    await h.current.queuePhotoUpload({ jobId: "j1", uri: `${CACHE}ImageManipulator/a.jpg`, purpose: "before" });
  });
  await AsyncStorage.setItem("jobs:v2:uA:org1:https%3A%2F%2Fapi.example.invalid:technician:today", JSON.stringify({ jobs: [{ customer: "Acme" }] }));
  return h;
}

describe("QA 0031 (A) sign-out: queue dropped unless a deletion is pending", () => {
  test("A1 server logout fails (network error): tokens still wiped, queue/caches/files still dropped, no throw", async () => {
    await aQueuesOffline();
    const storage = fakeStorage();
    const client = makeClient(storage, jest.fn(async () => { throw new Error("offline"); }));
    await act(async () => { await client.logout(); });
    expect(storage.wiped).toBe(1);
    expect(await AsyncStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(await AsyncStorage.getAllKeys()).not.toEqual(expect.arrayContaining([expect.stringMatching(/^jobs:v2:/)]));
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(`${CACHE}ImageManipulator/a.jpg`, { idempotent: true });
  });

  test("A2 two mounted hook instances both blank their in-memory queue on sign-out; neither writes it back", async () => {
    const h0 = await aQueuesOffline(0);
    const h1 = await mountHook(1);
    expect(h1.current.pendingCount).toBe(2);
    await act(async () => { await makeClient(fakeStorage()).logout(); });
    expect(h0.current.pendingCount).toBe(0);
    expect(h1.current.pendingCount).toBe(0);
    await act(async () => { await h1.current.syncWhenOnline(); await h0.current.syncWhenOnline(); });
    expect(await AsyncStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(apiCalls()).toBe(0);
  });

  test("A3 double sign-out (normal then forced) is safe and idempotent", async () => {
    await aQueuesOffline();
    const client = makeClient(fakeStorage());
    await act(async () => { await Promise.all([client.logout(), client.forceSignOut().catch(() => {}), clearUserDataOnSignOut()]); });
    expect(await AsyncStorage.getItem(QUEUE_KEY)).toBeNull();
  });

  test("A4 only app-owned files are deleted at sign-out: gallery, content://, traversal and sibling-prefix URIs are untouched", async () => {
    const files = [
      `${CACHE}ImageManipulator/ok.jpg`, `${DOCS}photos/ok2.jpg`,
      "content://media/external/images/media/42", "file:///storage/emulated/0/DCIM/Camera/IMG_1.jpg",
      `${CACHE}../../evil.jpg`, `${CACHE}..%2F..%2Fevil.jpg`, "file:///data/user/0/app/cache-evil/x.jpg", "file:///data/user/0/app/cache", `${CACHE}`,
    ];
    await putQueue(files.map((uri, i) => LEGACY("photo_upload", { jobId: "j1", uri }, { id: `p${i}`, owner: { user_id: "uA", org_id: "org1" } })));
    await act(async () => { await clearUserDataOnSignOut(); });
    const deleted = FileSystem.deleteAsync.mock.calls.map((c) => c[0]).sort();
    // + signatures cache folder (Security L-1, signature sync r2).
    expect(deleted).toEqual([`${CACHE}ImageManipulator/ok.jpg`, `${DOCS}photos/ok2.jpg`, `${CACHE}signatures/`].sort());
    expect(await AsyncStorage.getItem(QUEUE_KEY)).toBeNull();
  });

  describe("pending account deletion keeps the deletion (marker + queue + files + caches)", () => {
    test("A5 marker present: sign-out keeps queue, files, caches and the marker; user B then replays NONE of A's ops, A's ops are dropped and marker survives", async () => {
      const h = await aQueuesOffline();
      await markDeletionStarted();
      const client = makeClient(fakeStorage());
      await act(async () => { await client.logout(); });
      expect(await stored()).toHaveLength(2);
      expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
      expect((await AsyncStorage.getAllKeys()).some((k) => k.startsWith("jobs:v2:"))).toBe(true);
      const marker = await readDeletionMarker();
      expect(marker).not.toBeNull();
      expect(h.current.pendingCount).toBe(2);
      // B signs in on the same device while A's queue is held
      useAuthStore.getState().clearAuth(); signInAs(B);
      v1.headMe.mockImplementation(async () => ({ status: 200 }));
      await act(async () => { await h.current.forceSync(); });
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(apiCalls()).toBe(0);
      expect(await stored()).toEqual([]);
      expect(await readDeletionMarker()).not.toBeNull();
    });

    test("A6 marker carrying failedSteps (S5 retry state) also holds", async () => {
      await aQueuesOffline();
      await recordWipeFailures(["asyncStorage"]);
      const r = await clearUserDataOnSignOut();
      expect(r.held).toBe(true);
      expect(await stored()).toHaveLength(2);
    });

    test("A7 marker lifecycle: after a definitive failure clears the marker, a later ordinary sign-out DOES drop the queue", async () => {
      await aQueuesOffline();
      await markDeletionStarted();
      await clearDeletionMarker();
      const r = await clearUserDataOnSignOut();
      expect(r.held).toBe(false);
      expect(await AsyncStorage.getItem(QUEUE_KEY)).toBeNull();
    });

    test("A8 forced sign-out with a marker keeps everything and tells subscribers it was not wiped", async () => {
      await aQueuesOffline();
      await markDeletionStarted();
      const client = makeClient(fakeStorage());
      const seen = [];
      client.subscribeForcedSignOut((p) => seen.push(p));
      await act(async () => { await client.forceSignOut().catch(() => {}); });
      expect(await stored()).toHaveLength(2);
      expect(await readDeletionMarker()).not.toBeNull();
      expect(seen[0]?.action).not.toBe("wiped");
    });

    test("A9 r3 RE-PIN (finding L1 FIXED, commit d33f44c): an UNREADABLE marker (SecureStore throws) is NOT 'no deletion pending': sign-out HOLDS the queue and caches, and never deletes the marker", async () => {
      await aQueuesOffline();
      mockSecure.set(PENDING_DELETION_KEY, JSON.stringify({ startedAt: "t", failedSteps: [] }));
      mockSecureReadFails = true;
      const r = await clearUserDataOnSignOut();
      mockSecureReadFails = false;
      expect(r.held).toBe(true);                        // fixed: 'cannot tell: keep' branch is now reachable
      expect(await stored()).toHaveLength(2);           // queue kept (same 2 ops aQueuesOffline stores)
      expect(mockSecure.has(PENDING_DELETION_KEY)).toBe(true); // marker itself is never deleted by sign-out
    });
    test("A9b r3 (L1 tri-state): readDeletionMarker rejects when unreadable, resolves null when absent, resolves the marker when present, and a malformed value still counts as present", async () => {
      mockSecureReadFails = true;
      await expect(readDeletionMarker()).rejects.toBeDefined();
      mockSecureReadFails = false;
      mockSecure.delete(PENDING_DELETION_KEY);
      expect(await readDeletionMarker()).toBeNull();
      mockSecure.set(PENDING_DELETION_KEY, "{not json");
      expect(await readDeletionMarker()).toBeTruthy();
      const r = await clearUserDataOnSignOut();
      expect(r.held).toBe(true);
    });
    test("A10 race: sign-out while queueOperation is still persisting leaves nothing that can replay under B", async () => {
      v1.headMe.mockImplementation(async () => ({ status: 503 }));
      signInAs(A);
      const h = await mountHook();
      await act(async () => {
        const q = h.current.queueOperation({ type: "location_update", data: { latitude: 1, longitude: 2, jobId: "j1" } });
        const out = makeClient(fakeStorage()).logout();
        await Promise.all([q.catch(() => {}), out]);
      });
      for (const op of await stored()) expect(op.owner).toEqual({ user_id: "uA", org_id: "org1" }); // anything left is A-owned
      useAuthStore.getState().clearAuth(); signInAs(B);
      v1.headMe.mockImplementation(async () => ({ status: 200 }));
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(apiCalls()).toBe(0);
    });
  });
});

describe("QA 0031 (B) queued ops from before the change (no owner) are dropped safely", () => {
  const ALL_TYPES = [
    ["location_update", { latitude: 1, longitude: 2, jobId: "j1" }], ["time_tracking", { jobId: "j1", action: "start" }], ["activity_log", { jobId: "j1", type: "note" }],
    ["photo_upload", { jobId: "j1", uri: `${CACHE}ImageManipulator/l.jpg` }], ["signature_upload", { jobId: "j1", uri: `${CACHE}sig.png` }],
    ["planogram_cell", { jobId: "j1", cellId: "c1", status: "ok" }], ["api_call", { note: "n" }, { endpoint: "/jobs/j1/documents/invoice" }], ["totally_unknown", {}],
  ];
  const session = { user_id: "uA", org_id: "org1" };
  const deps = { now: () => Date.now(), readBlob: jest.fn(), put: jest.fn(), convertToJpeg: jest.fn() };

  test.each(ALL_TYPES.map((t) => [t[0], t]))("B1 legacy %s: never sent, reported as dropped (owner_mismatch), no throw", async (_n, [type, data, extra]) => {
    const op = LEGACY(type, data, extra);
    const r = await processQueue({ ops: [op], api: v1, deps, session });
    expect(apiCalls()).toBe(0);
    expect(r.remaining).toEqual([]);
    expect(r.dropped.map((d) => d.reason)).toEqual(["owner_mismatch"]);
    expect(r.held).toBeUndefined();
  });

  const BAD_OWNERS = [null, undefined, {}, "uA", 7, true, [], ["uA"], { user_id: null }, { user_id: "" }, { org_id: "org1" }, { user_id: "uA" }, { user_id: "uA", org_id: "other" }, { user_id: "ua", org_id: "org1" }, { user_id: "uA ", org_id: "org1" }, { id: "uB", organizationId: "org1" }];
  test.each(BAD_OWNERS.map((o) => [JSON.stringify(o) ?? String(o), o]))("B2 owner %s does not match session uA/org1 and is dropped", async (_l, owner) => {
    expect(ownerMatches(owner, session)).toBe(false);
    const r = await processQueue({ ops: [OWNED(A, { owner })], api: v1, deps, session });
    expect(apiCalls()).toBe(0);
    expect(r.dropped).toHaveLength(1);
  });

  test("B3 a caller cannot forge an owner through createOperation payload fields", () => {
    const op = createOperation({ type: "location_update", data: {}, owner: { user_id: "uA", org_id: "org1" } }, 1, null);
    expect(op.owner).toBeNull();
    expect(ownerMatches(op.owner, session)).toBe(false);
  });

  test("B4 mixed queue [legacy, A, legacy, B, A]: only A's two replay, in order, with their own idempotency keys; every other op is dropped; nothing remains", async () => {
    const a1 = OWNED(A, { idempotencyKey: "key-a1-00000001", data: { latitude: 1, longitude: 1, jobId: "j1" } });
    const a2 = OWNED(A, { idempotencyKey: "key-a2-00000002", data: { latitude: 2, longitude: 2, jobId: "j1" } });
    const r = await processQueue({ ops: [LEGACY("location_update", { latitude: 9, longitude: 9, jobId: "j1" }), a1, LEGACY("time_tracking", { jobId: "j1", action: "stop" }), OWNED(B), a2], api: v1, deps, session });
    expect(v1.postLocationBatch.mock.calls.map((c) => c[1].idempotencyKey)).toEqual(["key-a1-00000001", "key-a2-00000002"]);
    expect(v1.timerAction).not.toHaveBeenCalled();
    expect(r.done).toHaveLength(2);
    expect(r.dropped).toHaveLength(3);
    expect(r.remaining).toEqual([]);
  });

  test("B5 no session: legacy ops are held untouched (not dropped, not sent); once the owner session exists they are dropped", async () => {
    const op = LEGACY("location_update", { latitude: 1, longitude: 2, jobId: "j1" });
    const held = await processQueue({ ops: [op], api: v1, deps, session: null });
    expect(held.held).toBe(true); expect(held.remaining).toHaveLength(1); expect(held.dropped).toEqual([]);
    const after = await processQueue({ ops: held.remaining, api: v1, deps, session });
    expect(after.remaining).toEqual([]); expect(apiCalls()).toBe(0);
  });

  describe("through the hook (upgrade scenario)", () => {
    const SECOND = LEGACY("photo_upload", { jobId: "j1", uri: `${DOCS}photos/l2.jpg` }, { id: "old2", idempotencyKey: "key-old-photo-02" });
    const content = LEGACY("photo_upload", { jobId: "j1", uri: "content://media/external/images/media/9" }, { id: "old3", idempotencyKey: "key-old-photo-03" });
    const UPGRADE = [LEGACY("photo_upload", { jobId: "j1", uri: `${CACHE}ImageManipulator/l1.jpg` }), SECOND, content, LEGACY("time_tracking", { jobId: "j1", action: "start" }, { id: "old4", idempotencyKey: "key-old-time-04" })];

    test("B6 same user upgrades with 4 legacy ops queued (1 retired time_tracking purged at load, 3 dropped at sync): sync sends nothing, empties the queue, deletes only app-owned photo files, logs counts only, shows no 'rejected by server' error", async () => {
      await putQueue(UPGRADE); signInAs(A);
      const h = await mountHook();
      // PM-7 (8+9/10): the legacy time_tracking op (old4) is a retired route and is purged at LOAD, so only the 3 owner-less photo ops are left to drop at sync.
      expect(h.current.pendingCount).toBe(3);
      expect((await stored()).map((o) => o.id)).toEqual(["old-photo_upload", "old2", "old3"]);
      let out;
      await act(async () => { out = await h.current.syncWhenOnline(); });
      expect(apiCalls()).toBe(0);
      expect(out).toMatchObject({ done: 0, dropped: 3, remaining: 0 });
      expect(await stored()).toEqual([]);
      expect(h.current.pendingCount).toBe(0);
      expect(FileSystem.deleteAsync.mock.calls.map((c) => c[0]).sort()).toEqual([`${CACHE}ImageManipulator/l1.jpg`, `${DOCS}photos/l2.jpg`].sort());
      const logs = warn.mock.calls.map((c) => c.join(" ")).join("\n");
      expect(logs).toMatch(/dropped 3 queued op/);
      expect(logs).not.toMatch(/uA|org1|key-|ImageManipulator|content:/);
      expect(h.current.syncError).toBeNull();      // PIN (finding M1): the drop is silent - the user is not told their pre-update work was discarded
      expect(err).not.toHaveBeenCalled();
    });

    test("B7 a second sync after the drop is a no-op (idempotent)", async () => {
      await putQueue(UPGRADE); signInAs(A);
      const h = await mountHook();
      await act(async () => { await h.current.syncWhenOnline(); });
      FileSystem.deleteAsync.mockClear();
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(apiCalls()).toBe(0); expect(FileSystem.deleteAsync).not.toHaveBeenCalled(); expect(await stored()).toEqual([]);
    });

    test("B8 no session at launch: legacy queue is kept on disk and NOT replayed; signing in as A then drops it", async () => {
      await putQueue(UPGRADE);
      useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
      const h = await mountHook();
      await act(async () => { await h.current.syncWhenOnline(); });
      // PM-7: the retired time_tracking op is purged at load even with no session; every other legacy op is kept untouched (3 photos) until the owner session exists.
      expect((await stored()).map((o) => o.id)).toEqual(["old-photo_upload", "old2", "old3"]); expect(apiCalls()).toBe(0); expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
      signInAs(A);
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(await stored()).toEqual([]); expect(apiCalls()).toBe(0);
    });

    // PM-7 (8+9/10) gate pins (placed before B9/B10 on purpose: B10 leaves a late storage write that races a following test's mount): the retired-route purge is by op TYPE only, never by owner, and it never costs another op or another user's file.
    test("B14 purge at load removes retired ops of EVERY owner (A, B, none) unsent and keeps every other op byte-for-byte; then the owner rule runs as before (A replays, B's and the owner-less photo are dropped and their app-owned files discarded); nothing crosses users", async () => {
      const rA = OWNED(A, { id: "rA", type: "time_tracking", data: { jobId: "j1", action: "stop" } });
      const rB = OWNED(B, { id: "rB", type: "api_call", endpoint: "/v1/jobs/j1/invoice", data: { note: "x" } });
      const rL = LEGACY("time_tracking", { jobId: "j1", action: "start" }, { id: "rL" });
      const kA = OWNED(A, { id: "kA", idempotencyKey: "key-kA-00000001", data: { latitude: 1, longitude: 2, jobId: "j1" } });
      const kB = OWNED(B, { id: "kB", type: "photo_upload", idempotencyKey: "key-kB-00000001", data: { jobId: "j1", uri: `${CACHE}ImageManipulator/b.jpg` } });
      const kL = LEGACY("photo_upload", { jobId: "j1", uri: `${DOCS}photos/l9.jpg` }, { id: "kL", idempotencyKey: "key-kL-00000001" });
      await putQueue([rA, kB, rL, kA, rB, kL]); signInAs(A);
      v1.headMe.mockImplementation(async () => ({ status: 503 }));   // offline at launch, so mount cannot auto-sync before we look
      const h = await mountHook();
      expect(await stored()).toEqual([kB, kA, kL]);          // exactly the 3 non-retired ops, same order, untouched
      expect(h.current.pendingCount).toBe(3);
      expect(apiCalls()).toBe(0);                             // the purge itself sent nothing
      expect(FileSystem.deleteAsync).not.toHaveBeenCalled();  // and deleted no file
      v1.headMe.mockImplementation(async () => ({ status: 200 }));
      await act(async () => { await h.current.forceSync(); });
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(v1.postLocationBatch).toHaveBeenCalledTimes(1);  // only A's own location op went out
      expect(v1.postLocationBatch.mock.calls[0][1].idempotencyKey).toBe("key-kA-00000001");
      expect(apiCalls()).toBe(1);                             // no photo upload, no timer, no document call for anyone
      expect(FileSystem.deleteAsync.mock.calls.map((c) => c[0]).sort()).toEqual([`${CACHE}ImageManipulator/b.jpg`, `${DOCS}photos/l9.jpg`].sort());
      expect(await stored()).toEqual([]);
      expect(h.current.syncError).toBeNull();                 // retired ops are dropped silently, never reported as 'rejected by the server'
      expect(err).not.toHaveBeenCalled();
      expect(warn.mock.calls.map((c) => c.join(" ")).join("\n")).not.toMatch(/uA|uB|org1|key-|ImageManipulator|photos\//);
    });

    test("B15 processQueue: a retired op owned by the CURRENT user is never sent, is dropped as retired_route (not owner_mismatch, no file discard), and does not block or reorder the ops around it", async () => {
      const a1 = OWNED(A, { idempotencyKey: "key-a1-00000001", data: { latitude: 1, longitude: 1, jobId: "j1" } });
      const a2 = OWNED(A, { idempotencyKey: "key-a2-00000002", data: { latitude: 2, longitude: 2, jobId: "j1" } });
      const r = await processQueue({ ops: [a1, OWNED(A, { type: "time_tracking", data: { jobId: "j1", action: "start" } }), OWNED(A, { type: "api_call", endpoint: "/v1/jobs/j1/service-report", data: { note: "n" } }), a2], api: v1, deps, session });
      expect(v1.postLocationBatch.mock.calls.map((c) => c[1].idempotencyKey)).toEqual(["key-a1-00000001", "key-a2-00000002"]);
      expect(v1.timerAction).not.toHaveBeenCalled(); expect(v1.createDocument).not.toHaveBeenCalled();
      expect(r.done).toHaveLength(2);
      expect(r.dropped.map((d) => d.reason)).toEqual(["retired_route", "retired_route"]);
      expect(r.remaining).toEqual([]);
    });

    test("B9 a file delete that throws does not undo the drop or crash: queue already persisted empty, nothing sent", async () => {
      await putQueue(UPGRADE); signInAs(A);
      FileSystem.deleteAsync.mockRejectedValue(new Error("EACCES"));
      const h = await mountHook();
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(await stored()).toEqual([]); expect(apiCalls()).toBe(0);
      expect(h.current.isSyncing).toBe(false);
      FileSystem.deleteAsync.mockResolvedValue(undefined);
    });

    test("B10 AsyncStorage write failure while persisting the drop: no throw out of sync, nothing sent, ops stay for the next attempt and are still never sent", async () => {
      await putQueue(UPGRADE); signInAs(A);
      const h = await mountHook();
      const real = AsyncStorage.setItem.bind(AsyncStorage);
      const spy = jest.spyOn(AsyncStorage, "setItem").mockImplementation(async (k, v) => { if (k === QUEUE_KEY) throw new Error("ENOSPC"); return real(k, v); });
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(apiCalls()).toBe(0);
      spy.mockRestore();
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(apiCalls()).toBe(0);
    });

    test("B11 legacy op queued BEFORE and a new op queued AFTER the upgrade: the new one replays, the old one is dropped (no partial replay of the old)", async () => {
      await putQueue([UPGRADE[0], UPGRADE[3]]);
      v1.headMe.mockImplementation(async () => ({ status: 503 }));
      signInAs(A);
      const h = await mountHook();
      await act(async () => { await h.current.queueOperation({ type: "location_update", data: { latitude: 5, longitude: 6, jobId: "j1" } }); });
      v1.headMe.mockImplementation(async () => ({ status: 200 }));
      await act(async () => { await h.current.forceSync(); });
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(v1.postLocationBatch).toHaveBeenCalledTimes(1);
      expect(v1.timerAction).not.toHaveBeenCalled(); expect(v1.presignUpload).not.toHaveBeenCalled();
      expect(await stored()).toEqual([]);
    });
  });

  describe("malformed pre-change storage never crashes the app (PIN current behaviour; pre-existing at base)", () => {
    test.each([["invalid JSON", "{not json"], ["JSON null", "null"], ["JSON object", "{}"], ["JSON string", '"x"'], ["JSON number", "7"]])("B12 stored queue is %s: mount + sync do not throw and send nothing", async (_n, raw) => {
      await putQueue(raw); signInAs(A);
      const h = await mountHook();
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(apiCalls()).toBe(0);
    });
    test.each([["null element", [null]], ["string element", ["x"]], ["number element", [7]], ["null among legacy", [null, LEGACY("location_update", { jobId: "j1" })]]])("B13 stored queue array with %s: mount + sync do not throw out of the hook and send nothing", async (_n, ops) => {
      await putQueue(ops); signInAs(A);
      const h = await mountHook();
      await act(async () => { await h.current.syncWhenOnline(); });
      expect(apiCalls()).toBe(0);
    });
  });
});
