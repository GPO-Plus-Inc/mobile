import { useMemo, useCallback, useEffect, useRef, useState } from "react";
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
  const companyScope = getRoleCapabilities(user?.role).listCompanyJobs === true;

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
          setCached({ jobs: parsed?.jobs || [], hasMore: !!parsed?.hasMore });
        } else if (mounted) {
          setCached({ jobs: [], hasMore: false });
        }
      } catch (e) {
        if (mounted) setCached({ jobs: [], hasMore: false });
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

  const query = useQuery({
    queryKey: jobsQueryKey({ user: { id: user?.id, organizationId: orgId }, origin, role, scope: requestedScope }),
    enabled: !!user,
    staleTime: 60_000, // 1 min
    initialData: cached.jobs.length
      ? { jobs: cached.jobs, hasMore: cached.hasMore, scope: requestedScope }
      : undefined,
    queryFn: async () => {
      const epoch = getSessionEpoch();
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
      const hasMore = !!data?.hasMore;
      // persist
      try {
        // F2: a sign-out while the request was in flight must not re-create the cache.
        if (isLocalWipeInProgress() || epoch !== getSessionEpoch()) {
          return { jobs: baseJobs, hasMore, scope };
        }
        await AsyncStorage.setItem(
          jobsStorageKey({ user: { id: user?.id, organizationId: orgId }, origin, role, scope }),
          JSON.stringify({ jobs: baseJobs, hasMore }),
        );
      } catch {}
      // reset extra pages when base refreshes
      setExtraPages([]);
      return { jobs: baseJobs, hasMore, scope };
    },
    select: (result) => result, // keep shape { jobs, hasMore }
    retry: 1,
  });

  const baseJobs = query.data?.jobs || cached.jobs || [];
  const baseHasMore = query.data?.hasMore ?? cached.hasMore ?? false;

  // Load more handler — fetch subsequent pages and append
  const loadMore = useCallback(async () => {
    if (loadingMore) return;
    try {
      setLoadingMore(true);
      const currentCount =
        baseJobs.length + extraPages.reduce((n, p) => n + p.length, 0);
      const { ok, data } = await fetchJobsPage({
        companyScope,
        role,
        limit: LIMIT,
        offset: currentCount,
      });
      if (!ok) return;
      const newPage = filterByType(data?.jobs || []);
      setExtraPages((prev) => [...prev, newPage]);
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, baseJobs.length, extraPages, role, filterByType, companyScope]);

  const jobs = useMemo(() => {
    return [...(baseJobs || []), ...extraPages.flat()];
  }, [baseJobs, extraPages]);

  const onRefresh = useCallback(() => {
    setExtraPages([]);
    queryClient.invalidateQueries({ queryKey: ["work-status"] });
    return query.refetch();
  }, [queryClient, query]);

  const nextJob = useMemo(() => {
    const now = new Date();
    const upcoming = (jobs || [])
      .filter((j) => j.scheduled_start)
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

  return {
    jobs,
    loading: query.isLoading && !cached.jobs.length,
    refreshing: query.isFetching,
    onRefresh,
    nextJob,
    loadMore,
    hasMore,
    loadingMore,
  };
}
