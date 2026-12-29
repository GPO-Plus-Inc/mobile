// "No inventory required" (PM-41, Bryan Dec 18): a driver who arrives at a store where nothing sold
// checks this box, and the job can be completed without inventory / delivery lines. The flag goes to
// POST /v1/jobs/:id/complete as { no_inventory_required: true }. On the server it bypasses ONLY the
// missing "lines" completion gate; checklist, photo, signature and every other proof gate stay enforced,
// and so do the client-side checklist gate and the clock-in / permission rules.

// Only a real boolean true on the job counts (a string "true" or 1 is not checked).
export function persistedNoInventoryRequired(job) {
  return job?.no_inventory_required === true;
}

// The proof gaps a completion refusal names, as fixed keys. The server sends
// error.details = { missing: ["lines", ...] } (and top-level missing), or details as a list of
// { code: "SIGNATURE_REQUIRED" } entries. Returns lower-case keys such as "lines", "signature".
export function completionMissingKeys(response) {
  const d = response?.data;
  if (!d || typeof d !== "object") return [];
  const keys = [];
  const addList = (list) => {
    if (Array.isArray(list)) for (const k of list) if (typeof k === "string") keys.push(k.trim().toLowerCase());
  };
  addList(d.missing);
  const details = d.details ?? (d.error && typeof d.error === "object" ? d.error.details : undefined);
  if (details && typeof details === "object" && !Array.isArray(details)) addList(details.missing);
  if (Array.isArray(details)) {
    for (const x of details) if (x && typeof x.code === "string") keys.push(x.code.trim().toLowerCase().replace(/_required$/, ""));
  }
  if (Array.isArray(d.errorDetails)) {
    for (const x of d.errorDetails) {
      if (x && typeof x.code === "string") keys.push(x.code.trim().toLowerCase().replace(/_required$/, ""));
      else if (typeof x === "string") keys.push(x.trim().toLowerCase());
    }
  }
  return [...new Set(keys.filter(Boolean))];
}

const GAP_TEXT = {
  lines: 'Add inventory or delivery items, or check "No inventory required".',
  // QA M-1 on #73: the mobile POST /v1/jobs/:id/complete refusal lists { code: "DELIVERY_LINES_REQUIRED" },
  // which becomes "delivery_lines" here.
  delivery_lines: 'Add inventory or delivery items, or check "No inventory required".',
  delivery_line: 'Add inventory or delivery items, or check "No inventory required".',
  checklist: "Finish the required checklist items.",
  photo: "Add the required photo.",
  photos: "Add the required photo.",
  signature: "Add the customer signature.",
  // Security L-2: multi-case planogram completion proof (missing: ["planogram"] or PLANOGRAM_REQUIRED).
  planogram: "Count and save every display case.",
  time_entry_open: "Stop the job timer.",
};

// Fixed copy for a failed completion, keyed on the error code and the named gaps. Never returns the
// server's own message text.
export function completionFailureMessage(response) {
  const status = response?.status;
  const d = response?.data;
  const raw = d?.errorCode ?? d?.code ?? (d?.error && typeof d.error === "object" ? d.error.code : undefined);
  const code = typeof raw === "string" ? raw : undefined;
  if (code === "PROOF_MISSING" || code === "COMPLETION_REQUIREMENTS_UNMET") {
    const unique = [...new Set(completionMissingKeys(response).map((g) => GAP_TEXT[g]).filter(Boolean))];
    return unique.length
      ? "This job can't be completed yet.\n" + unique.map((t) => "• " + t).join("\n")
      : "This job can't be completed yet. Finish the required steps, then try again.";
  }
  if (code === "TIME_ENTRY_OPEN") return "Stop the job timer before completing this job.";
  if (code === "JOB_CLOSED") return "This job is already closed. It has been refreshed.";
  if (code === "INVALID_STATUS_TRANSITION") return "This job can no longer be completed. It has been refreshed.";
  if (status === 403) return "You don't have permission to complete this job.";
  if (status === 404) return "This job couldn't be found. It may have been removed.";
  if (status === 400 || status === 422) return "This job couldn't be completed. Check the job, then try again.";
  if (status === 429) return "Too many requests. Please wait a moment and try again.";
  if (typeof status === "number" && status >= 500) return "The server had a problem. Please try again in a moment.";
  return "The job couldn't be completed. Please try again.";
}
