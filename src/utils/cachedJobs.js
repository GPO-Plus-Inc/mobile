// Locally cached job lists (react-query + AsyncStorage jobs:v2:* keys written
// by useJobs). Used by the delete-account screen as a heads-up only; the server
// is the source of truth for whether deletion is blocked.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { queryClient } from "@/utils/queryClient";
import { isOpenAssignedJob } from "@/constants/accountDeletion";

export const JOBS_CACHE_PREFIX = "jobs:v2:";

function addJobs(map, list) {
  for (const job of Array.isArray(list) ? list : []) {
    const id = job?.id ?? job?._id;
    if (id == null || id === "") continue;
    const idStr = String(id);
    if (!map.has(idStr)) map.set(idStr, { ...job, id: idStr });
  }
}

export async function loadCachedJobs({
  client = queryClient,
  storage = AsyncStorage,
} = {}) {
  const map = new Map();
  try {
    const queries = client?.getQueriesData?.({ queryKey: ["jobs"] }) || [];
    for (const [, data] of queries) {
      if (!data) continue;
      addJobs(map, data.jobs || (Array.isArray(data) ? data : null));
    }
  } catch {
    // ignore
  }
  try {
    const keys = await storage.getAllKeys();
    const jobKeys = (keys || []).filter(
      (k) => typeof k === "string" && k.startsWith(JOBS_CACHE_PREFIX),
    );
    if (jobKeys.length > 0) {
      const pairs = await storage.multiGet(jobKeys);
      for (const [, raw] of pairs || []) {
        if (!raw) continue;
        try {
          addJobs(map, JSON.parse(raw)?.jobs);
        } catch {
          // ignore a corrupt cache entry
        }
      }
    }
  } catch {
    // ignore
  }
  return [...map.values()];
}

export function openJobsFromCache(jobs) {
  return (Array.isArray(jobs) ? jobs : []).filter(isOpenAssignedJob);
}
