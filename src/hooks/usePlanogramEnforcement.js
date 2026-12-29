// vc14: Planogram Enforcement (api/planogram-enforcement). Per-item on-shelf counts for an enforced job.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { v1 as defaultApi } from "@/api/v1";
import {
  visitChanges,
  MAX_ON_SHELF_COUNT,
  PLANOGRAM_MESSAGES,
  buildPlanogramCountsPayload,
  computePlanogramSummary,
  extractInitialPlanogramCounts,
  groupPlanogramItemsByCase,
  mapPlanogramError,
  parseOnShelfCount,
  planogramErrorNeedsRefresh,
  planogramItemKey,
  planogramItemsOf,
  requiredQtyOf,
} from "@/utils/planogram";

const sameCounts = (a, b) => {
  const ka = Object.keys(a || {});
  const kb = Object.keys(b || {});
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
};

export function usePlanogramEnforcement(job, { api = defaultApi, jobId, onSaved } = {}) {
  const id = jobId ?? job?.id ?? job?._id ?? null;
  const planogram = job?.planogram ?? null;
  const planogramId = planogram?.id ?? job?.planogramEnforcement?.planogramId ?? null;
  const jobCompliance = job?.planogramCompliance ?? null;

  const initial = useMemo(
    () => extractInitialPlanogramCounts(planogram, jobCompliance),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [planogram, jobCompliance],
  );

  const [drafts, setDrafts] = useState({});
  const visitKey =
    String(id) +
    "|" +
    planogramId +
    "|" +
    planogram?.generation +
    "|" +
    (planogram?.cases || [])
      .map((c) => [c.caseId, c.planogramId ?? c.id, c.label].join(":"))
      .join(",");
  const [counts, setCounts] = useState(initial);
  const [savedCounts, setSavedCounts] = useState(initial);
  const [savedCompliance, setSavedCompliance] = useState(jobCompliance);
  const items = useMemo(() => {
    const saved = new Map((savedCompliance?.items || []).map((row) => [planogramItemKey(row), row]));
    return planogramItemsOf(planogram).map((item) => {
      const key = planogramItemKey(item);
      const row = saved.get(key) || (!item.caseId ? saved.get(String(item.itemId)) : null);
      if (!row || !item.planogramId) return item;
      return { ...item, overridden: !!row.overridden, addedQty: row.addedQty, onShelfCount: row.onShelfCount };
    });
  }, [planogram, savedCompliance]);
  const caseSections = useMemo(() => groupPlanogramItemsByCase(planogram, items), [planogram, items]);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [errorPhase, setErrorPhase] = useState(null);
  const savingRef = useRef(false);
  const dirtyRef = useRef(false);
  const aliveRef = useRef(true);
  const keyRef = useRef(visitKey);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // Adopt server counts when the job (re)loads, unless the driver has unsaved edits.
  useEffect(() => {
    const key = visitKey;
    const switched = key !== keyRef.current;
    keyRef.current = key;
    if (switched) {
      dirtyRef.current = false;
      setDrafts({});
    }
    if (!switched && dirtyRef.current) return;
    setCounts(initial);
    setSavedCounts(initial);
    setSavedCompliance(jobCompliance);
    if (switched) setError(null);
  }, [initial, visitKey, jobCompliance]);

  // When the job response did not carry the planogram items' counts or a snapshot, read
  // GET /v1/jobs/:jobId/planogram once for the saved snapshot.
  const needsFetch = items.length > 0 && Object.keys(initial).length === 0 && !jobCompliance;
  const fetchSaved = useCallback(async () => {
    if (!id || typeof api.getJobPlanogram !== "function") return;
    setLoading(true);
    try {
      const r = await api.getJobPlanogram(id);
      if (!aliveRef.current) return;
      if (r && r.ok) {
        const d = r.data || {};
        const pg = d.planogram || planogram;
        const next = extractInitialPlanogramCounts(pg, d.compliance ?? d.planogramCompliance ?? null);
        if (!dirtyRef.current) {
          setCounts(next);
          setSavedCounts(next);
        }
        if (d.compliance) setSavedCompliance(d.compliance);
        setError(null);
      } else {
        setError(mapPlanogramError(r, "load"));
        setErrorPhase("load");
      }
    } catch (e) {
      if (aliveRef.current) {
        setError(mapPlanogramError({ network: true }, "load"));
        setErrorPhase("load");
      }
    } finally {
      if (aliveRef.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, api]);

  useEffect(() => {
    if (needsFetch) fetchSaved();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsFetch, visitKey]);

  const itemByKey = useMemo(() => new Map(items.map((i) => [planogramItemKey(i), i])), [items]);

  const put = useCallback((itemKey, value) => {
    const key = String(itemKey);
    if (!itemByKey.has(key)) return;
    dirtyRef.current = true;
    setCounts((prev) => {
      const next = { ...prev };
      if (value === null) delete next[key];
      else next[key] = value;
      return next;
    });
    setError((e) => (e ? null : e));
  }, [itemByKey]);

  const currentOf = (prev, key) => (typeof prev[key] === "number" ? prev[key] : null);

  const increment = useCallback((itemKey) => {
    const key = String(itemKey);
    if (!itemByKey.has(key)) return;
    dirtyRef.current = true;
    setCounts((prev) => {
      const cur = currentOf(prev, key);
      return { ...prev, [key]: cur === null ? 1 : Math.min(MAX_ON_SHELF_COUNT, cur + 1) };
    });
    setError((e) => (e ? null : e));
  }, [itemByKey]);

  const decrement = useCallback((itemKey) => {
    const key = String(itemKey);
    if (!itemByKey.has(key)) return;
    dirtyRef.current = true;
    setCounts((prev) => {
      const cur = currentOf(prev, key);
      return { ...prev, [key]: cur === null ? 0 : Math.max(0, cur - 1) };
    });
    setError((e) => (e ? null : e));
  }, [itemByKey]);

  // Direct keypad input: blank clears the count; otherwise parsed (clamped 0..1000000).
  const setExact = useCallback((itemKey, raw) => {
    if (typeof raw === "string" && raw.trim() === "") {
      put(itemKey, null);
      return;
    }
    const v = parseOnShelfCount(raw);
    if (v === null) return; // ignore non-numeric keystrokes
    put(itemKey, v);
  }, [put]);

  const setZero = useCallback((itemKey) => put(itemKey, 0), [put]);
  const setFull = useCallback((itemKey) => {
    const item = itemByKey.get(String(itemKey));
    if (!item) return;
    put(itemKey, Math.min(MAX_ON_SHELF_COUNT, requiredQtyOf(item)));
  }, [itemByKey, put]);

  const summary = useMemo(() => computePlanogramSummary(items, counts), [items, counts]);
  const changes = useMemo(() => visitChanges(items, counts, drafts), [items, counts, drafts]);
  const dirty = !sameCounts(counts, savedCounts) || Object.keys(drafts).length > 0;
  const editOverride = useCallback((key, fields) => {
    const k = String(key);
    dirtyRef.current = true;
    setDrafts((prev) => {
      const next = { ...prev };
      if (fields === null) delete next[k];
      else next[k] = { ...prev[k], ...fields };
      return next;
    });
  }, []);

  const saveCounts = useCallback(async () => {
    if (savingRef.current) return { ok: false, skipped: true };
    const payload = buildPlanogramCountsPayload(items, counts);
    if (!changes) return { ok: false };
    if (!payload) {
      setError(PLANOGRAM_MESSAGES.incomplete);
      setErrorPhase("save");
      return { ok: false };
    }
    if (!id) return { ok: false };
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const r = Number.isInteger(planogram?.generation)
        ? await api.submitJobPlanogramCounts(id, payload, { generation: planogram.generation, overrides: changes.overrides })
        : await api.submitJobPlanogramCounts(id, payload);
      if (r && r.ok) {
        const d = r.data || {};
        const compliance = d.compliance ?? d.planogramCompliance ?? null;
        const next = compliance || d.planogram ? extractInitialPlanogramCounts(d.planogram || planogram, compliance) : null;
        const saved =
          next && Object.keys(next).length > 0
            ? next
            : Object.fromEntries(items.map((item, idx) => [planogramItemKey(item), payload[idx].onShelfCount]));
        dirtyRef.current = false;
        if (aliveRef.current) {
          setDrafts({});
          setCounts(saved);
          setSavedCounts(saved);
          setSavedCompliance(compliance || { items: payload });
        }
        if (typeof onSaved === "function") Promise.resolve(onSaved(d)).catch(() => {});
        return { ok: true, data: d };
      }
      if (aliveRef.current) {
        setError(mapPlanogramError(r, "save"));
        setErrorPhase("save");
      }
      if (planogramErrorNeedsRefresh(r) && typeof onSaved === "function") Promise.resolve(onSaved(null)).catch(() => {});
      return { ok: false, status: r?.status };
    } catch (e) {
      if (aliveRef.current) {
        setError(mapPlanogramError({ network: true }, "save"));
        setErrorPhase("save");
      }
      return { ok: false, status: 0 };
    } finally {
      savingRef.current = false;
      if (aliveRef.current) setSaving(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, api, items, counts, planogram, onSaved, changes]);

  const retry = useCallback(() => {
    if (errorPhase === "load") return fetchSaved();
    return saveCounts();
  }, [errorPhase, fetchSaved, saveCounts]);

  const clearError = useCallback(() => setError(null), []);

  return {
    items,
    caseSections,
    counts,
    savedCounts,
    savedCompliance,
    hasSaved: !!savedCompliance && Object.keys(savedCounts).length > 0,
    drafts,
    editOverride,
    changes,
    summary,
    dirty,
    saving,
    loading,
    error,
    errorPhase,
    increment,
    decrement,
    setExact,
    setZero,
    setFull,
    saveCounts,
    retry,
    clearError,
    refetch: fetchSaved,
  };
}

export default usePlanogramEnforcement;
