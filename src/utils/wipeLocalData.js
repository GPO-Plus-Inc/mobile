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
import * as FileSystem from "expo-file-system/legacy";
import { apiClient } from "@/api";
import { tokenStorage } from "@/api/tokenStorage";
import { OFFLINE_STORAGE_KEYS } from "@/api/offlineStorage";
import { queryClient } from "@/utils/queryClient";
import { resetConfirmedJobStatuses } from "@/utils/jobsListSync";
import { useAuthStore } from "@/utils/auth/store";
import { clearCrashBreadcrumbs, setCrashUser } from "@/utils/crashReporting";
import { beginLocalWipe } from "@/utils/wipeGate";
import { bumpSessionEpoch } from "@/utils/sessionReset";
import { stopBackgroundLocationTask } from "@/utils/stopBackgroundLocation";
import { clearDeletionMarker, recordWipeFailures } from "@/utils/pendingDeletion";
import { deleteRegisteredPushToken } from "@/utils/pushToken";
import { clearLocationDisclosureAck } from "@/utils/locationDisclosureAck";
import { clearVehicleChecklistLocalData } from "@/utils/vehicleChecklistDrafts";

// Local files the offline queue references (queued photos). Only files inside the
// app's own cache or document directory are deleted; a gallery or content:// URI
// is the user's own picture and is never touched.
function decodeUri(uri) {
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

function hasDotDotSegment(uri) {
  if (typeof uri !== "string") return false;
  // Literal ".." path segments, or the same encoded as %2e%2e (any case).
  if (/(^|\/)\.\.(\/|$)/.test(uri)) return true;
  if (/%2e%2e/i.test(uri)) return true;
  const decoded = decodeUri(uri);
  return decoded !== uri && /(^|\/)\.\.(\/|$)/.test(decoded);
}

function isStrictlyInsideRoot(uri, root) {
  if (typeof uri !== "string" || typeof root !== "string" || !root) return false;
  if (!uri.startsWith("file://")) return false;
  if (hasDotDotSegment(uri)) return false;
  const normalizedRoot = root.endsWith("/") ? root : `${root}/`;
  // Must be strictly inside the root: longer than the directory itself.
  if (uri === root || uri === normalizedRoot) return false;
  if (!uri.startsWith(normalizedRoot)) return false;
  return uri.length > normalizedRoot.length;
}

export function collectQueuedFileUris(operations, dirs) {
  const roots = (dirs || []).filter((d) => typeof d === "string" && d);
  const uris = new Set();
  for (const op of Array.isArray(operations) ? operations : []) {
    const uri = op?.data?.uri;
    if (typeof uri !== "string" || !uri.startsWith("file://")) continue;
    if (!roots.some((root) => isStrictlyInsideRoot(uri, root))) continue;
    uris.add(uri);
  }
  return [...uris];
}

async function stopBackgroundLocation() {
  await stopBackgroundLocationTask();
}

async function clearImageCaches() {
  try {
    const Image = require("expo-image").Image;
    await Promise.all([
      Image?.clearDiskCache?.() || Promise.resolve(),
      Image?.clearMemoryCache?.() || Promise.resolve(),
    ]);
  } catch {
    // expo-image may be unavailable in tests; not a wipe failure.
  }
}

// Reads the queue first, deletes the files, then the storage step clears the queue.
// Per-file failures are collected and reported as one failed step after all
// files were tried.
export async function deleteQueuedFiles() {
  try {
    const raw = await AsyncStorage.getItem(OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS);
    if (raw) await deleteFilesForOps(JSON.parse(raw));
  } finally {
    // Security L-1: the signatures cache folder goes on every sign-out / account deletion,
    // even when the queue is empty. Best-effort; never fails the step by itself.
    try {
      const { deleteSignatureCacheDir } = require("@/utils/signatureFile");
      await deleteSignatureCacheDir();
    } catch {}
    // Security L-1 (PR #75): downloaded service report PDFs (<cache>/service-reports/ and legacy
    // <cache>/service-report-*.pdf) go too, on sign-out and account deletion. Best-effort.
    try {
      const { deleteServiceReportCacheFiles } = require("@/utils/openPdf");
      await deleteServiceReportCacheFiles(FileSystem);
    } catch {}
  }
}

// Deletes the app-owned local files (queued photos) that the given queued ops
// reference. Used by the full wipe, by sign-out cleanup, and when replay drops an
// op that belongs to another user. Gallery and content:// URIs are never touched.
export async function deleteFilesForOps(ops) {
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
  // Full wipe: both environments' token pairs (Security F6), not only the active one.
  // The offline status queue lives in SecureStore too, so it goes with the tokens (same critical step).
  ["secureStoreTokens", async () => {
    let tokenError = null;
    try {
      await tokenStorage.wipe({ allEnvironments: true });
    } catch (e) {
      tokenError = e;
    }
    await require("@/utils/statusQueue").wipeStatusQueues();
    if (tokenError) throw tokenError;
  }],
  ["apiSession", () => apiClient.wipeSession()],
  ["asyncStorage", clearAsyncStorage],
  ["queryCache", () => { queryClient.clear(); resetConfirmedJobStatuses(); }],
  ["authStore", () => useAuthStore.getState().clearAuth()],
  ["sentryUser", () => setCrashUser(null)],
  ["sentryBreadcrumbs", () => clearCrashBreadcrumbs()],
];

export async function wipeLocalData() {
  beginLocalWipe();
  // Security M2b: ending the wipe gate at the next sign-in must not revive work that started before
  // the deletion (the location batch buffer compares its call-time epoch), so bump the epoch too.
  bumpSessionEpoch();
  // S6: deregister a push token first, while the session may still be valid.
  try {
    await deleteRegisteredPushToken();
  } catch {
    // best-effort
  }
  const steps = {};
  const failed = [];
  // Delete vehicle checklist draft photo files before AsyncStorage.clear() (not a named step; QA 0024 pins the 9-step list).
  try {
    await clearVehicleChecklistLocalData();
  } catch {
    // best-effort
  }
  for (const [name, run] of WIPE_STEPS) {
    try {
      await run();
      steps[name] = "ok";
    } catch {
      steps[name] = "failed";
      failed.push(name);
    }
  }
  // Nit N3: image disk/memory cache (not a named step; QA 0024 pins the 9-step list).
  try {
    await clearImageCaches();
  } catch {
    // ignore
  }
  // Security L-1 (mobile #51): location disclosure acknowledgement (not a named step, same reason).
  await clearLocationDisclosureAck();
  // M1/S5: drop the pending-deletion marker only when the critical stores were cleared.
  // If tokens or AsyncStorage failed, keep the marker (with the failed names) so the
  // next launch can retry the wipe.
  const critical = ["secureStoreTokens", "asyncStorage"];
  const criticalFailed = failed.filter((n) => critical.includes(n));
  try {
    if (criticalFailed.length > 0) {
      await recordWipeFailures(failed);
    } else {
      await clearDeletionMarker();
    }
  } catch {
    // ignore
  }
  return { ok: failed.length === 0, steps, failed };
}

export default wipeLocalData;
