// vc20 (Bryan): after a job's status changes on the job screen (Start / Pause / Complete / Restart),
// the Home "Next Job" card and the Jobs tab kept showing the list as it was loaded (useJobs caches
// GET /v1/jobs for 60s and nothing invalidated it), so a job that was just completed still showed
// e.g. "Assigned" on the Jobs tab and stayed the Home "Next Job".
//
// This module keeps the latest status the SERVER confirmed for each job and overlays it on every
// jobs list (react-query cache, extra pages and the saved offline copy), then asks every cached
// ["jobs", ...] list to refetch. An overlay entry is dropped once a list request that STARTED after
// the change returns that job (the server is the source of truth from then on); a list response
// from a request that started BEFORE the change can never bring the old status back.

const confirmed = new Map(); // job id -> { status, seq }
let seq = 0;
const listeners = new Set();

function notify() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

export function subscribeJobStatusChanges(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Monotonic marker: take it when a jobs list request starts.
export function jobsListRequestMarker() {
  return seq;
}

export function recordConfirmedJobStatus(jobId, status) {
  if (jobId == null || typeof status !== "string" || !status.trim()) return;
  seq += 1;
  confirmed.set(String(jobId), { status: status.trim().toLowerCase(), seq });
  notify();
}

// Called with the jobs a list request returned and the marker taken when that request started.
export function reconcileConfirmedJobStatuses(jobs, startedAt) {
  if (!confirmed.size || !Array.isArray(jobs) || typeof startedAt !== "number") return;
  let changed = false;
  for (const j of jobs) {
    if (!j || j.id == null) continue;
    const id = String(j.id);
    const entry = confirmed.get(id);
    if (entry && startedAt >= entry.seq) {
      confirmed.delete(id);
      changed = true;
    }
  }
  if (changed) notify();
}

export function applyConfirmedJobStatuses(jobs) {
  if (!confirmed.size || !Array.isArray(jobs)) return jobs;
  let changed = false;
  const out = jobs.map((j) => {
    if (!j || j.id == null) return j;
    const entry = confirmed.get(String(j.id));
    if (!entry || j.status === entry.status) return j;
    changed = true;
    return { ...j, status: entry.status };
  });
  return changed ? out : jobs;
}

export function confirmedJobStatusCount() {
  return confirmed.size;
}

// Sign-out / account wipe / tests.
export function resetConfirmedJobStatuses() {
  confirmed.clear();
  seq += 1;
  notify();
}

// Ask every cached jobs list (["jobs", user, org, origin, role, scope]) to refetch. Resolves when
// the refetches settle; never throws. No job status is written by this call.
export function refreshJobsLists(queryClient) {
  if (!queryClient || typeof queryClient.invalidateQueries !== "function") return Promise.resolve();
  try {
    return Promise.resolve(queryClient.invalidateQueries({ queryKey: ["jobs"] })).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}
