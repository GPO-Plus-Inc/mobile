// QA (Prism QA & Test): JOB_CLOSED / 403 behaviour for checklist writes (#30 fix1). Real hook, real queue.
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
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));
jest.mock("../../src/api/v1", () => {
  const actual = jest.requireActual("../../src/api/v1");
  return { ...actual, v1: { headMe: jest.fn(async () => ({ status: 0 })), putChecklist: jest.fn(), getJob: jest.fn() } };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, TouchableOpacity } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { putChecklistAndRecover, isChecklistJobClosed, checklistReadOnlyMessage } from "../../src/api/v1";
import { useOfflineSync } from "../../src/hooks/useOfflineSync";
import { useJobActions } from "../../src/hooks/useJobActions";
import { ChecklistSection } from "../../src/components/JobDetail/ChecklistSection";
import { useAuthStore } from "../../src/utils/auth/store";
import { queryClient } from "../../src/utils/queryClient";

const { v1 } = require("../../src/api/v1");
const KEY = "offlineSync_pendingOperations";
const USER = { id: "uA", organizationId: "org1", role: "technician" };
const ITEM = { id: "i1", type: "item", title: "T", required: true, completed: false };
const stored = async () => JSON.parse((await AsyncStorage.getItem(KEY)) || "[]");
const resp = (status, data) => ({ ok: status >= 200 && status < 300, status, data });
const closedShapes = (code) => [
  { errorCode: code },
  { code, message: "m" },
  { error: { code, message: "m" } },
];

describe("QA: putChecklistAndRecover", () => {
  test.each(["JOB_CLOSED", "JOB_CANCELLED"])("409 %s in all body shapes: one PUT, one refetch, closed, never a retry", async (code) => {
    for (const body of closedShapes(code)) {
      const api = { putChecklist: jest.fn(async () => resp(409, body)), getJob: jest.fn(async () => resp(200, { checklist: { items: [] } })) };
      const r = await putChecklistAndRecover(api, "j1", [ITEM]);
      expect(api.putChecklist).toHaveBeenCalledTimes(1);
      expect(api.getJob).toHaveBeenCalledTimes(1);
      expect(r).toMatchObject({ closed: true, conflict: false, forbidden: false });
    }
  });
  test("403 (Dispatch Manager): one PUT, NO refetch, forbidden", async () => {
    const api = { putChecklist: jest.fn(async () => resp(403, { errorCode: "FORBIDDEN" })), getJob: jest.fn() };
    const r = await putChecklistAndRecover(api, "j1", [ITEM]);
    expect(api.putChecklist).toHaveBeenCalledTimes(1);
    expect(api.getJob).not.toHaveBeenCalled();
    expect(r).toMatchObject({ forbidden: true, closed: false, conflict: false });
  });
  test("an older server's 422 COMPLETION_REQUIREMENTS_UNMET and 409 on a wrong status code are NOT 'closed'; IDEMPOTENCY_CONFLICT is not closed", () => {
    expect(isChecklistJobClosed(resp(422, { errorCode: "COMPLETION_REQUIREMENTS_UNMET" }))).toBe(false);
    expect(isChecklistJobClosed(resp(400, { errorCode: "JOB_CLOSED" }))).toBe(false);
    expect(isChecklistJobClosed(resp(409, { errorCode: "IDEMPOTENCY_CONFLICT" }))).toBe(false);
    expect(isChecklistJobClosed(resp(500, { errorCode: "JOB_CLOSED" }))).toBe(false);
    expect(isChecklistJobClosed({ ok: true, status: 409, data: { errorCode: "JOB_CLOSED" } })).toBe(false);
    expect(isChecklistJobClosed(undefined)).toBe(false);
  });
  test("copy: closed and forbidden messages", () => {
    expect(checklistReadOnlyMessage(resp(409, { errorCode: "JOB_CLOSED" }))).toMatch(/This job is closed, so its checklist can't be changed/);
    expect(checklistReadOnlyMessage(resp(403, {}))).toBe("You don't have permission to change this checklist.");
  });
});

describe("QA: ChecklistSection locked / readOnly", () => {
  const press = (props) => {
    let t;
    const onToggleItem = jest.fn();
    act(() => { t = renderer.create(<ChecklistSection checklist={{ items: [ITEM] }} onToggleItem={onToggleItem} {...props} />); });
    const row = t.root.findAllByType(TouchableOpacity)[0];
    act(() => { row.props.onPress && row.props.onPress(); });
    return { onToggleItem, disabled: row.props.disabled };
  };
  test("editable: toggles by server id", () => { const r = press({}); expect(r.onToggleItem).toHaveBeenCalledWith("i1"); });
  test("locked: rows disabled, onPress does nothing", () => { const r = press({ locked: true }); expect(r.disabled).toBe(true); expect(r.onToggleItem).not.toHaveBeenCalled(); });
  test("role read-only (Dispatch/Billing): rows disabled", () => { const r = press({ readOnly: true }); expect(r.disabled).toBe(true); expect(r.onToggleItem).not.toHaveBeenCalled(); });
});

describe("QA: live and replayed refusals through the real hooks and queue", () => {
  let ref, tree, spies;
  function H({ online, onRO }) {
    const sync = useOfflineSync();
    const fetchJobDetail = ref.fetchJobDetail;
    const actions = useJobActions({ id: "j1", status: "in_progress" }, fetchJobDetail, { isOnline: online, queueChecklistUpdate: sync.queueChecklistUpdate, onChecklistReadOnly: onRO });
    ref.cur = { sync, actions };
    return null;
  }
  const mount = async (online, onRO) => {
    await act(async () => { tree = renderer.create(<H online={online} onRO={onRO} />); });
    await act(async () => { await ref.cur.sync.checkConnectivity(); });
  };
  const sync = async () => {
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    await act(async () => { await ref.cur.sync.checkConnectivity(); });
    await act(async () => { await ref.cur.sync.syncWhenOnline(); });
  };
  beforeEach(async () => {
    jest.clearAllMocks(); await AsyncStorage.clear(); queryClient.clear();
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: USER });
    v1.headMe.mockImplementation(async () => ({ status: 0 }));
    v1.getJob.mockImplementation(async () => resp(200, { checklist: { items: [{ ...ITEM, completed: true }] } }));
    spies = [jest.spyOn(console, "warn"), jest.spyOn(console, "error"), jest.spyOn(console, "info"), jest.spyOn(console, "log"), jest.spyOn(Alert, "alert")].map((s) => s.mockImplementation(() => {}));
    ref = { fetchJobDetail: jest.fn(async () => {}) };
  });
  afterEach(() => { if (tree) act(() => tree.unmount()); tree = null; spies.forEach((s) => s.mockRestore()); useAuthStore.setState({ user: null, isAuthenticated: false }); });

  test.each([
    ["409 JOB_CLOSED", 409, { errorCode: "JOB_CLOSED" }, true],
    ["409 JOB_CANCELLED (older server)", 409, { code: "JOB_CANCELLED" }, true],
    ["403 FORBIDDEN (Dispatch)", 403, { errorCode: "FORBIDDEN" }, false],
  ])("live %s: one PUT, locked callback, read-only alert, nothing queued, no retry; refetch only when closed", async (_n, status, body, refetches) => {
    v1.putChecklist.mockImplementation(async () => resp(status, body));
    const onRO = jest.fn();
    await mount(true, onRO);
    const setChecklist = jest.fn();
    await act(async () => { await ref.cur.actions.toggleChecklistItem("i1", { items: [ITEM] }, setChecklist); });
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
    expect(onRO).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert.mock.calls[0][0]).toBe("Checklist is read-only");
    expect(String(Alert.alert.mock.calls[0][1])).toMatch(refetches ? /closed/ : /permission/);
    expect(v1.getJob).toHaveBeenCalledTimes(refetches ? 1 : 0);
    expect(await stored()).toEqual([]);
    await sync();
    expect(v1.putChecklist).toHaveBeenCalledTimes(1); // still one: never retried or replayed
  });

  test.each([
    ["409 JOB_CLOSED", 409, { errorCode: "JOB_CLOSED" }],
    ["409 JOB_CANCELLED", 409, { errorCode: "JOB_CANCELLED" }],
    ["403", 403, { errorCode: "FORBIDDEN" }],
    ["409 bare code", 409, { code: "JOB_CLOSED" }],
  ])("offline tick replayed and answered %s: sent once, dropped, never again, job marked read-only, the user is told", async (_n, status, body) => {
    v1.putChecklist.mockImplementation(async () => resp(status, body));
    await mount(false);
    await act(async () => { await ref.cur.actions.toggleChecklistItem("i1", { items: [ITEM] }, jest.fn()); });
    expect(await stored()).toHaveLength(1);
    await sync();
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
    expect(await stored()).toEqual([]);
    expect(ref.cur.sync.readOnlyChecklistJobIds).toContain("j1");
    expect(v1.getJob).toHaveBeenCalledWith("j1"); // the dropped op's job is refetched once so the screen shows server state
    expect(v1.getJob).toHaveBeenCalledTimes(1);
    expect(ref.cur.sync.syncError).toMatch(/rejected by the server/); // not silent
    await sync(); await sync();
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
  });

  test("replay answered 503: kept (backoff), not dropped, not marked read-only", async () => {
    v1.putChecklist.mockImplementation(async () => resp(503, {}));
    await mount(false);
    await act(async () => { await ref.cur.actions.toggleChecklistItem("i1", { items: [ITEM] }, jest.fn()); });
    await sync();
    expect(await stored()).toHaveLength(1);
    expect(ref.cur.sync.readOnlyChecklistJobIds).toEqual([]);
  });
});
