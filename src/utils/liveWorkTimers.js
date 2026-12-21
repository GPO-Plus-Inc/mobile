// vc16: real-time "Hours Today", "Lunch" and "Break" counters on the clock-in / clock-out (Home) card.
//
// GET /v1/work-sessions returns server totals (totalSecondsToday, restSecondsToday) computed at the
// moment of the request, and Mobile only re-reads it every 15 s (refetchInterval), so both numbers
// used to jump every ~15 s. These helpers advance the totals locally, once per second, from the
// moment the server answer arrived (query.dataUpdatedAt), with no extra API calls:
//   - clocked in and not on lunch / break: Hours Today = totalSecondsToday + seconds since the answer
//   - on break (or lunch) or clocked out: Hours Today stays at the server total (break time is not
//     worked time; the open work entry was closed when the break started)
//   - break active: Break = restSecondsToday + seconds since the answer (restSecondsToday already
//     includes the open break up to the server's "now")
//   - otherwise Break stays at the server total
//   - lunch active: Lunch = lunchSecondsToday + seconds since the answer (same rule as Break)
//   - otherwise Lunch stays at the server total
// Anchoring on the server totals (instead of now - started_at) keeps the value continuous across the
// 15 s refreshes and immune to phone/server clock skew.
import { breakKind, breakStartedAt, isBreakActive } from "@/utils/workBreaks";
import { instantMs } from "@/utils/jobHelpers";

const secs = (v) => Math.max(0, Number(v) || 0);

export function elapsedSinceSeconds(fetchedAtMs, nowMs) {
  const from = Number(fetchedAtMs);
  const to = Number(nowMs);
  if (!Number.isFinite(from) || from <= 0 || !Number.isFinite(to)) return 0;
  return Math.max(0, Math.floor((to - from) / 1000));
}

// The open break row's server started_at (ms), or null. Informational: the live counter is anchored
// on the server total, which already includes now - started_at at the time of the answer.
export function activeBreakStartedAtMs(session) {
  const rows = Array.isArray(session?.breaksToday) ? session.breaksToday : [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row && breakKind(row) === "break" && isBreakActive(row)) {
      const ms = instantMs(breakStartedAt(row));
      if (ms != null) return ms;
    }
  }
  return null;
}

export function liveHoursWorkedSeconds(session, fetchedAtMs, nowMs) {
  const base = secs(session?.totalSecondsToday);
  if (!session || session.isClockedIn !== true || session.breakActive || session.lunchActive) return base;
  return base + elapsedSinceSeconds(fetchedAtMs, nowMs);
}

export function liveBreakSeconds(session, fetchedAtMs, nowMs) {
  const base = secs(session?.restSecondsToday);
  if (!session || session.breakActive !== true) return base;
  return base + elapsedSinceSeconds(fetchedAtMs, nowMs);
}

export function liveLunchSeconds(session, fetchedAtMs, nowMs) {
  const base = secs(session?.lunchSecondsToday);
  if (!session || session.lunchActive !== true) return base;
  return base + elapsedSinceSeconds(fetchedAtMs, nowMs);
}

// Same shape as formatDuration, but the seconds part is always shown and zero-padded ("1m 02s",
// "1h 02m 05s") so the value changes every second and keeps a steady width with tabular numerals.
export function formatLiveDuration(seconds) {
  const n = typeof seconds === "number" ? seconds : Number(seconds);
  if (!Number.isFinite(n) || n < 0) return "\u2014";
  const s = Math.floor(n);
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m ${rem}s` : `${m}m ${rem}s`;
}
