// Technician /v1 endpoints (OpenAPI contract v1). Every call goes through the
// bearer-aware apiClient, so there is no cookie or `auth.token` path.
// Each function returns { ok, status, data }. Errors are normalized to
// data.error (message string), data.errorCode, data.errorDetails.
import { apiClient, isAuthRequiredError } from "./index";
import { newIdempotencyKey } from "./client";
import { getApiBaseUrl, resolveApiUrl } from "./config";
import { assertUrlAllowedForEnvironment, isAbsoluteHttpUrl, isSameApiOrigin } from "./environments";
import { putUpload, isSameApiHost } from "./uploadPut";
import { customerReviewFields } from "@/utils/customerReview";
import { errorCodeOf } from "./errorCode";
import { buildDeliveryBody, buildLoadBody, buildReturnBody, DSD_MOVEMENTS_LIMIT } from "./dsd";
import { photosQueryString } from "@/utils/photosGallery";
import { normalizeRemovalsList, removalRequestBody } from "@/utils/removals";

export { errorCodeOf };
import {
  validatePhoto,
  validateSignature,
  normalizePhotoType,
} from "@/utils/uploadRules";
import { toBatteryMode } from "@/utils/locationBattery";

const WORK_ACTIONS = {
  clock_in: "/v1/clock-in",
  clock_out: "/v1/clock-out",
  start_lunch: "/v1/lunch/start",
  end_lunch: "/v1/lunch/end",
  start_break: "/v1/break/start",
  end_break: "/v1/break/end",
};

// Contract v1.2.1 rejects unknown request fields (400), so every body is built
// from the spec's field list only. Undefined/null values are dropped.
// Only these work actions accept deviceTime (#108). The server body is strict when OFFLINE_CLOCK_ENABLED
// is on (unknown keys are 400), so nothing else is ever added to these bodies.
export const CLOCK_DEVICE_TIME_ACTIONS = Object.freeze(["clock_in", "clock_out"]);

export const BODY_FIELDS = {
  workPoint: ["latitude", "longitude", "accuracy"],
  location: ["latitude", "longitude", "accuracy", "timestamp", "batteryMode", "jobId"],
  activity: ["activityType", "description", "metadata", "durationSeconds", "locationData"],
  lineItemCreate: ["barcode", "description", "inventoryItemId", "itemType", "quantity", "serviceId"],
  checklistItem: ["id", "is_completed"],
  accountDeletion: ["password", "confirm"],
};
export const CELL_ID_RE = /^r\d+c\d+$/;
export const CELL_STATUSES = ["pending", "done", "issue"];
export const MAX_CELL_NOTE = 500;

// A location point for the wire: spec fields only, and batteryMode always the
// contract string ("balanced" | "high" | "low", default "high" = normal mode), never a boolean.
export function locationPoint(p) {
  return { ...pickFields(p, BODY_FIELDS.location), batteryMode: toBatteryMode(p?.batteryMode) };
}

export function pickFields(obj, keys) {
  const out = {};
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null) out[k] = obj[k];
  }
  return out;
}

function dayRange(from, to) {
  const q = new URLSearchParams();
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  const str = q.toString();
  return str ? `?${str}` : "";
}

const jid = (id) => encodeURIComponent(String(id));
// DSD writes run a ledger transaction; allow more than the 8 s default before giving up (a retry reuses the key).
const DSD_WRITE_TIMEOUT_MS = 20000;

// details[].code: the mock says unknown_field, the real API still sends zod's
// unrecognized_keys until Security maps it. Accept both as "unknown_field".
// details[].path may be a string or a zod path array.
export function normalizeDetail(d) {
  if (!d || typeof d !== "object") return d;
  const code = d.code === "unrecognized_keys" ? "unknown_field" : d.code;
  const path = Array.isArray(d.path) ? d.path.join(".") : d.path;
  return { ...d, code, path };
}

// Error shapes: the single v1.2.6 envelope
// { error: { code, message, details: [{ code, path, message? }] } }
// (a top-level success:false / code / message may repeat it and is ignored), a
// plain string `error`, or the older { message, errors } body. Always yields
// data.error (message string), data.errorCode and data.errorDetails.
export function normalizeError(data) {
  if (!data || typeof data !== "object") return data;
  if (data.error && typeof data.error === "object") {
    const out = {
      ...data,
      error: data.error.message || data.error.code || "Request failed",
      errorCode: data.error.code,
      errorDetails: Array.isArray(data.error.details)
        ? data.error.details.map(normalizeDetail)
        : [],
    };
    // PM-41: completion refusals send error.details as an object, { missing: ["lines", ...] }.
    // Keep that list readable as data.missing (only string keys) after error is flattened.
    if (
      out.missing == null &&
      data.error.details &&
      typeof data.error.details === "object" &&
      !Array.isArray(data.error.details) &&
      Array.isArray(data.error.details.missing)
    ) {
      out.missing = data.error.details.missing.filter((k) => typeof k === "string");
    }
    // OPEN_JOBS_ASSIGNED (and similar) attach lists on the error object.
    // Hoist them so callers can still read them after `error` is flattened to a string.
    if (out.job_ids == null && data.error.job_ids != null) out.job_ids = data.error.job_ids;
    if (out.jobs == null && data.error.jobs != null) out.jobs = data.error.jobs;
    if (out.open_jobs_count == null && data.error.open_jobs_count != null) {
      out.open_jobs_count = data.error.open_jobs_count;
    }
    if (out.recurring_series_count == null && data.error.recurring_series_count != null) {
      out.recurring_series_count = data.error.recurring_series_count;
    }
    if (out.count == null && data.error.count != null) out.count = data.error.count;
    if (out.open_jobs == null && data.error.open_jobs != null) out.open_jobs = data.error.open_jobs;
    return out;
  }
  if (typeof data.error === "string") {
    // { error: "message", code: "JOB_CLOSED" }: keep the code readable as errorCode too.
    if (data.errorCode === undefined && typeof data.code === "string") return { ...data, errorCode: data.code };
    return data;
  }
  if (data.success === false && typeof data.message === "string") {
    return {
      ...data,
      error: data.message,
      errorCode: data.code,
      errorDetails: Array.isArray(data.errors) ? data.errors : [],
    };
  }
  // A bare { code, message } body is left as is (success bodies pass through here too);
  // classifiers read it with errorCodeOf(), which checks errorCode, code and error.code.
  return data;
}

// First non-blank string, as sent (no reformatting); otherwise null.
function firstEmailText(...values) {
  for (const v of values) if (typeof v === "string" && v.trim()) return v;
  return null;
}

// Spec job summary/detail -> the field names the screens already read.
export function adaptJob(job) {
  if (!job || typeof job !== "object") return job;
  const loc = job.service_location || {};
  const account = job.account || {};
  const contact = (account.contacts || [])[0] || {};
  const primary = account.primary_contact && typeof account.primary_contact === "object" ? account.primary_contact : {};
  const contactName = [contact.first_name, contact.last_name]
    .filter(Boolean)
    .join(" ");
  return {
    ...job,
    // actual_start/actual_end are null on older jobs; keep them null, never undefined.
    // job_type is the stored value (service or delivery); never assume "service".
    job_type: job.job_type ?? null,
    planogram_id: job.planogram_id ?? null,
    actual_start: job.actual_start ?? null,
    actual_end: job.actual_end ?? null,
    job_address: job.job_address ?? job.address ?? loc.address ?? null,
    job_city: job.job_city ?? job.city ?? loc.city ?? null,
    job_state: job.job_state ?? job.state ?? loc.state ?? null,
    job_zip: job.job_zip ?? job.zip ?? loc.zip ?? null,
    client_id: job.client_id ?? account.id ?? loc.account_id ?? null,
    client_name:
      job.client_name ??
      account.name ??
      job.location_name ??
      loc.location_name ??
      null,
    client_phone: job.client_phone ?? contact.phone ?? null,
    // QA F-1 on API #112: GET /v1/jobs/:id sends service_location.email and account.primary_contact.email (already
    // masked server-side, j***@domain, for Technician and DSD Driver). Server order: location first, then the
    // primary contact; the legacy flat client_email and account.contacts[0].email are last fallbacks only.
    client_email: firstEmailText(loc.email, primary.email, job.client_email, contact.email),
    client_contact_name: contactName || null,
    access_notes: loc.notes ?? null,
  };
}

// Integration failures (v1.2.2): 409 NOT_CONFIGURED / NOT_CONNECTED are not
// retryable and show the server's message; 502 UPSTREAM_ERROR is retryable
// with a friendly message. Returns { message, retryable }.
export function describeFailure(result, what = "that") {
  const status = result?.status;
  const code = errorCodeOf(result);
  const server = result?.data?.error;
  if (
    status === 409 &&
    /^(INTEGRATION_)?NOT_(CONFIGURED|CONNECTED)$/.test(String(code))
  ) {
    return { message: server || "This isn't set up yet.", retryable: false };
  }
  if (status === 502 || /^(INTEGRATION_)?UPSTREAM_ERROR$/.test(String(code))) {
    return {
      message: `We couldn't reach the service for ${what} right now. Please try again in a moment.`,
      retryable: true,
    };
  }
  if (status === 429 || status >= 500 || status === 0) {
    return { message: server || "Something went wrong. Please try again.", retryable: true };
  }
  return { message: server || "Request failed", retryable: false };
}

// v1.2.7 document list items: { id, status, number, created_at, total: {amount,currency}|null,
// pdf_url }. The old screens read report_number / invoice_number / created_at / total, so
// map to those. The id-derived number is only a fallback when `number` is null.
const shortId = (id) => String(id || "").slice(-6).toUpperCase();
export function adaptDocuments(list, kind) {
  return (list?.documents || []).map((d) => {
    const fallback = kind === "invoice" ? `INV-${shortId(d.id)}` : `SR-${shortId(d.id)}`;
    const number = d.number ?? fallback;
    const amount = d.total?.amount;
    return {
      ...d,
      ...(kind === "invoice"
        ? { invoice_number: number }
        : { report_number: number }),
      created_at: d.created_at ?? null,
      total: amount != null ? Number(amount) : null,
      currency: d.total?.currency ?? null,
      pdf_url: d.pdf_url ?? null,
    };
  });
}

export function adaptActivity(a) {
  if (!a || typeof a !== "object") return a;
  return {
    ...a,
    activity_type: a.activity_type ?? a.activityType,
    timestamp_occurred: a.timestamp_occurred ?? a.at,
    user_name: a.user_name ?? a.actor_name,
  };
}

// Reads accept both shapes: W&D job documents (`_id`, `isCompleted`) and the
// technician contract (`id`, `is_completed`). Until W&D #20 v2, API D6 may
// return a positional id such as ci0_deadbeef; echo it exactly, no format check.
export function checklistItemsOf(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.items)) return payload.items;
  if (Array.isArray(payload.checklist)) return payload.checklist;
  if (payload.data && payload.data !== payload) return checklistItemsOf(payload.data);
  return [];
}

export function adaptChecklistItem(item) {
  if (!item || typeof item !== "object") return item;
  const id = item._id ?? item.id;
  const completed =
    item.completed === true ||
    item.isCompleted === true ||
    item.is_completed === true;
  const out = { ...item, completed };
  if (id !== undefined && id !== null && id !== "") {
    out._id = id;
    out.id = id;
  }
  if (item.required === true || item.required === false) out.required = item.required;
  else if (Object.prototype.hasOwnProperty.call(out, "required")) delete out.required;
  return out;
}

export function adaptChecklist(checklist) {
  const items = checklistItemsOf(checklist).map(adaptChecklistItem);
  // Keep extra fields on a { items } envelope; a job document (checklist: [])
  // must not be spread into the screen's checklist state.
  if (
    checklist &&
    typeof checklist === "object" &&
    !Array.isArray(checklist) &&
    Array.isArray(checklist.items) &&
    !Array.isArray(checklist.checklist)
  ) {
    return { ...checklist, items };
  }
  return { items };
}

// Server id from a GET item: `id`, or `_id` if that is what GET returned.
// Returned unchanged (no trim, no case-fold). A non-string value (for example
// an ObjectId) is stringified so the JSON body can carry it.
export function checklistItemServerId(item) {
  if (!item || typeof item !== "object") return undefined;
  const id = item._id ?? item.id;
  if (id === undefined || id === null || id === "") return undefined;
  return typeof id === "string" ? id : String(id);
}

// Technician write body for PUT /v1/jobs/:jobId/checklist.
// Ruling (Security / API): { items: [{ id, is_completed }] } and nothing else.
// Items with no server id are dropped. Ids are byte-exact as GET returned them.
export function checklistBody(items) {
  return {
    items: (items || []).flatMap((item) => {
      const id = checklistItemServerId(item);
      if (id === undefined) return [];
      const flag =
        item && item.completed !== undefined
          ? item.completed
          : item && item.isCompleted !== undefined
            ? item.isCompleted
            : item && item.is_completed;
      return [{ id, is_completed: flag === true }];
    }),
  };
}

// Flip the item whose server id equals itemId. Sections and id-less rows are
// left unchanged. Matching is exact (no case-fold).
export function toggleChecklistItemsById(items, itemId) {
  if (!Array.isArray(items) || itemId === undefined || itemId === null || itemId === "") {
    return items;
  }
  return items.map((entry) => {
    const id = checklistItemServerId(entry);
    if (id === undefined || id !== itemId) return entry;
    if (entry && entry.type === "section") return entry;
    return { ...entry, completed: !entry.completed };
  });
}

const CHECKLIST_STALE_409 = new Set([
  "CHECKLIST_CHANGED",
  "JOB_CONFLICT",
  "COMPLETION_CONFLICT",
]);

// Prism API #44 v3 (1.2.11): PUT /v1/jobs/{id}/checklist on a Completed or Cancelled job is
// 409 JOB_CLOSED for every body. It replaces 409 JOB_CANCELLED and 422
// COMPLETION_REQUIREMENTS_UNMET (Completed un-tick). JOB_CANCELLED is still read as the same
// thing so an older server behaves the same. Final: refetch, read-only, never retried or replayed.
const CHECKLIST_CLOSED_409 = new Set(["JOB_CLOSED", "JOB_CANCELLED"]);

export function isChecklistJobClosed(result) {
  if (!result || result.ok) return false;
  return result.status === 409 && CHECKLIST_CLOSED_409.has(errorCodeOf(result));
}

// 403 FORBIDDEN on a checklist write: the role is view-only here (Dispatch Manager).
// Final: read-only, never retried or replayed.
export function isChecklistForbidden(result) {
  return !!result && !result.ok && result.status === 403;
}

// A replayed or live write the server will never accept (closed job or view-only role).
export function isChecklistReadOnlyRefusal(result) {
  return isChecklistJobClosed(result) || isChecklistForbidden(result);
}

export function isChecklistWriteConflict(result) {
  if (!result || result.ok) return false;
  const code = errorCodeOf(result);
  if (result.status === 400 && code === "CHECKLIST_REQUIRED_IMMUTABLE") return true;
  if (result.status === 409 && CHECKLIST_STALE_409.has(code)) return true;
  return false;
}

// Job statuses whose checklist the server will no longer accept writes for.
export function isJobClosedStatus(status) {
  const s = String(status || "").toLowerCase();
  return s === "completed" || s === "cancelled" || s === "canceled";
}

export function checklistConflictMessage(result) {
  const code = errorCodeOf(result);
  if (code === "CHECKLIST_REQUIRED_IMMUTABLE") {
    return "The checklist couldn't be saved because it didn't match the server. We've refreshed it. Please try again.";
  }
  return "This job changed since it was last loaded. We've refreshed the checklist. Please try again.";
}

export function checklistReadOnlyMessage(result) {
  return isChecklistForbidden(result)
    ? "You don't have permission to change this checklist."
    : "This job is closed, so its checklist can't be changed. It has been refreshed.";
}

// One PUT, and on a 400/409 conflict or a closed job one refetch. Never retries the write.
// closed: 409 JOB_CLOSED (refetched). forbidden: 403 (no refetch, nothing changed).
export async function putChecklistAndRecover(api, jobId, items) {
  const result = await api.putChecklist(jobId, items);
  const closed = isChecklistJobClosed(result);
  const forbidden = isChecklistForbidden(result);
  if (!closed && !isChecklistWriteConflict(result)) {
    return { result, conflict: false, closed: false, forbidden, refreshed: null };
  }
  let refreshed = null;
  try {
    refreshed = await api.getJob(jobId);
  } catch {
    refreshed = null;
  }
  return { result, conflict: !closed, closed, forbidden: false, refreshed };
}

// Retry-After as seconds (number or HTTP date), or null.
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (Number.isFinite(n)) return Math.max(0, n);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - now) / 1000)) : null;
}

// ---------------------------------------------------------------------------
// Account deletion (in-app, Apple 5.1.1(v) / Google Play). SETTLED CONTRACT
// (Prism Security's version, agreed by Prism API and Grokbot, Dec 1 2026).
// Aligned with Prism API `apps/api/docs/account-deletion.md` (branch
// api/account-deletion, 90cbd1a). Keep this block and
// __fixtures__/account-deletion-contract.js in step.
//
//   POST /v1/me/account-deletion
//   Auth:    Authorization: Bearer <access token> (or the web auth_token cookie).
//            Self only; the client never sends a user id or organization.
//   Headers: Content-Type: application/json
//            Idempotency-Key: 8-128 chars of A-Za-z0-9._:- (a UUID matches).
//            One key per deletion attempt; the app reuses it only when the
//            outcome of a request is unknown (network error, timeout, 5xx)
//            and uses a new key after any real answer.
//   Body:    { "password": "<current password>", "confirm": "DELETE" }
//            Nothing else is sent (unknown keys are 400). The password is only
//            ever in this body: never in the URL, a header, the Idempotency-Key,
//            logs or crash reports. Server: hash only { confirm } for
//            idempotency, never the password.
//   200:     { "deleted": true, "completed_at": "<ISO 8601>", "retained": [
//              "Job and service records (pseudonymized)",
//              "Payroll and time records (pseudonymized)",
//              "Inventory ledger (pseudonymized)",
//              "Deletion record" ] }
//            Deletion is complete. `retained` is that fixed list of category
//            names. The in-app UI does not render these strings (it uses its
//            own copy, which must never say "anonymous" or "anonymized").
//            Once the purge has finished, a replay of the same Idempotency-Key
//            (and the same access token) returns this same 200, answered
//            before the auth gate even after sessions were revoked. The app
//            also accepts { "status": "deleted", "deleted_at" }.
//   202:     { "deleted": false, "status": "deletion_in_progress",
//              "code": "deletion_in_progress", "request_id": "<id>" }
//            Accepted: the account is locked and all sessions are revoked, and
//            the reconciler finishes the purge. The app treats it as success,
//            ignores request_id, wipes the device, and says deletion is being
//            completed. Still irreversible. A replay while the purge runs
//            returns the same 202.
//   Errors use { "success": false, "error": { "code", "message", ... } }.
//   The app reads body.error.code or body.code (normalizeError hoists
//   error.code to errorCode, and hoists open_jobs_count /
//   recurring_series_count from the error object).
//     422 REAUTH_FAILED      wrong password (NEVER 401 or 403, because the app
//                            signs out on any 401). Shown inline; can retry.
//     400 INVALID_REQUEST    bad body (confirm is not "DELETE", unknown field)
//                            or a bad Idempotency-Key.
//     403 SYSTEM_USER        a system account that can never be deleted.
//     409 LAST_ADMIN         caller is the only active admin of the organization.
//     409 REAUTH_UNAVAILABLE the account has no usable password (SSO). In-app
//                            only; the user is pointed to their company admin.
//     409 OPEN_JOBS_ASSIGNED the caller still has open jobs or recurring series
//                            assigned (open = Pending, Assigned or In Progress).
//                            Nothing is deleted. Body:
//                              { success: false, error: { code: "OPEN_JOBS_ASSIGNED",
//                                message, open_jobs_count, recurring_series_count } }
//                            The app shows a count-only message (no job list).
//     429 RATE_LIMITED       too many attempts. Headers: Retry-After (seconds),
//                            RateLimit, RateLimit-Policy. The app reads Retry-After.
//     401                    generic Unauthorized, and may have no error.code.
//                            Classification is by HTTP status only, not a code:
//                            a fresh attempt is the session-expired path; a
//                            RETRY (same key after timeout / network / 5xx) is
//                            "probably deleted" when the replay layer did not
//                            return 200/202 (Mobile M4b).
//     5xx                    retry later with the same Idempotency-Key.
//   Retries are sent with noRefreshOn401, so a 401 never triggers a token
//   refresh or the global forced sign-out. Network error / timeout (no
//   response): outcome unknown, retry with the same key.
//
//   HEAD /v1/me returns 200 with no body when the token is fresh, or 401 when
//   it is not. The delete screen uses this as a pre-flight on a fresh attempt.
// ---------------------------------------------------------------------------
export const ACCOUNT_DELETION_PATH = "/v1/me/account-deletion";
export const ACCOUNT_DELETION_CONFIRM_WORD = "DELETE";
export const ACCOUNT_DELETION_TIMEOUT_MS = 30000;

// S3 / #54 L-1: CSPRNG helpers live in utils/secureRandom.js (shared with api/client.js); re-exported here so
// existing imports keep working.
import { CSPRNG_UNAVAILABLE, CsprngUnavailableError, newDeletionIdempotencyKey } from "../utils/secureRandom";
export { CSPRNG_UNAVAILABLE, CsprngUnavailableError, newDeletionIdempotencyKey };

// #108: one CSPRNG UUID v4 per clock tap (plain JS, no native module). A UUID matches the server's
// Idempotency-Key rule (8-128 chars of A-Z a-z 0-9 . _ : -).
export function newClockIdempotencyKey() {
  return newDeletionIdempotencyKey();
}

export const ACCOUNT_DELETION_MESSAGES = Object.freeze({
  wrongPassword: "That password is incorrect. Check it and try again.",
  lastAdmin:
    "You're the only admin for your company. Make someone else an admin first, then delete your account.",
  ssoUnavailable:
    "Deleting an account that signs in with single sign-on isn't available in the app yet. Ask your company admin to delete it for you.",
  openJobsFallback:
    "You have open jobs or recurring series. Ask your admin to reassign them first.",
  openJobsAsk: "Ask your admin to reassign them first.",
  systemUser: "This account can't be deleted in the app.",
  tooManyAttempts: "Too many attempts. Wait a few minutes and try again.",
  offline: "You're offline. Connect to the internet to delete your account.",
  networkLost:
    "The connection dropped, so we can't tell if your account was deleted. Check your connection and tap Delete again.",
  sessionEnded: "Your session ended. Sign in again to delete your account.",
  server: "We couldn't delete your account right now. Please try again in a moment.",
  generic: "We couldn't delete your account. Please try again.",
});

// Success body -> "deleted" | "in_progress". 202, or a body saying the purge is
// still running, is in_progress; any other 2xx is deleted.
export function describeAccountDeletionSuccess(result) {
  const code = String(result?.data?.code ?? "").toLowerCase();
  const status = String(result?.data?.status ?? "").toLowerCase();
  if (
    result?.status === 202 ||
    code === "deletion_in_progress" ||
    status === "pending" ||
    status === "deletion_in_progress"
  ) {
    return "in_progress";
  }
  return "deleted";
}

export function accountDeletionCompletedAt(result) {
  const v = result?.data?.completed_at ?? result?.data?.deleted_at;
  return typeof v === "string" ? v : "";
}

// Maps a deleteMyAccount() result to { kind, message, retryable, retryAfter }.
// kind: "ok" | "wrong_password" | "last_admin" | "sso_unavailable" |
//       "open_jobs" | "system_user" | "rate_limited" | "offline" | "session_ended" |
//       "probably_done" | "server" | "unknown".
// `retryable` means "outcome unknown: retry with the same
// Idempotency-Key"; after any other failure the caller must use a new key.
// `isRetry` is true when this request reused the key of an earlier attempt whose
// outcome was unknown; a 401 then means "probably done".

// Pull open-job ids (and optional title / scheduled_at) out of a 409
// OPEN_JOBS_ASSIGNED body. Looks at error.job_ids, error.jobs, and the same
// fields at the top level, because normalizeError hoists them and a server
// might send either shape. Dedupes by id and ignores junk.

function readCount(source, keys) {
  if (!source || typeof source !== "object") return null;
  for (const key of keys) {
    const n = Number(source[key]);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

// Final contract: counts only. Open means Pending, Assigned or In Progress.
export function parseOpenJobsCounts(data) {
  const rawError = data?.error && typeof data.error === "object" ? data.error : {};
  const sources = [data, rawError];
  const keysJobs = ["open_jobs_count", "openJobsCount", "open_jobs", "count"];
  const keysSeries = ["recurring_series_count", "recurringSeriesCount"];
  let jobs = null;
  let series = null;
  for (const src of sources) {
    if (jobs == null) jobs = readCount(src, keysJobs);
    if (series == null) series = readCount(src, keysSeries);
  }
  return { openJobsCount: jobs, recurringSeriesCount: series };
}

export function describeOpenJobsAssignedMessage(data) {
  const { openJobsCount: n, recurringSeriesCount: m } = parseOpenJobsCounts(data);
  const hasN = typeof n === "number" && n > 0;
  const hasM = typeof m === "number" && m > 0;
  if (!hasN && !hasM) {
    return ACCOUNT_DELETION_MESSAGES.openJobsFallback;
  }
  const parts = [];
  if (hasN) parts.push(n === 1 ? "1 open job" : `${n} open jobs`);
  if (hasM) parts.push(m === 1 ? "1 recurring series" : `${m} recurring series`);
  if (parts.length === 2) {
    return `You have ${parts[0]} and ${parts[1]}. ${ACCOUNT_DELETION_MESSAGES.openJobsAsk}`;
  }
  return `You have ${parts[0]}. ${ACCOUNT_DELETION_MESSAGES.openJobsAsk}`;
}

export function describeAccountDeletionFailure(result, { isRetry = false } = {}) {
  const m = ACCOUNT_DELETION_MESSAGES;
  if (result?.ok) return { kind: "ok", message: "", retryable: false };
  const status = result?.status;
  const code = String(errorCodeOf(result) || "");
  if (status === 0 || status == null) {
    return { kind: "offline", message: m.networkLost, retryable: true };
  }
  if (status === 401) {
    if (isRetry) return { kind: "probably_done", message: "", retryable: false };
    return { kind: "session_ended", message: m.sessionEnded, retryable: false };
  }
  if (status === 422 && code === "REAUTH_FAILED") {
    return { kind: "wrong_password", message: m.wrongPassword, retryable: false };
  }
  if (status === 409 && code === "LAST_ADMIN") {
    return { kind: "last_admin", message: m.lastAdmin, retryable: false };
  }
  if (status === 409 && code === "REAUTH_UNAVAILABLE") {
    return { kind: "sso_unavailable", message: m.ssoUnavailable, retryable: false };
  }
  if (status === 409 && code === "OPEN_JOBS_ASSIGNED") {
    return {
      kind: "open_jobs",
      message: describeOpenJobsAssignedMessage(result?.data),
      retryable: false,
    };
  }
  if (status === 403 && code === "SYSTEM_USER") {
    return { kind: "system_user", message: m.systemUser, retryable: false };
  }
  if (status === 429) {
    return {
      kind: "rate_limited",
      message: m.tooManyAttempts,
      retryable: false,
      retryAfter: result?.retryAfter ?? null,
    };
  }
  if (status >= 500) {
    return { kind: "server", message: m.server, retryable: true };
  }
  return { kind: "unknown", message: m.generic, retryable: false };
}

export function createV1Api(
  request = (path, init) => apiClient.request(path, init),
) {
  async function call(
    path,
    {
      method = "GET",
      body,
      idempotent,
      idempotencyKey,
      timeout = 8000,
      headers = {},
      noRefreshOn401,
    } = {},
  ) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const finalHeaders = { ...headers };
    const mutating = method !== "GET" && method !== "HEAD";
    if (body !== undefined) finalHeaders["Content-Type"] = "application/json";
    // A caller-supplied key (queued replays) is reused verbatim so a replay
    // cannot double-apply.
    if (idempotencyKey) finalHeaders["Idempotency-Key"] = idempotencyKey;
    else if (idempotent ?? mutating)
      finalHeaders["Idempotency-Key"] = newIdempotencyKey();
    if (isAbsoluteHttpUrl(path)) {
      assertUrlAllowedForEnvironment(path);
      const base = getApiBaseUrl();
      if (!isSameApiOrigin(path, base)) {
        clearTimeout(timer);
        throw new Error("Refusing to call a different origin");
      }
    }
    try {
      const res = await request(path, {
        method,
        headers: finalHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        ...(noRefreshOn401 ? { noRefreshOn401: true } : {}),
      });
      const text = res.status === 204 ? "" : await res.text();
      let data;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      return {
        ok: res.ok,
        status: res.status,
        data: normalizeError(data),
        retryAfter: parseRetryAfter(res.headers?.get?.("Retry-After")),
      };
    } catch (error) {
      if (isAuthRequiredError(error)) {
        return {
          ok: false,
          status: 401,
          data: { error: "Sign in required", errorCode: "UNAUTHENTICATED" },
        };
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  const api = {
    call,

    // --- clock in/out, work-session status
    getWorkStatus: () => call("/v1/work-sessions"),
    // Prism API #108 (offline clock, main 3affcda6, docs/offline-clock.md): clock-in / clock-out take an
    // optional body deviceTime (ISO-8601 with a zone, or epoch ms) and an optional Idempotency-Key header.
    // Callers pass { idempotencyKey, deviceTime } from utils/clockAttempt.js so every retry of one tap sends
    // the same key and the same tap time. Without them the call is exactly as before (fresh key per call,
    // no deviceTime). deviceTime is only sent on clock-in / clock-out: lunch and break bodies stay empty.
    workAction(action, point, { idempotencyKey, deviceTime } = {}) {
      const path = WORK_ACTIONS[action];
      if (!path) throw new Error(`Unknown work action: ${action}`);
      const body = point ? pickFields(point, BODY_FIELDS.workPoint) : {};
      if (deviceTime && CLOCK_DEVICE_TIME_ACTIONS.includes(action)) body.deviceTime = deviceTime;
      return call(path, {
        method: "POST",
        body: Object.keys(body).length ? body : undefined,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
    },

    // --- jobs
    async listJobs({ date = "today", limit = 25, offset = 0, role } = {}) {
      const q = new URLSearchParams({
        date,
        limit: String(limit),
        offset: String(offset),
      });
      if (role) q.set("role", role);
      const r = await call(`/v1/jobs?${q}`);
      if (r.ok)
        r.data = {
          ...r.data,
          jobs: (r.data.jobs || []).map(adaptJob),
          hasMore: !!r.data.hasMore,
        };
      return r;
    },
    // Prism API #44 (planned, not yet on the server): GET /v1/jobs?scope=company&date=all lists every job in
    // the caller's org for Admin and Dispatch Manager, paged like listJobs (limit/offset/hasMore); other roles
    // get 403 SCOPE_NOT_ALLOWED. This is the ONE place the "all company jobs" request lives. The caller
    // (useJobs.fetchJobsPage) falls back to listJobs (assigned only) on 400/403/422.
    async listCompanyJobs({ date = "all", limit = 25, offset = 0 } = {}) {
      const q = new URLSearchParams({
        scope: "company",
        date,
        limit: String(limit),
        offset: String(offset),
      });
      const r = await call(`/v1/jobs?${q}`);
      if (r.ok)
        r.data = {
          ...r.data,
          jobs: (r.data.jobs || []).map(adaptJob),
          hasMore: !!r.data.hasMore,
        };
      return r;
    },
    async getJob(id) {
      const r = await call(`/v1/jobs/${jid(id)}`);
      if (!r.ok) return r;
      const d = r.data;
      return {
        ...r,
        data: {
          job: adaptJob(d),
          checklist: adaptChecklist(d.checklist),
          attachments: d.attachments || [],
          signatures: d.signature ? [d.signature] : [],
          timeEntry: d.time_entry || null,
          lineItems: d.line_items || [],
          proof: d.proof || null,
          // v1.2.4/1.2.5 optional extras (web fields); absent on older servers.
          timeline: d.timeline || [],
          // Device Farm vc7 fix: the job's activity list (mobile shape: id, activityType, description, at,
          // actor_name) rides in the same response. The timeline reads it; no separate activity-log GET.
          activity: Array.isArray(d.activity) ? d.activity.map(adaptActivity) : null,
          timelineComplete: d.timeline_complete ?? null,
          statusLabel: d.status_label ?? null,
        },
      };
    },
    // opts.idempotencyKey: a queued replay reuses the op's key (fixed fields last).
    completeJob: (id, opts = {}) =>
      call(`/v1/jobs/${jid(id)}/complete`, { ...opts, method: "POST" }),
    // `completed` goes to /complete so server-side proof checks cannot be skipped.
    // "No inventory required" (PM-41): only a strict boolean true is sent, as
    // { no_inventory_required: true } on POST /v1/jobs/:id/complete. Unchecked: no body, exactly as before.
    updateJobStatus(id, { status, actual_start, actual_end, notes, no_inventory_required }, opts = {}) {
      if (status === "completed") {
        if (no_inventory_required === true) {
          return call(`/v1/jobs/${jid(id)}/complete`, { ...opts, method: "POST", body: { no_inventory_required: true } });
        }
        return api.completeJob(id, opts);
      }
      const body = { status };
      if (actual_start !== undefined) body.actual_start = actual_start;
      if (actual_end !== undefined) body.actual_end = actual_end;
      if (notes !== undefined) body.notes = notes;
      return call(`/v1/jobs/${jid(id)}`, { method: "PUT", body, ...opts });
    },

    // Offline status queue replay (flag-gated, Security ruling Dec 12): the action's stored key, and the
    // device time ONLY as occurredAt. Never actual_start / actual_end or a completion time from the device (#127).
    // occurredAt is left out entirely when absent (the API #120 too_old / in_future re-send).
    // PR #73 L-1: no_inventory_required: true (strict) is replayed with a queued completion, as online.
    replayJobStatus(id, { status, occurredAt, no_inventory_required }, opts = {}) {
      const when = occurredAt == null ? {} : { occurredAt };
      if (status === "completed") {
        const override = no_inventory_required === true ? { no_inventory_required: true } : {};
        return call(`/v1/jobs/${jid(id)}/complete`, { ...opts, method: "POST", body: { ...when, ...override } });
      }
      return call(`/v1/jobs/${jid(id)}`, { ...opts, method: "PUT", body: { status, ...when } });
    },

    // --- proof of work
    // GET/POST /v1/jobs/:id/time-tracking are not served (API 1.2.9+): the job timer is local-only
    // (useTimeTracking) and there is no getTimeTracking / timerAction client call.
    async getChecklist(jobId) {
      const r = await call(`/v1/jobs/${jid(jobId)}/checklist`);
      if (r.ok) r.data = adaptChecklist(r.data);
      return r;
    },
    async putChecklist(jobId, items, opts = {}) {
      // Technician route: PUT /v1/jobs/:jobId/checklist with
      // { items: [{ id, is_completed }] }. Idempotency-Key comes from call()
      // (or opts.idempotencyKey on queue replay).
      // Fixed fields last: opts (idempotencyKey, signal) can never replace the method or body.
      const r = await call(`/v1/jobs/${jid(jobId)}/checklist`, {
        ...opts,
        method: "PUT",
        body: checklistBody(items),
      });
      if (r.ok) {
        const payload = r.data && r.data.data !== undefined ? r.data.data : r.data;
        r.data = adaptChecklist(payload);
      }
      return r;
    },
    listAttachments: (jobId) => call(`/v1/jobs/${jid(jobId)}/attachments`),
    // v1.2: send storage_key from the presign grant (file_url is still accepted).
    createAttachment: (
      jobId,
      { storage_key, file_url, caption, purpose },
      opts = {},
    ) =>
      call(`/v1/jobs/${jid(jobId)}/attachments`, {
        ...opts,
        method: "POST",
        body: {
          ...(storage_key ? { storage_key } : { file_url }),
          file_type: "image",
          ...(caption ? { caption } : {}),
          ...(purpose ? { purpose } : {}),
        },
      }),
    listSignatures: (jobId) => call(`/v1/jobs/${jid(jobId)}/signatures`),
    // v1.2: storage_key replaces signature_url; signer_name is optional; kind is
    // job_completion (default) or proof_of_delivery.
    createSignature: (
      jobId,
      { storage_key, signature_url, signer_name, kind, customerRating, customerFeedback },
      opts = {},
    ) =>
      call(`/v1/jobs/${jid(jobId)}/signatures`, {
        method: "POST",
        body: {
          ...(storage_key ? { storage_key } : { signature_url }),
          ...(signer_name ? { signer_name } : {}),
          ...(kind ? { kind } : {}),
          // Optional Customer Review (SPEC.md): only a valid 1..5 rating and non-blank
          // trimmed feedback (<= 2000 chars) are sent; skipped fields are left out.
          ...customerReviewFields({ customerRating, customerFeedback }),
        },
        ...opts,
      }),
    // v1.2 read-only helpers for the DSD delivery flow (no UI yet).
    getProof: (jobId) => call(`/v1/jobs/${jid(jobId)}/proof`),
    listDeliveryLines: (jobId) =>
      call(`/v1/jobs/${jid(jobId)}/delivery-lines`),
    presignUpload: (jobId, { contentType, byteSize, purpose }, opts = {}) =>
      call(`/v1/jobs/${jid(jobId)}/uploads`, {
        ...opts,
        method: "POST",
        body: { content_type: contentType, byte_size: byteSize, purpose },
      }),

    // Presign -> PUT bytes to the grant (no bearer) -> caller confirms with createAttachment/createSignature.
    async uploadJobFile(
      jobId,
      { blob, contentType, purpose },
      putImpl = putUpload,
    ) {
      // Reject locally before any request (v1.2 limits).
      const bad =
        purpose === "signature"
          ? validateSignature({ size: blob.size, contentType })
          : validatePhoto({ size: blob.size, contentType });
      if (bad) return { ok: false, error: bad };
      if (purpose !== "signature") contentType = normalizePhotoType(contentType);
      let grant;
      try {
        grant = await api.presignUpload(jobId, {
          contentType,
          byteSize: blob.size,
          purpose,
        });
      } catch (error) {
        // Network failure or timeout: no HTTP answer. Mark it so callers can queue offline.
        return {
          ok: false,
          status: 0,
          network: true,
          error: "Upload was refused",
        };
      }
      if (!grant.ok)
        return {
          ok: false,
          status: grant.status,
          ...(grant.status === 0 ? { network: true } : {}),
          error: grant.data?.error || "Upload was refused",
        };
      const {
        upload_url,
        method = "PUT",
        headers = {},
        file_url,
        storage_key,
      } = grant.data;
      const put = await putImpl(upload_url, { method, headers, body: blob });
      if (!put.ok) {
        // Show the server's message (for example "Signatures must be PNG.").
        let message;
        try {
          const j = JSON.parse(await put.text());
          message = j?.error?.message || (typeof j?.error === "string" ? j.error : undefined);
        } catch {}
        return {
          ok: false,
          status: put.status,
          error: message || `Upload failed [${put.status}]`,
        };
      }
      return { ok: true, url: file_url, storageKey: storage_key };
    },

    // --- time entries (v1.2.4). from/to are org-local days (max 31, default last 7).
    getJobTimeEntries: (jobId, { from, to } = {}) =>
      call(`/v1/jobs/${jid(jobId)}/time-entries${dayRange(from, to)}`),
    getUserTimeEntries: (userId, { from, to } = {}) =>
      call(`/v1/users/${jid(userId)}/time-entries${dayRange(from, to)}`),

    // --- GPS (accepted only while clocked in).
    // postLocationBatch is the route the app uses: 409 NOT_CLOCKED_IN, 401 for a user who is
    // no longer Active, Idempotency-Key required. postLocation (legacy /v1/location: 400
    // "User not clocked in", no code) is kept for the API surface only; nothing calls it.
    postLocation(point, opts = {}) {
      const body = locationPoint(point);
      return call("/v1/location", { method: "POST", body, ...opts });
    },
    postLocationBatch: (points, opts = {}) =>
      call("/v1/location-batches", {
        method: "POST",
        body: {
          points: (points || []).map(locationPoint),
        },
        ...opts,
      }),

    // --- activity log (spec page { activities, total }; aliases keep
    // ActivityTimeline working)
    async listActivity(jobId, { limit = 20, offset = 0 } = {}) {
      const r = await call(
        `/v1/jobs/${jid(jobId)}/activity-log?limit=${limit}&offset=${offset}`,
      );
      if (r.ok) {
        const activities = (r.data.activities || []).map(adaptActivity);
        const total = Number.isFinite(r.data.total)
          ? r.data.total
          : offset + activities.length;
        r.data = {
          activities,
          totalCount: total,
          hasMore: offset + activities.length < total,
        };
      }
      return r;
    },
    async createActivity(jobId, body, opts = {}) {
      const r = await call(`/v1/jobs/${jid(jobId)}/activity-log`, {
        method: "POST",
        body: pickFields(body, BODY_FIELDS.activity),
        ...opts,
      });
      if (r.ok && r.data.activity) {
        r.data = { ...r.data, activity: adaptActivity(r.data.activity) };
      }
      return r;
    },

    // --- documents, services, notifications, branding, planograms (thin v1 reads)
    async listServiceReports(jobId) {
      const r = await call(`/v1/jobs/${jid(jobId)}/service-reports`);
      if (r.ok) r.data = { ...r.data, reports: adaptDocuments(r.data, "report") };
      return r;
    },
    // GET /v1/jobs/:id/invoices, POST /v1/jobs/:id/invoice and POST /v1/jobs/:id/service-report are not
    // served (404): there is no listInvoices / createDocument client call. A completed job's service report
    // is read here; its signed pdf_url is the only way to open it.
    listServices: () => call("/v1/services"),
    getNotificationSettings: () => call("/v1/admin/notifications"),
    // Optional strict snake_case body (v1.2.7). estimated_arrival: ISO 8601 with a zone,
    // in the future, within 24 h. template_key: on_my_way | running_late. Free text is
    // not supported.
    notifyOnWay(jobId, fields = {}, opts = {}) {
      const body = pickFields(fields, ["estimated_arrival", "template_key"]);
      return call(`/v1/jobs/${jid(jobId)}/notify-on-way`, {
        method: "POST",
        ...(Object.keys(body).length ? { body } : {}),
        ...opts,
      });
    },
    getOrganization: () => call("/v1/organization"),
    // channel is email only in v1. documentId is the JOB id of a Completed job. "to" is optional and OFFICE roles
    // only: the API answers 403 RECIPIENT_OVERRIDE_NOT_ALLOWED to an assigned-only caller (technician, DSD driver)
    // that sends it, so callers for those roles must omit it (see utils/sendDocument.js). Idempotency-Key is
    // required; pass opts.idempotencyKey to reuse one across a retry (call() makes a new one otherwise).
    sendDocument: ({ documentId, to }, opts = {}) =>
      call("/v1/send-document", {
        method: "POST",
        body: { documentId, channel: "email", ...(to ? { to } : {}) },
        ...opts,
      }),
    // GET /v1/invoices/:id/pdf and GET /v1/service-reports/:id/pdf are not served (404): use pdf_url.
    getClient: (clientId) => call(`/v1/clients/${jid(clientId)}`),
    getPlanogram: (planogramId) =>
      call(`/v1/inventory/planograms/${jid(planogramId)}`),
    // v1.2.7 read-only grid for a job: { planogram_id, cells: [...] }. No write route yet.
    getJobPlanogram: (jobId) => call(`/v1/jobs/${jid(jobId)}/planogram`),
    // vc14: Planogram Enforcement (api/planogram-enforcement). POST /v1/jobs/:jobId/planogram/counts
    // { items: [{ itemId, onShelfCount }] }: exactly one entry per planogram item, onShelfCount an integer
    // 0..1000000. 200 { jobId, hasPlanogram, planogram, compliance, planogramEnforcement }. Idempotent
    // overwrite on open jobs. Only itemId and onShelfCount are sent (strict body).
    submitJobPlanogramCounts: (jobId, items, visit) =>
      call(`/v1/jobs/${jid(jobId)}/planogram/counts`, {
        method: "POST",
        body: {
          ...(visit && Number.isInteger(visit.generation) ? { generation: visit.generation, overrides: visit.overrides } : {}),
          items: (Array.isArray(items) ? items : []).map((i) => ({
            itemId: String(i?.itemId ?? ""),
            onShelfCount: i?.onShelfCount,
          })),
        },
      }),
    // v1.2.8: set one cell. cellId is r<row>c<col>. Body is strict {status, note?}: leaving
    // note out keeps the earlier note. Idempotency-Key is required (missing key: 422).
    updatePlanogramCell(jobId, cellId, fields, opts = {}) {
      // Keep the case and generation in the queued key. Split only at the HTTP boundary.
      const scoped = /^(?:([a-f0-9]{24})_)?([a-f0-9]{24})g(0|[1-9]\d{0,8})_(r\d+c\d+)$/.exec(String(cellId));
      if (scoped) cellId = scoped[4];
      if (!CELL_ID_RE.test(String(cellId))) {
        return Promise.resolve({ ok: false, status: 422, data: { error: "Invalid cell." } });
      }
      return call(
        `/v1/jobs/${jid(jobId)}/planogram/cells/${encodeURIComponent(cellId)}`,
        { method: "PUT", body: { ...pickFields(fields, ["status", "note"]), ...(scoped && { ...(scoped[1] && { caseId: scoped[1] }), planogramId: scoped[2], generation: Number(scoped[3]) }) }, ...opts },
      );
    },
    getPlanogramProgress: (jobId) =>
      call(`/v1/jobs/${jid(jobId)}/planogram-progress`),

    // --- user settings, documents, connectivity
    getUserSettings: () => call("/v1/user/settings"),
    patchUserSettings: (settings, opts = {}) =>
      call("/v1/user/settings", {
        method: "PATCH",
        body: { settings },
        ...opts,
      }),
    headMe: (timeout = 5000) => call("/v1/me", { method: "HEAD", timeout }),

    // Best-effort (S6). No body; skipped by the wipe when no local token is stored.
    deletePushToken: () => call("/v1/devices/push-token", { method: "DELETE", timeout: 5000 }),

    // POST /v1/me/account-deletion (contract above). Resolves to
    // { ok, status, data }; a network error or timeout resolves to status 0
    // (never throws). Pass the same idempotencyKey and isRetry: true to retry after
    // status 0 or 5xx; a retry's 401 is returned as-is (no refresh, no sign-out).
    async deleteMyAccount(
      { password, confirm } = {},
      { idempotencyKey, isRetry = false } = {},
    ) {
      const body = pickFields({ password, confirm }, BODY_FIELDS.accountDeletion);
      const key = idempotencyKey || newDeletionIdempotencyKey();
      try {
        return await call(ACCOUNT_DELETION_PATH, {
          method: "POST",
          body,
          idempotencyKey: key,
          timeout: ACCOUNT_DELETION_TIMEOUT_MS,
          noRefreshOn401: Boolean(isRetry),
        });
      } catch (error) {
        return {
          ok: false,
          status: 0,
          data: { error: "Network error", errorCode: "NETWORK" },
        };
      }
    },

    // --- line items and inventory
    searchInventory: (search, limit = 20) =>
      call(`/v1/inventory?search=${encodeURIComponent(search)}&limit=${limit}`),
    async listLineItems(jobId) {
      const r = await call(`/v1/jobs/${jid(jobId)}/line-items`);
      if (r.ok) {
        r.data = {
          ...r.data,
          lineItems: (r.data.line_items || []).map((li) => ({
            ...li,
            total: (Number(li.quantity) || 0) * (Number(li.unit_price) || 0),
          })),
        };
      }
      return r;
    },
    createLineItem: (jobId, body) =>
      call(`/v1/jobs/${jid(jobId)}/line-items`, {
        method: "POST",
        body: pickFields(body, BODY_FIELDS.lineItemCreate),
      }),
    createLineItemsBulk: (jobId, items) =>
      call(`/v1/jobs/${jid(jobId)}/line-items/bulk`, {
        method: "POST",
        body: {
          items: (items || []).map((i) => pickFields(i, BODY_FIELDS.lineItemCreate)),
        },
      }),
    updateLineItem: (jobId, { lineItemId, quantity, description }, opts = {}) =>
      call(`/v1/jobs/${jid(jobId)}/line-items`, {
        ...opts,
        method: "PUT",
        body: { lineItemId, quantity, ...(description ? { description } : {}) },
      }),
    deleteLineItem: (jobId, lineItemId, opts = {}) =>
      call(
        `/v1/jobs/${jid(jobId)}/line-items?lineItemId=${encodeURIComponent(lineItemId)}`,
        { ...opts, method: "DELETE" },
      ),
    // --- DSD stock moves (stage only, behind bootstrap feature_flags.dsd; helpers and rules in api/dsd.js).
    // Online only: these are never queued. The caller passes the submission's Idempotency-Key so every retry of
    // the same body sends the same key (createSubmissionKeys). Bodies are rebuilt here with the validator's keys only.
    dsdLoad: (body, { idempotencyKey } = {}) =>
      call("/v1/dsd/loads", {
        method: "POST",
        body: buildLoadBody(body?.lines),
        idempotencyKey,
        timeout: DSD_WRITE_TIMEOUT_MS,
      }),
    dsdDeliver: (body, { idempotencyKey } = {}) =>
      call("/v1/dsd/deliveries", {
        method: "POST",
        body: buildDeliveryBody(body?.jobId, body?.lines),
        idempotencyKey,
        timeout: DSD_WRITE_TIMEOUT_MS,
      }),
    dsdReturn: (body, { idempotencyKey } = {}) =>
      call("/v1/dsd/returns", {
        method: "POST",
        body: buildReturnBody(body?.jobId, body?.lines),
        idempotencyKey,
        timeout: DSD_WRITE_TIMEOUT_MS,
      }),
    dsdSubmit(mode, body, opts = {}) {
      if (mode === "load") return api.dsdLoad(body, opts);
      if (mode === "deliver") return api.dsdDeliver(body, opts);
      if (mode === "return") return api.dsdReturn(body, opts);
      throw new Error("Unknown DSD mode");
    },
    // vc19 (Stage contract 1.2.13): Driver Item Removal & "Removed" Service Report Support.
    // Online-only writes with Idempotency-Key; never queued offline.
    async listJobRemovals(jobId) {
      const r = await call(`/v1/jobs/${jid(jobId)}/removals`);
      if (r.ok) {
        const removals = normalizeRemovalsList(r.data);
        r.data = { ...(r.data && typeof r.data === "object" ? r.data : {}), removals };
      }
      return r;
    },
    // Body is reduced to the strict 1.2.13 fields { inventoryItemId, lineItemId?, quantity, reason,
    // reasonNote?, photoAttachmentId? } so no other key can ever reach the server.
    createJobRemoval: (jobId, body, { idempotencyKey } = {}) =>
      call(`/v1/jobs/${jid(jobId)}/removals`, {
        method: "POST",
        body: removalRequestBody(body),
        idempotencyKey,
        timeout: DSD_WRITE_TIMEOUT_MS,
      }),
    // vc14 item 3: Photos gallery (GRO-50). Read-only. Query params per the API contract
    // (from, to, accountId, locationId, location, jobId, driverId, purpose, source, q, limit, cursor);
    // buildPhotosQuery (utils/photosGallery.js) leaves blank params out. GET /v1/photos/filters takes none.
    listPhotos: (params = {}) => call(`/v1/photos${photosQueryString(params)}`),
    getPhotoFilters: () => call("/v1/photos/filters"),
    // vc14: Per-Job Driver Notes with Photo & Video Attachments (api/job-notes-media).
    // 1. GET /v1/jobs/:jobId/notes?limit=&offset= -> { success, notes, total, limit, offset, order }
    listJobNotes: (jobId, { limit = 20, offset = 0 } = {}) => {
      const q = new URLSearchParams();
      q.set("limit", String(limit));
      q.set("offset", String(offset));
      return call(`/v1/jobs/${jid(jobId)}/notes?${q}`);
    },
    // 2. POST /v1/jobs/:jobId/notes/uploads { content_type, byte_size, filename? }
    //    -> 201 { success, upload: { upload_url, method: "PUT", headers, storage_key, kind, ... } }
    requestJobNoteUploadUrl: (jobId, { contentType, byteSize, filename } = {}) =>
      call(`/v1/jobs/${jid(jobId)}/notes/uploads`, {
        method: "POST",
        body: {
          content_type: contentType,
          byte_size: byteSize,
          ...(filename ? { filename } : {}),
        },
      }),
    // 3. POST /v1/jobs/:jobId/notes { text?, attachments? } -> 201 { success, note }
    createJobNote: (jobId, { text, attachments } = {}) => {
      const t = typeof text === "string" ? text.trim() : "";
      const list = (Array.isArray(attachments) ? attachments : []).map((a) =>
        pickFields(a, ["storage_key", "content_type", "filename", "duration_ms", "width", "height"]),
      );
      return call(`/v1/jobs/${jid(jobId)}/notes`, {
        method: "POST",
        body: {
          ...(t ? { text: t } : {}),
          ...(list.length > 0 ? { attachments: list } : {}),
        },
        timeout: 20000,
      });
    },
    // PUT the file bytes to the presigned upload URL. Same rule as photo uploads (uploadPut.js):
    // the session Bearer goes only to our own API host, never to a presigned S3 URL. Uses the
    // already-installed expo-file-system upload task so upload progress can be reported.
    async putJobNoteUpload(uploadUrl, opts = {}, deps = {}) {
      return putNoteFileToGrant(uploadUrl, opts, deps);
    },
    // Read-only: the caller's own vehicle (or an office caller's default location) and the latest movements.
    dsdStock: () => call("/v1/dsd/stock"),
    dsdMovements: ({ jobId, type, limit = DSD_MOVEMENTS_LIMIT, cursor } = {}) => {
      const q = new URLSearchParams();
      if (jobId) q.set("jobId", String(jobId));
      if (type) q.set("type", String(type));
      q.set("limit", String(limit));
      if (cursor) q.set("cursor", String(cursor));
      return call(`/v1/dsd/movements?${q}`);
    },
    // Delivered stock lines of a job (read-only; DSD return picks from these).
    listDeliveryLines: (jobId) => call(`/v1/jobs/${jid(jobId)}/delivery-lines`),
    async lookupBarcode(barcode) {
      const r = await call(
        `/v1/inventory/barcode-lookup?barcode=${encodeURIComponent(barcode)}`,
      );
      return {
        ...r,
        data: r.ok
          ? { found: true, item: r.data }
          : { ...r.data, found: false },
      };
    },
  };
  return api;
}

export const v1 = createV1Api();

// vc14 job notes: binary PUT of a local file to a note upload grant, with progress.
// Resolves { ok, status } (status 0 = network failure / refused URL). Never throws.
export async function putNoteFileToGrant(
  uploadUrl,
  { uri, contentType, headers = {}, onProgress } = {},
  { fileSystem, getAccessToken, getBaseUrl = getApiBaseUrl } = {},
) {
  try {
    if (typeof uploadUrl !== "string" || !uploadUrl || typeof uri !== "string" || !uri) {
      return { ok: false, status: 0 };
    }
    const baseUrl = getBaseUrl();
    const url = resolveApiUrl(uploadUrl, baseUrl);
    if (!/^https:\/\//i.test(url) && !isSameApiHost(url, baseUrl)) {
      // Only https grants (or our own API host, e.g. the local-disk backend) are uploaded to.
      return { ok: false, status: 0 };
    }
    const h = {};
    for (const [k, v] of Object.entries(headers && typeof headers === "object" ? headers : {})) {
      if (k.toLowerCase() === "authorization") continue;
      h[k] = v;
    }
    if (!Object.keys(h).some((k) => k.toLowerCase() === "content-type")) h["Content-Type"] = contentType;
    if (isSameApiHost(url, baseUrl)) {
      const getToken =
        getAccessToken || (() => require("./tokenStorage").tokenStorage.getAccessToken());
      const token = await getToken();
      if (token) h.Authorization = `Bearer ${token}`;
    }
    const FS = fileSystem || require("expo-file-system/legacy");
    const cb =
      typeof onProgress === "function"
        ? (d) => {
            const total = Number(d && d.totalBytesExpectedToSend);
            const sent = Number(d && d.totalBytesSent);
            if (total > 0 && Number.isFinite(sent)) onProgress(Math.max(0, Math.min(1, sent / total)));
          }
        : undefined;
    const options = {
      httpMethod: "PUT",
      uploadType: FS.FileSystemUploadType ? FS.FileSystemUploadType.BINARY_CONTENT : 0,
      headers: h,
    };
    let res;
    if (typeof FS.createUploadTask === "function") {
      res = await FS.createUploadTask(url, uri, options, cb).uploadAsync();
    } else {
      res = await FS.uploadAsync(url, uri, options);
    }
    const status = Number(res && res.status) || 0;
    if (status >= 200 && status < 300 && typeof onProgress === "function") onProgress(1);
    return { ok: status >= 200 && status < 300, status };
  } catch {
    return { ok: false, status: 0, network: true };
  }
}
