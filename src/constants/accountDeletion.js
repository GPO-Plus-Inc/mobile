// What account deletion removes and what is kept, as shown to the user.
//
// PENDING COUNSEL CONFIRMATION: Bryan set these retention periods on Dec 1, 2026
// following Prism's proposal. Counsel has NOT confirmed them yet. This is the ONLY
// place the periods live; change them here and the screens and tests follow.
//
// Copy follows Bryan's Dec 1 answers and Security M3: work records are
// pseudonymized (linked to an internal ID, not the person's name), not anonymous;
// notes the person wrote are kept as written and may include names they typed;
// location and GPS history ARE deleted with the account. Active users' location
// history has no expiry. Do not mention a web deletion page or any URL, and do
// not invent a privacy-contact email.
//
// TODO(privacy contact): the privacy contact email is undecided. Do not add an
// address, placeholder or "contact us" line to the deletion copy until Bryan
// picks one.
export const ACCOUNT_DELETION_RETENTION = Object.freeze({
  status: "PENDING_COUNSEL_CONFIRMATION",
  payrollTimeRecords: Object.freeze({
    label: "Payroll and time records",
    period: "3 to 4 years",
  }),
  inventoryLedger: Object.freeze({
    label: "Inventory ledger",
    period: "7 years",
  }),
  deletionRecord: Object.freeze({
    label: "A record that your account was deleted",
    period: "7 years",
  }),
});

export const ACCOUNT_DELETION_DELETED = Object.freeze([
  "Your account and sign-in",
  "Your personal information",
  "Your location and GPS history",
  "Your active sessions on every device",
]);

// Section heading used on the explanation and confirmation screens (Security M3).
export const ACCOUNT_DELETION_KEPT_HEADING = "Kept under an internal ID, not your name";

// Kept records are pseudonymized, not anonymous. Do not say "your name is removed"
// in a way that implies notes were scrubbed: notes stay as written (Bryan, Dec 1).
export const ACCOUNT_DELETION_KEPT = Object.freeze([
  "Completed job records, linked to an internal ID, not your name",
  "Customer signatures and job photos, linked to an internal ID, not your name",
  "Notes you wrote on jobs are kept as written and may include names you typed",
]);

export const ACCOUNT_DELETION_KEPT_NOTE =
  "These records are pseudonymized (linked to an internal ID, not your name), not anonymous. Notes you wrote are kept as written and may include names you typed.";

export const LOCATION_HISTORY_DISCLOSURE =
  "While your account is active, your location history has no expiry. It is deleted when your account is deleted.";

// Alias kept so older imports still work; prefer ACCOUNT_DELETION_KEPT.
export const ACCOUNT_DELETION_KEPT_ANONYMIZED = ACCOUNT_DELETION_KEPT;

export const OPEN_JOB_STATUSES = Object.freeze(["pending", "scheduled", "in_progress"]);

export function isOpenAssignedJob(job) {
  const status = String(job?.status || "").toLowerCase();
  if (!status) return true; // a cached job with no status is treated as still open
  return OPEN_JOB_STATUSES.includes(status);
}

// Fill missing title / scheduled_at from a locally cached job with the same id.
export function enrichOpenJobsWithCache(jobs, cachedJobs) {
  const index = new Map();
  for (const job of Array.isArray(cachedJobs) ? cachedJobs : []) {
    const id = job?.id ?? job?._id;
    if (id == null || id === "") continue;
    index.set(String(id), job);
  }
  return (Array.isArray(jobs) ? jobs : []).map((job) => {
    const cached = index.get(String(job.id));
    if (!cached) return job;
    const title = job.title || cached.title || cached.name || cached.job_title || cached.client_name;
    const scheduled =
      job.scheduled_at ||
      cached.scheduled_at ||
      cached.scheduled_start ||
      cached.scheduledStart ||
      cached.scheduled_for;
    return {
      ...job,
      ...(typeof title === "string" && title && !job.title ? { title } : {}),
      ...(typeof scheduled === "string" && scheduled && !job.scheduled_at
        ? { scheduled_at: scheduled }
        : {}),
    };
  });
}

export function formatOpenJobWhen(value) {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString();
}

// Title, or date, or the job id. Matches Bryan: show titles or dates when given,
// otherwise the id.
export function labelOpenJob(job) {
  if (!job) return "";
  const when = formatOpenJobWhen(job.scheduled_at);
  if (job.title && when) return `${job.title} · ${when}`;
  if (job.title) return job.title;
  if (when) return when;
  return String(job.id);
}

export function jobDetailHref(id) {
  return `/(tabs)/job/${encodeURIComponent(String(id))}`;
}

// Entries kept for a set time, built from the constant above.
export function keptForSetTime(retention = ACCOUNT_DELETION_RETENTION) {
  return [
    retention.payrollTimeRecords,
    retention.inventoryLedger,
    retention.deletionRecord,
  ].map((r) => ({ label: r.label, period: r.period }));
}
