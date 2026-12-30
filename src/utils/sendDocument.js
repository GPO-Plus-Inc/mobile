// Email a completed job's service report: POST /v1/send-document (contract 1.2.7, Prism main a0cb8755).
//
// API facts this file follows (Prism repo, apps/api unless noted):
//  - body is strict { documentId, channel: "email", to? } (validation/schemas.js:110); documentId is the JOB id
//    (controller/documents/sendDocumentController.js:3); only a Completed job has a document (:68, else 404).
//  - route keys job.update OR job.update.assigned OR job.view (config/routePermissions.js:196, since API #105).
//    Admin and Dispatch Manager hold job.update (office, org-wide); Technician and DSD Driver hold only
//    job.update.assigned; Billing and Sales Manager hold org-wide job.view, which since API #105 lets them send to
//    the customer on file. A "to" override from them returns 403 RECIPIENT_OVERRIDE_NOT_ALLOWED.
//  - body.to is for OFFICE callers only. An assigned-only caller that sends "to" at all, even the customer's own
//    address, gets 403 RECIPIENT_OVERRIDE_NOT_ALLOWED (sendDocumentController.js:72). So a technician request
//    NEVER carries "to".
//  - Idempotency-Key is required (missing: 422 VALIDATION_ERROR, sendDocumentController.js:28); same key + same
//    body replays the first answer, same key + different body is 409 IDEMPOTENCY_CONFLICT, a send still running
//    is 409 IDEMPOTENCY_IN_PROGRESS (:31-32). A failed send (non-2xx) releases the key (:42).
//  - answers: 202 { success: true }; 400 INVALID_REQUEST (bad "to" format, or no_recipient when no address is on
//    file; service/email/jobEmails.js:37,130); 403; 404 NOT_FOUND; 409 INTEGRATION_NOT_CONFIGURED; 429
//    RATE_LIMITED (5 per job per rolling hour, jobEmails.js:28,140-141) or the per-user limiter (20 per 15 min,
//    middleware/rateLimits.js:136, body has no code); 502 INTEGRATION_UPSTREAM_ERROR.
// Server messages are NEVER shown: every string below is fixed and keyed on status + error code.
import { errorCodeOf } from "@/api/errorCode";
import { normalizeJobStatus } from "@/utils/jobStatusActions";
import { normalizeRole } from "@/utils/staffAccess";

export const RECIPIENT_CUSTOMER = "customer";
export const RECIPIENT_CUSTOM = "custom";

// Same ceiling as the API's zod email (schemas.js:14, max 254).
export const MAX_EMAIL_LENGTH = 254;

// One plain address: no spaces, commas, semicolons, angle brackets or quotes, exactly one "@", a dotted domain
// without empty labels. The API re-checks (zod email); this only catches typos before the request.
const EMAIL_RE = /^[^\s@,;<>()"\\]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export function normalizeRecipient(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function isValidRecipientEmail(value) {
  const v = normalizeRecipient(value);
  if (!v || v.length > MAX_EMAIL_LENGTH) return false;
  const local = v.slice(0, v.indexOf("@"));
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  return EMAIL_RE.test(v);
}

// The customer's address on file, resolved the way the server does (Prism a0cb8755
// apps/api/service/email/jobEmails.js:43-53 customerEmail): the service location's `email`, trimmed and lower-cased,
// if it is a valid address; otherwise the account's `primary_contact.email`; otherwise none (the API then answers
// 400 INVALID_REQUEST no_recipient, jobEmails.js:37,130).
//
// IMPORTANT: GET /v1/jobs/:jobId does NOT send either address today. controller/jobs/jobDetailController.js:51
// populates the location with "location_name company city address state zip notes" (no email) and builds
// account { id, name } and service_location { id, location_name, account_id, address, city, state, zip, notes }
// (:161-164); the contract schemas Account / ServiceLocation (packages/contract/openapi/openapi.yaml:4369-4403) have
// additionalProperties: false and no email. So this returns null for every job the app loads today, and the dialog
// shows no address. It reads ONLY the server's own field names, nested where the job response already nests those
// objects: service_location.email, then account.primary_contact.email. Nothing else (not client_email, not
// account.contacts[], which the API never sends) is treated as "the address the server will use".
export const CUSTOMER_EMAIL_SOURCE_LOCATION = "service_location";
export const CUSTOMER_EMAIL_SOURCE_ACCOUNT = "account_contact";

export function customerEmailOnFile(job) {
  if (!job || typeof job !== "object") return null;
  const loc = job.service_location && typeof job.service_location === "object" ? job.service_location : null;
  const locEmail = loc && typeof loc.email === "string" ? normalizeRecipient(loc.email) : "";
  if (isValidRecipientEmail(locEmail)) return { email: locEmail, source: CUSTOMER_EMAIL_SOURCE_LOCATION };
  const acct = job.account && typeof job.account === "object" ? job.account : null;
  const contact = acct && acct.primary_contact && typeof acct.primary_contact === "object" ? acct.primary_contact : null;
  const acctEmail = contact && typeof contact.email === "string" ? normalizeRecipient(contact.email) : "";
  if (isValidRecipientEmail(acctEmail)) return { email: acctEmail, source: CUSTOMER_EMAIL_SOURCE_ACCOUNT };
  return null;
}

// QA I-1 (Grokbot's call, Dec 12): who sees the customer's address IN FULL in the dialog. Office roles only: Admin,
// Dispatch Manager, Sales Manager and Billing Manager (QA's ruling, confirmed by Grokbot). Technician,
// DSD Driver and any unknown role see it masked (fail closed). Display only: it never changes the request.
const FULL_CUSTOMER_EMAIL_ROLES = new Set(["admin", "super admin", "dispatchManager", "billingManager", "sales manager"]);
export function seesFullCustomerEmail(role) {
  return FULL_CUSTOMER_EMAIL_ROLES.has(normalizeRole(role));
}

// j***@domain.com: the local part's first character, then ***, then the full @domain. A 1-character local part
// becomes "j***@domain.com" too (the length is not revealed). Anything that is not a valid single address gives
// null, so nothing raw is ever shown.
// API #112 already masks the address for Technician / DSD Driver the same way ("j***@acme.com"); such a value is
// kept exactly as it is (masking it again gives the same text). The first character is a whole code point, so a
// non-BMP first character is never split.
const MASKED_EMAIL_RE = /^[^@]\*\*\*@/u;
export function isMaskedEmail(value) {
  return typeof value === "string" && MASKED_EMAIL_RE.test(value);
}
export function maskEmail(value) {
  const v = normalizeRecipient(value);
  if (!isValidRecipientEmail(v)) return null;
  if (isMaskedEmail(v)) return v;
  const at = v.indexOf("@");
  return Array.from(v.slice(0, at))[0] + "***" + v.slice(at);
}

// The address text the dialog shows next to "Customer on file" for this role, or null.
export function customerEmailForDisplay(job, role) {
  const onFile = customerEmailOnFile(job);
  if (!onFile) return null;
  const email = seesFullCustomerEmail(role) ? onFile.email : maskEmail(onFile.email);
  return email ? { email, source: onFile.source, masked: email !== onFile.email || isMaskedEmail(email) } : null;
}

// Only a completed job has a service report (API returns 404 for any other status).
export function jobHasSendableDocument(job) {
  return !!job && normalizeJobStatus(job.status) === "completed";
}

// May this role be OFFERED the send action on this job? (the API still decides)
export function canOfferSendDocument(caps, job) {
  return !!caps && caps.sendDocument === true && jobHasSendableDocument(job);
}

// Who may be chosen: always the customer on file; "another address" only with sendDocumentCustomAddress.
export function recipientChoicesFor(caps) {
  return caps && caps.sendDocumentCustomAddress === true
    ? [RECIPIENT_CUSTOMER, RECIPIENT_CUSTOM]
    : [RECIPIENT_CUSTOMER];
}

// Builds { ok, body, signature } or { ok: false, error }. The recipient mode is clamped by the role's
// capabilities HERE as well as in the UI: a role without sendDocumentCustomAddress can never produce a body
// with "to", whatever the caller passes.
export function buildSendDocumentRequest({ jobId, mode, address, caps }) {
  const id = jobId === undefined || jobId === null ? "" : String(jobId).trim();
  if (!id) return { ok: false, error: "no_document" };
  if (!caps || caps.sendDocument !== true) return { ok: false, error: "not_allowed" };
  if (mode === RECIPIENT_CUSTOM) {
    if (caps.sendDocumentCustomAddress !== true) return { ok: false, error: "custom_not_allowed" };
    const to = normalizeRecipient(address);
    if (!to) return { ok: false, error: "recipient_required" };
    if (!isValidRecipientEmail(to)) return { ok: false, error: "recipient_invalid" };
    return { ok: true, body: { documentId: id, to }, signature: `${id}|custom|${to}` };
  }
  return { ok: true, body: { documentId: id }, signature: `${id}|customer` };
}

export const SEND_DOCUMENT_MESSAGES = Object.freeze({
  success: "The service report was emailed.",
  successCustomer: "The service report was emailed to the customer.",
  offline: "You're offline. Connect to the internet to email the report.",
  no_document: "This report isn't ready to send.",
  not_allowed: "Your role can't email documents.",
  custom_not_allowed: "You can only send this to the customer's email on file.",
  recipient_required: "Enter an email address.",
  recipient_invalid: "Enter a valid email address.",
  noRecipientOnFile: "No email address is on file for this customer. Ask the office to add one.",
  invalidRecipient: "That email address isn't valid.",
  recipientNotAllowed: "You can only send this to the customer's email on file.",
  forbidden: "You don't have permission to email this report.",
  notFound: "This report isn't available. Make sure the job is completed, then refresh and try again.",
  invalidRequest: "The email couldn't be sent. Check the details and try again.",
  notConfigured: "Email isn't set up for your company yet. Ask an administrator.",
  inProgress: "This report is still being sent. Wait a moment before trying again.",
  conflict: "Something changed. Check the recipient and try again.",
  jobLimit: "This report was already emailed several times. Try again in an hour.",
  userLimit: "You've sent a lot of emails. Wait a few minutes and try again.",
  upstream: "The email couldn't be sent right now. Try again in a moment.",
  network: "Couldn't reach the server. Check your connection and try again.",
  server: "Something went wrong. Please try again.",
  session: "Your session has ended. Sign in again.",
});

const hasDetail = (result, code) => {
  const list = Array.isArray(result?.data?.errorDetails) ? result.data.errorDetails : [];
  return list.some((d) => d && d.code === code);
};

// A failed answer -> { message, retryable, sameKey, recipientNotAllowed }.
//  retryable: the same request may be tried again (the Send button stays available).
//  sameKey:   keep the Idempotency-Key for that retry. True only when the first attempt may still have gone
//             through (timeout, network loss, 5xx, 502, 409 in progress): the key replays the answer instead
//             of sending twice. After a definite refusal the next attempt gets a fresh key.
//  recipientNotAllowed: the API refused "to" for this role; the UI falls back to the customer on file.
export function describeSendDocumentFailure(result) {
  const status = result?.status;
  const code = String(errorCodeOf(result) || "");
  // block (QA L-1): after an answer that will not change on a retry, Send stays disabled so repeated taps cannot
  // burn the 20-per-15-minute send budget. "request" = this exact request (same job + recipient); changing the
  // recipient re-enables it. "all" = every request from this dialog (role refused, job gone, email not set up,
  // rate limited). Cleared when the dialog is closed and reopened; for 429 also when Retry-After has passed.
  const out = (message, extra = {}) => ({ message, retryable: false, sameKey: false, recipientNotAllowed: false, noRecipientOnFile: false, block: false, retryAfter: null, ...extra });
  const M = SEND_DOCUMENT_MESSAGES;
  if (status === undefined || status === null || status === 0) return out(M.network, { retryable: true, sameKey: true });
  if (status === 401) return out(M.session);
  if (status === 403) {
    if (code === "RECIPIENT_OVERRIDE_NOT_ALLOWED") return out(M.recipientNotAllowed, { retryable: true, recipientNotAllowed: true, block: "request" });
    return out(M.forbidden, { block: "all" });
  }
  if (status === 404) return out(M.notFound, { block: "all" });
  if (status === 400) {
    if (hasDetail(result, "no_recipient")) return out(M.noRecipientOnFile, { noRecipientOnFile: true, block: "request" });
    if (hasDetail(result, "invalid_format")) return out(M.invalidRecipient, { retryable: true });
    return out(M.invalidRequest, { retryable: true });
  }
  if (status === 409) {
    if (code === "INTEGRATION_NOT_CONFIGURED" || code === "INTEGRATION_NOT_CONNECTED") return out(M.notConfigured, { block: "all" });
    // In progress: the first send may still go through; the retry reuses its key and replays the answer.
    if (code === "IDEMPOTENCY_IN_PROGRESS") return out(M.inProgress, { retryable: true, sameKey: true });
    if (code === "IDEMPOTENCY_CONFLICT") return out(M.conflict, { block: "request" });
    return out(M.server, { block: "all" });
  }
  if (status === 422) return out(M.server, { retryable: true });
  if (status === 429) {
    // Per-job cap answers { error: { code: "RATE_LIMITED" } }; the per-user limiter has no code.
    const ra = Number(result?.retryAfter);
    return out(code === "RATE_LIMITED" ? M.jobLimit : M.userLimit, { block: "all", retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null });
  }
  if (status === 502) return out(M.upstream, { retryable: true, sameKey: true });
  if (status >= 500) return out(M.server, { retryable: true, sameKey: true });
  return out(M.server, { retryable: true });
}

// One Idempotency-Key per logical send. The same request (same signature) after a failure that may have gone
// through keeps its key; any other request gets a new key (a key is never reused for a different body).
export function nextSendAttempt(prev, signature, makeKey) {
  if (prev && prev.signature === signature && prev.keep === true) return prev;
  return { signature, key: makeKey(), keep: false };
}
