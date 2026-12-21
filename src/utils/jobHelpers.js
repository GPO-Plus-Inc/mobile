import { BLEND } from "@/constants/brand";
export function getStatusColor(status) {
  const colors = {
    pending: "#6B7280",
    scheduled: "#F59E0B",
    in_progress: BLEND.primary,
    completed: "#10B981",
    cancelled: "#EF4444",
  };
  return colors[status] || colors.pending;
}

export function getStatusLabel(status) {
  const labels = {
    pending: "Pending",
    scheduled: "Scheduled",
    in_progress: "In Progress",
    completed: "Completed",
    cancelled: "Cancelled",
  };
  return labels[status] || status;
}

export function getPriorityColor(priority) {
  const colors = {
    low: "#10B981",
    normal: "#6B7280",
    high: "#F59E0B",
    urgent: "#EF4444",
  };
  const key = typeof priority === "string" ? priority.trim().toLowerCase() : "";
  return colors[key] || colors.normal;
}

// Elapsed time for the clock totals and for a finished break/lunch.
// A span under a minute used to floor to "0m", which reads as no time at all.
// Any positive span under one second is "<1s". 1–59 seconds are whole seconds.
// A true zero stays "0m". Longer spans keep hours and minutes, and keep leftover
// seconds so 90s is "1m 30s", not "1m".
// A missing or non-numeric value is "—" (never "Invalid Date", never a fake zero).
export function formatDuration(seconds) {
  const n = typeof seconds === "number" ? seconds : Number(seconds);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n === 0) return "0m";
  if (n < 1) return "<1s";
  const s = Math.floor(n);
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const base = h > 0 ? `${h}h ${m}m` : `${m}m`;
  return rem > 0 ? `${base} ${rem}s` : base;
}

export function formatTime(ts) {
  const ms = instantMs(ts);
  if (ms == null) return "—";
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// Epoch ms, or null when the value is not a real instant. `new Date(undefined)`
// is an Invalid Date, and toLocaleTimeString of that is the string "Invalid Date".
export function instantMs(ts) {
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  if (ts instanceof Date) {
    const t = ts.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof ts === "string" && ts.trim()) {
    const t = Date.parse(ts);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}
