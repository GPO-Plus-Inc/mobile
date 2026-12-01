// Activity timeline metadata allowlist (v1).
//
// The timeline only renders metadata keys the app itself writes through the
// useActivityLog helpers (logPhoto, logInventoryAction, logSignature,
// logStatusChange, logDocumentAction, logDocumentShare, logNotification).
// The v1 API contract (Activity schema) returns no metadata at all, so any
// other key is unknown and is never shown.
//
// Zoho and billing fields are out of v1, and photo links are not shown in the
// timeline (Bryan, Nov 30): they are always hidden, even if a future edit adds
// them to the allowlist.

export const ACTIVITY_METADATA_KEYS = Object.freeze([
  // logPhoto (photoUrl is written too but never shown: Bryan, Nov 30)
  "photoType",
  // logInventoryAction
  "action",
  "itemName",
  "quantity",
  // logSignature
  "signerName",
  // logStatusChange
  "fromStatus",
  "toStatus",
  // logDocumentAction / logDocumentShare
  "documentType",
  "documentNumber",
  "method",
  "recipient",
  // logNotification
  "notificationType",
]);

const ALLOWED = new Set(ACTIVITY_METADATA_KEYS);

// Compared after lowercasing and dropping "_" / "-", so snake_case and
// camelCase forms both match (grand_total, grandTotal, GRAND_TOTAL).
const HIDDEN_KEYS = new Set([
  "importbatchid",
  "grandtotal",
  "billingstatus",
  "photourl", // photoUrl / photo_url / PhotoURL
]);

const normalizeKey = (key) => String(key).toLowerCase().replace(/[_-]/g, "");

export function isHiddenActivityMetadataKey(key) {
  const k = normalizeKey(key);
  return k.startsWith("zoho") || HIDDEN_KEYS.has(k);
}

// Only primitive values render: strings, booleans and finite numbers. Objects,
// arrays, functions, symbols, bigints, null, undefined, NaN and +/-Infinity
// are dropped, so nested Zoho/billing data under an allowed key never shows.
export function isRenderableActivityMetadataValue(value) {
  if (typeof value === "string" || typeof value === "boolean") return true;
  return typeof value === "number" && Number.isFinite(value);
}

// Returns a new object with only allowlisted, non-hidden keys whose values are
// renderable primitives. Returns {} for null, non-object or array input.
export function filterActivityMetadata(metadata) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return {};
  }
  const out = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (!ALLOWED.has(key) || isHiddenActivityMetadataKey(key)) continue;
    if (!isRenderableActivityMetadataValue(value)) continue;
    out[key] = value;
  }
  return out;
}
