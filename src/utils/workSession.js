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
