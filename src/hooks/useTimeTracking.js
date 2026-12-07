import { useState, useEffect, useRef } from "react";

// PM-7 item 8: LOCAL-ONLY job timer. GET and POST /v1/jobs/:id/time-tracking are not served (API contract
// 1.2.9+), so this hook makes no network call. The clock the header shows comes from the job itself:
//   in_progress + actual_start -> running, elapsed since actual_start
//   completed with actual_start and actual_end -> the fixed duration
//   anything else (pending, paused, cancelled, no start time) -> 0:00, not running
// Paying or reporting time belongs to clock-in/out (work sessions), not to this display.
// startTimer / stopTimer / pauseTimer stay as local no-ops so job flows (useJobActions) that call them
// keep working: the job's own status update is what really starts, pauses and completes it.

export function jobElapsedSeconds(job, nowMs = Date.now()) {
  const start = Date.parse(job?.actual_start || "");
  if (!Number.isFinite(start)) return 0;
  const status = String(job?.status || "").toLowerCase();
  if (status === "in_progress") return Math.max(0, Math.floor((nowMs - start) / 1000));
  if (status === "completed") {
    const end = Date.parse(job?.actual_end || "");
    return Number.isFinite(end) ? Math.max(0, Math.floor((end - start) / 1000)) : 0;
  }
  return 0;
}

export function formatElapsed(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${minutes}:${secs.toString().padStart(2, "0")}`;
}

export function useTimeTracking(job) {
  const isActive = String(job?.status || "").toLowerCase() === "in_progress" && !!job?.actual_start;
  const [now, setNow] = useState(() => Date.now());
  const intervalRef = useRef(null);

  useEffect(() => {
    setNow(Date.now());
    if (!isActive) return undefined;
    intervalRef.current = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
      intervalRef.current = null;
    };
  }, [isActive, job?.actual_start]);

  const currentTime = jobElapsedSeconds(job, now);
  const noop = async () => {};

  return {
    currentTime,
    formattedTime: formatElapsed(currentTime),
    isActive,
    loading: false,
    actionLoading: false,
    startTimer: noop,
    stopTimer: noop,
    pauseTimer: noop,
    refreshData: noop,
    formatTime: formatElapsed,
  };
}
