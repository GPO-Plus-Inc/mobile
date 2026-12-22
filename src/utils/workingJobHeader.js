// vc17 (Bryan): while a job is being worked (after Start Job: in progress, or paused mid-job) the
// individual job page hides the top PRISM+ tab bar to maximize usable screen space. The job screen
// publishes that state here and the tabs layout reads it for the job/[id] headerShown option.
// Same publish/subscribe pattern as utils/jobBreadcrumb.
import { useSyncExternalStore } from "react";
import { normalizeJobStatus } from "@/utils/jobStatusActions";

const NOT_STARTED_OR_PAUSED = ["pending", "assigned", "scheduled", "paused"];

/**
 * True while the job is actively being worked:
 *  - status in_progress, or
 *  - paused mid-job. Pause Job sends "scheduled" and the API maps it to Assigned, so a paused job
 *    comes back as scheduled / assigned / paused; it is told apart from a job that was never
 *    started by having an actual_start.
 * False before Start Job and once the job is completed / cancelled.
 */
export function isWorkingJob(job) {
  if (!job || typeof job !== "object") return false;
  const status = normalizeJobStatus(job.status);
  if (status === "in_progress") return true;
  if (NOT_STARTED_OR_PAUSED.includes(status)) return !!job.actual_start;
  return false;
}

let hidden = false;
const listeners = new Set();

export function setWorkingJobHeaderHidden(value) {
  const next = value === true;
  if (next === hidden) return;
  hidden = next;
  listeners.forEach((l) => l());
}

export function resetWorkingJobHeaderHidden() {
  setWorkingJobHeaderHidden(false);
}

export function getWorkingJobHeaderHidden() {
  return hidden;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWorkingJobHeaderHidden() {
  return useSyncExternalStore(subscribe, getWorkingJobHeaderHidden, getWorkingJobHeaderHidden);
}
