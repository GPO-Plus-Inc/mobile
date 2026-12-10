// QA #36 info items: (1) the purge of retired queued ops logs a dev line (counts only); (2) while an account
// deletion may be pending the load leaves the stored queue untouched (sign-out keeps everything then).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));

import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { v1 } from "../src/api/v1";
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { createOperation } from "../src/api/offlineQueue";
import { PENDING_DELETION_KEY, beginDeletionAttempt, endDeletionAttempt, isDeletionPending } from "../src/utils/pendingDeletion";

const KEY = "offlineSync_pendingOperations";
const owner = { user_id: "u1", org_id: "o1" };
const mk = (op) => createOperation(op, 1e6, owner);
const keep = () => mk({ type: "checklist_update", data: { jobId: "j1", items: [] } });
const seed = () => {
  const list = [
    mk({ type: "time_tracking", data: { jobId: "j1", action: "start" } }),
    keep(),
    mk({ type: "api_call", endpoint: "/v1/jobs/j1/invoice", data: { secret: "do-not-log" } }),
    mk({ type: "api_call", endpoint: "/v1/jobs/j1/service-report", data: {} }),
  ];
  return list;
};

let logs, info;
beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  SecureStore.getItemAsync.mockImplementation(async () => null);
  jest.spyOn(v1, "headMe").mockResolvedValue({ status: 0 });
  logs = [];
  info = [];
  jest.spyOn(console, "log").mockImplementation((m) => logs.push(String(m)));
  jest.spyOn(console, "info").mockImplementation((m) => info.push(String(m)));
});
afterEach(() => { endDeletionAttempt(); jest.restoreAllMocks(); });

async function load() {
  let ref;
  function H() { ref = useOfflineSync(); return null; }
  let tree;
  await act(async () => { tree = renderer.create(<H />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  return { ref, unmount: () => act(async () => { tree.unmount(); }) };
}
const stored = async () => JSON.parse(await AsyncStorage.getItem(KEY)).map((o) => o.type);

describe("dev log when the purge drops queued ops", () => {
  test("a dev line with counts by type; no ids, endpoints or data", async () => {
    const list = seed();
    await AsyncStorage.setItem(KEY, JSON.stringify(list));
    const { unmount } = await load();
    expect(await stored()).toEqual(["checklist_update"]);
    const line = logs.find((l) => /purge dropped/.test(l));
    expect(line).toBe('[offlineSync] purge dropped 3 retired queued op(s): {"time_tracking":1,"api_call":2}');
    const all = [...logs, ...info].join("\n");
    for (const op of list) expect(all).not.toContain(op.id);
    expect(all).not.toMatch(/do-not-log|\/v1\/jobs|j1|u1|o1/);
    await unmount();
  });
  test("no log when nothing is purged", async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify([keep()]));
    const { unmount } = await load();
    expect(logs.filter((l) => /purge/.test(l))).toEqual([]);
    await unmount();
  });
});

describe("the purge is skipped while an account deletion may be pending", () => {
  const cases = {
    "a stored deletion marker": () => SecureStore.getItemAsync.mockImplementation(async (k) => (k === PENDING_DELETION_KEY ? JSON.stringify({ startedAt: "2026-12-07T00:00:00Z", failedSteps: [] }) : null)),
    "a malformed marker (still present)": () => SecureStore.getItemAsync.mockImplementation(async (k) => (k === PENDING_DELETION_KEY ? "{not json" : null)),
    "an unreadable marker (cannot tell)": () => SecureStore.getItemAsync.mockImplementation(async (k) => { if (k === PENDING_DELETION_KEY) throw new Error("keychain locked"); return null; }),
    "a deletion request in flight": () => beginDeletionAttempt(),
  };
  test.each(Object.entries(cases))("%s: storage is left exactly as it was; memory shows only the live ops; nothing is sent", async (_n, arrange) => {
    const list = seed();
    const raw = JSON.stringify(list);
    await AsyncStorage.setItem(KEY, raw);
    arrange();
    const { ref, unmount } = await load();
    expect(await AsyncStorage.getItem(KEY)).toBe(raw); // byte for byte
    expect(ref.pendingCount).toBe(1); // the retired ones are not shown as pending work
    expect(logs.some((l) => /purge of 3 retired queued op\(s\) skipped/.test(l))).toBe(true);
    expect(logs.some((l) => /purge dropped/.test(l))).toBe(false);
    expect(v1.headMe).toHaveBeenCalled(); // connectivity probe only; no queue request
    await unmount();
  });

  test("once no deletion is pending, the next load purges as before", async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify(seed()));
    beginDeletionAttempt();
    let m = await load();
    expect((await stored()).length).toBe(4);
    await m.unmount();
    endDeletionAttempt();
    m = await load();
    expect(await stored()).toEqual(["checklist_update"]);
    await m.unmount();
  });

  test("a load that purges nothing still persists as before, even with a deletion pending", async () => {
    const plain = [keep()];
    await AsyncStorage.setItem(KEY, JSON.stringify(plain));
    beginDeletionAttempt();
    const { ref, unmount } = await load();
    expect(ref.pendingCount).toBe(1);
    expect(await stored()).toEqual(["checklist_update"]);
    await unmount();
  });

  test("isDeletionPending: absent -> false; in flight, present or unreadable -> true; it never writes", async () => {
    expect(await isDeletionPending()).toBe(false);
    beginDeletionAttempt();
    expect(await isDeletionPending()).toBe(true);
    endDeletionAttempt();
    SecureStore.getItemAsync.mockImplementation(async () => "{}");
    expect(await isDeletionPending()).toBe(true);
    SecureStore.getItemAsync.mockImplementation(async () => { throw new Error("locked"); });
    expect(await isDeletionPending()).toBe(true);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
  });
});
