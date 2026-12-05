// GET /v1/work-sessions (contract openapi.yaml getWorkSession, schema WorkSession):
//   { isClockedIn: boolean, lunchActive: boolean, breakActive: boolean,
//     totalSecondsToday, lunchSecondsToday, restSecondsToday: integer >= 0, breaksToday: [] }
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
