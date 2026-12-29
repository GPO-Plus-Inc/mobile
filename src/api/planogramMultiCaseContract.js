// Isolated API contract adapter for multi-case display planograms & visit overrides.
// Aligned to /workspace/prism/handoff/planogram-multi-case/CONTRACT.md (api/planogram-multi-case).

export const MAX_OVERRIDE_QTY = 1000;
export const MAX_OVERRIDE_NOTE_LEN = 500;

export const OVERRIDE_REASONS = Object.freeze({
  short_inventory: "Short on inventory",
  inaccurate: "Planogram is inaccurate",
  other: "Other",
});

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

const trimmed = (v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

export function caseIdOf(entry) {
  return trimmed(entry?.caseId);
}

export function casePlanogramIdOf(entry) {
  return trimmed(entry?.planogramId) || trimmed(entry?.id);
}

export function caseLabelOf(entry) {
  return trimmed(entry?.label) || trimmed(entry?.caseLabel) || trimmed(entry?.name);
}

// Unique per-case item key for local state, compliance lookup, React keys, and testIDs.
// On multi-case jobs, item.itemId is an opaque composite key ("${caseId}:${planogramId}:${baseItemId}")
// returned by the API and kept verbatim. If a non-prefixed itemId is paired with a caseId,
// caseId is prepended locally so two cases sharing a planogram never collide in UI state.
export function planogramItemKey(item) {
  const rawId = item?.itemId !== undefined && item?.itemId !== null ? String(item.itemId) : "";
  const cid = caseIdOf(item);
  if (!cid) return rawId;
  if (rawId.startsWith(cid + ":") || rawId.startsWith(cid + "_")) return rawId;
  return cid + "::" + rawId;
}

// Strip a redundant "<caseLabel> · " (or "<caseLabel> - ") prefix from item names
// when the item is rendered underneath that display case's heading.
export function stripCasePrefix(itemName, caseLabel) {
  const name = typeof itemName === "string" ? itemName.trim() : "";
  const label = trimmed(caseLabel);
  if (!name || !label) return name;
  for (const sep of [" · ", " - ", ": "]) {
    const prefix = label + sep;
    if (name.startsWith(prefix)) {
      const rest = name.slice(prefix.length).trim();
      if (rest) return rest;
    }
  }
  return name;
}

// Group planogram items by (item.caseId ?? item.planogramId), ordered by planogram.cases,
// displaying case label (falling back to planogram.name) as the heading.
// Legacy single-planogram jobs (no cases array and no item caseId/caseLabel) return one
// ungrouped section with isCaseSection: false so existing flat rendering is preserved.
export function groupPlanogramItemsByCase(planogram, items) {
  const list = (Array.isArray(items) ? items : []).filter(isObj);
  const rawCases = Array.isArray(planogram?.cases) ? planogram.cases.filter(isObj) : [];
  // QA-1: API #344 returns cases: [{ id, name, label: "", caseId: null }] for locations without
  // display cases. Group by case only when a real caseId is present.
  const hasCaseMetadata =
    rawCases.some((c) => Boolean(caseIdOf(c))) || list.some((item) => Boolean(caseIdOf(item)));
  const fallbackName = trimmed(planogram?.name) || "Display Case";

  if (!hasCaseMetadata) {
    return [
      {
        key: "default",
        caseId: null,
        planogramId: trimmed(planogram?.id),
        label: null,
        isCaseSection: false,
        items: list,
      },
    ];
  }

  const sections = [];
  const byCaseId = new Map();
  const byPlanogramId = new Map();
  const dupPlanogramIds = new Set();

  rawCases.forEach((c, idx) => {
    const cid = caseIdOf(c);
    const pid = casePlanogramIdOf(c);
    const label = caseLabelOf(c) || fallbackName;
    const key = cid || pid || "case-" + idx;
    const sec = {
      key,
      caseId: cid,
      planogramId: pid,
      label,
      isCaseSection: true,
      items: [],
    };
    sections.push(sec);
    if (cid && !byCaseId.has(cid)) byCaseId.set(cid, sec);
    if (pid) {
      if (byPlanogramId.has(pid)) dupPlanogramIds.add(pid);
      else byPlanogramId.set(pid, sec);
    }
  });

  const adHoc = new Map();
  for (const item of list) {
    const cid = caseIdOf(item);
    const pid = trimmed(item?.planogramId);
    const label = trimmed(item?.caseLabel);
    let target =
      (cid && byCaseId.get(cid)) ||
      (pid && !dupPlanogramIds.has(pid) && byPlanogramId.get(pid)) ||
      null;

    if (!target) {
      const adHocKey = cid || pid || label || "display-case";
      target = adHoc.get(adHocKey);
      if (!target) {
        target = {
          key: adHocKey,
          caseId: cid,
          planogramId: pid,
          label: label || fallbackName,
          isCaseSection: true,
          items: [],
        };
        adHoc.set(adHocKey, target);
        sections.push(target);
      }
    }
    target.items.push(item);
  }

  return sections.filter((sec) => sec.items.length > 0);
}

// Wire format for one entry in POST /v1/jobs/:jobId/planogram/counts -> items[].
// Contract: strict { itemId, onShelfCount } where itemId is the opaque item.itemId from GET.
export function formatCountItemForApi(item, onShelfCount) {
  return {
    itemId: String(item?.itemId ?? ""),
    onShelfCount,
  };
}

// Wire format for one entry in POST /v1/jobs/:jobId/planogram/counts -> overrides[].
// Contract: { caseId?, planogramId, itemId, actualQty, reason, note? }.
export function formatOverrideForApi(item, { actualQty, reason, note }) {
  const cid = caseIdOf(item);
  return {
    ...(cid ? { caseId: cid } : {}),
    planogramId: String(item?.planogramId ?? ""),
    itemId: String(item?.itemId ?? ""),
    actualQty,
    reason,
    note,
  };
}

// Wire body for POST /v1/jobs/:jobId/planogram/counts.
export function buildVisitCountsApiBody(items, visit) {
  const body = {
    items: (Array.isArray(items) ? items : []).map((i) => ({
      itemId: String(i?.itemId ?? ""),
      onShelfCount: i?.onShelfCount,
    })),
  };
  if (visit && Number.isInteger(visit.generation)) {
    body.generation = visit.generation;
    body.overrides = Array.isArray(visit.overrides) ? visit.overrides : [];
  }
  return body;
}

// Wire mapping for PUT /v1/jobs/:jobId/planogram/cells/:cellId (scoped case/layout/generation key).
const SCOPED_CELL_RE = /^(?:([a-f0-9]{24})_)?([a-f0-9]{24})g(0|[1-9]\d{0,8})_(r\d+c\d+)$/;

export function parseScopedCellId(rawCellId) {
  const m = SCOPED_CELL_RE.exec(String(rawCellId));
  if (!m) return null;
  return {
    caseId: m[1] || null,
    planogramId: m[2],
    generation: Number(m[3]),
    cellId: m[4],
  };
}

export function buildScopedCellMeta(scoped) {
  if (!scoped) return {};
  return {
    ...(scoped.caseId ? { caseId: scoped.caseId } : {}),
    planogramId: scoped.planogramId,
    generation: scoped.generation,
  };
}
