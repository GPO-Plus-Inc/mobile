// MQA-21 (Dec 18 vc10 QA): pending work syncs automatically while online; one failed probe does not
// show the app as offline; truly offline work queues and drains by itself when the connection returns.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const ok = async () => ({ ok: true, status: 201, data: {} });
  return { ...actual, v1: {
    headMe: jest.fn(async () => ({ status: 200 })),
    createActivity: jest.fn(ok), postLocationBatch: jest.fn(ok), putChecklist: jest.fn(ok),
    createAttachment: jest.fn(ok),
  } };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { v1 } from "../src/api/v1";
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { useAuthStore } from "../src/utils/auth/store";
import { createOperation } from "../src/api/offlineQueue";
import { __resetQueueStoreForTests } from "../src/api/offlineQueueStore";
import { __resetNetworkStateForTests, setNetworkReachable } from "../src/utils/networkState";
import { offlineStatusQueueEnabled } from "../src/utils/featureLocks";

const QUEUE_KEY = "offlineSync_pendingOperations";
const USER = { id: "uA", organizationId: "org1", role: "technician" };
const stored = async () => JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || "[]");
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };

let trees = [];
let appStateHandlers = [];
beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  __resetQueueStoreForTests();
  __resetNetworkStateForTests();
  v1.headMe.mockImplementation(async () => ({ status: 200 }));
  v1.createActivity.mockImplementation(async () => ({ ok: true, status: 201, data: {} }));
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: USER });
  appStateHandlers = [];
  jest.spyOn(AppState, "addEventListener").mockImplementation((evt, fn) => { appStateHandlers.push(fn); return { remove: jest.fn() }; });
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "info").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  while (trees.length) { const t = trees.pop(); try { act(() => t && t.unmount()); } catch {} }
  jest.restoreAllMocks();
});

async function mountHook() {
  const h = {};
  function H() { h.current = useOfflineSync(); return null; }
  await act(async () => { trees.push(renderer.create(<H />)); });
  await settle();
  return h;
}

async function seedNotes(n, extra = {}) {
  const owner = { user_id: "uA", org_id: "org1" };
  const ops = Array.from({ length: n }, (_, i) => ({ ...createOperation({ type: "activity_log", data: { jobId: "j1", activityType: "note", note: `n${i}` } }, Date.now(), owner), ...extra }));
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(ops));
}

describe("MQA-21: automatic sync while online", () => {
  test("items left in the queue from an earlier session are pushed on app start, without Sync Now", async () => {
    await seedNotes(2);
    const h = await mountHook();
    expect(v1.createActivity).toHaveBeenCalledTimes(2);
    expect(await stored()).toHaveLength(0);
    expect(h.current.pendingCount).toBe(0);
    expect(h.current.isOnline).toBe(true);
  });

  test("returning to the app (foreground) re-probes and pushes pending items automatically", async () => {
    const h = await mountHook();
    expect(appStateHandlers.length).toBeGreaterThan(0);
    v1.headMe.mockImplementation(async () => { throw new TypeError("Network request failed"); });
    await act(async () => { await h.current.checkConnectivity(); });
    await act(async () => { await h.current.checkConnectivity(); });
    expect(h.current.isOnline).toBe(false);
    await act(async () => { await h.current.queueActivityLogEntry({ jobId: "j1", activityType: "note" }); });
    await settle();
    expect(await stored()).toHaveLength(1);
    // signal is back, but nothing told the app yet; coming back to the foreground does
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await act(async () => { appStateHandlers.forEach((fn) => fn("active")); });
    await settle();
    expect(v1.createActivity).toHaveBeenCalledTimes(1);
    expect(await stored()).toHaveLength(0);
    expect(h.current.isOnline).toBe(true);
  });

  test("a new item queued while online is sent right away", async () => {
    const h = await mountHook();
    await act(async () => { await h.current.queueActivityLogEntry({ jobId: "j1", activityType: "note" }); });
    await settle();
    expect(v1.createActivity).toHaveBeenCalledTimes(1);
    expect(h.current.pendingCount).toBe(0);
  });
});

describe("MQA-21: no false offline while online", () => {
  test("one probe with no answer keeps the app online", async () => {
    const h = await mountHook();
    v1.headMe.mockImplementationOnce(async () => { throw new TypeError("Network request failed"); });
    let r;
    await act(async () => { r = await h.current.checkConnectivity(); });
    expect(r).toBe(true);
    expect(h.current.isOnline).toBe(true);
  });

  test("a failed probe followed by a good one stays online", async () => {
    const h = await mountHook();
    v1.headMe.mockImplementationOnce(async () => ({ status: 0 }));
    await act(async () => { await h.current.checkConnectivity(); });
    await act(async () => { await h.current.checkConnectivity(); });
    expect(h.current.isOnline).toBe(true);
  });
});

describe("MQA-21: true offline queues, then drains automatically when back online", () => {
  test("two probes with no answer mark offline; items queued offline stay queued; reconnect drains them", async () => {
    const h = await mountHook();
    v1.headMe.mockImplementation(async () => { throw new TypeError("Network request failed"); });
    await act(async () => { await h.current.checkConnectivity(); });
    await act(async () => { await h.current.checkConnectivity(); });
    expect(h.current.isOnline).toBe(false);

    await act(async () => { await h.current.queueActivityLogEntry({ jobId: "j1", activityType: "note" }); });
    await act(async () => { await h.current.queueChecklistUpdate({ jobId: "j1", items: [] }); });
    await settle();
    expect(v1.createActivity).not.toHaveBeenCalled();
    expect(await stored()).toHaveLength(2);

    // connection returns: the next probe succeeds and the queue drains without Sync Now
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await act(async () => { await h.current.checkConnectivity(); });
    await settle();
    expect(v1.createActivity).toHaveBeenCalledTimes(1);
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
    expect(await stored()).toHaveLength(0);
    expect(h.current.isOnline).toBe(true);
  });

  test("another request proving the API reachable (came online) also drains the queue", async () => {
    const h = await mountHook();
    v1.headMe.mockImplementation(async () => { throw new TypeError("Network request failed"); });
    await act(async () => { await h.current.checkConnectivity(); });
    await act(async () => { await h.current.checkConnectivity(); });
    await act(async () => { await h.current.queueActivityLogEntry({ jobId: "j1", activityType: "note" }); });
    await settle();
    expect(await stored()).toHaveLength(1);
    await act(async () => { setNetworkReachable(true); });
    await settle();
    expect(await stored()).toHaveLength(0);
  });

  test("the offline status queue flag stays off (status changes are not queued offline)", () => {
    expect(offlineStatusQueueEnabled()).toBe(false);
  });
});

describe("QA #74 H-1: passive startup sync leaves legacy pre-owner-binding items for an explicit sync", () => {
  const LEGACY = (id, extra = {}) => ({ id, type: "photo_upload", timestamp: "t", retryCount: 0, nextAttemptAt: 0, progress: {}, idempotencyKey: `key-${id}-0001`, data: { jobId: "j1", uri: `file:///data/user/0/app/cache/${id}.jpg` }, ...extra });

  test("legacy-only queue: launch keeps the items pending; explicit syncWhenOnline then drops them unsent", async () => {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([LEGACY("old1"), LEGACY("old2"), LEGACY("old3")]));
    const h = await mountHook();
    expect(h.current.pendingCount).toBe(3);
    expect((await stored()).map((o) => o.id)).toEqual(["old1", "old2", "old3"]);
    // foreground resume is passive too
    await act(async () => { appStateHandlers.forEach((fn) => fn("active")); });
    await settle();
    expect(h.current.pendingCount).toBe(3);
    let out;
    await act(async () => { out = await h.current.syncWhenOnline(); });
    expect(out).toMatchObject({ done: 0, dropped: 3, remaining: 0 });
    expect(await stored()).toEqual([]);
  });

  test("mixed queue: launch still pushes the owner-bound item automatically", async () => {
    const owned = createOperation({ type: "activity_log", data: { jobId: "j1", activityType: "note" } }, Date.now(), { user_id: "uA", org_id: "org1" });
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([LEGACY("old1"), owned]));
    await mountHook();
    expect(v1.createActivity).toHaveBeenCalledTimes(1);
    expect(await stored()).toHaveLength(0);
  });
});
