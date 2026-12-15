// DSD (direct store delivery) stock moves: pure helpers for the Scanner-first load, deliver and return flows.
// Stage only, behind bootstrap feature_flags.dsd (utils/dsdAccess.js). Nothing here runs while the flag is off.
//
// API (Prism apps/api routes/dsdRoutes.js, validation/schemas.js, controller/inventory/dsdController.js):
//   POST /v1/dsd/loads       { lines: [{ itemId | barcode, quantity }] }           stock.load
//   POST /v1/dsd/deliveries  { jobId, lines: [{ itemId | barcode, quantity }] }    stock.deliver
//   POST /v1/dsd/returns     { jobId, lines: [{ lineItemId, quantity }] }          stock.return
//   GET  /v1/dsd/stock       { location: { id, name, type }, items: [...] }        inventory.view.scoped | inventory.view
//   GET  /v1/dsd/movements   { movements: [...], nextCursor }                       inventory.view.scoped | inventory.view
// Bodies are strict (zod strictObject): no other keys. Quantities are whole units 1..10000, 1..100 lines.
// Every write needs an Idempotency-Key header (8-128 of A-Za-z0-9._:-). The ledger records a key only when the
// move commits, so a retry of a failed attempt with the same key is safe; the same key with another body is
// 409 IDEMPOTENCY_CONFLICT. All moves are online only (never queued) and need clock-in plus an assigned vehicle.
import { newIdempotencyKey } from "./client";
import { errorCodeOf } from "./errorCode";

export const DSD_MODES = Object.freeze(["load", "deliver", "return"]);
export const DSD_MIN_QTY = 1;
export const DSD_MAX_QTY = 10000;
export const DSD_MAX_LINES = 100;
export const DSD_MOVEMENTS_LIMIT = 25;

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;
export const isObjectId = (v) => typeof v === "string" && OBJECT_ID_RE.test(v);

// Whole number 1..10000 (the validator's dsdQty). Anything else is not a valid quantity.
export function isValidDsdQuantity(q) {
  return Number.isInteger(q) && q >= DSD_MIN_QTY && q <= DSD_MAX_QTY;
}

// Clamp a stepper value into 1..max (max defaults to the API cap).
export function clampDsdQuantity(q, max = DSD_MAX_QTY) {
  const cap = Number.isInteger(max) && max >= DSD_MIN_QTY ? Math.min(max, DSD_MAX_QTY) : DSD_MAX_QTY;
  const n = Number.isFinite(q) ? Math.trunc(q) : DSD_MIN_QTY;
  return Math.min(Math.max(n, DSD_MIN_QTY), cap);
}

// A typed quantity -> integer or null. Only plain digits are accepted ("2", not "2.5", "-1", "1e3").
export function parseDsdQuantity(text) {
  const s = String(text ?? "").trim();
  if (!/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  return isValidDsdQuantity(n) ? n : null;
}

// Validates a line list before submit. Returns null when it may be sent, else a fixed message key.
export function validateDsdLines(lines, { maxFor } = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return "NO_LINES";
  if (lines.length > DSD_MAX_LINES) return "TOO_MANY_LINES";
  for (const l of lines) {
    if (!isValidDsdQuantity(l?.quantity)) return "BAD_QUANTITY";
    const max = maxFor ? maxFor(l) : undefined;
    if (Number.isInteger(max) && l.quantity > max) return "OVER_MAX";
  }
  return null;
}

// --- line list (scan / search results -> lines). A line: { key, itemId, barcode, name, sku, quantity, max? }.
// The key is the inventory item id (or the barcode when no id), so scanning the same item again adds one.
export function lineKeyOf(item) {
  if (!item) return null;
  if (isObjectId(item.id)) return String(item.id);
  if (isObjectId(item.itemId)) return String(item.itemId);
  if (typeof item.barcode === "string" && item.barcode.trim()) return "bc:" + item.barcode.trim();
  return null;
}

export function addOrIncrementLine(lines, item, by = 1) {
  const key = lineKeyOf(item);
  if (!key) return lines;
  const at = lines.findIndex((l) => l.key === key);
  if (at >= 0) {
    const next = lines.slice();
    const cur = next[at];
    next[at] = { ...cur, quantity: clampDsdQuantity(cur.quantity + by, cur.max) };
    return next;
  }
  if (lines.length >= DSD_MAX_LINES) return lines;
  const itemId = isObjectId(item.id) ? String(item.id) : isObjectId(item.itemId) ? String(item.itemId) : null;
  return [
    ...lines,
    {
      key,
      itemId,
      barcode: typeof item.barcode === "string" ? item.barcode.trim() : "",
      name: typeof item.name === "string" ? item.name : "",
      sku: typeof item.sku === "string" ? item.sku : "",
      quantity: clampDsdQuantity(by, item.max),
      ...(Number.isInteger(item.max) ? { max: item.max } : {}),
      ...(isObjectId(item.lineItemId) ? { lineItemId: String(item.lineItemId) } : {}),
    },
  ];
}

export function setLineQuantity(lines, key, quantity) {
  return lines.map((l) => (l.key === key ? { ...l, quantity: clampDsdQuantity(quantity, l.max) } : l));
}

export function removeLine(lines, key) {
  return lines.filter((l) => l.key !== key);
}

// --- request bodies (exactly the validator's keys)
// Stock line: exactly one of itemId (preferred, from the lookup or search result) and barcode, plus quantity.
export function stockLineOf(line) {
  if (isObjectId(line?.itemId)) return { itemId: String(line.itemId), quantity: line.quantity };
  return { barcode: String(line?.barcode || "").trim(), quantity: line?.quantity };
}

export function buildLoadBody(lines) {
  return { lines: (lines || []).map(stockLineOf) };
}

// Security L-1: a delivery or return body is built only for a job id of exactly 24 hex characters. Anything else
// throws DsdJobIdError (code DSD_INVALID_JOB_ID) and no body is built.
export const DSD_JOB_ID_RE = /^[0-9a-f]{24}$/i;
export const DSD_INVALID_JOB_ID = "DSD_INVALID_JOB_ID";
export const isDsdJobId = (v) => typeof v === "string" && DSD_JOB_ID_RE.test(v);

export class DsdJobIdError extends Error {
  constructor() {
    super(DSD_INVALID_JOB_ID);
    this.name = "DsdJobIdError";
    this.code = DSD_INVALID_JOB_ID;
  }
}

function requireDsdJobId(jobId) {
  if (!isDsdJobId(jobId)) throw new DsdJobIdError();
  return jobId;
}

export function buildDeliveryBody(jobId, lines) {
  return { jobId: requireDsdJobId(jobId), lines: (lines || []).map(stockLineOf) };
}

export function buildReturnBody(jobId, lines) {
  return {
    jobId: requireDsdJobId(jobId),
    lines: (lines || []).map((l) => ({ lineItemId: String(l.lineItemId), quantity: l.quantity })),
  };
}

export function buildDsdBody(mode, { jobId, lines }) {
  if (mode === "load") return buildLoadBody(lines);
  if (mode === "deliver") return buildDeliveryBody(jobId, lines);
  if (mode === "return") return buildReturnBody(jobId, lines);
  throw new Error("Unknown DSD mode");
}

// --- Return: what may be returned from a job.
// GET /v1/jobs/:id/delivery-lines gives the delivered movements ({ item_id, qty }); GET /v1/jobs/:id/line-items gives
// the job's lines ({ id, inventoryItemId, itemType }); GET /v1/dsd/movements?jobId=&type=return what was already
// returned ({ itemId, qty }). One returnable row per delivered item: the lineItemId of a part line for that item
// (the API resolves the item from it) and max = delivered - returned (the server's RETURN_EXCEEDS_DELIVERED cap).
export function returnableLines({ deliveryLines = [], lineItems = [], returned = [] } = {}) {
  const delivered = new Map();
  const names = new Map();
  for (const d of deliveryLines) {
    if (!isObjectId(d?.item_id) || !Number.isInteger(d.qty)) continue;
    delivered.set(d.item_id, (delivered.get(d.item_id) || 0) + d.qty);
    if (d.item_name && !names.has(d.item_id)) names.set(d.item_id, { name: d.item_name, sku: d.sku || "" });
  }
  const back = new Map();
  for (const m of returned) {
    if (m?.type !== undefined && m.type !== "return") continue;
    if (!isObjectId(m?.itemId) || !Number.isInteger(m.qty)) continue;
    back.set(m.itemId, (back.get(m.itemId) || 0) + Math.abs(m.qty));
  }
  const out = [];
  const seen = new Set();
  for (const li of lineItems) {
    const itemId = li?.inventoryItemId;
    if (li?.itemType !== "part" || !isObjectId(itemId) || !isObjectId(li.id)) continue;
    if (seen.has(itemId) || !delivered.has(itemId)) continue;
    seen.add(itemId);
    const max = delivered.get(itemId) - (back.get(itemId) || 0);
    if (max < DSD_MIN_QTY) continue;
    const label = names.get(itemId) || {};
    out.push({
      id: itemId,
      lineItemId: String(li.id),
      name: li.name || label.name || "",
      sku: li.sku || label.sku || "",
      barcode: li.barcode || "",
      max: Math.min(max, DSD_MAX_QTY),
    });
  }
  return out;
}

// QA I-2: the already-returned quantities come from GET /v1/dsd/movements?jobId=&type=return, which pages with a
// cursor (nextCursor = the last id of the page, null on the last page). Read every page. Any failure (a non-2xx
// answer, a thrown request, a malformed page, a repeated cursor, or more pages than the cap) makes the totals
// unknown: { ok: false }, never a partial list, so the caller must not treat them as zero.
export const DSD_RETURNED_PAGE_LIMIT = 100;
export const DSD_RETURNED_MAX_PAGES = 100;

export async function fetchAllReturnedMovements(fetchPage, { maxPages = DSD_RETURNED_MAX_PAGES } = {}) {
  const movements = [];
  const seen = new Set();
  let cursor;
  for (let page = 0; page < maxPages; page += 1) {
    let r;
    try {
      r = await fetchPage({ limit: DSD_RETURNED_PAGE_LIMIT, ...(cursor ? { cursor } : {}) });
    } catch {
      return { ok: false };
    }
    if (!r || !r.ok || !r.data || !Array.isArray(r.data.movements)) return { ok: false };
    movements.push(...r.data.movements);
    const next = r.data.nextCursor;
    if (next === null || next === undefined || next === "") return { ok: true, movements };
    if (typeof next !== "string" && typeof next !== "number") return { ok: false };
    const c = String(next);
    if (seen.has(c) || c === cursor) return { ok: false };
    seen.add(c);
    cursor = c;
  }
  return { ok: false };
}

// --- Idempotency: one key per submission. The same key is sent on every retry of the same body until it succeeds;
// a changed body (lines, quantities, job) or a finished submission gets a new key, and so does a 409
// IDEMPOTENCY_CONFLICT (the key was used for another body).
export function stableBodyString(body) {
  return JSON.stringify(body);
}

export function createSubmissionKeys(makeKey = newIdempotencyKey) {
  let current = null; // { key, body }
  return {
    keyFor(body) {
      const s = stableBodyString(body);
      if (!current || current.body !== s) current = { key: makeKey(), body: s };
      return current.key;
    },
    succeeded() {
      current = null;
    },
    conflict() {
      current = null;
    },
    peek() {
      return current ? current.key : null;
    },
  };
}

// --- Errors: fixed strings keyed on the error code. The server's message is never shown.
export const DSD_MESSAGES = Object.freeze({
  OFFLINE: "You're offline. Load, deliver and return need a connection. Try again when you're back online.",
  NETWORK: "We couldn't reach PRISM+. Check your connection and try again.",
  NOT_CLOCKED_IN: "Clock in before you load, deliver or return stock.",
  STALE_OPEN_SEGMENT: "Your clock-in has been open too long. Clock out and back in, then try again.",
  NO_CURRENT_VEHICLE: "You don't have a truck assigned. Ask the office to assign one.",
  INSUFFICIENT_STOCK_LOAD: "The warehouse doesn't have enough stock for one or more items.",
  INSUFFICIENT_STOCK: "Your truck doesn't have enough stock for one or more items.",
  UNKNOWN_BARCODE: "One of these items isn't in the catalog. Remove it and try again.",
  IDEMPOTENCY_CONFLICT: "This list changed after it was sent. Check it and submit again.",
  JOB_CLOSED: "That job is closed. Pick another job.",
  JOB_LINE_LIMIT: "That job already has the most line items allowed.",
  RETURN_EXCEEDS_DELIVERED: "You can't return more than was delivered to this job.",
  FORBIDDEN: "You don't have permission to do that.",
  NOT_FOUND: "That job or item wasn't found. Refresh and try again.",
  LEDGER_BUSY: "Stock is busy right now. Try again in a moment.",
  VALIDATION_ERROR: "Something in this list isn't valid. Check the items and quantities.",
  UNAUTHENTICATED: "Your session ended. Sign in again.",
  RATE_LIMITED: "Too many tries. Wait a moment and try again.",
  SERVER: "Something went wrong. Try again.",
  GENERIC: "We couldn't save that. Try again.",
  NO_LINES: "Add at least one item.",
  TOO_MANY_LINES: "You can send up to 100 items at a time.",
  BAD_QUANTITY: "Quantities must be whole numbers from 1 to 10,000.",
  OVER_MAX: "One quantity is more than was delivered to this job.",
  NO_JOB: "Pick a job first.",
  INVALID_JOB_ID: "This job can't be used for a delivery or return. Go back and pick the job again.",
  RETURNED_UNKNOWN: "Couldn't check what's already been returned. Try again when you're online.",
  BARCODE_NOT_FOUND: "No item matches that barcode. Search by name or SKU instead.",
  LOOKUP_FAILED: "We couldn't look that up. Try again.",
  LOAD_FAILED: "We couldn't load this. Try again.",
});

// result ({ ok, status, data }) from v1.call, the DSD mode, and whether the request threw (no answer).
// -> { code, message, retryable, newKey }. retryable: the same submission may be sent again with the same key.
// newKey: the next attempt must use a new key.
export function describeDsdFailure(result, { mode, threw = false } = {}) {
  const M = DSD_MESSAGES;
  if (threw || !result) return { code: "NETWORK", message: M.NETWORK, retryable: true, newKey: false };
  const status = result.status;
  const code = String(errorCodeOf(result) || "");
  const details = Array.isArray(result?.data?.errorDetails) ? result.data.errorDetails : [];
  const out = (c, retryable = false, newKey = false) => ({ code: c, message: M[c], retryable, newKey });
  if (status === 0 || status == null) return out("NETWORK", true);
  if (status === 401) return out("UNAUTHENTICATED");
  if (status === 429) return out("RATE_LIMITED", true);
  if (code === "NOT_CLOCKED_IN") {
    return details.some((d) => d && d.code === "STALE_OPEN_SEGMENT") ? out("STALE_OPEN_SEGMENT", true) : out("NOT_CLOCKED_IN", true);
  }
  if (code === "NO_CURRENT_VEHICLE") return out("NO_CURRENT_VEHICLE", true);
  if (code === "INSUFFICIENT_STOCK") return out(mode === "load" ? "INSUFFICIENT_STOCK_LOAD" : "INSUFFICIENT_STOCK");
  if (code === "UNKNOWN_BARCODE") return out("UNKNOWN_BARCODE");
  if (code === "IDEMPOTENCY_CONFLICT") return out("IDEMPOTENCY_CONFLICT", false, true);
  if (code === "JOB_CLOSED") return out("JOB_CLOSED");
  if (code === "JOB_LINE_LIMIT") return out("JOB_LINE_LIMIT");
  if (code === "RETURN_EXCEEDS_DELIVERED") return out("RETURN_EXCEEDS_DELIVERED");
  if (code === "LEDGER_BUSY" || status === 503) return out("LEDGER_BUSY", true);
  if (status === 403 || code === "FORBIDDEN") return out("FORBIDDEN");
  if (status === 404 || code === "NOT_FOUND") return out("NOT_FOUND");
  if (status === 400 || status === 422 || code === "VALIDATION_ERROR") return out("VALIDATION_ERROR");
  if (status >= 500) return out("SERVER", true);
  return out("GENERIC", true);
}

// Read failures (stock, movements, jobs, line lists): fixed strings only.
export function describeDsdReadFailure(result, { threw = false } = {}) {
  const M = DSD_MESSAGES;
  if (threw || !result || result.status === 0) return M.NETWORK;
  const code = String(errorCodeOf(result) || "");
  if (result.status === 401) return M.UNAUTHENTICATED;
  if (code === "NO_CURRENT_VEHICLE") return M.NO_CURRENT_VEHICLE;
  if (result.status === 403) return M.FORBIDDEN;
  if (result.status === 404) return M.NOT_FOUND;
  if (result.status === 429) return M.RATE_LIMITED;
  return M.LOAD_FAILED;
}
