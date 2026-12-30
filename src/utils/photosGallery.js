// vc14 item 3: Photos tab gallery. Pure helpers mirroring Web Admin lib/photos/photos.ts and
// photosFormat.ts (GRO-50) for GET /v1/photos and GET /v1/photos/filters. No React.
//
//  - buildPhotosQuery strictly omits unset/blank params (QA L-3) and never sends driverId for an
//    assigned-only role (Technician / DSD Driver), which only ever sees its own jobs' photos.
//  - Response parsers are defensive: unknown shapes become empty/null, never throw.
//  - safePhotoUrl allows https: anywhere, http: only on localhost / 127.0.0.1 (dev), and root-relative
//    "/v1/..." links (local-disk storage), resolved against the API origin.
import { normalizeRole } from "@/utils/staffAccess";
import { getApiBaseUrl, resolveApiUrl } from "@/api/config";

export const PHOTOS_PAGE_LIMIT = 48;

export const PHOTO_FILTER_KEYS = Object.freeze([
  "q", "from", "to", "accountId", "locationId", "jobId", "driverId", "purpose", "source",
]);

export const EMPTY_PHOTO_FILTERS = Object.freeze({
  q: "", from: "", to: "", accountId: "", locationId: "", jobId: "", driverId: "", purpose: "", source: "",
});

export const EMPTY_FILTER_OPTIONS = Object.freeze({
  drivers: [], customers: [], locations: [], purposes: [], sources: [],
});

// Fixed user-facing copy. Server error text is never shown.
export const PHOTOS_LOAD_FAILED_COPY = "Couldn't load photos. Try again.";
export const PHOTOS_MORE_FAILED_COPY = "Couldn't load more photos. Try again.";
export const PHOTOS_FORBIDDEN_COPY = "Photos for your assigned jobs aren't available right now. Try again later.";
export const PHOTOS_BAD_FILTERS_COPY = "Check your filters and try again.";
export const PHOTOS_RATE_LIMITED_COPY = "Too many requests. Wait a moment and try again.";
export const PHOTOS_SESSION_EXPIRED_COPY = "Your session has expired. Sign in again.";
export const PHOTOS_EMPTY_COPY = "No photos yet";
export const PHOTOS_EMPTY_FILTERED_COPY = "No photos match these filters";

export function photosErrorCopy(status, fallback = PHOTOS_LOAD_FAILED_COPY) {
  if (status === 401) return PHOTOS_SESSION_EXPIRED_COPY;
  if (status === 403) return PHOTOS_FORBIDDEN_COPY;
  if (status === 429) return PHOTOS_RATE_LIMITED_COPY;
  if (status === 400 || status === 422) return PHOTOS_BAD_FILTERS_COPY;
  return fallback;
}

/** Technician and DSD Driver are assigned-only roles: no Driver / Technician filter, never a driverId. */
export function isAssignedOnlyPhotoRole(role) {
  const n = normalizeRole(role);
  return n === "technician" || n === "dsd driver" || n === "warehouse manager";
}
export function canUseDriverPhotoFilter(role) {
  // Fail closed: only Admin and Super Admin get the org-wide driver filter.
  const n = normalizeRole(role);
  return n === "admin" || n === "super admin";
}

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" && v.trim() ? v : null);
const clean = (v) => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : "");

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isValidDateInput(v) {
  const s = clean(v);
  if (!DATE_RE.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * GET /v1/photos query params. Blank/unset filters and an unset cursor are left out entirely.
 * Dates are sent only when they are a real YYYY-MM-DD day. driverId is dropped unless allowed.
 */
export function buildPhotosQuery(filters, opts = {}) {
  const out = {};
  const f = filters || {};
  for (const k of PHOTO_FILTER_KEYS) {
    const v = clean(f[k]);
    if (!v) continue;
    if ((k === "from" || k === "to") && !isValidDateInput(v)) continue;
    if (k === "driverId" && opts.allowDriverFilter !== true) continue;
    out[k] = v;
  }
  const limit = opts.limit;
  if (typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 100 && limit !== PHOTOS_PAGE_LIMIT) {
    out.limit = String(limit);
  }
  const cursor = clean(opts.cursor);
  if (cursor) out.cursor = cursor;
  return out;
}

export function photosQueryString(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (typeof v === "string" && v !== "") sp.set(k, v);
  const s = sp.toString();
  return s ? "?" + s : "";
}

export function hasActivePhotoFilters(filters) {
  if (!filters) return false;
  return PHOTO_FILTER_KEYS.some((k) => clean(filters[k]) !== "");
}

export function resetPhotoFilters() {
  return { ...EMPTY_PHOTO_FILTERS };
}

export function locationsForCustomer(locations, accountId) {
  if (!accountId) return [...locations];
  return locations.filter((l) => l.account_id === accountId);
}

export function reconcileLocationForCustomer(locationId, accountId, locations) {
  if (!locationId || !accountId) return locationId;
  const loc = locations.find((l) => l.id === locationId);
  if (!loc) return locationId;
  return loc.account_id === accountId ? locationId : "";
}

function parseRef(v) {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const name = str(v.name);
  if (!id && !name) return null;
  return { id, name };
}

export function parsePhoto(v) {
  if (!isObj(v)) return null;
  const id = str(v.id);
  if (!id) return null;
  let gps = null;
  if (isObj(v.gps) && typeof v.gps.lat === "number" && typeof v.gps.lng === "number" && Number.isFinite(v.gps.lat) && Number.isFinite(v.gps.lng)) {
    if (Math.abs(v.gps.lat) <= 90 && Math.abs(v.gps.lng) <= 180) gps = { lat: v.gps.lat, lng: v.gps.lng };
  }
  let job = null;
  if (isObj(v.job)) {
    job = { id: str(v.job.id), job_number: str(v.job.job_number), title: str(v.job.title), status: str(v.job.status) };
    if (!job.id && !job.job_number && !job.title) job = null;
  }
  let location = null;
  if (isObj(v.location)) {
    location = { id: str(v.location.id), name: str(v.location.name), address: str(v.location.address) };
    if (!location.id && !location.name && !location.address) location = null;
  }
  return {
    id,
    url: str(v.url),
    thumbnail_url: str(v.thumbnail_url),
    content_type: str(v.content_type),
    purpose: str(v.purpose),
    source: str(v.source),
    captured_at: str(v.captured_at),
    uploaded_at: str(v.uploaded_at),
    caption: str(v.caption),
    tags: Array.isArray(v.tags) ? v.tags.filter((t) => typeof t === "string" && t.trim() !== "").map((t) => t.trim()) : [],
    gps,
    job,
    customer: parseRef(v.customer),
    location,
    driver: parseRef(v.driver),
  };
}

export function parsePhotosEnvelope(body) {
  const b = isObj(body) ? body : {};
  const photos = Array.isArray(b.photos) ? b.photos.map(parsePhoto).filter((p) => p !== null) : [];
  const pg = isObj(b.pagination) ? b.pagination : {};
  const next = str(pg.next_cursor);
  return {
    photos,
    pagination: {
      limit: typeof pg.limit === "number" ? pg.limit : null,
      total: typeof pg.total === "number" && Number.isFinite(pg.total) ? pg.total : null,
      has_more: pg.has_more === true && !!next,
      next_cursor: next,
    },
  };
}

function parseIdName(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const v of list) {
    if (!isObj(v)) continue;
    const id = str(v.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: str(v.name) || "(unnamed)" });
  }
  return out;
}

function parseStrings(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((s) => typeof s === "string" && s.trim() !== "").map((s) => s.trim()))];
}

export function parsePhotoFiltersEnvelope(body) {
  const f = isObj(body) && isObj(body.filters) ? body.filters : {};
  const locations = [];
  const seen = new Set();
  if (Array.isArray(f.locations)) {
    for (const v of f.locations) {
      if (!isObj(v)) continue;
      const id = str(v.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      locations.push({ id, name: str(v.name) || "(unnamed)", address: str(v.address), account_id: str(v.account_id) });
    }
  }
  return {
    drivers: parseIdName(f.drivers),
    customers: parseIdName(f.customers),
    locations,
    purposes: parseStrings(f.purposes),
    sources: parseStrings(f.sources),
  };
}

export function appendPhotos(existing, incoming) {
  const seen = new Set(existing.map((p) => p.id));
  const out = [...existing];
  for (const p of incoming) {
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

export function safePhotoUrl(raw) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 8192) return null;
  const s = raw.trim();
  if (s.startsWith("//") || s.startsWith("/\\")) return null;
  if (s.startsWith("/")) {
    if (!/^\/v1\/[^\s]*$/.test(s) || s.includes("\\")) return null;
    try {
      return resolveApiUrl(s, getApiBaseUrl());
    } catch {
      return null;
    }
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  if (u.protocol === "https:") return u.href;
  if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) return u.href;
  return null;
}

export function photoThumbSrc(p) {
  return safePhotoUrl(p && p.thumbnail_url) || safePhotoUrl(p && p.url);
}
export function photoFullSrc(p) {
  return safePhotoUrl(p && p.url) || safePhotoUrl(p && p.thumbnail_url);
}

const PURPOSE_LABELS = new Map([
  ["before", "Before"],
  ["after", "After"],
  ["proof_of_delivery", "Proof of Delivery"],
  ["job", "Job"],
  ["imported", "Imported"],
]);
const SOURCE_LABELS = new Map([
  ["prism", "PRISM+"],
  ["companycam", "CompanyCam"],
]);

function titleCase(s) {
  return s.split(/[_\s-]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}
export function purposeLabel(p) {
  if (!p) return "";
  return PURPOSE_LABELS.get(p) || titleCase(p);
}
export function sourceLabel(s) {
  if (!s) return "";
  return SOURCE_LABELS.get(s) || titleCase(s);
}

export function driverInitials(name) {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  const first = Array.from(parts[0])[0] || "";
  const last = parts.length > 1 ? Array.from(parts[parts.length - 1])[0] || "" : "";
  return (first + last).toUpperCase() || "?";
}

export function photoPlaceName(p) {
  return (p.location && p.location.name) || (p.customer && p.customer.name) || "Unknown location";
}

export function photoJobLabel(p) {
  if (!p.job) return "";
  if (p.job.job_number) return "#" + p.job.job_number;
  return p.job.title || "";
}

export function formatGps(gps) {
  return gps ? gps.lat.toFixed(6) + ", " + gps.lng.toFixed(6) : "";
}

export function showingCountCopy(shown, total) {
  const y = total !== null && total !== undefined && total >= shown ? total : shown;
  return "Showing " + shown + " of " + y + " photo" + (y === 1 ? "" : "s");
}

// ---- date formatting (same copy as Web Admin photosFormat.ts) ----
export function deviceTimeZone() {
  try {
    return safeTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return "America/Los_Angeles";
  }
}
export function safeTimeZone(tz) {
  if (typeof tz === "string" && tz) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return tz;
    } catch {}
  }
  return "America/Los_Angeles";
}
export function photoTimeMs(p) {
  const raw = (p && (p.captured_at || p.uploaded_at)) || null;
  if (!raw) return null;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : null;
}
function zonedParts(ms, tz) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTimeZone(tz), year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (t) => Number((parts.find((x) => x.type === t) || {}).value || "0");
  return { y: get("year"), m: get("month"), d: get("day") };
}
export function orgDayKey(ms, tz) {
  const { y, m, d } = zonedParts(ms, tz);
  const two = (n) => String(n).padStart(2, "0");
  return y + "-" + two(m) + "-" + two(d);
}
export function ordinalDay(n) {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return n + "th";
  switch (n % 10) {
    case 1: return n + "st";
    case 2: return n + "nd";
    case 3: return n + "rd";
    default: return n + "th";
  }
}
export function formatDateHeader(ms, tz) {
  const zone = safeTimeZone(tz);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long" }).format(new Date(ms));
  const month = new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "long" }).format(new Date(ms));
  const { y, d } = zonedParts(ms, zone);
  return weekday + ", " + month + " " + ordinalDay(d) + ", " + y;
}
export function formatPhotoTime(p, tz) {
  const ms = photoTimeMs(p);
  if (ms === null) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: safeTimeZone(tz), hour: "numeric", minute: "2-digit" }).format(new Date(ms));
}
export function formatPhotoExact(p, tz) {
  const ms = photoTimeMs(p);
  if (ms === null) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: safeTimeZone(tz), weekday: "long", month: "long", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
  }).format(new Date(ms));
}
export const UNKNOWN_DATE_KEY = "unknown";
export const UNKNOWN_DATE_LABEL = "Unknown date";
export function groupPhotosByDate(photos, tz) {
  const groups = new Map();
  let unknown = null;
  for (const p of photos) {
    const ms = photoTimeMs(p);
    if (ms === null) {
      unknown = unknown || { key: UNKNOWN_DATE_KEY, label: UNKNOWN_DATE_LABEL, photos: [] };
      unknown.photos.push(p);
      continue;
    }
    const key = orgDayKey(ms, tz);
    let g = groups.get(key);
    if (!g) {
      g = { key, label: formatDateHeader(ms, tz), photos: [] };
      groups.set(key, g);
    }
    g.photos.push(p);
  }
  const out = [...groups.values()];
  if (unknown) out.push(unknown);
  return out;
}
