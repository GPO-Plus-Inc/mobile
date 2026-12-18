// MQA-17: Today's active queue lists only jobs that still need doing. A job that is completed
// (or canceled) leaves the queue as soon as the list refreshes. The Home "Today" progress
// still counts every job scheduled today, so finished work is not lost from the totals.
const CLOSED_STATUSES = new Set(["completed", "complete", "done", "canceled", "cancelled"]);

export function isClosedJobStatus(status) {
  return typeof status === "string" && CLOSED_STATUSES.has(status.trim().toLowerCase());
}

// Keeps input order; non-array input gives an empty list.
export function activeQueueJobs(jobs) {
  if (!Array.isArray(jobs)) return [];
  return jobs.filter((j) => j && !isClosedJobStatus(j.status));
}
