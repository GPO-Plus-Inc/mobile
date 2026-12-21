// Device Farm vc7 fix: the activity timeline is read from the GET /v1/jobs/:id response, which carries
// "activity" (mobile shape: id, activityType, description, at, actor_name) and "timeline" (web shape:
// id, type, at, actor { id, name }, data). GET /v1/jobs/:id/activity-log is not served by the API (404).
// Maps either list to the ActivityTimeline item shape. Missing or malformed data gives an empty list.

const TYPE_MAP = {
  status_changed: "job_status_changed",
  photo_uploaded: "photo_captured",
  note_updated: "note_added",
  // vc16: note events, whatever name the API uses, render as "Note Added".
  note: "note_added",
  activity_note: "note_added",
  note_created: "note_added",
  note_added: "note_added",
  job_note: "note_added",
  job_note_added: "note_added",
  job_note_created: "note_added",
};

// vc16: local Activity Timeline entry for a job note saved from the Notes section
// (POST /v1/jobs/:jobId/notes). Id is "job_note_<noteId>" so a server entry for the same note
// (same id, or metadata/data note id) replaces it instead of showing twice.
export const JOB_NOTE_TIMELINE_PREFIX = "job_note_";
const NOTE_TEXT_MAX = 140;

export function isNoteTimelineType(type) {
  return TYPE_MAP[String(type || "")] === "note_added";
}

function noteIdOf(e) {
  if (!e || typeof e !== "object") return null;
  const bags = [e, e.metadata, e.data].filter((b) => b && typeof b === "object");
  for (const b of bags) {
    for (const k of ["noteId", "note_id", "jobNoteId", "job_note_id"]) {
      if (b[k] !== undefined && b[k] !== null && b[k] !== "") return String(b[k]);
    }
  }
  const id = e.id != null ? String(e.id) : "";
  for (const p of [JOB_NOTE_TIMELINE_PREFIX, "note_"]) {
    if (id.startsWith(p) && id.length > p.length) return id.slice(p.length);
  }
  return null;
}

export function timelineNoteIdOf(e) {
  if (!e || typeof e !== "object") return null;
  const type = e.activity_type ?? e.activityType ?? e.type;
  return isNoteTimelineType(type) || String(e.id ?? "").startsWith(JOB_NOTE_TIMELINE_PREFIX) ? noteIdOf(e) : null;
}

export function jobNoteTimelineEntry(note) {
  if (!note || typeof note !== "object" || note.id === undefined || note.id === null) return null;
  const text = typeof note.text === "string" ? note.text.trim() : "";
  const count = Array.isArray(note.attachments) ? note.attachments.length : 0;
  const short = text.length > NOTE_TEXT_MAX ? text.slice(0, NOTE_TEXT_MAX - 1).trimEnd() + "…" : text;
  const description = short
    ? "Note added: " + short
    : count > 0
      ? "Note added (" + count + (count === 1 ? " attachment)" : " attachments)")
      : "Note added";
  return {
    id: JOB_NOTE_TIMELINE_PREFIX + String(note.id),
    activityType: "note_added",
    description,
    at: note.created_at || new Date().toISOString(),
    actor_name: typeof note.author_name === "string" && note.author_name !== "Unknown" ? note.author_name : "",
    metadata: { noteId: String(note.id) },
  };
}

const TYPE_LABEL = {
  created: "Job created",
  status_changed: "Status changed",
  assigned: "Technician assigned",
  note_updated: "Notes updated",
  note: "Note added",
  activity_note: "Note added",
  note_created: "Note added",
  note_added: "Note added",
  job_note: "Note added",
  job_note_added: "Note added",
  job_note_created: "Note added",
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
  // vc16: keep a server note id carried in "data" (web timeline shape) so a local note entry can be de-duplicated.
  // API api/job-notes-activity-timeline: activity-log entries for saved job notes carry top-level note_id.
  const topNoteId = e.noteId ?? e.note_id;
  const dataNoteId = e.data && typeof e.data === "object" ? (e.data.noteId ?? e.data.note_id ?? e.data.jobNoteId ?? e.data.job_note_id) : undefined;
  const carriedNoteId = topNoteId !== undefined && topNoteId !== null && topNoteId !== "" ? topNoteId : dataNoteId;
  const hasCarried = carriedNoteId !== undefined && carriedNoteId !== null && carriedNoteId !== "";
  const metadata =
    e.metadata && typeof e.metadata === "object"
      ? (hasCarried && e.metadata.noteId === undefined && e.metadata.note_id === undefined ? { ...e.metadata, noteId: String(carriedNoteId) } : e.metadata)
      : hasCarried
        ? { noteId: String(carriedNoteId) }
        : undefined;
  const actorName =
    e.user_name ?? e.actor_name ?? (e.actor && typeof e.actor === "object" ? e.actor.name : null) ?? "";
  return {
    id: e.id != null ? String(e.id) : "timeline-" + index,
    activity_type: TYPE_MAP[rawType] || rawType,
    activity_description: describe(e),
    timestamp_occurred: e.timestamp_occurred ?? e.at ?? null,
    user_name: typeof actorName === "string" ? actorName : "",
    metadata,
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
