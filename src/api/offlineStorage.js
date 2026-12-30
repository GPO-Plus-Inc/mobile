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

// M1: one-time notice when queued work from an older app version (no owner binding) is cleared.
// States under its own key (not offlineSync_*, so sign-out does not reset it): absent, "pending"
// (work was dropped, notice not yet seen), "shown" (dismissed; never shown again). The notice is
// rendered on the Settings sync card, so "pending" survives until the user has actually seen it.
export const LEGACY_QUEUE_NOTICE_KEY = "notice_legacyQueueCleared_v1";
export const LEGACY_QUEUE_NOTICE_TEXT =
  "Some offline changes from an older app version couldn't be synced and were cleared.";

// Called when ownerless ops were dropped. Only the first drop arms the notice. Never throws.
export async function armLegacyQueueNotice(storage = AsyncStorage) {
  try {
    if (!(await storage.getItem(LEGACY_QUEUE_NOTICE_KEY))) {
      await storage.setItem(LEGACY_QUEUE_NOTICE_KEY, "pending");
    }
  } catch {
    // a broken store means no notice, never a crash
  }
}

// -> the notice text while it is pending, else null. Never throws.
export async function readLegacyQueueNotice(storage = AsyncStorage) {
  try {
    return (await storage.getItem(LEGACY_QUEUE_NOTICE_KEY)) === "pending"
      ? LEGACY_QUEUE_NOTICE_TEXT
      : null;
  } catch {
    return null;
  }
}

export async function dismissLegacyQueueNotice(storage = AsyncStorage) {
  try {
    await storage.setItem(LEGACY_QUEUE_NOTICE_KEY, "shown");
  } catch {
    // ignore
  }
}

// Settings > Clear Cache: explicit allowlist of refetchable cache entries only.
// Never includes the pending queue, drafts, photos, location data or session data.
export const CLEARABLE_CACHE_PREFIXES = Object.freeze([CACHED_DATA_PREFIX, JOB_CACHE_PREFIX]);

export function isClearableCacheKey(key) {
  return typeof key === "string" && CLEARABLE_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export async function clearCachedStorage(storage = AsyncStorage) {
  const keys = await storage.getAllKeys();
  const toRemove = (keys || []).filter(isClearableCacheKey);
  if (toRemove.length > 0) await storage.multiRemove(toRemove);
  return toRemove;
}
