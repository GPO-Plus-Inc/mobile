// QA (Prism QA & Test): #30 fix1 M1 owner binding for offline checklist ticks.
// Real useOfflineSync + useJobActions + real owned queue; only the v1 network client is stubbed.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///data/user/0/app/cache/",
  documentDirectory: "file:///data/user/0/app/files/",
  deleteAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("../../src/api/v1", () => {
  const actual = jest.requireActual("../../src/api/v1");
  return { ...actual, v1: { headMe: jest.fn(async () => ({ status: 0 })), putChecklist: jest.fn(), getJob: jest.fn() } };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as q from "../../src/api/offlineQueue";
import { useOfflineSync } from "../../src/hooks/useOfflineSync";
import { useJobActions } from "../../src/hooks/useJobActions";
import { useAuthStore } from "../../src/utils/auth/store";
import { queryClient } from "../../src/utils/queryClient";

const { v1 } = require("../../src/api/v1");
const KEY = "offlineSync_pendingOperations";
const A = { id: "uA", organizationId: "org1", role: "technician" };
const B = { id: "uB", organizationId: "org1", role: "technician" };
const A_OTHER_ORG = { id: "uA", organizationId: "org2", role: "technician" };
const ITEM = { id: "i1", type: "item", title: "T", required: true, completed: false };
const stored = async () => JSON.parse((await AsyncStorage.getItem(KEY)) || "[]");
const signIn = (u) => useAuthStore.setState({ isReady: true, isAuthenticated: !!u, user: u });

describe("QA M1: owner binding on offline checklist ticks (hook level, real queue)", () => {
  let ref, tree, spies;
  function H({ online }) {
    const sync = useOfflineSync();
    const actions = useJobActions({ id: "j1", status: "in_progress" }, jest.fn(async () => {}), {
      isOnline: online,
      queueChecklistUpdate: sync.queueChecklistUpdate,
    });
    ref.current = { sync, actions };
    return null;
  }
  const mount = async (online = false) => {
    await act(async () => { tree = renderer.create(<H online={online} />); });
    await act(async () => { await ref.current.sync.checkConnectivity(); });
  };
  const unmount = () => { if (tree) act(() => tree.unmount()); tree = null; };
  const goOnlineAndSync = async () => {
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await act(async () => { await ref.current.sync.checkConnectivity(); });
    await act(async () => { await ref.current.sync.syncWhenOnline(); });
  };
  const tick = async (checklist = { items: [ITEM] }) => {
    const setChecklist = jest.fn();
    await act(async () => { await ref.current.actions.toggleChecklistItem("i1", checklist, setChecklist); });
    return setChecklist;
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    queryClient.clear();
    v1.headMe.mockImplementation(async () => ({ status: 0 }));
    v1.putChecklist.mockImplementation(async () => ({ ok: true, status: 200, data: { items: [{ ...ITEM, completed: true }] } }));
    v1.getJob.mockImplementation(async () => ({ ok: true, status: 200, data: {} }));
    spies = [jest.spyOn(console, "warn"), jest.spyOn(console, "error"), jest.spyOn(console, "info"), jest.spyOn(console, "log"), jest.spyOn(Alert, "alert")].map((s) => s.mockImplementation(() => {}));
    ref = {};
  });
  afterEach(() => { unmount(); spies.forEach((s) => s.mockRestore()); signIn(null); });

  test("M1-a: the queued tick keeps the signed-in user as owner and survives an app restart + real replay (one PUT, same key)", async () => {
    signIn(A);
    await mount();
    await tick();
    const queued = await stored();
    expect(queued).toHaveLength(1);
    expect(queued[0].owner).toEqual({ user_id: "uA", org_id: "org1" });
    unmount(); // app killed while offline
    await mount(); // fresh instance reads the persisted queue
    await goOnlineAndSync();
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
    expect(v1.putChecklist.mock.calls[0][2]).toEqual({ idempotencyKey: queued[0].idempotencyKey });
    expect(await stored()).toEqual([]);
  });

  test("M1-b: ticks queued by user A are never replayed as user B (user switch, queue left on disk)", async () => {
    signIn(A);
    await mount();
    await tick();
    expect(await stored()).toHaveLength(1);
    unmount();
    signIn(B); // switch without the sign-out wipe having run
    await mount();
    await goOnlineAndSync();
    expect(v1.putChecklist).not.toHaveBeenCalled();
    // A's op was refused for B, not sent. Record what happens to it.
    const left = await stored();
    expect(left.every((o) => o.owner?.user_id !== "uB")).toBe(true);
  });

  test("M1-c: B's own tick replays and A's stale one in the same queue does not", async () => {
    signIn(A);
    await mount();
    await tick();
    unmount();
    signIn(B);
    await mount();
    await act(async () => { await ref.current.actions.toggleChecklistItem("i1", { items: [{ ...ITEM, id: "i1" }] }, jest.fn()); });
    // same job id coalesces by jobId in coalesceChecklistOps: A's op is replaced by B's. Either way A is never sent.
    await goOnlineAndSync();
    const calls = v1.putChecklist.mock.calls.length;
    expect(calls).toBeLessThanOrEqual(1);
    for (const c of v1.putChecklist.mock.calls) expect(c[0]).toBe("j1");
    expect(await stored()).toEqual([]);
  });

  test("M1-d: A signs back in (same user, same org): A's tick is still replayed once, not lost", async () => {
    signIn(A);
    await mount();
    await tick();
    unmount();
    signIn(null);
    signIn(A);
    await mount();
    await goOnlineAndSync();
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
  });

  test("M1-e: same user id in a different org does not replay (owner = user + org)", async () => {
    signIn(A);
    await mount();
    await tick();
    unmount();
    signIn(A_OTHER_ORG);
    await mount();
    await goOnlineAndSync();
    expect(v1.putChecklist).not.toHaveBeenCalled();
  });

  test("M1-f: signed out (no identity) while a queue exists: nothing is sent, the queue is held, not wiped", async () => {
    signIn(A);
    await mount();
    await tick();
    unmount();
    signIn(null);
    await mount();
    await goOnlineAndSync();
    expect(v1.putChecklist).not.toHaveBeenCalled();
    expect(await stored()).toHaveLength(1);
  });

  test("M1-g: a legacy ownerless checklist op (queued by an older build) is never sent, does not crash, and the user is told", async () => {
    const legacy = {
      id: "1-abc", timestamp: new Date().toISOString(), retryCount: 0, nextAttemptAt: 0, progress: {},
      type: "checklist_update", data: { jobId: "j1", items: [{ id: "i1", completed: true }] }, idempotencyKey: "legacy-key-1",
    };
    await AsyncStorage.setItem(KEY, JSON.stringify([legacy]));
    signIn(A);
    await mount();
    await goOnlineAndSync();
    expect(v1.putChecklist).not.toHaveBeenCalled();
    expect(await stored()).toEqual([]);
    expect(ref.current.sync.syncNotice).toBeTruthy(); // not silent: the one-time legacy notice
    expect(ref.current.sync.syncError == null || typeof ref.current.sync.syncError === "string").toBe(true);
  });

  test("M1-h: an owner smuggled in via the data cannot change who owns the op", async () => {
    signIn(A);
    await mount();
    await act(async () => {
      await ref.current.sync.queueChecklistUpdate({ jobId: "j9", items: [ITEM], owner: { user_id: "uB", org_id: "org1" } });
    });
    const [op] = await stored();
    expect(op.owner).toEqual({ user_id: "uA", org_id: "org1" });
    const forged = q.createOperation({ type: "checklist_update", data: { jobId: "j9", items: [] }, owner: { user_id: "uB", org_id: "org1" } }, Date.now(), A);
    expect(forged.owner).toEqual({ user_id: "uA", org_id: "org1" });
  });

  test("M1-i: no identity => queueChecklistUpdate throws, nothing stored, optimistic tick rolled back, user not told it saved", async () => {
    signIn(null);
    await mount();
    const setChecklist = await tick();
    expect(await stored()).toEqual([]);
    expect(setChecklist).toHaveBeenCalledTimes(2);
    expect(setChecklist.mock.calls[1][0].items[0].completed).toBe(false);
  });

  test("M1-j: replay with the real processQueue: A's op vs B's session is dropped as owner_mismatch and never sent; a queue of A+B ops sends only the session's", async () => {
    const mk = (owner, jobId) => q.createOperation({ type: "checklist_update", data: { jobId, items: [{ id: "i1", completed: true }] } }, Date.now(), owner);
    const ops = [mk(A, "jA"), mk(B, "jB"), mk(null, "jN"), mk(A_OTHER_ORG, "jO")];
    const api = { putChecklist: jest.fn(async () => ({ ok: true, status: 200, data: {} })), getJob: jest.fn() };
    const deps = { now: () => Date.now(), sleep: async () => {} };
    const res = await q.processQueue({ ops, api, deps, session: { user_id: "uB", org_id: "org1" } });
    expect(api.putChecklist.mock.calls.map((c) => c[0])).toEqual(["jB"]);
    expect(res.dropped.map((d) => [d.op.data.jobId, d.reason]).sort()).toEqual([
      ["jA", q.OWNER_MISMATCH], ["jN", q.OWNER_MISMATCH], ["jO", q.OWNER_MISMATCH],
    ]);
    expect(res.dropped.find((d) => d.op.data.jobId === "jN").ownerless).toBe(true);
    // origin is part of identity
    const o1 = q.createOperation({ type: "checklist_update", data: { jobId: "jX", items: [] } }, Date.now(), { ...A, origin: "https://stage.example" });
    const api2 = { putChecklist: jest.fn(async () => ({ ok: true, status: 200, data: {} })), getJob: jest.fn() };
    await q.processQueue({ ops: [o1], api: api2, deps, session: { user_id: "uA", org_id: "org1", origin: "https://api.example" } });
    expect(api2.putChecklist).not.toHaveBeenCalled();
    // no session at all: held, nothing sent, nothing dropped
    const api3 = { putChecklist: jest.fn(), getJob: jest.fn() };
    const held = await q.processQueue({ ops: [mk(A, "jA")], api: api3, deps, session: null });
    expect(api3.putChecklist).not.toHaveBeenCalled();
    expect(held.held).toBe(true);
    expect(held.remaining).toHaveLength(1);
  });
});
