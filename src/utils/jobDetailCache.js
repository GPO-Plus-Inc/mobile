// Offline-first (item 64): last good GET /v1/jobs/:id per session identity, so an assigned job opens
// with no signal. Keys share the jobs:v2: prefix, so clearJobCaches() (sign-out, account switch,
// account deletion) removes them with the job lists. At most MAX_CACHED_JOB_DETAILS per identity.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { JOB_CACHE_BASE } from "@/api/offlineStorage";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import { getSessionEpoch } from "@/utils/sessionReset";

export const MAX_CACHED_JOB_DETAILS = 40;
const part = (v, d) => encodeURIComponent(String(v == null || v === "" ? d : v));

export function jobDetailOwnerPrefix({ userId, orgId, origin } = {}) {
  return [JOB_CACHE_BASE, "detail", part(userId, "anon"), part(orgId, "none"), part(origin, "none")].join(":");
}
export function jobDetailCacheKey(owner, jobId) {
  return `${jobDetailOwnerPrefix(owner)}:j:${part(jobId, "none")}`;
}
export const jobDetailIndexKey = (owner) => `${jobDetailOwnerPrefix(owner)}:index`;

// -> { data, savedAt } | null. Never throws.
export async function readCachedJobDetail(owner, jobId, storage = AsyncStorage) {
  if (!owner || !owner.userId || jobId == null) return null;
  try {
    const raw = await storage.getItem(jobDetailCacheKey(owner, jobId));
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && parsed.data ? parsed : null;
  } catch {
    return null;
  }
}

// Writes nothing after a wipe began or the session changed since `epoch`. Never throws.
export async function writeCachedJobDetail(owner, jobId, data, { storage = AsyncStorage, epoch, now = Date.now() } = {}) {
  if (!owner || !owner.userId || jobId == null || !data) return false;
  const stale = () => isLocalWipeInProgress() || (epoch !== undefined && epoch !== getSessionEpoch());
  if (stale()) return false;
  try {
    const key = jobDetailCacheKey(owner, jobId);
    let index = [];
    try {
      index = JSON.parse((await storage.getItem(jobDetailIndexKey(owner))) || "[]");
      if (!Array.isArray(index)) index = [];
    } catch {
      index = [];
    }
    index = [...index.filter((k) => k !== key), key];
    const evict = index.length > MAX_CACHED_JOB_DETAILS ? index.slice(0, index.length - MAX_CACHED_JOB_DETAILS) : [];
    index = index.slice(-MAX_CACHED_JOB_DETAILS);
    if (stale()) return false;
    await storage.setItem(key, JSON.stringify({ data, savedAt: new Date(now).toISOString() }));
    await storage.setItem(jobDetailIndexKey(owner), JSON.stringify(index));
    if (evict.length) await storage.multiRemove(evict);
    return true;
  } catch {
    return false;
  }
}
