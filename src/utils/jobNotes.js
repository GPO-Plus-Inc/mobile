// vc14: Per-Job Driver Notes with Photo & Video Attachments (api/job-notes-media).
// Pure helpers: content-type / size validation, attachment and text limits, content-type inference,
// safe https media URL check, formatters, and fixed-string error copy (never raw server text).

export const JOB_NOTES_PAGE_SIZE = 20;
export const MAX_NOTE_TEXT = 4000;
export const NOTE_COUNTER_FROM = 3600; // show the character counter from here on
export const MAX_NOTE_ATTACHMENTS = 10;
export const MAX_NOTE_PHOTO_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_NOTE_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB

export const NOTE_PHOTO_TYPES = Object.freeze(["image/jpeg", "image/png", "image/webp"]);
export const NOTE_VIDEO_TYPES = Object.freeze(["video/mp4", "video/quicktime", "video/webm", "video/3gpp"]);

const EXT_TYPES = Object.freeze({
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  qt: "video/quicktime",
  webm: "video/webm",
  "3gp": "video/3gpp",
  "3gpp": "video/3gpp",
  "3g2": "video/3gpp",
});

export const NOTE_MESSAGES = Object.freeze({
  loadFailed: "Could not load job notes. Please try again.",
  loadForbidden: "You do not have access to notes for this job.",
  notFound: "This job could not be found.",
  network: "You appear to be offline. Check your connection and try again.",
  signedOut: "Please sign in again to use job notes.",
  saveFailed: "Could not save the note. Please try again.",
  uploadFailed: "Could not upload an attachment. Please try again.",
  rateLimited: "Too many requests. Please wait a moment and try again.",
  emptyNote: "Write a note or add a photo or video.",
  textTooLong: "Notes can be up to 4,000 characters.",
  tooManyAttachments: "You can attach up to 10 photos or videos per note.",
  unsupportedPhoto: "Photos must be JPEG, PNG or WebP.",
  unsupportedVideo: "Videos must be MP4, MOV, WebM or 3GP.",
  unsupportedType: "This file type cannot be attached to a note.",
  photoTooLarge: "The photo is over the 15 MB limit.",
  videoTooLarge: "The video is over the 100 MB limit.",
  emptyFile: "The attachment is empty.",
  cameraPermission: "Camera permission is required to take photos and record videos.",
  cameraFailed: "Could not open the camera. Please try again.",
  mediaUnavailable: "This attachment cannot be opened.",
  videoOpenFailed: "Could not open the video. Please try again.",
  noPermissionAdd: "You do not have permission to add notes to this job.",
});

function cleanType(type) {
  return String(type || "").toLowerCase().split(";")[0].trim();
}

export function extensionOf(nameOrUri) {
  if (typeof nameOrUri !== "string" || !nameOrUri) return "";
  const base = nameOrUri.split(/[?#]/)[0].split("/").pop() || "";
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function kindOfContentType(type) {
  const t = cleanType(type);
  if (NOTE_PHOTO_TYPES.includes(t)) return "photo";
  if (NOTE_VIDEO_TYPES.includes(t)) return "video";
  return null;
}

// Content type of a camera asset: asset.mimeType when it names an allowed type, else the filename /
// URI extension, else the picker's asset.type ("image" | "video") default (JPEG / MP4).
export function inferAttachmentContentType(asset, expectKind) {
  if (!asset || typeof asset !== "object") return null;
  let t = cleanType(asset.mimeType);
  if (t === "image/jpg") t = "image/jpeg";
  if (t === "video/3gp" || t === "video/3gpp2") t = "video/3gpp";
  if (kindOfContentType(t)) return t;
  for (const name of [asset.fileName, asset.uri]) {
    const byExt = EXT_TYPES[extensionOf(name)];
    if (byExt) return byExt;
  }
  const kind =
    asset.type === "video" || asset.type === "image" ? (asset.type === "video" ? "video" : "photo") : expectKind;
  if (t && t !== "application/octet-stream") return t; // known but unsupported: validation refuses it
  if (kind === "video") return "video/mp4";
  if (kind === "photo") return "image/jpeg";
  return null;
}

export function filenameOf(asset, contentType) {
  const raw = asset && typeof asset.fileName === "string" && asset.fileName.trim() ? asset.fileName.trim() : null;
  const fromUri =
    asset && typeof asset.uri === "string" ? asset.uri.split(/[?#]/)[0].split("/").pop() || "" : "";
  const name = raw || fromUri || "";
  if (name) return name.slice(0, 200);
  const ext = Object.keys(EXT_TYPES).find((k) => EXT_TYPES[k] === contentType) || "bin";
  return "attachment." + ext;
}

// Returns null when the attachment may be uploaded, else a fixed message.
export function validateNoteAttachment({ contentType, size } = {}) {
  const t = cleanType(contentType) === "image/jpg" ? "image/jpeg" : cleanType(contentType);
  const kind = kindOfContentType(t);
  if (!kind) {
    if (t.startsWith("image/")) return NOTE_MESSAGES.unsupportedPhoto;
    if (t.startsWith("video/")) return NOTE_MESSAGES.unsupportedVideo;
    return NOTE_MESSAGES.unsupportedType;
  }
  if (!(Number(size) > 0)) return NOTE_MESSAGES.emptyFile;
  if (kind === "photo" && size > MAX_NOTE_PHOTO_BYTES) return NOTE_MESSAGES.photoTooLarge;
  if (kind === "video" && size > MAX_NOTE_VIDEO_BYTES) return NOTE_MESSAGES.videoTooLarge;
  return null;
}

export function normalizeNoteText(text) {
  return typeof text === "string" ? text.trim() : "";
}

// Returns null when the draft may be submitted, else a fixed message.
export function validateNoteDraft({ text, attachmentCount = 0 } = {}) {
  const t = normalizeNoteText(text);
  if (t.length > MAX_NOTE_TEXT) return NOTE_MESSAGES.textTooLong;
  if (attachmentCount > MAX_NOTE_ATTACHMENTS) return NOTE_MESSAGES.tooManyAttachments;
  if (!t && !(attachmentCount > 0)) return NOTE_MESSAGES.emptyNote;
  return null;
}

// Strict https-only check for opening / viewing note media (signed GET URLs). Returns the URL or null.
export function safeNoteMediaUrl(raw) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 8192) return null;
  const s = raw.trim();
  if (!/^https:\/\//i.test(s)) return null;
  if (/[\s\\]/.test(s)) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !u.hostname || u.username || u.password) return null;
  return u.href;
}

export function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "";
  if (v < 1024) return v + " B";
  if (v < 1024 * 1024) return (v / 1024).toFixed(v < 10 * 1024 ? 1 : 0) + " KB";
  return (v / (1024 * 1024)).toFixed(1) + " MB";
}

export function formatDuration(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v) || v <= 0) return "";
  const total = Math.round(v / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ":" + String(s).padStart(2, "0");
}

export function formatNoteTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return d.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return d.toISOString();
  }
}

// Fixed copy keyed on status / network only. result is { ok, status, data } or null/undefined for a
// thrown error (network failure or timeout: the v1 client throws when there is no HTTP answer).
export function noteErrorMessage(result, phase = "load") {
  if (!result || result.network || !result.status) return NOTE_MESSAGES.network;
  const s = Number(result.status);
  if (s === 401) return NOTE_MESSAGES.signedOut;
  if (s === 403) return phase === "load" ? NOTE_MESSAGES.loadForbidden : NOTE_MESSAGES.noPermissionAdd;
  if (s === 404) return NOTE_MESSAGES.notFound;
  if (s === 429) return NOTE_MESSAGES.rateLimited;
  if (s === 413) return "An attachment is too large.";
  if (phase === "load") return NOTE_MESSAGES.loadFailed;
  if (phase === "upload") return NOTE_MESSAGES.uploadFailed;
  return NOTE_MESSAGES.saveFailed;
}

// Normalizes a server Note into the shape the UI renders. Drops malformed entries.
export function normalizeNote(n) {
  if (!n || typeof n !== "object" || n.id === undefined || n.id === null) return null;
  const attachments = (Array.isArray(n.attachments) ? n.attachments : [])
    .filter((a) => a && typeof a === "object")
    .map((a, i) => ({
      id: a.id !== undefined && a.id !== null ? String(a.id) : String(n.id) + "-a" + i,
      kind: a.kind === "video" || String(a.content_type || "").startsWith("video/") ? "video" : "photo",
      content_type: a.content_type || null,
      size_bytes: Number(a.size_bytes) > 0 ? Number(a.size_bytes) : null,
      filename: typeof a.filename === "string" ? a.filename : null,
      url: safeNoteMediaUrl(a.url),
      duration_ms: Number(a.duration_ms) > 0 ? Number(a.duration_ms) : null,
      width: Number(a.width) > 0 ? Number(a.width) : null,
      height: Number(a.height) > 0 ? Number(a.height) : null,
    }));
  return {
    id: String(n.id),
    author_name:
      typeof n.author_name === "string" && n.author_name.trim() ? n.author_name.trim() : "Unknown",
    text: typeof n.text === "string" ? n.text : "",
    created_at: n.created_at || null,
    attachments,
  };
}

export function escapeHtmlAttr(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Minimal HTML page that plays one https video inline (in-app WebView, no new native module).
export function videoPlayerHtml(url) {
  const safe = safeNoteMediaUrl(url);
  if (!safe) return null;
  return (
    '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<style>html,body{margin:0;height:100%;background:#111827;display:flex;align-items:center;justify-content:center}" +
    "video{width:100%;max-height:100%}</style></head><body>" +
    '<video controls playsinline src="' +
    escapeHtmlAttr(safe) +
    '"></video>' +
    "</body></html>"
  );
}
