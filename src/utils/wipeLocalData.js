// Full local wipe after the server confirms account deletion.
//
// Every step is best-effort: a failure is recorded and the next step still runs.
// Returns { ok, steps: { <name>: "ok" | "failed" }, failed: [names] }.
//
// AsyncStorage choice: AsyncStorage.clear(). Storage is private to this app (not
// shared with other apps), and every key in it belongs to this app and is tied to
// the signed-in user or device session: offlineSync_*, jobs:v2:<user>:*,
// locationSettings, showBreakHistory, OFFLINE_MODE, branding:v1, hasSeenOnboarding.
// No third-party library here keeps data in it that has to survive. clear() also
// covers keys added later, so a new personal cache cannot be forgotten. If clear()
// itself fails, the fallback removes every key from getAllKeys().
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import * as FileSystem from "expo-file-system/legacy";
import { apiClient } from "@/api";
import { tokenStorage } from "@/api/tokenStorage";
import { OFFLINE_STORAGE_KEYS } from "@/api/offlineStorage";
import { BACKGROUND_LOCATION_TASK } from "@/constants/location";
import { queryClient } from "@/utils/queryClient";
import { useAuthStore } from "@/utils/auth/store";
import { clearCrashBreadcrumbs, setCrashUser } from "@/utils/crashReporting";

// Local files the offline queue references (queued photos). Only files inside the
// app's own cache or document directory are deleted; a gallery or content:// URI
// is the user's own picture and is never touched.
export function collectQueuedFileUris(operations, dirs) {
  const roots = (dirs || []).filter((d) => typeof d === "string" && d);
  const uris = new Set();
  for (const op of Array.isArray(operations) ? operations : []) {
    const uri = op?.data?.uri;
    if (typeof uri !== "string" || !uri.startsWith("file://")) continue;
    if (!roots.some((root) => uri.startsWith(root))) continue;
    uris.add(uri);
  }
  return [...uris];
}

async function stopBackgroundLocation() {
  const started = await Location.hasStartedLocationUpdatesAsync?.(
    BACKGROUND_LOCATION_TASK,
  );
  if (started === false) return;
  await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
}

// Reads the queue first, deletes the files, then the storage step clears the queue.
// Per-file failures are collected and reported as one failed step after all
// files were tried.
async function deleteQueuedFiles() {
  const raw = await AsyncStorage.getItem(OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS);
  if (!raw) return;
  const ops = JSON.parse(raw);
  const uris = collectQueuedFileUris(ops, [
    FileSystem.cacheDirectory,
    FileSystem.documentDirectory,
  ]);
  let failures = 0;
  for (const uri of uris) {
    try {
      await FileSystem.deleteAsync(uri, { idempotent: true });
    } catch {
      failures += 1;
    }
  }
  if (failures > 0) throw new Error(`${failures} queued file(s) not deleted`);
}

async function clearAsyncStorage() {
  try {
    await AsyncStorage.clear();
  } catch (error) {
    const keys = await AsyncStorage.getAllKeys();
    if (keys && keys.length > 0) await AsyncStorage.multiRemove([...keys]);
  }
}

export const WIPE_STEPS = [
  ["backgroundLocation", stopBackgroundLocation],
  ["queuedFiles", deleteQueuedFiles],
  ["secureStoreTokens", () => tokenStorage.wipe()],
  ["apiSession", () => apiClient.wipeSession()],
  ["asyncStorage", clearAsyncStorage],
  ["queryCache", () => queryClient.clear()],
  ["authStore", () => useAuthStore.getState().clearAuth()],
  ["sentryUser", () => setCrashUser(null)],
  ["sentryBreadcrumbs", () => clearCrashBreadcrumbs()],
];

export async function wipeLocalData() {
  const steps = {};
  const failed = [];
  for (const [name, run] of WIPE_STEPS) {
    try {
      await run();
      steps[name] = "ok";
    } catch {
      steps[name] = "failed";
      failed.push(name);
    }
  }
  return { ok: failed.length === 0, steps, failed };
}

export default wipeLocalData;
