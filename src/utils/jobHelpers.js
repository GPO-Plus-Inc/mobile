export function getStatusColor(status) {
  const colors = {
    pending: "#6B7280",
    scheduled: "#F59E0B",
    in_progress: "#3B82F6",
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

export function formatDuration(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
