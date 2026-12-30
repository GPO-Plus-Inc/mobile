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
  "viewLineItems", // READ the job's line items and prices (GET /v1/jobs/:id/line-items); no add/edit/remove
  "editLineItems", // inventory / services / reports / invoices on a job (job.update)
  "notifyOnWay", // POST /v1/jobs/:id/notify-on-way
  "sendDocument", // POST /v1/send-document: email a completed job's service report (customer on file)
  "sendDocumentCustomAddress", // same route with body.to: office callers only (full job.update); assigned-only gets 403 RECIPIENT_OVERRIDE_NOT_ALLOWED
  "clockInOut", // POST /v1/clock-in|out, lunch/*, break/*, GET /v1/work-sessions
  "gpsTracking", // POST /v1/location, /v1/location-batches (+ background task)
  "listCompanyJobs", // job LIST shows every company job (GET /v1/jobs scope=company; API dependency)
  "startUnassignedJobs", // Start on a job with NO assignees (PUT /v1/jobs/:id in_progress; API logs the actor)
]);

const none = () => Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, false]));
const all = () => Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, true]));
const freeze = (o) => Object.freeze(o);

// Technician / DSD Driver: job.view.assigned + job.update.assigned + attendance.clock + tracking.report.
// sendDocument is on (job.update.assigned reaches POST /v1/send-document for their own jobs), but they may
// NEVER choose the recipient: the API answers 403 RECIPIENT_OVERRIDE_NOT_ALLOWED to any assigned-only caller
// that sends "to" (Prism apps/api/controller/documents/sendDocumentController.js:72). Customer on file only.
const FIELD = freeze({ ...all(), listCompanyJobs: false, startUnassignedJobs: false, sendDocumentCustomAddress: false });

// Dispatch Manager (seed: job.view, job.create, job.assign, job.update, account.view, client.view,
// inventory.view, web.access). No attendance.clock / tracking.report -> clock and GPS would be 403.
// FINAL RULE (Bryan, Dec 4): sees ALL company jobs, READ-ONLY (edits happen in the web admin). The only
// action open in the app is Start on UNASSIGNED jobs (job.update is org-wide on the server and an
// office Start has no clock-in requirement; the API logs the actor). Everything else stays off, except
// READ-ONLY line items with prices (Bryan, Dec 8: "Yes, Dispatch and Billing should see line-item prices too.").
// Item 80 (Dec 12): Dispatch may email a completed job's service report, to the customer on file or to another
// address (full job.update is office scope on POST /v1/send-document, sendDocumentController.js:72).
const DISPATCH_MANAGER = freeze({ ...none(), viewJobs: true, viewLineItems: true, listCompanyJobs: true, startUnassignedJobs: true, sendDocument: true, sendDocumentCustomAddress: true });

// Billing Manager (seed: invoice.view/create/update, account.view, job.view, estimate.view, web.access).
// Send report (Bryan, Dec 12 8:38 AM, via Grokbot): Billing may email a completed job's service report to the
// CUSTOMER ON FILE only, like Technician / DSD Driver. Never a typed address (sendDocumentCustomAddress stays off,
// so the app never sends "to"). Since API #105, send to the customer on file is allowed via Billing's org-wide
// job.view (config/routePermissions.js:196); a "to" override returns 403 RECIPIENT_OVERRIDE_NOT_ALLOWED.
// job.view only: every job write, clock-in and GPS call would be 403. READ-ONLY line items with prices
// (Bryan, Dec 8: "Yes, Dispatch and Billing should see line-item prices too."); GET line-items needs job.view.
const BILLING_MANAGER = freeze({ ...none(), viewJobs: true, viewLineItems: true, sendDocument: true });

// Legacy roles (QA Low, Dec 4): fail closed to VIEW-ONLY (assigned list, no actions) because nothing
// authorizes field actions for them:
//  - Sales Manager is an API seed role with job.view (+ client/estimate/account) but NO job.update(.assigned),
//    attendance.clock or tracking.report, so every field write, clock-in and GPS call would be 403.
//    Kept as staff (Home, Jobs, Settings) so existing users keep Sign out and Delete account.
// Office Dispatcher ("dispatcher" spellings) is NOT an API seed role (the manual's "Office dispatcher" is the
// seed Dispatch Manager), so it has no entry here: unknown role -> no capabilities -> lockout screen
// (Grokbot ruling, Dec 4). Never mapped to Dispatch Manager.
const LEGACY_VIEW_ONLY = freeze({ ...none(), viewJobs: true });
// Sales Manager (Bryan, via Grokbot, Dec 8: "Technicians and Sales can see line-item prices"): view-only like
// above, plus a READ-ONLY line-items section with prices. GET line-items needs job.view, which the seed
// Sales Manager has. Still no add / edit / remove (editLineItems stays off). Dispatch Manager and Billing
// Manager got the same read-only view on Dec 8 (see above).
// Send report (Bryan, Dec 12 8:38 AM): Sales Manager may email the report to the CUSTOMER ON FILE only, same as
// Billing above: allowed via job.view since API #105; no typed address (a "to" override returns 403).
const SALES_MANAGER = freeze({ ...LEGACY_VIEW_ONLY, viewLineItems: true, sendDocument: true });
// FIELD (technician / DSD) deliberately has startUnassignedJobs=false and listCompanyJobs=false.

export const ROLE_CAPABILITIES = freeze({
  technician: FIELD,
  "dsd driver": FIELD,
  dispatchManager: DISPATCH_MANAGER,
  billingManager: BILLING_MANAGER,
  // Admin: everything, plus Start on unassigned jobs. The LIST stays assigned-only (not company-wide) until
  // a decision says otherwise (flagged in ROLE-MATRIX.md).
  admin: freeze({ ...all(), listCompanyJobs: false }),
  // Super Admin: every capability; the API also allows the company-wide job list.
  "super admin": freeze(all()),
  // Warehouse Manager: the DSD Driver view and inventory actions.
  "warehouse manager": FIELD,
  "sales manager": SALES_MANAGER,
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
 * Prism API #44 (planned): every job object carries `assignee_ids: string[]` (user ids); [] = unassigned.
 * That is the ONLY field read. Missing, not an array, or any entry that is not a non-empty string means
 * "unknown": callers must fail closed.
 */
export function jobAssigneeIds(job) {
  if (!job || typeof job !== "object") return null;
  const raw = job.assignee_ids;
  if (!Array.isArray(raw)) return null;
  for (const id of raw) {
    if (typeof id !== "string" || id === "") return null; // malformed entry: unknown
  }
  return raw.slice();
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
  // Security #31 I3: trim + lowercase like normalizeJobStatus (getStatusActions); a non-string fails closed.
  const status = typeof job.status === "string" ? job.status.trim().toLowerCase() : "";
  if (!OPEN_TO_START.has(status)) return false;
  const ids = jobAssigneeIds(job);
  if (ids === null) return false;
  // Security R1: a missing user id fails closed on BOTH paths (unassigned and assignee).
  if (userId === undefined || userId === null || userId === "" || typeof userId === "object") return false;
  if (ids.length === 0) return caps.startUnassignedJobs === true;
  return caps.startPauseJob === true && ids.includes(String(userId));
}
