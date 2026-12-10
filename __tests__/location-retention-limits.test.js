// QA F5 (policy values, see the comment in locationBatchBuffer.js): longer outages keep their points, a
// reconnect drains at most MAX_SENDS_PER_RUN requests per wake, storage stays bounded, and the fix2 owner /
// epoch guards still hold while draining.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  LOCATION_BATCHES_KEY,
  MAX_BATCH_ATTEMPTS,
  MAX_PENDING_BATCHES,
  MAX_PENDING_POINTS,
  MAX_SENDS_PER_RUN,
  batchBackoffMs,
  loadLocationBatches,
  sendLocationPoints,
} from "../src/utils/locationBatchBuffer";
import { bumpSessionEpoch } from "../src/utils/sessionReset";
import { useAuthStore } from "../src/utils/auth/store";

const A = { user_id: "uA", org_id: "org1" };
const T0 = Date.parse("2026-12-07T12:00:00.000Z");
const pt = (n) => ({ latitude: 30 + n / 10000, longitude: -115, timestamp: new Date(T0 + n * 1000).toISOString() });
const pts = (from, count) => Array.from({ length: count }, (_, i) => pt(from + i));

let clock;
const now = () => clock;
const server = (mode = { down: true }) => {
  const calls = [];
  const api = {
    postLocationBatch: jest.fn(async (points, o) => {
      calls.push({ key: o.idempotencyKey, n: points.length, first: points[0].latitude });
      if (mode.down) throw new Error("Network request failed");
      return { ok: true, status: 202, data: { accepted: points.length } };
    }),
  };
  return { api, calls, mode };
};

beforeEach(async () => {
  clock = T0;
  jest.clearAllMocks();
  await AsyncStorage.clear();
  useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
  jest.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test("the policy values", () => {
  expect(MAX_PENDING_BATCHES).toBe(120);
  expect(MAX_PENDING_POINTS).toBe(1500);
  expect(MAX_BATCH_ATTEMPTS).toBe(24);
  expect(MAX_SENDS_PER_RUN).toBe(20);
  expect(batchBackoffMs(1)).toBe(30_000);
  expect(batchBackoffMs(50)).toBe(30 * 60_000); // backoff stays capped
  // about 9.5 h of failures before a batch is given up on
  let total = 0;
  for (let a = 1; a < MAX_BATCH_ATTEMPTS; a++) total += batchBackoffMs(a);
  expect(total).toBeGreaterThan(8 * 3600_000);
  expect(total).toBeLessThan(11 * 3600_000);
});

test("a 100-minute outage (one point per minute) keeps every point, then a reconnect delivers each exactly once, 20 requests per wake at most", async () => {
  const s = server({ down: true });
  for (let i = 0; i < 100; i++) {
    clock += 60_000;
    const r = await sendLocationPoints([pt(i)], { api: s.api, owner: A, now });
    expect(r.droppedOverflow).toBeUndefined();
  }
  expect((await loadLocationBatches()).length).toBe(100);
  s.mode.down = false;
  s.calls.length = 0;
  let wakes = 0;
  const sentFirst = [];
  while ((await loadLocationBatches()).length > 0 && wakes < 20) {
    clock += 31 * 60_000 + wakes * 1000; // past any backoff
    const before = s.calls.length;
    await sendLocationPoints(null, { api: s.api, owner: A, now });
    expect(s.calls.length - before).toBeLessThanOrEqual(MAX_SENDS_PER_RUN);
    for (const c of s.calls.slice(before)) sentFirst.push(c.first);
    wakes += 1;
  }
  expect(await loadLocationBatches()).toEqual([]);
  expect(wakes).toBe(5); // 100 batches / 20 per wake
  expect(sentFirst).toHaveLength(100);
  expect(new Set(s.calls.map((c) => c.key)).size).toBe(100); // each batch once, with its own key
  expect(sentFirst).toEqual([...sentFirst].sort((a, b) => a - b)); // oldest first
});

test("beyond the batch cap the OLDEST are dropped, the newest kept, and the drop is reported as a count", async () => {
  const s = server({ down: true });
  let reported = 0;
  for (let i = 0; i < MAX_PENDING_BATCHES + 7; i++) {
    clock += 1000;
    const r = await sendLocationPoints([pt(i)], { api: s.api, owner: A, now });
    reported += r.droppedOverflow || 0;
  }
  const list = await loadLocationBatches();
  expect(list).toHaveLength(MAX_PENDING_BATCHES);
  expect(reported).toBe(7);
  expect(list[0].points[0].latitude).toBe(pt(7).latitude);
  expect(list[list.length - 1].points[0].latitude).toBe(pt(MAX_PENDING_BATCHES + 6).latitude);
});

test("beyond the point cap the oldest batches are dropped until it holds; the newest batch always stays", async () => {
  const s = server({ down: true });
  for (let i = 0; i < 20; i++) {
    clock += 1000;
    await sendLocationPoints(pts(i * 100, 100), { api: s.api, owner: A, now }); // 20 x 100 points = 2000
  }
  const list = await loadLocationBatches();
  const total = list.reduce((n, b) => n + b.points.length, 0);
  expect(total).toBeLessThanOrEqual(MAX_PENDING_POINTS);
  expect(total).toBe(1500);
  expect(list).toHaveLength(15);
  expect(list[list.length - 1].points[0].latitude).toBe(pt(1900).latitude);
  expect(JSON.stringify(list).length).toBeLessThan(400_000); // stays far under the Android row limit
});

test("a batch survives MAX_BATCH_ATTEMPTS-1 failed attempts and is dropped on the last; the 7-day age cap still ends any batch", async () => {
  const s = server({ down: true });
  await sendLocationPoints([pt(1)], { api: s.api, owner: A, now });
  for (let i = 1; i < MAX_BATCH_ATTEMPTS - 1; i++) {
    clock += batchBackoffMs(i) + 1;
    await sendLocationPoints(null, { api: s.api, owner: A, now });
  }
  expect(s.calls).toHaveLength(MAX_BATCH_ATTEMPTS - 1);
  expect(await loadLocationBatches()).toHaveLength(1); // still there after 23 failures (was gone after 8)
  clock += batchBackoffMs(MAX_BATCH_ATTEMPTS - 1) + 1;
  await sendLocationPoints(null, { api: s.api, owner: A, now });
  expect(s.calls).toHaveLength(MAX_BATCH_ATTEMPTS);
  expect(await loadLocationBatches()).toEqual([]);

  const s2 = server({ down: true });
  await sendLocationPoints([pt(2)], { api: s2.api, owner: A, now });
  clock += 8 * 24 * 3600 * 1000;
  await sendLocationPoints(null, { api: s2.api, owner: A, now });
  expect(await loadLocationBatches()).toEqual([]);
});

describe("fix2 guards while draining", () => {
  const seed = async (n, owner = A) => {
    const list = Array.from({ length: n }, (_, i) => ({ key: `k-seed-${String(i).padStart(4, "0")}`, owner, points: [pt(i)], attempts: 1, nextAttemptAt: 0, createdAt: T0 }));
    await AsyncStorage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(list));
  };

  test("a sign-out during the 3rd request of a drain: no 4th request, nothing written back", async () => {
    await seed(30);
    const sent = [];
    const api = { postLocationBatch: jest.fn(async (points, o) => {
      sent.push(o.idempotencyKey);
      if (sent.length === 3) { bumpSessionEpoch(); await AsyncStorage.clear(); }
      return { ok: true, status: 202, data: {} };
    }) };
    await sendLocationPoints(null, { api, owner: A, now });
    expect(sent).toHaveLength(3);
    expect(await AsyncStorage.getItem(LOCATION_BATCHES_KEY)).toBeNull();
  });

  test("another user's saved batches are dropped unsent even when the drain is capped", async () => {
    await seed(25, { user_id: "uB", org_id: "org2" });
    const s = server({ down: false });
    await sendLocationPoints(pts(0, 1), { api: s.api, owner: A, now });
    expect(s.calls).toHaveLength(1); // only A's fresh batch; none of B's 25
    expect(s.calls.every((c) => !c.key.startsWith("k-seed-"))).toBe(true);
    expect(await loadLocationBatches()).toEqual([]);
  });

  test("a failing server still ends the wake after one retry-able failure (no storm)", async () => {
    await seed(50);
    const s = server({ down: true });
    const r = await sendLocationPoints(null, { api: s.api, owner: A, now });
    expect(s.calls).toHaveLength(1);
    expect(r.pending).toBe(50);
  });
});
