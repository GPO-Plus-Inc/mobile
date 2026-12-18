// GET /v1/work-sessions (contract openapi.yaml getWorkSession, schema WorkSession):
//   { isClockedIn: boolean, lunchActive: boolean, breakActive: boolean,
//     totalSecondsToday, lunchSecondsToday, restSecondsToday: integer >= 0,
//     breaksToday: WorkBreak[] }
// WorkBreak is { started_at, ended_at: date-time|null, kind: "lunch"|"break" }.
// There is no break_type, break_start, break_end, total_duration, or status. See workBreaks.js.
// All seven keys are required and `isClockedIn` is a real boolean. Anything else (a 404 from a
// server that does not serve the route yet, a login body, an HTML error page) is NOT "clocked
// out": the state is unknown. Start is only blocked with "Clock In Required" when the server
// said isClockedIn === false.
export const CLOCK_IN = "in";
export const CLOCK_OUT = "out";
export const CLOCK_UNKNOWN = "unknown";

export function isWorkSession(data) {
  return (
    !!data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    typeof data.isClockedIn === "boolean"
  );
}

// "in" | "out" | "unknown"
export function clockInStatus(data) {
  if (!isWorkSession(data)) return CLOCK_UNKNOWN;
  return data.isClockedIn ? CLOCK_IN : CLOCK_OUT;
}

// The state to act on, from a React Query result for GET /v1/work-sessions. The last good body
// is only trusted while the latest fetch has not failed: after a refetch error (offline, 5xx,
// 404) the cached `isClockedIn: true` is stale and the state goes back to unknown (fail closed).
export function queryClockStatus(query) {
  if (!query || query.isError || !query.isSuccess) return CLOCK_UNKNOWN;
  return clockInStatus(query.data);
}

// WorkSession shaped like the contract, with the caller clocked out. Used to set the cached
// state to "out" right after the server answers 409 NOT_CLOCKED_IN (then GET /v1/work-sessions
// is refetched for the real answer).
export function clockedOutSession(prev) {
  const base = isWorkSession(prev) ? prev : {};
  return {
    totalSecondsToday: 0,
    lunchSecondsToday: 0,
    restSecondsToday: 0,
    breaksToday: [],
    ...base,
    isClockedIn: false,
    lunchActive: false,
    breakActive: false,
  };
}

// Clock-in / clock-out answers carry the day's attendance row. Clocked in or out is read from its
// `status` ONLY, never from clock_out_time: while a same-day second shift is open the server keeps the
// first shift's clock_out_time (Prism #108, offlineClockController.js) and status says "clocked_in".
// Lunch and break are on the clock. Anything else (no row, unknown status) is unknown.
const ON_CLOCK_STATUSES = ["clocked_in", "lunch", "break"];
export function clockStateFromAttendance(attendance) {
  const status = attendance && typeof attendance === "object" ? String(attendance.status || "") : "";
  if (ON_CLOCK_STATUSES.includes(status)) return CLOCK_IN;
  if (status === "clocked_out") return CLOCK_OUT;
  return CLOCK_UNKNOWN;
}

// The cached WorkSession with isClockedIn set from a clock answer's attendance.status, so the button
// flips at once (GET /v1/work-sessions is refetched right after for the real totals). Returns `prev`
// unchanged when the status is unknown or there is no well-formed cached session to update.
export function sessionWithAttendance(prev, attendance) {
  const state = clockStateFromAttendance(attendance);
  if (state === CLOCK_UNKNOWN || !isWorkSession(prev)) return prev;
  if (state === CLOCK_OUT) return clockedOutSession(prev);
  return { ...prev, isClockedIn: true };
}
