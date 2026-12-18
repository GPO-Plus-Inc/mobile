// GET /v1/work-sessions `breaksToday` items are the contract WorkBreak:
//   { started_at: date-time, ended_at: date-time | null, kind: "lunch" | "break" }
// The history card used to read break_type, break_start, break_end, total_duration, and status.
// The API never sends those keys (openapi WorkBreak, additionalProperties: false). Every lunch
// then rendered as "Break", every timestamp was `new Date(undefined)` → "Invalid Date", and
// every duration was formatDuration(undefined) → "0m".
//
// POST /v1/lunch/start already stores kind "lunch" and POST /v1/break/start stores kind "break".
// This module only reads that response. No duration field is on WorkBreak; elapsed time is
// ended_at − started_at (or now − started_at while the row is still open).

import { formatDuration, formatTime, instantMs } from "@/utils/jobHelpers";

function has(row, key) {
  return !!row && Object.prototype.hasOwnProperty.call(row, key);
}

export function breakKind(row) {
  const raw = String(row?.kind ?? row?.break_type ?? row?.breakType ?? "")
    .trim()
    .toLowerCase();
  return raw === "lunch" ? "lunch" : "break";
}

export function breakStartedAt(row) {
  if (has(row, "started_at")) return row.started_at;
  if (has(row, "break_start")) return row.break_start;
  if (has(row, "start")) return row.start;
  return null;
}

export function breakEndedAt(row) {
  if (has(row, "ended_at")) return row.ended_at;
  if (has(row, "break_end")) return row.break_end;
  if (has(row, "end")) return row.end;
  return null;
}

// Open when the contract ended_at is null, or when an older row says status "active".
export function isBreakActive(row) {
  const status = typeof row?.status === "string" ? row.status.trim().toLowerCase() : "";
  if (status === "active") return true;
  if (status === "completed") return false;
  const end = breakEndedAt(row);
  return end == null || end === "";
}

// Seconds between the two timestamps (fractional, so a sub-second test break is not 0).
// null when a finished row has no usable clock (do not pretend that is zero minutes).
// An open row counts through `now`.
export function breakDurationSeconds(row, now = Date.now()) {
  const start = instantMs(breakStartedAt(row));
  const endValue = breakEndedAt(row);
  const end = endValue == null || endValue === "" ? null : instantMs(endValue);
  const active = isBreakActive(row);
  if (start != null && (end != null || active)) {
    const stop = end != null ? end : now;
    if (Number.isFinite(stop)) return Math.max(0, (stop - start) / 1000);
  }
  const explicit = row?.total_duration ?? row?.duration_seconds ?? row?.durationSeconds;
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= 0) return explicit;
  return null;
}

export function presentWorkBreak(row, { now = Date.now(), index = 0 } = {}) {
  const kind = breakKind(row);
  const startedAt = breakStartedAt(row);
  const endedAt = breakEndedAt(row);
  const active = isBreakActive(row);
  const durationSeconds = breakDurationSeconds(row, now);
  const startKey = startedAt == null ? "open" : String(startedAt);
  return {
    id: row?.id != null && row.id !== "" ? String(row.id) : `${kind}:${startKey}:${index}`,
    kind,
    label: kind === "lunch" ? "Lunch" : "Break",
    active,
    statusLabel: active ? "Active" : "Completed",
    startText: formatTime(startedAt),
    endText: active || endedAt == null || endedAt === "" ? "—" : formatTime(endedAt),
    durationSeconds,
    durationText: active ? "Running…" : durationSeconds == null ? "—" : formatDuration(durationSeconds),
  };
}

export function presentBreaksToday(rows, now = Date.now()) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => row && typeof row === "object")
    .map((row, index) => presentWorkBreak(row, { now, index }));
}
