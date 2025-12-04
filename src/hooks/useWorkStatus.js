import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { fetchWithAuth } from "@/utils/fetcher";

export function useWorkStatus() {
  const queryClient = useQueryClient();

  const workStatusQuery = useQuery({
    queryKey: ["work-status"],
    queryFn: async () => {
      const { ok, status, data } = await fetchWithAuth("/api/work-sessions", {
        timeout: 8000,
      });
      if (!ok) {
        throw new Error(`Failed to load work status [${status}]`);
      }
      return data;
    },
    refetchInterval: 15_000,
    staleTime: 10_000,
    retry: 1,
  });

  const clockMutation = useMutation({
    mutationFn: async (action) => {
      const { ok, data, status } = await fetchWithAuth("/api/work-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
        timeout: 8000,
      });
      if (!ok) {
        throw new Error(data?.error || `Failed to ${action.replace("_", " ")}`);
      }
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["work-status"] });
    },
  });

  const lunchMutation = useMutation({
    mutationFn: async (action) => {
      const { ok, data } = await fetchWithAuth("/api/work-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
        timeout: 8000,
      });
      if (!ok) {
        throw new Error(data?.error || `Failed to ${action.replace("_", " ")}`);
      }
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["work-status"] });
    },
  });

  const breakMutation = useMutation({
    mutationFn: async (action) => {
      const { ok, data } = await fetchWithAuth("/api/work-sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
        timeout: 8000,
      });
      if (!ok) {
        throw new Error(data?.error || `Failed to ${action.replace("_", " ")}`);
      }
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["work-status"] });
    },
  });

  const totalSecs = Math.max(
    0,
    Number(workStatusQuery.data?.totalSecondsToday) || 0,
  );
  const hours = Math.floor(totalSecs / 3600);
  const minutes = Math.floor((totalSecs % 3600) / 60);
  const timeToday = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;

  const lunchSecs = Math.max(
    0,
    Number(workStatusQuery.data?.lunchSecondsToday) || 0,
  );
  const lH = Math.floor(lunchSecs / 3600);
  const lM = Math.floor((lunchSecs % 3600) / 60);
  const lunchToday = lH > 0 ? `${lH}h ${lM}m` : `${lM}m`;

  const restSecs = Math.max(
    0,
    Number(workStatusQuery.data?.restSecondsToday) || 0,
  );
  const rH = Math.floor(restSecs / 3600);
  const rM = Math.floor((restSecs % 3600) / 60);
  const restToday = rH > 0 ? `${rH}h ${rM}m` : `${rM}m`;

  const isClockedIn = !!workStatusQuery.data?.isClockedIn;
  const lunchActive = !!workStatusQuery.data?.lunchActive;
  const breakActive = !!workStatusQuery.data?.breakActive;
  const breaksToday = workStatusQuery.data?.breaksToday || [];

  return {
    workStatusQuery,
    clockMutation,
    lunchMutation,
    breakMutation,
    timeToday,
    lunchToday,
    restToday,
    isClockedIn,
    lunchActive,
    breakActive,
    breaksToday,
  };
}
