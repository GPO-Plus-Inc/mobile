// Contract fixture for POST /v1/me/account-deletion, for Prism API to match.
// Mirrors the comment block above ACCOUNT_DELETION_PATH in src/api/v1.js.
// Aligned with Prism API `apps/api/docs/account-deletion.md` (branch
// api/account-deletion, 90cbd1a). Used by the jest mock only; nothing here
// ships in the app. No real values.
module.exports = {
  method: "POST",
  path: "/v1/me/account-deletion",
  request: {
    headers: {
      Authorization: "Bearer <access token>",
      "Content-Type": "application/json",
      // 8-128 chars of A-Za-z0-9._:- (a UUID matches).
      "Idempotency-Key": "<8-128 chars, one per attempt, reused only when the outcome is unknown>",
    },
    // Exactly these two fields; anything else is rejected with 400. The password is only
    // ever in this body. Server: hash only { confirm } for idempotency.
    body: { password: "<current password>", confirm: "DELETE" },
  },
  responses: {
    // Deletion complete. A replay of the same Idempotency-Key after the purge finished
    // returns this same 200 (answered before the auth gate, even after sessions are
    // revoked). `retained` is the server's fixed list of category names.
    200: {
      deleted: true,
      completed_at: "2026-12-01T20:00:00.000Z",
      retained: [
        "Job and service records (pseudonymized)",
        "Payroll and time records (pseudonymized)",
        "Inventory ledger (pseudonymized)",
        "Deletion record",
      ],
    },
    // Compatibility spelling of the same success; the app accepts both.
    "200-alt": { status: "deleted", deleted_at: "2026-12-01T20:00:00.000Z", retained: [] },
    // Accepted: account locked, sessions revoked, purge finishing server-side. Still irreversible.
    202: {
      deleted: false,
      status: "deletion_in_progress",
      code: "deletion_in_progress",
      request_id: "delreq-00000000-0000-4000-8000-000000000001",
    },
    // Wrong password. NEVER 401 or 403 (the app signs out on any 401).
    422: { success: false, error: { code: "REAUTH_FAILED", message: "Incorrect password" } },
    // Bad body (confirm is not "DELETE", unknown field) or a bad Idempotency-Key.
    400: { success: false, error: { code: "INVALID_REQUEST", message: "Invalid request" } },
    // System accounts (e.g. the Zoho import user) can never be deleted.
    403: { success: false, error: { code: "SYSTEM_USER", message: "This account cannot be deleted" } },
    "409-last-admin": { success: false, error: { code: "LAST_ADMIN", message: "You are the only admin. Make someone else an admin first." } },
    // Open jobs / recurring series still assigned (Pending, Assigned or In Progress).
    // Counts only; no job ids. Nothing is deleted.
    "409-open-jobs": {
      success: false,
      error: {
        code: "OPEN_JOBS_ASSIGNED",
        message: "You have 2 open jobs. Ask your admin to reassign them first.",
        open_jobs_count: 2,
        recurring_series_count: 0,
      },
    },
    "409-open-jobs-both": {
      success: false,
      error: {
        code: "OPEN_JOBS_ASSIGNED",
        message: "You have 2 open jobs and 1 recurring series. Ask your admin to reassign them first.",
        open_jobs_count: 2,
        recurring_series_count: 1,
      },
    },
    "409-open-jobs-series": {
      success: false,
      error: {
        code: "OPEN_JOBS_ASSIGNED",
        message: "You have 3 recurring series. Ask your admin to reassign them first.",
        open_jobs_count: 0,
        recurring_series_count: 3,
      },
    },
    // SSO / no usable password hash.
    "409-sso": { success: false, error: { code: "REAUTH_UNAVAILABLE", message: "Re-authentication is not available for this account" } },
    // 429 also sends Retry-After (seconds) and RateLimit / RateLimit-Policy headers.
    429: {
      success: false,
      error: { code: "RATE_LIMITED", message: "Too many attempts" },
      retryAfterHeaderSeconds: 300,
    },
    // Non-replay 401 is a generic Unauthorized and may have no error.code.
    // A retry of the same Idempotency-Key after sessions were revoked is
    // answered as 200/202 when the replay layer matches; any other revoked
    // token is this 401 (the app treats 401 on a retry as probably done).
    401: { success: false, error: { message: "Unauthorized" } },
    500: { success: false, error: { code: "INTERNAL", message: "Something went wrong" } },
  },
};
