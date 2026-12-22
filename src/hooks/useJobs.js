import { useMemo, useCallback, useEffect, useRef, useState, useContext } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useViewMode } from "@/utils/viewMode";
import { v1 } from "@/api/v1";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import { getSessionEpoch } from "@/utils/sessionReset";
import { jobCacheKey } from "@/api/offlineStorage";
import { apiOrigin } from "@/api/offlineQueue";
import { getApiBaseUrl } from "@/api/config";
import { getRoleCapabilities } from "@/utils/roleCapabilities";
import { isClosedJobStatus } from "@/utils/todaysQueue";
import { NavigationContext } from "@react-navigation/core";
import {
  applyConfirmedJobStatuses,
  jobsListRequestMarker,
  reconcileConfirmedJobStatuses,
  subscribeJobStatusChanges,
} from "@/utils/jobsListSync";

// Roles that list EVERY company job (Dispatch Manager) use the company scope (Prism API #44 planned
// contract: GET /v1/jobs?scope=company&date=all, same limit/offset/hasMore paging as today's list).
// On 403 SCOPE_NOT_ALLOWED, 400 or 422 (scope not shipped / not allowed) we fall back to the
// assigned-only list, never to something wider. Other errors surface as errors.
export const COMPANY_SCOPE_FALLBACK_STATUSES = Object.freeze([400, 403, 422]);
// The result carries `scope`: the list that was actually SERVED ("company" or "assigned"), so callers
// never file an assigned-only fallback under the company cache entry (Security F1).
export async function fetchJobsPage({ companyScope, role, limit, offset }) {
  if (companyScope) {
    const r = await v1.listCompanyJobs({ date: "all", limit, offset });
    if (r.ok || !COMPANY_SCOPE_FALLBACK_STATUSES.includes(r.status)) return { ...r, scope: "company" };
    // QA Low: not silent in development builds. No PII: status and error code only.
    if (typeof __DEV__ !== "undefined" && __DEV__) {
      console.warn(
        `[jobs] company list refused (${r.status}${r.data?.errorCode ? ` ${r.data.errorCode}` : ""}); showing the assigned-only list`,
      );
    }
  }
  const r = await v1.listJobs({ date: "today", limit, offset, role });
  return { ...r, scope: "assigned" };
}

// Security F1: one cache entry per {user, org, API origin, view role, SERVED scope}. Company and
// assigned lists never share an entry.
export function jobsStorageKey({ user, origin, role, scope }) {
  return jobCacheKey({
    userId: user?.id,
    orgId: user?.organizationId ?? user?.org_id ?? user?.organization_id,
    origin,
    role: scope === "company" ? `${role}:company` : role,
    date: scope === "company" ? "all" : "today",
  });
}

export function jobsQueryKey({ user, origin, role, scope }) {
  return [
    "jobs",
    user?.id ?? null,
    user?.organizationId ?? user?.org_id ?? user?.organization_id ?? null,
    origin ?? null,
    role ?? null,
    scope === "company" ? "company" : "assigned",
  ];
}

// Keep the first copy of each job id (pages can overlap when the server list shifts between requests).
export function dedupeJobsById(list) {
  const seen = new Set();
  const out = [];
  for (const j of list || []) {
    const id = j && j.id != null ? String(j.id) : null;
    if (id === null) {
      out.push(j);
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(j);
  }
  return out;
}

function intersect(a, b) {
  if (!Array.isArray(a) && !Array.isArray(b)) return [];
  const A = new Set(a || []);
  const out = [];
  (b || []).forEach((v) => {
    if (A.has(v)) out.push(v);
  });
  return out;
}

export function useJobs(user) {
  const queryClient = useQueryClient();
  const { role } = useViewMode(); // "technician" | "dsd" | ...
  // vc20: re-render when a job's confirmed status changes on the job screen, so the overlay applies.
  const [statusRevision, setStatusRevision] = useState(0);
  useEffect(() => subscribeJobStatusChanges(() => setStatusRevision((n) => n + 1)), []);
  // QA Low: once the company scope fails on a later page, this hook stays assigned-only until a refresh,
  // and page 1 is refetched as assigned-only (no mixed list types, gaps or duplicates).
  const [companyFallback, setCompanyFallback] = useState(false);
  const companyScope = getRoleCapabilities(user?.role).listCompanyJobs === true && !companyFallback;

  const [cached, setCached] = useState({ jobs: [], hasMore: false });
  const [extraPages, setExtraPages] = useState([]); // appended jobs from load more
  const [loadingMore, setLoadingMore] = useState(false);

  // F6/N5: the key is bound to user, org and the ACTIVE API origin (PR #22: it can change at runtime
  // on the web preview), so the origin is read per render and is a dependency of the memo.
  const origin = apiOrigin(getApiBaseUrl);
  const requestedScope = companyScope ? "company" : "assigned";
  const orgId = user?.organizationId ?? user?.org_id ?? user?.organization_id;
  // Preload reads only the REQUESTED scope's entry; writes go to the SERVED scope's entry.
  const storageKey = useMemo(
    () => jobsStorageKey({ user: { id: user?.id, organizationId: orgId }, origin, role, scope: requestedScope }),
    [user?.id, orgId, origin, role, requestedScope],
  );

  // Preload cached list for instant paint
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(storageKey);
        if (raw && mounted) {
          const parsed = JSON.parse(raw);
          setCached({ key: storageKey, jobs: parsed?.jobs || [], hasMore: !!parsed?.hasMore, savedAt: parsed?.savedAt || null });
        } else if (mounted) {
          setCached({ key: storageKey, jobs: [], hasMore: false });
        }
      } catch (e) {
        if (mounted) setCached({ key: storageKey, jobs: [], hasMore: false });
      }
    })();
    return () => {
      mounted = false;
    };
  }, [storageKey]);

  // GET /v1/jobs is already scoped to the caller's assigned jobs, so the old
  // role -> job_type defaults are gone. Filter only on an explicit allow list.
  const effectiveAllowedTypes = useMemo(
    () =>
      Array.isArray(user?.allowed_job_types) && user.allowed_job_types.length
        ? user.allowed_job_types
        : [],
    [user?.allowed_job_types],
  );

  const filterByType = useCallback(
    (inputJobs) => {
      if (!effectiveAllowedTypes || effectiveAllowedTypes.length === 0) {
        return inputJobs || [];
      }
      return (inputJobs || []).filter((j) =>
        effectiveAllowedTypes.includes(j.job_type || ""),
      );
    },
    [effectiveAllowedTypes],
  );

  const LIMIT = 25;
  // Only paint a cached list that was read for THIS key (scope/owner), never one left from another key.
  const cachedForKey = cached.key === storageKey;
  const cachedJobs = cachedForKey ? cached.jobs : [];

  const query = useQuery({
    queryKey: jobsQueryKey({ user: { id: user?.id, organizationId: orgId }, origin, role, scope: requestedScope }),
    enabled: !!user,
    staleTime: 60_000, // 1 min
    initialData: cachedJobs.length
      ? { jobs: cachedJobs, hasMore: cached.hasMore, scope: requestedScope }
      : undefined,
    queryFn: async () => {
      const epoch = getSessionEpoch();
      const startedAt = jobsListRequestMarker();
      const { ok, data, status, scope } = await fetchJobsPage({
        companyScope,
        role,
        limit: LIMIT,
        offset: 0,
      });
      if (!ok) {
        throw new Error(`Failed to load jobs [${status}]`);
      }
      const baseJobs = filterByType(data?.jobs || []);
      // vc20: this request started after some confirmed status changes; its answer wins for those jobs.
      reconcileConfirmedJobStatuses(baseJobs, startedAt);
      const hasMore = !!data?.hasMore;
      // persist
      try {
        // F2: a sign-out while the request was in flight must not re-create the cache.
        if (isLocalWipeInProgress() || epoch !== getSessionEpoch()) {
          return { jobs: baseJobs, hasMore, scope };
        }
        await AsyncStorage.setItem(
          jobsStorageKey({ user: { id: user?.id, organizationId: orgId }, origin, role, scope }),
          JSON.stringify({ jobs: baseJobs, hasMore, savedAt: new Date().toISOString() }),
        );
      } catch {}
      // reset extra pages when base refreshes
      setExtraPages([]);
      return { jobs: baseJobs, hasMore, scope };
    },
    select: (result) => result, // keep shape { jobs, hasMore }
    retry: 1,
  });

  const baseJobs = query.data?.jobs || cachedJobs || [];
  const baseHasMore = query.data?.hasMore ?? (cachedForKey ? cached.hasMore : false) ?? false;

  // Load more handler — fetch subsequent pages and append
  const loadMore = useCallback(async () => {
    if (loadingMore) return;
    try {
      setLoadingMore(true);
      const currentCount =
        baseJobs.length + extraPages.reduce((n, p) => n + p.length, 0);
      // Page N uses the scope page 1 was SERVED with, so a page-1 fallback never pages the company list.
      const baseScope = query.data?.scope ?? requestedScope;
      const startedAt = jobsListRequestMarker();
      const { ok, data, scope } = await fetchJobsPage({
        companyScope: baseScope === "company",
        role,
        limit: LIMIT,
        offset: currentCount,
      });
      if (!ok) return;
      if (scope !== baseScope) {
        // Company scope failed after page 1: drop the extra pages and refetch from page 1 as
        // assigned-only (the query key changes, so react-query loads page 1 again).
        setExtraPages([]);
        setCompanyFallback(true);
        return;
      }
      const newPage = filterByType(data?.jobs || []);
      reconcileConfirmedJobStatuses(newPage, startedAt);
      setExtraPages((prev) => [...prev, newPage]);
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, baseJobs.length, extraPages, role, filterByType, query.data?.scope, requestedScope]);

  const jobs = useMemo(() => {
    // vc20: overlay the status the server confirmed on the job screen (covers the cached list, the
    // saved offline copy and extra pages) until a newer list response replaces it.
    return applyConfirmedJobStatuses(dedupeJobsById([...(baseJobs || []), ...extraPages.flat()]));
  }, [baseJobs, extraPages, statusRevision]);

  // QA L-1: after a company-list fallback, leaving the fallback flips the query key to the company key. A
  // refetch fired in the same tick would still run the OLD (assigned) queryFn, and the company key would
  // show its cached page 1 (fresh for staleTime) without ever asking the server. So the refresh only flips
  // the flag, and this effect re-requests the list once the key really is the company one.
  const retryCompanyRef = useRef(false);
  useEffect(() => {
    if (retryCompanyRef.current && requestedScope === "company") {
      retryCompanyRef.current = false;
      query.refetch();
    }
  });

  // vc20: Home and the Jobs tab stay mounted inside the tab navigator, so coming back to them never
  // remounts or refetches. Refetch the list whenever this screen regains focus after being blurred
  // (e.g. Finish Job -> Home). Read from NavigationContext directly so trees without a navigator
  // (tests) are simply treated as focused. Listeners are removed on unmount.
  const navigation = useContext(NavigationContext);
  const refetchRef = useRef(null);
  refetchRef.current = () => {
    if (companyFallback) return;
    query.refetch();
  };
  useEffect(() => {
    if (!navigation || typeof navigation.addListener !== "function") return undefined;
    let blurred = typeof navigation.isFocused === "function" ? !navigation.isFocused() : false;
    const unsubBlur = navigation.addListener("blur", () => {
      blurred = true;
    });
    const unsubFocus = navigation.addListener("focus", () => {
      if (!blurred) return;
      blurred = false;
      if (typeof refetchRef.current === "function") refetchRef.current();
    });
    return () => {
      if (typeof unsubBlur === "function") unsubBlur();
      if (typeof unsubFocus === "function") unsubFocus();
    };
  }, [navigation]);

  const onRefresh = useCallback(() => {
    setExtraPages([]);
    queryClient.invalidateQueries({ queryKey: ["work-status"] });
    if (companyFallback) {
      // a manual refresh may try the company scope again (it falls back again on 400/403/422)
      retryCompanyRef.current = true;
      setCompanyFallback(false);
      return Promise.resolve();
    }
    return query.refetch();
  }, [queryClient, query, companyFallback]);

  const nextJob = useMemo(() => {
    const now = new Date();
    const upcoming = (jobs || [])
      .filter((j) => j.scheduled_start && !isClosedJobStatus(j.status))
      .sort((a, b) => new Date(a.scheduled_start) - new Date(b.scheduled_start))
      .find((j) => new Date(j.scheduled_start) >= now);
    return upcoming || null;
  }, [jobs]);

  const hasMore = useMemo(() => {
    // if we ever loaded an extra page and it was empty, there is no more
    if (
      extraPages.length > 0 &&
      extraPages[extraPages.length - 1].length < LIMIT
    ) {
      return false;
    }
    return baseHasMore;
  }, [extraPages, baseHasMore]);

  // Offline-first: when the list was last fetched from the server (else the saved copy's time).
  const lastUpdated =
    query.isFetched && !query.isError && query.dataUpdatedAt
      ? new Date(query.dataUpdatedAt)
      : cachedForKey && cached.savedAt
        ? new Date(cached.savedAt)
        : null;
  const fromCache = query.isError && cachedJobs.length > 0;

  return {
    jobs,
    lastUpdated,
    fromCache,
    loading: query.isLoading && !cachedJobs.length,
    refreshing: query.isFetching,
    onRefresh,
    nextJob,
    loadMore,
    hasMore,
    loadingMore,
  };
}
