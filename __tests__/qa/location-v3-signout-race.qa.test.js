// QA gate for mobile/location-v3-contract. Independent of the builder's tests: a scripted fake of the
// real Prism API (main f8a26dbe / d056a7dc: controller/tracking/locationBatchController.js,
// validation/schemas.js "POST /v1/location-batches", middleware/rateLimits.js, utils/idempotency.js)
// is driven through the REAL client code paths (v1 wire builder, bg task, offline queue, hook).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({ cacheDirectory: "file:///c/", documentDirectory: "file:///d/", deleteAsync: jest.fn(async () => {}) }));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => true) }));
const mockSub = { remove: jest.fn() };
const mockWatch = { cb: null };
jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3, High: 4 },
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  watchPositionAsync: jest.fn(async (_o, cb) => { mockWatch.cb = cb; return mockSub; }),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: {} })),
}));

import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { createApiClient, newIdempotencyKey } from "../../src/api/client";
import { createV1Api, v1 } from "../../src/api/v1";
import { createOperation, executeOperation, classify } from "../../src/api/offlineQueue";
import { handleBackgroundLocation } from "../../src/tasks/backgroundLocationTask";
import { useLocationTracking } from "../../src/hooks/useLocationTracking";
import { startTrackingIfClockedIn } from "../../src/utils/locationClockGate";
import {
  LOCATION_BATCHES_KEY, MAX_BATCH_ATTEMPTS, MAX_PENDING_BATCHES, batchBackoffMs,
  loadLocationBatches, sendLocationPoints,
} from "../../src/utils/locationBatchBuffer";
import { clearUserDataOnSignOut } from "../../src/utils/signOutCleanup";
import { useAuthStore } from "../../src/utils/auth/store";


const res = (status, json) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => json, text: async () => JSON.stringify(json) });
let warn, errSpy, logSpy;
beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  useAuthStore.setState({ user: { id: "uA", organizationId: "org1" }, isAuthenticated: true });
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { warn.mockRestore(); errSpy.mockRestore(); logSpy.mockRestore(); });

// FINDING F1 (Medium): sendLocationPoints writes the saved batches back after sign-out. This test is
// RED on bbd3c176 / 8a1d8b6 / PR #34 and GREEN with fix1-epoch-guard (session-epoch guard, same pattern
// as useOfflineSync).
describe("Q4b sign-out race", () => {
  test("RACE: sign-out wipe while a send is in flight that then fails (network) must not leave the old user's points on disk", async () => {
    let release;
    const api = { postLocationBatch: jest.fn(() => new Promise((r) => { release = r; })) };
    const p = sendLocationPoints([{ latitude: 36.1, longitude: -115.1, timestamp: new Date().toISOString() }], { api });
    for (let i = 0; i < 20 && !release; i++) await Promise.resolve();
    expect(release).toBeDefined();
    await clearUserDataOnSignOut(); // user taps Sign out while the request is in flight
    useAuthStore.setState({ user: null, isAuthenticated: false });
    release({ ok: false, status: 0, network: true });
    await p;
    const left = await AsyncStorage.getItem(LOCATION_BATCHES_KEY);
    expect(left).toBeNull(); // FAILS if the buffer re-saves A's batch after the wipe
  });

});
