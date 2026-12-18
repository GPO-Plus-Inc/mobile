// Pull side of a sync, and a tiny refresh bus so screens that keep their data in local
// state (job detail: useJobDetail) reload after a sync or after a signature is saved.
import { queryClient } from "./queryClient";

const listeners = new Set();

export function onServerRefresh(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notifyServerRefresh(info = {}) {
  for (const fn of [...listeners]) {
    try {
      const r = fn(info);
      if (r && typeof r.catch === "function") r.catch(() => {});
    } catch {
      // one listener must never break the others
    }
  }
}

// Re-reads fresh server state for everything React Query holds (jobs list, work status,
// planogram, branding, ...): mark stale, then refetch the queries that are mounted.
// Returns true when the refresh ran without throwing.
export async function refreshServerState(client = queryClient) {
  try {
    await client.invalidateQueries();
    return true;
  } catch {
    return false;
  }
}
