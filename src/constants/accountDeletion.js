// What account deletion removes and what is kept, as shown to the user.
//
// PENDING COUNSEL CONFIRMATION: Bryan set these retention periods on Dec 1, 2026
// following Prism's proposal. Counsel has NOT confirmed them yet. This is the ONLY
// place the periods live; change them here and the screens and tests follow.
//
// Copy follows Bryan's Dec 1 answers and Security M3: work records are
// pseudonymized (linked to an internal ID, not the person's name), not anonymous;
// notes the person wrote are kept as written and may include names they typed;
// location and GPS history ARE deleted with the account. While the account is
// active, location history is kept for 1 year, then deleted (Bryan's ruling; QA
// B14; matches the web /delete-account page). Do not mention a web deletion page
// or any URL, and do not invent a privacy-contact email.
//
// TODO(privacy contact): the privacy contact email is undecided. Do not add an
// address, placeholder or "contact us" line to the deletion copy until Bryan
// picks one.
export const ACCOUNT_DELETION_RETENTION = Object.freeze({
  status: "PENDING_COUNSEL_CONFIRMATION",
  payrollTimeRecords: Object.freeze({
    label: "Payroll and time records",
    period: "4 years", // Dec 12: aligned with web, API and the retention policy (was "3 to 4 years")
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
  "Your account profile",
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
  "While your account is active, your location history is kept for 1 year, then deleted. It is also deleted when your account is deleted.";

// Alias of ACCOUNT_DELETION_KEPT. The name says pseudonymized on purpose:
// user copy must never say "anonymous".
export const ACCOUNT_DELETION_KEPT_PSEUDONYMIZED = ACCOUNT_DELETION_KEPT;

// Entries kept for a set time, built from the constant above.
export function keptForSetTime(retention = ACCOUNT_DELETION_RETENTION) {
  return [
    retention.payrollTimeRecords,
    retention.inventoryLedger,
    retention.deletionRecord,
  ].map((r) => ({ label: r.label, period: r.period }));
}
