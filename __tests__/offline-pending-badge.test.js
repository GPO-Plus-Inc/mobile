// QA #61 L-4: the Jobs "waiting to sync" badge counts queued status changes too (flag on); flag off reads nothing.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => {
  const mem = new Map();
  return {
    __mem: mem,
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: "w",
    getItemAsync: jest.fn(async (k) => (mem.has(k) ? mem.get(k) : null)),
    setItemAsync: jest.fn(async (k, v) => { mem.set(k, v); }),
    deleteItemAsync: jest.fn(async (k) => { mem.delete(k); }),
  };
});
let mockFlag = false;
jest.mock("../src/utils/featureLocks", () => {
  const actual = jest.requireActual("../src/utils/featureLocks");
  return { ...actual, offlineStatusQueueEnabled: () => mockFlag };
});
jest.mock("../src/hooks/usePendingStatusActions", () => {
  const actual = jest.requireActual("../src/hooks/usePendingStatusActions");
  return { ...actual, sessionOwner: () => ({ user_id: "uA", org_id: "o1" }) };
});
import React from "react";
import renderer, { act } from "react-test-renderer";
import * as SecureStore from "expo-secure-store";
import { usePendingSyncCount } from "../src/hooks/usePendingSyncCount";
import { enqueueStatusAction } from "../src/utils/statusQueue";
import { mutateStoredOps, __resetQueueStoreForTests } from "../src/api/offlineQueueStore";
import AsyncStorage from "@react-native-async-storage/async-storage";

const A = { user_id: "uA", org_id: "o1" };
let value;
function Probe() {
  value = usePendingSyncCount();
  return null;
}
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });

beforeEach(async () => {
  SecureStore.__mem.clear();
  await AsyncStorage.clear();
  __resetQueueStoreForTests();
});

test("flag on: general ops + queued status changes, live", async () => {
  mockFlag = true;
  await mutateStoredOps(() => [{ id: "a", type: "checklist_update", data: { jobId: "j1" } }]);
  await enqueueStatusAction({ owner: A, jobId: "j1", status: "scheduled" });
  let tree;
  act(() => { tree = renderer.create(<Probe />); });
  await flush();
  expect(value).toBe(2);
  await act(async () => { await enqueueStatusAction({ owner: A, jobId: "j2", status: "in_progress" }); });
  await flush();
  expect(value).toBe(3);
  act(() => tree.unmount());
});

test("flag off: only the general queue counts (the status queue is not read)", async () => {
  mockFlag = false;
  await mutateStoredOps(() => [{ id: "a", type: "checklist_update", data: { jobId: "j1" } }]);
  await enqueueStatusAction({ owner: A, jobId: "j1", status: "scheduled" });
  SecureStore.getItemAsync.mockClear();
  let tree;
  act(() => { tree = renderer.create(<Probe />); });
  await flush();
  expect(value).toBe(1);
  expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
  act(() => tree.unmount());
});
