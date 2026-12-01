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
]);

const none = () => Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, false]));
const all = () => Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, true]));
const freeze = (o) => Object.freeze(o);

// Technician / DSD Driver: job.view.assigned + job.update.assigned + attendance.clock + tracking.report.
const FIELD = freeze(all());

// Dispatch Manager (seed: job.view, job.create, job.assign, job.update, account.view, client.view,
// inventory.view, web.access). No attendance.clock / tracking.report -> clock and GPS would be 403.
// job.update is org-wide on the server, but the app is VIEW-ONLY for this role (see ROLE-MATRIX.md):
// the mobile job list is "assigned to me" and a Dispatch Manager is not assignable, and a status
// change on someone else's job moves the ASSIGNEE's work segment (timeEntries.onJobTransition).
const DISPATCH_MANAGER = freeze({ ...none(), viewJobs: true });

// Billing Manager (seed: invoice.view/create/update, account.view, job.view, estimate.view, web.access).
// job.view only: every job write, clock-in and GPS call would be 403.
const BILLING_MANAGER = freeze({ ...none(), viewJobs: true });

// Roles that existed before the Dispatch/Billing decision keep their current behaviour (unchanged).
const LEGACY_FULL = FIELD;

export const ROLE_CAPABILITIES = freeze({
  technician: FIELD,
  "dsd driver": FIELD,
  dispatchManager: DISPATCH_MANAGER,
  billingManager: BILLING_MANAGER,
  admin: freeze(all()),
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
