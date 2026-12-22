// Driver Item Removal helpers & Stage API 1.2.13 contract normalization.
// Centralizes request/response shapes, validation, reason labels, and fixed error messages
// (never display raw server text).
import { errorCodeOf } from "@/api/errorCode";

// Same rule as utils/jobStatusActions normalizeJobStatus (trim + lowercase), kept local so the API client
// (src/api/v1.js imports this module) never loads UI modules.
const normalizeStatus = (status) => (typeof status === "string" ? status.trim().toLowerCase() : "");

export const REMOVAL_MAX_QTY = 1000000; // 1.2.13: whole number 1..1000000
export const REMOVAL_NOTE_MAX_LEN = 500;

export const REMOVAL_REASONS = Object.freeze([
  { code: "damaged", label: "Damaged" },
  { code: "expired", label: "Expired" },
  { code: "customer_refused", label: "Customer Refused" },
  { code: "short_shipped", label: "Short-Shipped" },
  { code: "other", label: "Other" },
]);

export const REMOVAL_REASON_CODES = Object.freeze(REMOVAL_REASONS.map((r) => r.code));

export const REMOVAL_REASON_LABELS = Object.freeze(
  REMOVAL_REASONS.reduce((acc, r) => {
    acc[r.code] = r.label;
    return acc;
  }, {}),
);

export const REMOVAL_MESSAGES = Object.freeze({
  OFFLINE: "You're offline. Recording an item removal needs a connection.",
  NO_JOB: "Pick a job first.",
  INVALID_JOB_ID: "That job can't be used here. Pick another job.",
  NO_ITEM: "Scan or select an item first.",
  BAD_QUANTITY: "Enter a whole number greater than 0.",
  NO_REASON: "Select a removal reason.",
  NOTE_REQUIRED: "Add a note explaining the reason when 'Other' is selected.",
  JOB_CLOSED: "This job is already completed or cancelled.",
  IDEMPOTENCY_CONFLICT: "That removal conflicted with an earlier attempt. Change something and tap Record Removal to try again.",
  IDEMPOTENCY_IN_PROGRESS: "That removal is still being saved. Wait a moment, then tap Record Removal again.",
  VALIDATION_ERROR: "Check the item, quantity, and reason, then try again.",
  NOT_FOUND: "That job or item could not be found.",
  FORBIDDEN: "Your account can't record item removals for this job.",
  UNAUTHORIZED: "Your session expired. Sign in again.",
  NETWORK: "Couldn't reach the server. Check your connection and try again.",
  GENERIC: "Couldn't record the item removal. Try again.",
  PHOTO_UPLOAD_FAILED: "Couldn't upload the dispute photo. Try again or remove the photo.",
  CAMERA_PERMISSION: "Camera permission is required to take a dispute photo.",
  CAMERA_FAILED: "Couldn't open the camera. Try again.",
  SUBMIT_SUCCESS: "Item removal recorded.",
  BARCODE_NOT_FOUND: "No item matches that barcode.",
  LOOKUP_FAILED: "Couldn't look up that barcode. Try again.",
  SEARCH_FAILED: "Couldn't search items right now. Try again.",
});

export function removalReasonLabel(reason) {
  const key = String(reason || "").trim().toLowerCase();
  if (REMOVAL_REASON_LABELS[key]) return REMOVAL_REASON_LABELS[key];
  if (!key) return "Other";
  return key
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function sanitizeRemovalNote(note) {
  if (typeof note !== "string") return "";
  // Same rules as the API's cleanNote (1.2.13): HTML tags out, control / bidi characters out,
  // whitespace collapsed, trimmed, capped at 500.
  const cleaned = Array.from(note.replace(/<[^>]*>/g, " ").replace(/[<>]/g, " "))
    .filter((ch) => {
      const c = ch.codePointAt(0);
      return !(
        c < 32 ||
        c === 127 ||
        (c >= 0x80 && c <= 0x9f) ||
        (c >= 0x202a && c <= 0x202e) ||
        (c >= 0x2066 && c <= 0x2069)
      );
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > REMOVAL_NOTE_MAX_LEN
    ? cleaned.slice(0, REMOVAL_NOTE_MAX_LEN).trim()
    : cleaned;
}

export function parseRemovalQuantity(value) {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 1 || value > REMOVAL_MAX_QTY) return null;
    return value;
  }
  const s = String(value ?? "").trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1 || n > REMOVAL_MAX_QTY) return null;
  return n;
}

export function extractItemId(item) {
  if (!item || typeof item !== "object") return "";
  const raw = item.id ?? item._id ?? item.itemId ?? item.item_id ?? item.inventoryItemId ?? "";
  return String(raw).trim();
}

export function validateRemovalDraft({ item, quantity, reason, note } = {}) {
  if (!extractItemId(item)) return "NO_ITEM";
  if (parseRemovalQuantity(quantity) === null) return "BAD_QUANTITY";
  const r = String(reason || "").trim().toLowerCase();
  if (!REMOVAL_REASON_CODES.includes(r)) return "NO_REASON";
  if (r === "other" && !sanitizeRemovalNote(note)) return "NOTE_REQUIRED";
  return null;
}

const OBJECT_ID = /^[a-f0-9]{24}$/i;

// The optional job line item this removal came from (1.2.13 lineItemId), only when it is a real id.
export function extractLineItemId(item) {
  if (!item || typeof item !== "object") return "";
  const raw = item.lineItemId ?? item.line_item_id ?? "";
  const s = String(raw ?? "").trim();
  return OBJECT_ID.test(s) ? s : "";
}

// Exact 1.2.13 request body for POST /v1/jobs/:jobId/removals (strict on the server: unknown fields are 400):
//   { inventoryItemId, lineItemId?, quantity, reason, reasonNote?, photoAttachmentId? }
// photoAttachmentId must be the id returned by POST /v1/jobs/:id/attachments for a purpose "removal" photo.
export function buildRemovalBody({ item, quantity, reason, note, photoAttachmentId, lineItemId } = {}) {
  const err = validateRemovalDraft({ item, quantity, reason, note });
  if (err) {
    const e = new Error(REMOVAL_MESSAGES[err] || REMOVAL_MESSAGES.GENERIC);
    e.code = "REMOVAL_" + err;
    throw e;
  }
  const normalizedReason = String(reason).trim().toLowerCase();
  const cleanNote = sanitizeRemovalNote(note);
  const body = {
    inventoryItemId: extractItemId(item),
    quantity: parseRemovalQuantity(quantity),
    reason: normalizedReason,
  };
  const line = extractLineItemId({ lineItemId: lineItemId ?? extractLineItemId(item) });
  if (line) body.lineItemId = line;
  if (cleanNote) body.reasonNote = cleanNote;
  const photoId = photoAttachmentId == null ? "" : String(photoAttachmentId).trim();
  if (photoId) body.photoAttachmentId = photoId;
  return body;
}

const REMOVAL_BODY_FIELDS = Object.freeze(["inventoryItemId", "lineItemId", "quantity", "reason", "reasonNote", "photoAttachmentId"]);

// Keeps only the strict 1.2.13 POST fields, dropping optional ones that are null / empty.
export function removalRequestBody(body) {
  const b = body && typeof body === "object" ? body : {};
  const out = {};
  for (const k of REMOVAL_BODY_FIELDS) {
    if (b[k] === undefined || b[k] === null) continue;
    if (k !== "quantity" && k !== "reason" && b[k] === "") continue;
    out[k] = b[k];
  }
  return out;
}

// One removal record as returned by 1.2.13 (GET list and POST `removal` / `removals`):
// { id, jobId, storeId, driverId, vehicleId, inventoryItemId, itemName, itemSku, lineItemId, quantity, reason,
//   reasonNote, offloadStatus: "pending_offload", photoAttachmentId, reopenGeneration, timestamp }
export function normalizeRemovalRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.id ?? raw._id ?? "").trim();
  const itemId = String(raw.inventoryItemId ?? raw.inventory_item_id ?? "").trim();
  const reason = String(raw.reason ?? "other").trim().toLowerCase();
  const qty = Number(raw.quantity);
  const note = sanitizeRemovalNote(raw.reasonNote ?? raw.reason_note ?? "");
  const photoAttachmentId = raw.photoAttachmentId ?? raw.photo_attachment_id ?? null;
  const offloadStatus = raw.offloadStatus ?? raw.offload_status ?? null;
  const sku = raw.itemSku ?? raw.item_sku ?? null;
  return {
    id: id || `${itemId || "item"}-${reason}-${raw.timestamp ?? ""}`,
    jobId: raw.jobId ?? raw.job_id ?? null,
    itemId: itemId || null,
    itemName: String(raw.itemName ?? raw.item_name ?? "").trim() || "Item",
    sku: sku ? String(sku) : null,
    lineItemId: raw.lineItemId ?? raw.line_item_id ?? null,
    quantity: Number.isFinite(qty) && qty > 0 ? qty : 1,
    reason,
    reasonLabel: removalReasonLabel(reason),
    reasonNote: note || null,
    note: note || null,
    offloadStatus: offloadStatus ? String(offloadStatus).trim().toLowerCase() : "pending_offload",
    hasPhoto: Boolean(photoAttachmentId),
    photoAttachmentId: photoAttachmentId ? String(photoAttachmentId) : null,
    driverId: raw.driverId ?? raw.driver_id ?? null,
    vehicleId: raw.vehicleId ?? raw.vehicle_id ?? null,
    storeId: raw.storeId ?? raw.store_id ?? null,
    reopenGeneration: Number.isInteger(raw.reopenGeneration) ? raw.reopenGeneration : 0,
    timestamp: raw.timestamp ?? null,
  };
}

// GET /v1/jobs/:jobId/removals -> 200 { success: true, removals: [...] } (oldest first).
export function normalizeRemovalsList(data) {
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data?.removals)
      ? data.removals
      : Array.isArray(data?.data?.removals)
        ? data.data.removals
        : [];
  return list.map(normalizeRemovalRecord).filter(Boolean);
}

// POST 201 { success, removal, removals, planogramCompliance, line_items, replayed? }
export function normalizeRemovalResult(data) {
  const d = data && typeof data === "object" ? data : {};
  return {
    removal: normalizeRemovalRecord(d.removal),
    removals: normalizeRemovalsList(d.removals),
    planogramCompliance: d.planogramCompliance ?? null,
    lineItems: Array.isArray(d.line_items) ? d.line_items : [],
    replayed: d.replayed === true,
  };
}

// Scanner tab auto-select: find the driver's currently started/in-progress job.
export function findActiveStartedJob(jobs) {
  if (!Array.isArray(jobs)) return null;
  return (
    jobs.find((j) => j && normalizeStatus(j.status).replace(/[\s-]+/g, "_") === "in_progress") || null
  );
}

// Fixed error messages keyed on API error codes / HTTP status. Never exposes raw server text.
export function describeRemovalFailure(res, { threw = false } = {}) {
  if (threw || !res || res.status === 0) {
    return { message: REMOVAL_MESSAGES.NETWORK, newKey: false };
  }
  const code = errorCodeOf(res.data);
  if (code === "JOB_CLOSED" || code === "JOB_COMPLETED" || code === "JOB_CANCELLED") {
    return { message: REMOVAL_MESSAGES.JOB_CLOSED, newKey: false };
  }
  if (code === "IDEMPOTENCY_CONFLICT") {
    return { message: REMOVAL_MESSAGES.IDEMPOTENCY_CONFLICT, newKey: true };
  }
  // Still processing: keep the same key so a retry replays instead of recording twice.
  if (code === "IDEMPOTENCY_IN_PROGRESS") {
    return { message: REMOVAL_MESSAGES.IDEMPOTENCY_IN_PROGRESS, newKey: false };
  }
  if (code === "VALIDATION_ERROR" || code === "INVALID_INPUT" || res.status === 400 || res.status === 422) {
    return { message: REMOVAL_MESSAGES.VALIDATION_ERROR, newKey: false };
  }
  if (code === "NOT_FOUND" || res.status === 404) {
    return { message: REMOVAL_MESSAGES.NOT_FOUND, newKey: false };
  }
  if (code === "FORBIDDEN" || res.status === 403) {
    return { message: REMOVAL_MESSAGES.FORBIDDEN, newKey: false };
  }
  if (res.status === 401) {
    return { message: REMOVAL_MESSAGES.UNAUTHORIZED, newKey: false };
  }
  if (res.status === 409) {
    return { message: REMOVAL_MESSAGES.IDEMPOTENCY_CONFLICT, newKey: true };
  }
  return { message: REMOVAL_MESSAGES.GENERIC, newKey: false };
}
