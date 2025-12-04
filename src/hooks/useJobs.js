import { useMemo, useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useViewMode } from "@/utils/viewMode";
import { fetchWithAuth } from "@/utils/fetcher";
import AsyncStorage from "@react-native-async-storage/async-storage";

function intersect(a, b) {
  if (!Array.isArray(a) && !Array.isArray(b)) return [];
  const A = new Set(a || []);
  const out = [];
  (b || []).forEach((v) => {
    if (A.has(v)) out.push(v);
  });
  return out;
}

const STORAGE_PREFIX = "jobs:v2"; // v2: includes role+date and server pagination shape

export function useJobs(user) {
  const queryClient = useQueryClient();
  const { role } = useViewMode(); // "technician" | "dsd" | ...

  const [cached, setCached] = useState({ jobs: [], hasMore: false });
  const [extraPages, setExtraPages] = useState([]); // appended jobs from load more
  const [loadingMore, setLoadingMore] = useState(false);

  const storageKey = useMemo(() => {
    const uid = user?.id || "anon";
    const r = role || "unknown";
    const date = "today";
    return `${STORAGE_PREFIX}:${uid}:${r}:${date}`;
  }, [user?.id, role]);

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

  const effectiveAllowedTypes = useMemo(() => {
    let defaults = [];
    if (role === "dsd") {
      defaults = ["DSD Delivery"];
    } else if (role === "technician") {
      defaults = ["Pool Maintenance", "Pool Repair", "General Service Call"];
    }
    const userAllowed = Array.isArray(user?.allowed_job_types)
      ? user.allowed_job_types
      : null;
    if (!userAllowed || userAllowed.length === 0) return defaults;
    return intersect(defaults, userAllowed);
  }, [role, user?.allowed_job_types]);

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
    queryKey: ["jobs", user?.id || null, role, "today"],
    enabled: !!user,
    staleTime: 60_000, // 1 min
    initialData: cached.jobs.length
      ? { jobs: cached.jobs, hasMore: cached.hasMore }
      : undefined,
    queryFn: async () => {
      const { ok, data, status } = await fetchWithAuth(
        `/api/jobs?date=today&limit=${LIMIT}&offset=0&role=${encodeURIComponent(role || "")}`,
        { timeout: 8000 },
      );
      if (!ok) {
        throw new Error(`Failed to load jobs [${status}]`);
      }
      const baseJobs = filterByType(data?.jobs || []);
      const hasMore = !!data?.hasMore;
      // persist
      try {
        await AsyncStorage.setItem(
          storageKey,
          JSON.stringify({ jobs: baseJobs, hasMore }),
        );
      } catch {}
      // reset extra pages when base refreshes
      setExtraPages([]);
      return { jobs: baseJobs, hasMore };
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
      const { ok, data } = await fetchWithAuth(
        `/api/jobs?date=today&limit=${LIMIT}&offset=${currentCount}&role=${encodeURIComponent(role || "")}`,
        { timeout: 8000 },
      );
      if (!ok) return;
      const newPage = filterByType(data?.jobs || []);
      setExtraPages((prev) => [...prev, newPage]);
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, baseJobs.length, extraPages, role, filterByType]);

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
