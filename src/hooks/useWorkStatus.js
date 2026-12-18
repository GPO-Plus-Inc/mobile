import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { v1 } from "@/api/v1";
import { queryClockStatus, CLOCK_IN, sessionWithAttendance } from "@/utils/workSession";
import { runClockAction, runWorkAction } from "@/utils/clockAttempt";
import { formatDuration } from "@/utils/jobHelpers";

// enabled=false for roles without attendance.clock: no clock/break calls are offered or made.
export function useWorkStatus({ enabled = true } = {}) {
  const queryClient = useQueryClient();

  const workStatusQuery = useQuery({
    queryKey: ["work-status"],
    queryFn: async () => {
      const { ok, status, data } = await v1.getWorkStatus();
      if (!ok) {
        throw new Error(`Failed to load work status [${status}]`);
      }
      return data;
    },
    enabled,
    refetchInterval: 15_000,
    staleTime: 10_000,
    retry: 1,
  });

  // Clock in / out (Prism #108): one Idempotency-Key and one tap-time deviceTime per tap, reused by
  // every retry of that tap (utils/clockAttempt.js). Online only. Errors are fixed strings.
  const clockMutation = useMutation({
    mutationFn: (action) => runClockAction(v1, action),
    retry: (failureCount, error) => error?.retryable === true && failureCount < 2,
    retryDelay: 1500,
    onSuccess: (data) => {
      // Clocked in or out comes from attendance.status, never clock_out_time: while a same-day second
      // shift is open the server still shows the first shift's clock_out_time.
      queryClient.setQueryData(["work-status"], (prev) => sessionWithAttendance(prev, data?.attendance));
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["work-status"] });
    },
  });

  const lunchMutation = useMutation({
    mutationFn: (action) => runWorkAction(v1, action),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["work-status"] });
    },
  });

  const breakMutation = useMutation({
    mutationFn: (action) => runWorkAction(v1, action),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["work-status"] });
    },
  });

  // Server totals are seconds. Flooring those to whole minutes made a short lunch or
  // break read "0m" on the dashboard as well as in the history card.
  const totalSecs = Math.max(0, Number(workStatusQuery.data?.totalSecondsToday) || 0);
  const lunchSecs = Math.max(0, Number(workStatusQuery.data?.lunchSecondsToday) || 0);
  const restSecs = Math.max(0, Number(workStatusQuery.data?.restSecondsToday) || 0);
  const timeToday = formatDuration(totalSecs);
  const lunchToday = formatDuration(lunchSecs);
  const restToday = formatDuration(restSecs);

  const clockStatus = queryClockStatus(workStatusQuery);
  const isClockedIn = clockStatus === CLOCK_IN;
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
    clockStatus,
    lunchActive,
    breakActive,
    breaksToday,
  };
}
