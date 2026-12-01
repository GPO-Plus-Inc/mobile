// What account deletion removes and what is kept, as shown to the user.
//
// PENDING COUNSEL CONFIRMATION: Bryan set these retention periods on Dec 1, 2026
// following Prism's proposal. Counsel has NOT confirmed them yet. This is the ONLY
// place the periods live; change them here and the screens and tests follow.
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

export const ACCOUNT_DELETION_KEPT_ANONYMIZED = Object.freeze([
  "Completed job records",
  "Customer signatures and job photos",
]);

// Entries kept for a set time, built from the constant above.
export function keptForSetTime(retention = ACCOUNT_DELETION_RETENTION) {
  return [
    retention.payrollTimeRecords,
    retention.inventoryLedger,
    retention.deletionRecord,
  ].map((r) => ({ label: r.label, period: r.period }));
}
