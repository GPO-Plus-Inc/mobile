// vc21 (Bryan, Dec 24): pin the driver's nearest OPEN job at the top of the Jobs tab and mark it
// "Nearest". Pure helpers only: no location permission calls, no network, no logging of coordinates.
//
// Coordinate sources: GET /v1/jobs (JobSummary) and GET /v1/jobs/:id (JobDetail / service_location) do
// not carry coordinates today (contract additionalProperties: false). These readers accept the common
// shapes so the pin starts working as soon as Prism API exposes service-location coordinates, and fall
// back to the normal order (no badge) while they are absent.

const EARTH_RADIUS_MILES = 3958.7613;

function toNumber(v) {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "") return Number(v);
  return NaN;
}

// Finite, in range, and not the (0, 0) "Null Island" sentinel imports store when coordinates are missing.
export function validCoordinates(latitude, longitude) {
  const lat = toNumber(latitude);
  const lng = toNumber(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { latitude: lat, longitude: lng };
}

function isObj(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// GeoJSON position [longitude, latitude] (extra elements such as altitude are ignored).
function fromGeoJsonArray(arr) {
  if (!Array.isArray(arr) || arr.length < 2) return null;
  return validCoordinates(arr[1], arr[0]);
}

function fromObject(o) {
  if (!isObj(o)) return null;
  let c = validCoordinates(o.latitude, o.longitude);
  if (c) return c;
  c = validCoordinates(o.lat, o.lng);
  if (c) return c;
  c = validCoordinates(o.lat, o.lon);
  if (c) return c;
  // GeoJSON Point: { type: "Point", coordinates: [lng, lat] }
  c = fromGeoJsonArray(o.coordinates);
  if (c) return c;
  return null;
}

// Returns { latitude, longitude } for a job, or null when it has no usable coordinates.
export function extractJobCoordinates(job) {
  if (!isObj(job)) return null;
  let c = fromObject(job);
  if (c) return c;
  c = fromGeoJsonArray(job.coordinates);
  if (c) return c;
  const holders = [
    job.location,
    job.service_location,
    job.serviceLocation,
    job.customer_location,
    job.customerLocation,
    job.geo,
    isObj(job.address) ? job.address : null,
  ];
  for (const h of holders) {
    if (Array.isArray(h)) c = fromGeoJsonArray(h);
    else if (isObj(h)) {
      c = fromObject(h);
      if (!c && isObj(h.location)) c = fromObject(h.location);
      if (!c && isObj(h.geo)) c = fromObject(h.geo);
    } else c = null;
    if (c) return c;
  }
  return null;
}

// Driver position from expo-location ({ coords: { latitude, longitude } }) or a plain pair.
export function normalizeUserCoordinates(pos) {
  if (!isObj(pos)) return null;
  if (isObj(pos.coords)) return validCoordinates(pos.coords.latitude, pos.coords.longitude);
  return validCoordinates(pos.latitude, pos.longitude) || validCoordinates(pos.lat, pos.lng);
}

const toRad = (deg) => (deg * Math.PI) / 180;

// Great-circle distance in miles. Returns null when either point is invalid.
export function haversineMiles(from, to) {
  const a = normalizeUserCoordinates(from);
  const b = normalizeUserCoordinates(to);
  if (!a || !b) return null;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(s)));
}

// "< 0.1 mi", "0.4 mi", "1.2 mi", "12 mi". Null when the distance is not a usable number.
export function formatDistanceMiles(miles) {
  if (typeof miles !== "number" || !Number.isFinite(miles) || miles < 0) return null;
  if (miles < 0.1) return "< 0.1 mi";
  if (miles < 10) return miles.toFixed(1) + " mi";
  return Math.round(miles) + " mi";
}

export function nearestBadgeLabel(miles) {
  const d = formatDistanceMiles(miles);
  return d ? "Nearest \u00b7 " + d : "Nearest";
}

const jobKey = (job) => (job && job.id != null ? String(job.id) : null);

// Pins the single nearest open job (with usable coordinates) to index 0, without duplicating it, and
// keeps every other open job in its original relative order. Ties go to the earliest job in the
// original order. No driver position, or no open job with coordinates: original array, no pin.
export function pinNearestOpenJob(openJobs, userCoords) {
  const none = { jobs: openJobs, nearestJobId: null, nearestDistanceMiles: null };
  if (!Array.isArray(openJobs) || openJobs.length === 0) return none;
  const user = normalizeUserCoordinates(userCoords);
  if (!user) return none;
  let bestIndex = -1;
  let bestMiles = Infinity;
  openJobs.forEach((job, i) => {
    if (jobKey(job) === null) return;
    const c = extractJobCoordinates(job);
    if (!c) return;
    const miles = haversineMiles(user, c);
    if (miles === null) return;
    if (miles < bestMiles) {
      bestMiles = miles;
      bestIndex = i;
    }
  });
  if (bestIndex < 0) return none;
  const nearest = openJobs[bestIndex];
  const jobs = [nearest, ...openJobs.slice(0, bestIndex), ...openJobs.slice(bestIndex + 1)];
  return { jobs, nearestJobId: jobKey(nearest), nearestDistanceMiles: bestMiles };
}

export function isNearestJob(job, nearestJobId) {
  return nearestJobId != null && jobKey(job) === String(nearestJobId);
}
