// vc14: Planogram Enforcement (api/planogram-enforcement). Pure helpers, no role checks.
// Branching is purely data-driven: the job carries planogramEnforcement.enforced and planogram.items.
import { errorCodeOf } from "@/api/errorCode";
import {
  MAX_OVERRIDE_QTY,
  MAX_OVERRIDE_NOTE_LEN,
  OVERRIDE_REASONS,
  planogramItemKey,
  groupPlanogramItemsByCase,
  stripCasePrefix,
  formatCountItemForApi,
  formatOverrideForApi,
} from "@/api/planogramMultiCaseContract";

export {
  MAX_OVERRIDE_QTY,
  MAX_OVERRIDE_NOTE_LEN,
  OVERRIDE_REASONS,
  planogramItemKey,
  groupPlanogramItemsByCase,
  stripCasePrefix,
};

export const MAX_ON_SHELF_COUNT = 1000000;

export const PLANOGRAM_MESSAGES = Object.freeze({
  invalid: "The planogram counts are not valid. Check each item and try again.",
  invalidOverride: "Check your restock override quantity (0–1,000) and reason, then try again.",
  staleVisit: "This job's display cases changed. Pull down to refresh and try again.",
  inventoryLimit: "Too many inventory lines for this job. Contact dispatch for help.",
  payloadTooLarge: "Too many planogram counts to save in one request. Contact dispatch for help.",
  noActivePlanogram: "This job no longer has an active planogram. Pull down to refresh the job.",
  jobCompleted: "This job is completed, so planogram counts can no longer be changed.",
  jobCancelled: "This job is cancelled, so planogram counts can no longer be changed.",
  jobClosed: "This job is closed, so planogram counts can no longer be changed.",
  forbidden: "You don't have permission to save planogram counts for this job.",
  notFound: "This job could not be found.",
  signedOut: "Please sign in again to save planogram counts.",
  rateLimited: "Too many requests. Please wait a moment and try again.",
  network: "Couldn't save planogram counts. Check your connection and try again.",
  loadNetwork: "Couldn't load the planogram. Check your connection and try again.",
  incomplete: "Count every planogram item before saving.",
});

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

// Data-driven only: enforced === true AND the planogram has at least one item. No role gate.
export function isPlanogramEnforced(job) {
  return Boolean(
    job?.planogramEnforcement?.enforced === true &&
      Array.isArray(job?.planogram?.items) &&
      job.planogram.items.length > 0,
  );
}

export function planogramItemsOf(planogram) {
  if (!isObj(planogram) || !Array.isArray(planogram.items)) return [];
  return planogram.items.filter((i) => isObj(i) && i.itemId !== undefined && i.itemId !== null && String(i.itemId) !== "");
}

function wholeOr(v, fallback) {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export function requiredQtyOf(item) {
  return wholeOr(item?.requiredQty, 0);
}

// Integer 0..1000000, or null when the input is blank / not a whole number.
// Out-of-range values are clamped into 0..1000000; fractions are rejected.
export function parseOnShelfCount(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "boolean") return null;
  let n;
  if (typeof raw === "number") {
    n = raw;
  } else if (typeof raw === "string") {
    const s = raw.trim();
    if (s === "" || !/^-?\d+(\.\d+)?$/.test(s)) return null;
    n = Number(s);
  } else {
    return null;
  }
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  if (n < 0) return 0;
  if (n > MAX_ON_SHELF_COUNT) return MAX_ON_SHELF_COUNT;
  return n;
}

// Strict check used before sending: a real integer inside the range (no clamping).
export function isValidOnShelfCount(v) {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_ON_SHELF_COUNT;
}

// vc15: shelf/column position label from planogram.items. Trimmed string, or null when null/empty/absent.
export function positionLabelOf(item) {
  const v = item?.positionLabel ?? item?.position_label;
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

// vc15 copy: arrival count -> set point restock instruction.
export const PLANOGRAM_STEPS_COPY =
  "Step 1: Count what's on the shelf upon arrival. Step 2: Restock the exact amount shown below to reach the set point.";
export const ARRIVAL_COUNT_LABEL = "On shelf upon arrival";

export function setPointText(requiredQty) {
  return "Set point: " + requiredQty;
}

// Prominent per-row restock directive.
export function restockDirective(row) {
  if (!row || !row.isCounted) return "Enter arrival count above";
  if (row.toAddQty > 0) return "Add " + row.toAddQty + " more to reach set point of " + row.requiredQty;
  return "At set point (" + row.requiredQty + ") — Add 0";
}

export function computePlanogramRow(item, onShelfCount) {
  const requiredQty = requiredQtyOf(item);
  const counted = isValidOnShelfCount(onShelfCount);
  const toAddQty = counted ? Math.max(0, requiredQty - onShelfCount) : null;
  return {
    itemKey: planogramItemKey(item),
    itemId: item?.itemId !== undefined && item?.itemId !== null ? String(item.itemId) : "",
    caseId: typeof item?.caseId === "string" && item.caseId.trim() !== "" ? item.caseId.trim() : null,
    name: typeof item?.name === "string" ? item.name : "",
    sku: typeof item?.sku === "string" && item.sku.trim() !== "" ? item.sku : null,
    // vc15: additive API field (e.g. "Shelf 1, Col A"); null when absent, empty or not a string.
    positionLabel: positionLabelOf(item),
    requiredQty,
    onShelfCount: counted ? onShelfCount : null,
    toAddQty,
    isFull: counted && onShelfCount >= requiredQty,
    isCounted: counted,
  };
}

export function countFor(countsByKey, itemOrId) {
  if (!countsByKey || typeof countsByKey !== "object") return null;
  const key = isObj(itemOrId) ? planogramItemKey(itemOrId) : String(itemOrId);
  const v = countsByKey[key];
  return isValidOnShelfCount(v) ? v : null;
}

export function computePlanogramSummary(items, countsByKey) {
  const list = (Array.isArray(items) ? items : []).filter(isObj);
  let countedCount = 0;
  let totalToAdd = 0;
  for (const item of list) {
    const c = countFor(countsByKey, item);
    if (c === null) continue;
    countedCount += 1;
    totalToAdd += Math.max(0, requiredQtyOf(item) - c);
  }
  return {
    countedCount,
    totalCount: list.length,
    totalToAdd,
    allCounted: list.length > 0 && countedCount === list.length,
  };
}

// Exact 1:1 payload in planogram.items order. Returns null if any item is uncounted.
export function buildPlanogramCountsPayload(items, countsByKey) {
  const list = (Array.isArray(items) ? items : []).filter(isObj);
  if (list.length === 0) return null;
  const out = [];
  for (const item of list) {
    const c = countFor(countsByKey, item);
    if (c === null) return null;
    out.push(formatCountItemForApi(item, c));
  }
  return out;
}

function snapshotEntries(snapshot) {
  if (Array.isArray(snapshot)) return snapshot;
  if (!isObj(snapshot)) return [];
  if (Array.isArray(snapshot.items)) return snapshot.items;
  if (Array.isArray(snapshot.counts)) return snapshot.counts;
  if (isObj(snapshot.counts)) {
    return Object.entries(snapshot.counts).map(([itemId, v]) =>
      isObj(v) ? { itemId, ...v } : { itemId, onShelfCount: v },
    );
  }
  return [];
}

// Pre-fill: saved compliance snapshot first (items / counts shapes), then counts the server
// merged onto planogram.items (onShelfCount). Only items of the current planogram are kept.
// Keyed by planogramItemKey so two display cases sharing a planogram stay independent.
export function extractInitialPlanogramCounts(planogram, compliance) {
  const items = planogramItemsOf(planogram);
  const known = new Set(items.map((i) => planogramItemKey(i)));
  const out = {};
  for (const e of snapshotEntries(compliance)) {
    if (!isObj(e) || e.itemId === undefined || e.itemId === null) continue;
    const key = planogramItemKey(e);
    if (!known.has(key) || out[key] !== undefined) continue;
    const c = e.onShelfCount ?? e.on_shelf_count ?? e.count;
    if (isValidOnShelfCount(c)) out[key] = c;
  }
  for (const i of items) {
    const key = planogramItemKey(i);
    if (out[key] !== undefined) continue;
    if (isValidOnShelfCount(i.onShelfCount)) out[key] = i.onShelfCount;
  }
  return out;
}

export function hasSavedCompliance(compliance) {
  return snapshotEntries(compliance).some((e) => isObj(e) && isValidOnShelfCount(e.onShelfCount ?? e.on_shelf_count ?? e.count));
}

// Fixed user-facing copy keyed on status and error code. Never returns server text.
// phase: "save" | "load".
export function mapPlanogramError(err, phase = "save") {
  const fallback = phase === "load" ? PLANOGRAM_MESSAGES.loadNetwork : PLANOGRAM_MESSAGES.network;
  if (!err || typeof err !== "object") return fallback;
  const status = Number(err.status);
  if (err.network || !Number.isFinite(status) || status === 0) return fallback;
  const code = errorCodeOf(err);
  if (code === "INVALID_OVERRIDE" || code === "OVERRIDE_LIMIT_EXCEEDED" || code === "OVERRIDE_REASON_REQUIRED") {
    return PLANOGRAM_MESSAGES.invalidOverride;
  }
  if (code === "STALE_VISIT" || code === "GENERATION_MISMATCH" || code === "PLANOGRAM_CHANGED") {
    return PLANOGRAM_MESSAGES.staleVisit;
  }
  if (code === "JOB_LINE_LIMIT" || code === "INVENTORY_LINE_LIMIT" || code === "INVENTORY_LIMIT_EXCEEDED") {
    return PLANOGRAM_MESSAGES.inventoryLimit;
  }
  if (status === 400 || code === "PLANOGRAM_COUNTS_INVALID") {
    if (code === "PLANOGRAM_COUNTS_INVALID" || status === 400) return PLANOGRAM_MESSAGES.invalid;
  }
  if (code === "NO_ACTIVE_PLANOGRAM") return PLANOGRAM_MESSAGES.noActivePlanogram;
  if (code === "JOB_COMPLETED") return PLANOGRAM_MESSAGES.jobCompleted;
  if (code === "JOB_CANCELLED") return PLANOGRAM_MESSAGES.jobCancelled;
  if (code === "JOB_CLOSED") return PLANOGRAM_MESSAGES.jobClosed;
  if (status === 401) return PLANOGRAM_MESSAGES.signedOut;
  if (status === 403) return PLANOGRAM_MESSAGES.forbidden;
  if (status === 404) return PLANOGRAM_MESSAGES.notFound;
  if (status === 409) return PLANOGRAM_MESSAGES.jobClosed;
  if (status === 413) return PLANOGRAM_MESSAGES.payloadTooLarge;
  if (status === 422) return PLANOGRAM_MESSAGES.invalid;
  if (status === 429) return PLANOGRAM_MESSAGES.rateLimited;
  return fallback;
}

// True when a save refusal means the job is closed / the planogram changed: the screen should refresh.
export function planogramErrorNeedsRefresh(err) {
  const code = errorCodeOf(err);
  return (
    Number(err?.status) === 409 ||
    code === "NO_ACTIVE_PLANOGRAM" ||
    code === "JOB_COMPLETED" ||
    code === "JOB_CANCELLED" ||
    code === "STALE_VISIT" ||
    code === "GENERATION_MISMATCH" ||
    code === "PLANOGRAM_CHANGED"
  );
}

// Counts are observations. A visit override can raise or lower the actual restock quantity
// (0..1000, different from suggested) with a required reason (and note when reason is "other").
export function visitChanges(items, counts, drafts) {
  const overrides = [];
  let total = 0;
  for (const item of Array.isArray(items) ? items : []) {
    const key = planogramItemKey(item);
    const row = computePlanogramRow(item, counts?.[key]);
    const draft = drafts?.[key];
    if (!draft) {
      total += item.overridden && item.onShelfCount === row.onShelfCount ? item.addedQty : row.toAddQty || 0;
      continue;
    }
    const rawQty = typeof draft.qty === "string" ? draft.qty.trim() : "";
    const note = (draft.note || "").trim();
    const actualQty = Number(rawQty);
    if (
      !item.planogramId ||
      !row.isCounted ||
      !/^\d+$/.test(rawQty) ||
      !Number.isInteger(actualQty) ||
      actualQty < 0 ||
      actualQty > MAX_OVERRIDE_QTY ||
      actualQty === row.toAddQty ||
      !Object.prototype.hasOwnProperty.call(OVERRIDE_REASONS, draft.reason) ||
      (draft.reason === "other" && !note) ||
      note.length > MAX_OVERRIDE_NOTE_LEN
    ) {
      return null;
    }
    overrides.push(formatOverrideForApi(item, { actualQty, reason: draft.reason, note }));
    total += actualQty;
  }
  return { overrides, total };
}
