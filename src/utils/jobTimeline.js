// Device Farm vc7 fix: the activity timeline is read from the GET /v1/jobs/:id response, which carries
// "activity" (mobile shape: id, activityType, description, at, actor_name) and "timeline" (web shape:
// id, type, at, actor { id, name }, data). GET /v1/jobs/:id/activity-log is not served by the API (404).
// Maps either list to the ActivityTimeline item shape. Missing or malformed data gives an empty list.

const TYPE_MAP = {
  status_changed: "job_status_changed",
  photo_uploaded: "photo_captured",
  note_updated: "note_added",
};

const TYPE_LABEL = {
  created: "Job created",
  status_changed: "Status changed",
  assigned: "Technician assigned",
  note_updated: "Notes updated",
  planogram_cell: "Planogram cell updated",
  photo_uploaded: "Photo uploaded",
  signature_captured: "Signature captured",
  completed: "Job finished",
};

function describe(e) {
  if (typeof e.description === "string" && e.description) return e.description;
  if (typeof e.activity_description === "string" && e.activity_description) return e.activity_description;
  const type = e.type ?? e.activityType ?? e.activity_type;
  const to = e.data && typeof e.data === "object" ? e.data.to : undefined;
  if (type === "status_changed" && typeof to === "string" && to) return "Status changed to " + to;
  return TYPE_LABEL[type] || "";
}

export function toTimelineItem(e, index = 0) {
  if (!e || typeof e !== "object") return null;
  const rawType = e.activity_type ?? e.activityType ?? e.type ?? "";
  const actorName =
    e.user_name ?? e.actor_name ?? (e.actor && typeof e.actor === "object" ? e.actor.name : null) ?? "";
  return {
    id: e.id != null ? String(e.id) : "timeline-" + index,
    activity_type: TYPE_MAP[rawType] || rawType,
    activity_description: describe(e),
    timestamp_occurred: e.timestamp_occurred ?? e.at ?? null,
    user_name: typeof actorName === "string" ? actorName : "",
    metadata: e.metadata && typeof e.metadata === "object" ? e.metadata : undefined,
    duration_seconds: typeof e.duration_seconds === "number" ? e.duration_seconds : 0,
  };
}

// detail: the adapted GET /v1/jobs/:id data ({ activity, timeline }). Newest first, as the server sorts it.
export function timelineFromJobDetail(detail) {
  if (!detail || typeof detail !== "object") return [];
  const activity = Array.isArray(detail.activity) ? detail.activity : [];
  const timeline = Array.isArray(detail.timeline) ? detail.timeline : [];
  const list = activity.length ? activity : timeline;
  return list.map(toTimelineItem).filter(Boolean);
}
