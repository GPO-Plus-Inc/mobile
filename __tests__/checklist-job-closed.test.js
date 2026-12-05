// Prism API #44 v3 (1.2.11): PUT /v1/jobs/{id}/checklist on a Completed/Cancelled job is
// 409 JOB_CLOSED for every body (replaces 409 JOB_CANCELLED and 422 COMPLETION_REQUIREMENTS_UNMET
// on a Completed un-tick). The app refetches, shows the checklist read-only, and never retries or
// replays the write. A Dispatch Manager 403 FORBIDDEN is read-only too. CHECKLIST_CHANGED and
// IDEMPOTENCY_CONFLICT behave as before.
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
jest.mock("lucide-react-native", () =>
  new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }),
);
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  return {
    ...actual,
    v1: {
      headMe: jest.fn(async () => ({ status: 200 })),
      putChecklist: jest.fn(),
      getJob: jest.fn(),
    },
  };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert, Text, TouchableOpacity } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  isChecklistJobClosed,
  isChecklistForbidden,
  isChecklistReadOnlyRefusal,
  isChecklistWriteConflict,
  isJobClosedStatus,
  checklistReadOnlyMessage,
  putChecklistAndRecover,
} from "../src/api/v1";
import { classify } from "../src/api/offlineQueue";
import { useJobActions } from "../src/hooks/useJobActions";
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { useAuthStore } from "../src/utils/auth/store";
import { queryClient } from "../src/utils/queryClient";
import { ChecklistSection } from "../src/components/JobDetail/ChecklistSection";

const { v1 } = require("../src/api/v1");

const ITEM = { id: "i1", type: "item", title: "Take before photo", required: true, completed: true };
const CHECKLIST = { items: [ITEM] };
const closed = (code = "JOB_CLOSED") => ({ ok: false, status: 409, data: { errorCode: code } });
const forbidden = { ok: false, status: 403, data: { errorCode: "FORBIDDEN" } };

describe("classifiers", () => {
  test("409 JOB_CLOSED is a closed-job refusal; the old JOB_CANCELLED code reads the same way", () => {
    expect(isChecklistJobClosed(closed())).toBe(true);
    expect(isChecklistJobClosed(closed("JOB_CANCELLED"))).toBe(true);
    expect(isChecklistReadOnlyRefusal(closed())).toBe(true);
  });
  test("403 is a view-only refusal", () => {
    expect(isChecklistForbidden(forbidden)).toBe(true);
    expect(isChecklistReadOnlyRefusal(forbidden)).toBe(true);
    expect(isChecklistJobClosed(forbidden)).toBe(false);
  });
  test("CHECKLIST_CHANGED, IDEMPOTENCY_CONFLICT, 422 COMPLETION_REQUIREMENTS_UNMET and success are not read-only refusals", () => {
    expect(isChecklistReadOnlyRefusal(closed("CHECKLIST_CHANGED"))).toBe(false);
    expect(isChecklistReadOnlyRefusal(closed("IDEMPOTENCY_CONFLICT"))).toBe(false);
    expect(isChecklistReadOnlyRefusal({ ok: false, status: 422, data: { errorCode: "COMPLETION_REQUIREMENTS_UNMET" } })).toBe(false);
    expect(isChecklistReadOnlyRefusal({ ok: false, status: 400, data: { errorCode: "JOB_CLOSED" } })).toBe(false);
    expect(isChecklistReadOnlyRefusal({ ok: true, status: 200, data: {} })).toBe(false);
    expect(isChecklistReadOnlyRefusal(null)).toBe(false);
    // existing conflict handling unchanged
    expect(isChecklistWriteConflict(closed("CHECKLIST_CHANGED"))).toBe(true);
    expect(isChecklistWriteConflict(closed("IDEMPOTENCY_CONFLICT"))).toBe(false);
    expect(isChecklistWriteConflict(closed())).toBe(false);
  });
  test("Completed and Cancelled statuses are closed (any case, both spellings); others are not", () => {
    for (const s of ["completed", "Completed", "cancelled", "Cancelled", "canceled"]) expect(isJobClosedStatus(s)).toBe(true);
    for (const s of ["pending", "scheduled", "in_progress", "", undefined, null]) expect(isJobClosedStatus(s)).toBe(false);
  });
  test("messages are short and plain", () => {
    expect(checklistReadOnlyMessage(closed())).toMatch(/closed/);
    expect(checklistReadOnlyMessage(forbidden)).toMatch(/permission/);
  });
  test("a replayed 409 or 403 is classified drop (never retried)", () => {
    expect(classify(closed())).toBe("drop");
    expect(classify(forbidden)).toBe("drop");
  });
});

describe("putChecklistAndRecover", () => {
  const api = (put, job = { ok: true, status: 200, data: { checklist: CHECKLIST } }) => ({
    putChecklist: jest.fn(async () => put),
    getJob: jest.fn(async () => job),
  });
  test("409 JOB_CLOSED: one PUT, one refetch, flagged closed (not a stale conflict), no retry", async () => {
    const a = api(closed());
    const out = await putChecklistAndRecover(a, "j1", []);
    expect(a.putChecklist).toHaveBeenCalledTimes(1);
    expect(a.getJob).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ closed: true, conflict: false, forbidden: false });
    expect(out.refreshed.ok).toBe(true);
  });
  test("403: one PUT, no refetch (nothing changed), flagged forbidden", async () => {
    const a = api(forbidden);
    const out = await putChecklistAndRecover(a, "j1", []);
    expect(a.putChecklist).toHaveBeenCalledTimes(1);
    expect(a.getJob).not.toHaveBeenCalled();
    expect(out).toMatchObject({ forbidden: true, closed: false, conflict: false, refreshed: null });
  });
  test("CHECKLIST_CHANGED still refetches as a conflict; IDEMPOTENCY_CONFLICT does not refetch", async () => {
    const changed = api(closed("CHECKLIST_CHANGED"));
    expect(await putChecklistAndRecover(changed, "j1", [])).toMatchObject({ conflict: true, closed: false, forbidden: false });
    expect(changed.getJob).toHaveBeenCalledTimes(1);
    const idem = api(closed("IDEMPOTENCY_CONFLICT"));
    expect(await putChecklistAndRecover(idem, "j1", [])).toMatchObject({ conflict: false, closed: false, forbidden: false, refreshed: null });
    expect(idem.getJob).not.toHaveBeenCalled();
  });
  test("a refetch that throws still reports closed", async () => {
    const a = { putChecklist: jest.fn(async () => closed()), getJob: jest.fn(async () => { throw new Error("net"); }) };
    expect(await putChecklistAndRecover(a, "j1", [])).toMatchObject({ closed: true, refreshed: null });
  });
});

describe("useJobActions.toggleChecklistItem", () => {
  let alertSpy;
  beforeEach(() => {
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => { alertSpy.mockRestore(); console.error.mockRestore(); });

  async function toggle(putResult, controls = {}, jobRes) {
    v1.putChecklist.mockResolvedValue(putResult);
    v1.getJob.mockResolvedValue(jobRes || { ok: true, status: 200, data: { checklist: { items: [{ ...ITEM, completed: true }] } } });
    const fetchJobDetail = jest.fn(async () => {});
    const setChecklist = jest.fn();
    const queueChecklistUpdate = jest.fn(async () => "op");
    const onChecklistReadOnly = jest.fn();
    let api;
    function Probe() {
      api = useJobActions({ id: "j1", status: "completed" }, fetchJobDetail, { isOnline: true, queueChecklistUpdate, onChecklistReadOnly, ...controls });
      return null;
    }
    await act(async () => { renderer.create(React.createElement(Probe)); });
    await act(async () => { await api.toggleChecklistItem("i1", CHECKLIST, setChecklist); });
    return { fetchJobDetail, setChecklist, queueChecklistUpdate, onChecklistReadOnly };
  }

  test("409 JOB_CLOSED: refetched, checklist replaced with the server's, read-only callback, message, nothing queued, one PUT", async () => {
    const r = await toggle(closed());
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
    expect(v1.getJob).toHaveBeenCalledTimes(1);
    expect(r.setChecklist).toHaveBeenCalledTimes(1);
    expect(r.setChecklist.mock.calls[0][0]).toEqual({ items: [{ ...ITEM, completed: true }] }); // server state, not the un-tick
    expect(r.onChecklistReadOnly).toHaveBeenCalledWith({ closed: true, forbidden: false });
    expect(r.queueChecklistUpdate).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0][0]).toBe("Checklist is read-only");
    expect(alertSpy.mock.calls[0][1]).toMatch(/closed/);
  });
  test("409 JOB_CLOSED with the job refetch failing falls back to fetchJobDetail", async () => {
    const r = await toggle(closed(), {}, { ok: false, status: 500, data: {} });
    expect(r.fetchJobDetail).toHaveBeenCalledTimes(1);
    expect(r.onChecklistReadOnly).toHaveBeenCalledTimes(1);
  });
  test("403 (Dispatch Manager): read-only callback, permission message, no refetch, nothing queued, local state untouched", async () => {
    const r = await toggle(forbidden);
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
    expect(v1.getJob).not.toHaveBeenCalled();
    expect(r.setChecklist).not.toHaveBeenCalled();
    expect(r.onChecklistReadOnly).toHaveBeenCalledWith({ closed: false, forbidden: true });
    expect(r.queueChecklistUpdate).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls[0][1]).toMatch(/permission/);
  });
  test("CHECKLIST_CHANGED keeps its refresh-and-retry-by-user message and does not lock the checklist", async () => {
    const r = await toggle(closed("CHECKLIST_CHANGED"));
    expect(r.onChecklistReadOnly).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls[0][0]).toBe("Checklist not saved");
    expect(r.queueChecklistUpdate).not.toHaveBeenCalled();
  });
  test("IDEMPOTENCY_CONFLICT is neither refetched nor locked nor queued", async () => {
    const r = await toggle(closed("IDEMPOTENCY_CONFLICT"));
    expect(v1.getJob).not.toHaveBeenCalled();
    expect(r.onChecklistReadOnly).not.toHaveBeenCalled();
    expect(r.queueChecklistUpdate).not.toHaveBeenCalled();
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
  });
  test("works without an onChecklistReadOnly callback", async () => {
    const r = await toggle(closed(), { onChecklistReadOnly: undefined });
    expect(r.setChecklist).toHaveBeenCalledTimes(1);
  });
});

describe("ChecklistSection locked", () => {
  const rows = (props) => {
    const onToggleItem = jest.fn();
    let tree;
    act(() => {
      tree = renderer.create(
        <ChecklistSection checklist={CHECKLIST} onToggleItem={onToggleItem} {...props} />,
      );
    });
    return { tree, onToggleItem };
  };
  test("locked rows are disabled and never toggle; unlocked rows toggle by server id", () => {
    const locked = rows({ locked: true });
    const row = locked.tree.root.findAllByType(TouchableOpacity)[0];
    expect(row.props.disabled).toBe(true);
    act(() => { row.props.onPress(); });
    expect(locked.onToggleItem).not.toHaveBeenCalled();

    const open = rows({});
    act(() => { open.tree.root.findAllByType(TouchableOpacity)[0].props.onPress(); });
    expect(open.onToggleItem).toHaveBeenCalledWith("i1");
  });
  test("titles stay plain Text when locked", () => {
    const { tree } = rows({ locked: true });
    expect(tree.root.findAllByType(Text).some((t) => t.props.children === "Take before photo")).toBe(true);
  });
});

describe("offline replay: JOB_CLOSED and 403 are dropped, never retried, and the job goes read-only", () => {
  const QUEUE_KEY = "offlineSync_pendingOperations";
  const USER = { id: "uA", organizationId: "org1", role: "technician" };
  let ref, tree, warn, info;
  function H() { ref.current = useOfflineSync(); return null; }
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    queryClient.clear();
    v1.headMe.mockImplementation(async () => ({ status: 200 }));
    v1.getJob.mockResolvedValue({ ok: true, status: 200, data: { checklist: CHECKLIST } });
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    info = jest.spyOn(console, "info").mockImplementation(() => {});
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: USER });
  });
  afterEach(async () => { if (tree) act(() => tree.unmount()); tree = null; warn.mockRestore(); info.mockRestore(); });

  const op = (id, jobId) => ({
    id, type: "checklist_update", data: { jobId, items: [{ id: "i1", completed: false }] },
    idempotencyKey: `k-${id}`, retryCount: 0, nextAttemptAt: 0, progress: {},
    owner: { user_id: "uA", org_id: "org1" },
  });
  async function replay(ops) {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(ops));
    ref = {};
    await act(async () => { tree = renderer.create(<H />); });
    await act(async () => { await ref.current.syncWhenOnline(); });
  }

  test("409 JOB_CLOSED: op dropped, one PUT, job refetched once, job id exposed read-only, rejected notice shown", async () => {
    v1.putChecklist.mockResolvedValue(closed());
    await replay([op("a", "j1")]);
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
    expect(v1.getJob).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await AsyncStorage.getItem(QUEUE_KEY))).toEqual([]);
    expect(ref.current.readOnlyChecklistJobIds).toEqual(["j1"]);
    expect(ref.current.syncError).toMatch(/rejected by the server/);
  });
  test("403: op dropped, one PUT, job id exposed read-only", async () => {
    v1.putChecklist.mockResolvedValue(forbidden);
    await replay([op("b", "j2")]);
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await AsyncStorage.getItem(QUEUE_KEY))).toEqual([]);
    expect(ref.current.readOnlyChecklistJobIds).toEqual(["j2"]);
  });
  test("a stale CHECKLIST_CHANGED drop does not mark the job read-only", async () => {
    v1.putChecklist.mockResolvedValue(closed("CHECKLIST_CHANGED"));
    await replay([op("c", "j3")]);
    expect(JSON.parse(await AsyncStorage.getItem(QUEUE_KEY))).toEqual([]);
    expect(ref.current.readOnlyChecklistJobIds).toEqual([]);
  });
  test("IDEMPOTENCY_CONFLICT is dropped without marking read-only", async () => {
    v1.putChecklist.mockResolvedValue(closed("IDEMPOTENCY_CONFLICT"));
    await replay([op("d", "j4")]);
    expect(ref.current.readOnlyChecklistJobIds).toEqual([]);
    expect(v1.putChecklist).toHaveBeenCalledTimes(1);
  });
});

describe("job detail screen wiring (source check, like role-matrix.test.js)", () => {
  const fs = require("fs");
  const path = require("path");
  const screen = fs.readFileSync(path.join(__dirname, "../src/app/(tabs)/job/[id].jsx"), "utf8");
  test("the checklist is locked by a server refusal, by replay, or by a closed status; the role flag is unchanged", () => {
    expect(screen).toMatch(/readOnly=\{!caps\.editChecklist\}/);
    expect(screen).toMatch(/locked=\{checklistLocked \|\| jobIsClosed\}/);
    expect(screen).toMatch(/isJobClosedStatus\(job\?\.status\)/);
    expect(screen).toMatch(/readOnlyChecklistJobIds/);
    expect(screen.match(/onChecklistReadOnly: \(\) => setChecklistLocked\(true\)/g)).toHaveLength(2); // office start and normal paths
  });
});
