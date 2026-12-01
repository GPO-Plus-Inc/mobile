// Contract fixture for POST /v1/me/account-deletion, for Prism API to match.
// Mirrors the comment block above ACCOUNT_DELETION_PATH in src/api/v1.js. SETTLED
// contract (Security's version, agreed by Prism API and Grokbot, Dec 1 2026). Used by the jest mock only; nothing here ships in
// the app. No real values.
module.exports = {
  method: "POST",
  path: "/v1/me/account-deletion",
  request: {
    headers: {
      Authorization: "Bearer <access token>",
      "Content-Type": "application/json",
      "Idempotency-Key": "<8-128 chars, one per attempt, reused only when the outcome is unknown>",
    },
    // Exactly these two fields; anything else is rejected with 400. The password is only
    // ever in this body. Server: hash only { confirm } for idempotency.
    body: { password: "<current password>", confirm: "DELETE" },
  },
  responses: {
    // Deletion complete. A replay of the same Idempotency-Key after the purge finished
    // returns this same 200. `retained` is category names only.
    200: {
      deleted: true,
      completed_at: "2026-12-01T20:00:00.000Z",
      retained: [
        "Payroll and time records (anonymized)",
        "Inventory ledger (anonymized)",
        "Deletion record",
      ],
    },
    // Security-review spelling of the same success; the app accepts both.
    "200-alt": { status: "deleted", deleted_at: "2026-12-01T20:00:00.000Z", retained: [] },
    // Accepted: account locked, sessions revoked, purge finishing server-side. Still irreversible.
    202: { code: "deletion_in_progress" },
    // Wrong password. NEVER 401 or 403 (the app signs out on any 401).
    422: { error: { code: "REAUTH_FAILED", message: "Incorrect password" } },
    // Bad body, e.g. confirm is not "DELETE".
    400: { error: { code: "INVALID_REQUEST", message: "Invalid request" } },
    // System accounts (e.g. the Zoho import user) can never be deleted.
    403: { error: { code: "SYSTEM_USER", message: "This account cannot be deleted" } },
    "409-last-admin": { error: { code: "LAST_ADMIN", message: "You are the only admin. Make someone else an admin first." } },
    // Open jobs / recurring series still assigned (Pending, Assigned or In Progress).
    // Counts only; no job ids. Nothing is deleted.
    "409-open-jobs": {
      error: {
        code: "OPEN_JOBS_ASSIGNED",
        message: "You have 2 open jobs. Ask your admin to reassign them first.",
        open_jobs_count: 2,
        recurring_series_count: 0,
      },
    },
    "409-open-jobs-both": {
      error: {
        code: "OPEN_JOBS_ASSIGNED",
        message: "You have 2 open jobs and 1 recurring series. Ask your admin to reassign them first.",
        open_jobs_count: 2,
        recurring_series_count: 1,
      },
    },
    "409-open-jobs-series": {
      error: {
        code: "OPEN_JOBS_ASSIGNED",
        message: "You have 3 recurring series. Ask your admin to reassign them first.",
        open_jobs_count: 0,
        recurring_series_count: 3,
      },
    },
    // SSO / no usable password hash.
    "409-sso": { error: { code: "REAUTH_UNAVAILABLE", message: "Re-authentication is not available for this account" } },
    429: { error: { code: "RATE_LIMITED", message: "Too many attempts" }, retryAfterHeaderSeconds: 300 },
    // 401: bad or expired bearer (normal session-expired path), or, on a RETRY of the same
    // Idempotency-Key, a session revoked by the first (successful) request = probably done.
    401: { error: { code: "UNAUTHENTICATED", message: "Sign in required" } },
    500: { error: { code: "INTERNAL", message: "Something went wrong" } },
  },
};
