// vc14 item 2: the individual Job screen's top bar used to show the raw Expo Router route name
// ("job/[id]", seen as "Job[id]"). The job screen publishes a clean label here and the tabs layout
// renders it in the top bar. Never the route name, never the raw job id.
import { useSyncExternalStore } from "react";

export const JOB_BREADCRUMB_FALLBACK = "Job";

// Anything that looks like a route pattern ("job/[id]", "[id]", "Job[id]") is never shown.
const ROUTE_LIKE = /\[[^\]]*\]|\/|^jobs?$/i;

const clean = (v) => {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return typeof v === "string" ? v.trim() : "";
};

/** "Job #1234" when the job has a number, else its title, else "Job". */
export function jobBreadcrumbLabel(job) {
  if (!job || typeof job !== "object") return JOB_BREADCRUMB_FALLBACK;
  const number = clean(job.job_number) || clean(job.zoho_wo_number) || clean(job.number);
  if (number && !ROUTE_LIKE.test(number)) return "Job #" + number.replace(/^#/, "");
  const title = clean(job.title);
  if (title && !/\[[^\]]*\]/.test(title)) return title;
  return JOB_BREADCRUMB_FALLBACK;
}

let current = JOB_BREADCRUMB_FALLBACK;
const listeners = new Set();

export function setJobBreadcrumb(label) {
  const next = typeof label === "string" && label.trim() && !/\[[^\]]*\]/.test(label) ? label.trim() : JOB_BREADCRUMB_FALLBACK;
  if (next === current) return;
  current = next;
  listeners.forEach((l) => l());
}

export function resetJobBreadcrumb() {
  setJobBreadcrumb(JOB_BREADCRUMB_FALLBACK);
}

export function getJobBreadcrumb() {
  return current;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useJobBreadcrumb() {
  return useSyncExternalStore(subscribe, getJobBreadcrumb, getJobBreadcrumb);
}
