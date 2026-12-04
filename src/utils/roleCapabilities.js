import { normalizeRole } from "./staffAccess";

/**
 * Per-role action matrix for the Technician app (what the UI may OFFER).
 *
 * Rule: the app never offers an action the API would reject for that role. The API's
 * authorization is: config/routePermissions.js (any-of [full, .assigned] keys), then
 * utils/jobAccess (full key = org-wide, .assigned = own jobs only). Where the API is
 * ambiguous or would accept an action that is unsafe from this app, the capability is OFF
 * (view-only) and flagged in ROLE-MATRIX.md. The server still authorizes every call; this
 * only decides what the UI shows. Unknown roles have no capabilities (lockout screen).
 */

export const CAPABILITY_KEYS = Object.freeze([
  "viewJobs", // GET /v1/jobs, GET /v1/jobs/:id (+ checklist, attachments, signatures, activity read)
  "startPauseJob", // PUT /v1/jobs/:id (status)
  "completeJob", // POST /v1/jobs/:id/complete
  "editChecklist", // PUT /v1/jobs/:id/checklist
  "uploadPhotos", // POST /v1/jobs/:id/uploads + /attachments
  "captureSignature", // POST /v1/jobs/:id/signatures
  "addNotes", // POST /v1/jobs/:id/activity-log
  "editLineItems", // inventory / services / reports / invoices on a job (job.update)
  "notifyOnWay", // POST /v1/jobs/:id/notify-on-way
  "clockInOut", // POST /v1/clock-in|out, lunch/*, break/*, GET /v1/work-sessions
  "gpsTracking", // POST /v1/location, /v1/location-batches (+ background task)
  "listCompanyJobs", // job LIST shows every company job (GET /v1/jobs scope=company; API dependency)
  "startUnassignedJobs", // Start on a job with NO assignees (PUT /v1/jobs/:id in_progress; API logs the actor)
]);

const none = () => Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, false]));
const all = () => Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, true]));
const freeze = (o) => Object.freeze(o);

// Technician / DSD Driver: job.view.assigned + job.update.assigned + attendance.clock + tracking.report.
const FIELD = freeze({ ...all(), listCompanyJobs: false, startUnassignedJobs: false });

// Dispatch Manager (seed: job.view, job.create, job.assign, job.update, account.view, client.view,
// inventory.view, web.access). No attendance.clock / tracking.report -> clock and GPS would be 403.
// FINAL RULE (Bryan, Dec 4): sees ALL company jobs, READ-ONLY (edits happen in the web admin). The only
// action open in the app is Start on UNASSIGNED jobs (job.update is org-wide on the server and an
// office Start has no clock-in requirement; the API logs the actor). Everything else stays off.
const DISPATCH_MANAGER = freeze({ ...none(), viewJobs: true, listCompanyJobs: true, startUnassignedJobs: true });

// Billing Manager (seed: invoice.view/create/update, account.view, job.view, estimate.view, web.access).
// job.view only: every job write, clock-in and GPS call would be 403.
const BILLING_MANAGER = freeze({ ...none(), viewJobs: true });

// Roles that existed before the Dispatch/Billing decision keep their current behaviour (unchanged).
const LEGACY_FULL = FIELD;
// FIELD (technician / DSD) deliberately has startUnassignedJobs=false and listCompanyJobs=false.

export const ROLE_CAPABILITIES = freeze({
  technician: FIELD,
  "dsd driver": FIELD,
  dispatchManager: DISPATCH_MANAGER,
  billingManager: BILLING_MANAGER,
  // Admin: everything, plus Start on unassigned jobs. The LIST stays assigned-only (not company-wide) until
  // a decision says otherwise (flagged in ROLE-MATRIX.md).
  admin: freeze({ ...all(), listCompanyJobs: false }),
  "sales manager": LEGACY_FULL,
  "office dispatcher": LEGACY_FULL,
});

const NO_CAPABILITIES = freeze(none());

export function getRoleCapabilities(role) {
  const key = normalizeRole(role);
  if (key && Object.prototype.hasOwnProperty.call(ROLE_CAPABILITIES, key)) {
    return ROLE_CAPABILITIES[key];
  }
  return NO_CAPABILITIES;
}

export function can(role, capability) {
  return getRoleCapabilities(role)[capability] === true;
}

/**
 * Assignee ids of a job, or null when the job carries no usable assignee data.
 * The v1 contract (39fac62c) does NOT expose assignees on JobSummary / GET /v1/jobs/:id yet (API dependency);
 * this reads `assignee_ids` (array of ids) or `assignees` (array of ids or {id}) when the API adds them.
 * Anything else (missing, not an array) is "unknown": callers must fail closed.
 */
export function jobAssigneeIds(job) {
  if (!job || typeof job !== "object") return null;
  const raw = Array.isArray(job.assignee_ids) ? job.assignee_ids : Array.isArray(job.assignees) ? job.assignees : null;
  if (!raw) return null;
  const ids = [];
  for (const a of raw) {
    const id = a && typeof a === "object" ? a.id : a;
    if (id === undefined || id === null || id === "") return null; // malformed entry: unknown
    ids.push(String(id));
  }
  return ids;
}

// A job is unassigned only when assignee data is PRESENT and EMPTY. Missing data is not "unassigned".
export function isUnassignedJob(job) {
  const ids = jobAssigneeIds(job);
  return ids !== null && ids.length === 0;
}

const OPEN_TO_START = new Set(["pending", "assigned", "scheduled"]);

/**
 * Whether this user may be OFFERED "Start Job" on this job, by role rules only (the API still decides).
 *  - the signed-in user is an assignee and the role may start/pause (technician, DSD driver, admin) -> yes
 *  - the job has NO assignees and the role may start unassigned jobs (Admin, Dispatch Manager) -> yes
 *  - anything else, including unknown role / missing user id / missing assignee data -> no (fail closed)
 * Overlaps with #25 (d2ca576, assignee-only Start); keep this helper as the role side when #25 merges.
 */
export function canStartJob({ role, job, userId } = {}) {
  const caps = getRoleCapabilities(role);
  if (!job || typeof job !== "object") return false;
  const status = String(job.status || "").toLowerCase();
  if (!OPEN_TO_START.has(status)) return false;
  const ids = jobAssigneeIds(job);
  if (ids === null) return false;
  if (ids.length === 0) return caps.startUnassignedJobs === true;
  if (userId === undefined || userId === null || userId === "") return false;
  return caps.startPauseJob === true && ids.includes(String(userId));
}
