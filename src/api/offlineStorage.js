// AsyncStorage keys owned by the offline sync queue (useOfflineSync).
// cacheData() writes `offlineSync_cachedData_<key>`, one entry per cached key,
// so those have to be removed by prefix, not by an exact key list.
import AsyncStorage from "@react-native-async-storage/async-storage";

export const OFFLINE_STORAGE_KEYS = Object.freeze({
  PENDING_OPERATIONS: "offlineSync_pendingOperations",
  LAST_SYNC_TIME: "offlineSync_lastSyncTime",
  CACHED_DATA: "offlineSync_cachedData",
});

export const CACHED_DATA_PREFIX = `${OFFLINE_STORAGE_KEYS.CACHED_DATA}_`;

export function isOfflineStorageKey(key) {
  return (
    typeof key === "string" &&
    (key === OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS ||
      key === OFFLINE_STORAGE_KEYS.LAST_SYNC_TIME ||
      key === OFFLINE_STORAGE_KEYS.CACHED_DATA ||
      key.startsWith(CACHED_DATA_PREFIX))
  );
}

// Removes the queue, the last-sync time and every cached-data entry. Returns the
// removed keys. Other app keys (settings, branding, job cache) are left alone.
export async function clearOfflineStorage(storage = AsyncStorage) {
  const keys = await storage.getAllKeys();
  const toRemove = (keys || []).filter(isOfflineStorageKey);
  if (toRemove.length > 0) await storage.multiRemove(toRemove);
  return toRemove;
}

// Per-user job list cache written by useJobs: jobs:v2:<userId>:<role>:<date>.
export const JOB_CACHE_BASE = "jobs:v2";
export const JOB_CACHE_PREFIX = `${JOB_CACHE_BASE}:`;

export function isJobCacheKey(key) {
  return typeof key === "string" && key.startsWith(JOB_CACHE_PREFIX);
}

// Removes every cached job list (customer names and addresses). Returns the removed keys.
export async function clearJobCaches(storage = AsyncStorage) {
  const keys = await storage.getAllKeys();
  const toRemove = (keys || []).filter(isJobCacheKey);
  if (toRemove.length > 0) await storage.multiRemove(toRemove);
  return toRemove;
}

// Cache key for one user's job list, bound to the whole session identity (user, org, API origin)
// so a list cached under one identity is never read under another. All keys share JOB_CACHE_PREFIX,
// so clearJobCaches() removes every one of them.
export function jobCacheKey({ userId, orgId, origin, role, date = "today" } = {}) {
  const part = (v, d) => encodeURIComponent(String(v == null || v === "" ? d : v));
  return [
    JOB_CACHE_BASE,
    part(userId, "anon"),
    part(orgId, "none"),
    part(origin, "none"),
    part(role, "unknown"),
    part(date, "today"),
  ].join(":");
}
