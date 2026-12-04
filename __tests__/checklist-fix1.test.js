// #30 fix1 (Security M1, L1, nit).
// M1: an offline checklist tick is bound to the signed-in session and replays as exactly one PUT
//     through the real owned queue; with no identity nothing is queued (#29 "no identity, no queue").
// L1: error codes are read from errorCode, a top-level code, or error.code, for every shape.
// Nit: putChecklist's method and body can't be overridden by opts.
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
// Only the network boundary (the v1 client object) is stubbed. The queue, owner binding,
// coalescing and replay are the real modules.
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return {
    ...actual,
    v1: {
      headMe: jest.fn(async () => ({ status: 0 })),
      putChecklist: jest.fn(),
      getJob: jest.fn(),
    },
  };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  createV1Api,
  errorCodeOf,
  isChecklistJobClosed,
  isChecklistWriteConflict,
  isChecklistReadOnlyRefusal,
  checklistConflictMessage,
  putChecklistAndRecover,
  normalizeError,
} from "../src/api/v1";
import * as realQueue from "../src/api/offlineQueue";
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { useJobActions, isFinalStartRefusal } from "../src/hooks/useJobActions";
import { useAuthStore } from "../src/utils/auth/store";
import { queryClient } from "../src/utils/queryClient";

const { v1 } = require("../src/api/v1");

const QUEUE_KEY = "offlineSync_pendingOperations";
const USER = { id: "uA", organizationId: "org1", role: "technician" };
const ITEM = { id: "i1", type: "item", title: "Take before photo", required: true, completed: false };
const CHECKLIST = { items: [ITEM] };
const JOB = { id: "j1", status: "in_progress" };
const stored = async () => JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || "[]");

describe("M1: offline checklist ticks are owned and replay once (hook level, real queue)", () => {
  let ref, tree, warn, err, alertSpy;
  function H({ online }) {
    const sync = useOfflineSync();
    const actions = useJobActions(JOB, jest.fn(async () => {}), {
      isOnline: online,
      queueChecklistUpdate: sync.queueChecklistUpdate,
    });
    ref.current = { sync, actions };
    return null;
  }
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    queryClient.clear();
    v1.headMe.mockImplementation(async () => ({ status: 0 })); // offline
    v1.putChecklist.mockImplementation(async () => ({ ok: true, status: 200, data: { items: [{ ...ITEM, completed: true }] } }));
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    err = jest.spyOn(console, "error").mockImplementation(() => {});
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    ref = {};
  });
  afterEach(() => {
    if (tree) act(() => tree.unmount());
    tree = null;
    warn.mockRestore();
    err.mockRestore();
    alertSpy.mockRestore();
  });

  async function mount() {
    await act(async () => { tree = renderer.create(<H online={false} />); });
    await act(async () => { await ref.current.sync.checkConnectivity(); });
  }

  test("a tick queued offline is bound to the session and replays as exactly one PUT with its key", async () => {
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: USER });
    await mount();
    const setChecklist = jest.fn();
    await act(async () => { await ref.current.actions.toggleChecklistItem("i1", CHECKLIST, setChecklist); });

    const queued = await stored();
    expect(queued).toHaveLength(1);
    expect(queued[0].type).toBe("checklist_update");
    expect(queued[0].owner).toEqual({ user_id: "uA", org_id: "org1" });
    expect(v1.putChecklist).not.toHaveBeenCalled();
    expect(setChecklist).toHaveBeenCalledTimes(1); // optimistic tick
    expect(setChecklist.mock.calls[0][0].items[0].completed).toBe(true);

    v1.headMe.mockImplementation(async () => ({ status: 200 })); // back online
    await act(async () => { await ref.current.sync.checkConnectivity(); });
    await act(async () => { await ref.current.sync.syncWhenOnline(); });

    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
    const [jobId, items, opts] = v1.putChecklist.mock.calls[0];
    expect(jobId).toBe("j1");
    expect(items[0]).toMatchObject({ id: "i1", completed: true });
    expect(opts).toEqual({ idempotencyKey: queued[0].idempotencyKey });
    expect(await stored()).toEqual([]);
    expect(ref.current.sync.syncError).toBeNull();
    expect(ref.current.sync.syncNotice).toBeNull(); // no misleading "older app version" notice
    expect(warn.mock.calls.join(" ")).not.toMatch(/not owned by the current session/);
  });

  test("two offline ticks on one job still replay as one PUT (coalesced, owned)", async () => {
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: USER });
    await mount();
    await act(async () => { await ref.current.actions.toggleChecklistItem("i1", CHECKLIST, jest.fn()); });
    await act(async () => { await ref.current.actions.toggleChecklistItem("i1", { items: [{ ...ITEM, completed: true }] }, jest.fn()); });
    expect(await stored()).toHaveLength(1);
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await act(async () => { await ref.current.sync.checkConnectivity(); });
    await act(async () => { await ref.current.sync.syncWhenOnline(); });
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
    expect(v1.putChecklist.mock.calls[0][1][0].completed).toBe(false); // the later snapshot
  });

  test("no identity: nothing is queued, the tick is rolled back, nothing is sent later", async () => {
    useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
    await mount();
    const setChecklist = jest.fn();
    await act(async () => { await ref.current.actions.toggleChecklistItem("i1", CHECKLIST, setChecklist); });
    expect(await stored()).toEqual([]);
    // optimistic tick, then rolled back to the original checklist
    expect(setChecklist).toHaveBeenCalledTimes(2);
    expect(setChecklist.mock.calls[1][0]).toBe(CHECKLIST);
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await act(async () => { await ref.current.sync.checkConnectivity(); });
    await act(async () => { await ref.current.sync.syncWhenOnline(); });
    expect(v1.putChecklist).not.toHaveBeenCalled();
  });

  test("queueChecklistUpdate itself refuses without an owner and leaves the stored queue alone", async () => {
    useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
    await mount();
    await expect(ref.current.sync.queueChecklistUpdate({ jobId: "j1", items: [ITEM] })).rejects.toThrow(/Sign in/);
    expect(await stored()).toEqual([]);
    // a profile without a user id is not an identity either
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { organizationId: "org1", role: "technician" } });
    await expect(ref.current.sync.queueChecklistUpdate({ jobId: "j1", items: [ITEM] })).rejects.toThrow(/Sign in/);
    expect(await stored()).toEqual([]);
  });
});

describe("L1: error codes are read from errorCode, code and error.code", () => {
  const shapes = (code) => [
    { ok: false, status: 409, data: { errorCode: code } },              // normalized v1 envelope
    { ok: false, status: 409, data: { code, message: "m" } },            // bare { code, message } (#55 style)
    { ok: false, status: 409, data: { error: { code, message: "m" } } }, // not yet normalized
    { ok: false, status: 409, data: normalizeError({ success: false, error: { code, message: "m" } }) },
    { ok: false, status: 409, data: normalizeError({ code, message: "m" }) },
    { ok: false, status: 409, data: normalizeError({ error: "m", code }) },
  ];
  test("errorCodeOf", () => {
    for (const r of shapes("JOB_CLOSED")) expect(errorCodeOf(r)).toBe("JOB_CLOSED");
    expect(errorCodeOf({ errorCode: "A", code: "B" })).toBe("A");
    expect(errorCodeOf({ code: "B" })).toBe("B");
    expect(errorCodeOf({ error: { code: "C" } })).toBe("C");
    for (const none of [null, undefined, {}, { ok: false, status: 500, data: {} }, { code: "" }, { code: 5 }, "JOB_CLOSED"]) {
      expect(errorCodeOf(none)).toBeUndefined();
    }
  });
  test("JOB_CLOSED and JOB_CANCELLED are closed in every shape", () => {
    for (const code of ["JOB_CLOSED", "JOB_CANCELLED"]) {
      for (const r of shapes(code)) {
        expect(isChecklistJobClosed(r)).toBe(true);
        expect(isChecklistReadOnlyRefusal(r)).toBe(true);
      }
    }
  });
  test("FORBIDDEN is read-only in every shape (status based)", () => {
    for (const r of shapes("FORBIDDEN")) expect(isChecklistReadOnlyRefusal({ ...r, status: 403 })).toBe(true);
  });
  test("CHECKLIST_CHANGED is a conflict and IDEMPOTENCY_CONFLICT is not, in every shape", () => {
    for (const r of shapes("CHECKLIST_CHANGED")) {
      expect(isChecklistWriteConflict(r)).toBe(true);
      expect(isChecklistReadOnlyRefusal(r)).toBe(false);
      expect(checklistConflictMessage(r)).toMatch(/changed since it was last loaded/);
    }
    for (const r of shapes("IDEMPOTENCY_CONFLICT")) {
      expect(isChecklistWriteConflict(r)).toBe(false);
      expect(isChecklistReadOnlyRefusal(r)).toBe(false);
    }
    expect(checklistConflictMessage({ ok: false, status: 400, data: { code: "CHECKLIST_REQUIRED_IMMUTABLE" } })).toMatch(/didn't match/);
    expect(isChecklistWriteConflict({ ok: false, status: 400, data: { code: "CHECKLIST_REQUIRED_IMMUTABLE" } })).toBe(true);
  });
  test("start refusal reads both shapes", () => {
    for (const r of shapes("INVALID_STATUS_TRANSITION")) expect(isFinalStartRefusal(r)).toBe(true);
    for (const r of shapes("NOT_CLOCKED_IN")) expect(isFinalStartRefusal(r)).toBe(false);
  });
  test("end to end over the wire: a bare { code: 'JOB_CLOSED' } body and the v1 envelope both lock", async () => {
    for (const json of [
      { code: "JOB_CLOSED", message: "This job is completed" },
      { success: false, error: { code: "JOB_CLOSED", message: "This job is completed" } },
    ]) {
      const calls = [];
      const request = async (path, init = {}) => {
        calls.push({ path, method: init.method || "GET" });
        const isPut = init.method === "PUT";
        const status = isPut ? 409 : 200;
        const body = isPut ? json : { id: "j1", checklist: [] };
        return { ok: !isPut, status, text: async () => JSON.stringify(body) };
      };
      const api = createV1Api(request);
      const out = await putChecklistAndRecover(api, "j1", [ITEM]);
      expect(out).toMatchObject({ closed: true, conflict: false });
      expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
      expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
    }
  });
  test("a replayed drop records the code from either shape", async () => {
    const owner = { id: "u", organizationId: "o" };
    const session = { user_id: "u", org_id: "o" };
    for (const data of [{ code: "JOB_CLOSED" }, { errorCode: "JOB_CLOSED" }]) {
      const op = realQueue.createOperation({ type: "checklist_update", data: { jobId: "j1", items: [] } }, 1, owner);
      const api = {
        putChecklist: jest.fn(async () => ({ ok: false, status: 409, data })),
        getJob: jest.fn(async () => ({ ok: true, status: 200, data: {} })),
      };
      const info = jest.spyOn(console, "info").mockImplementation(() => {});
      const out = await realQueue.processQueue({ ops: [op], api, deps: { now: () => 10 }, session });
      info.mockRestore();
      expect(out.dropped[0].reason).toBe("JOB_CLOSED");
      expect(out.remaining).toEqual([]);
      expect(api.putChecklist).toHaveBeenCalledTimes(1);
    }
  });
});

describe("nit: putChecklist's method and body can't be overridden by opts", () => {
  test("opts.method / opts.body are ignored; the Idempotency-Key still comes through", async () => {
    const calls = [];
    const request = async (path, init = {}) => {
      calls.push({ path, method: init.method, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined });
      return { ok: true, status: 200, text: async () => JSON.stringify({ items: [] }) };
    };
    const api = createV1Api(request);
    await api.putChecklist("j1", [{ id: "i1", completed: true, title: "T" }], {
      method: "DELETE",
      body: { evil: true },
      idempotencyKey: "key-12345678",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].body).toEqual({ items: [{ id: "i1", is_completed: true }] });
    expect(calls[0].headers["Idempotency-Key"]).toBe("key-12345678");
  });
});
