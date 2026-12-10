// Pending GPS batches for retry with a STABLE Idempotency-Key (contract #44 v3, API 49bb3290).
//
// POST /v1/location-batches requires an Idempotency-Key header (8-128 chars of A-Z a-z 0-9 . _ : -,
// utils/idempotency.readKey). The server stores the first answer per {org, user, key} together with
// a hash of the body: a retry with the same key and the same body stores nothing again and replays
// that answer; the same key with a different body is 409 IDEMPOTENCY_CONFLICT; a retry while the
// first is still running is 409 IDEMPOTENCY_IN_PROGRESS. The body is a strict schema, so there is no
// batch id field: the header IS the batch id.
//
// So each batch gets its key once, is saved with it BEFORE the first send (a crash or kill mid-send
// retries with the same key), and every retry sends the identical points with that key.
//
// Rules:
//  - No identity, no queue: a batch is only saved when the signed-in owner {user_id, org_id, origin}
//    is known. Without one it is sent once and never stored.
//  - Headless wakes (QA F2): when the app was killed the auth store has no profile. The run then asks
//    GET /v1/me with the same session the send would use, so the owner is verified by the token itself and
//    the batch is saved and retried like any other. If /v1/me cannot be reached (offline) the batch is SAVED
//    under the last verified owner (a small hint kept in storage, removed with the batches at sign-out or
//    wipe) and NOTHING is sent in that run: an owner taken from the hint is never trusted to send. At the
//    next run the real owner is verified again; a batch whose owner differs is dropped unsent.
//  - Owner bound: only the current owner's batches are sent; anyone else's are dropped unsent.
//  - Retry (same key, same body): network error, 408, 429, 5xx, 409 IDEMPOTENCY_IN_PROGRESS.
//    Bounded (QA F5, see the limits below): MAX_BATCH_ATTEMPTS with backoff, at most
//    MAX_PENDING_BATCHES batches and MAX_PENDING_POINTS points kept (oldest dropped), at most
//    MAX_SENDS_PER_RUN requests per wake, and a batch older than 7 days is dropped (the server would
//    skip its points anyway).
//  - Stop (utils/locationStop): 401, 403 (role may not send location) or NOT_CLOCKED_IN clears every saved
//    batch of that owner.
//  - Any other 4xx (400, 409 IDEMPOTENCY_CONFLICT, 422): that batch is dropped.
// Nothing is logged except counts and status codes.
import { newIdempotencyKey } from "@/api/client";
import { apiOrigin, ownerFromProfile, ownerMatches } from "@/api/offlineQueue";
import { parseProfile } from "@/api/session";
import { getApiBaseUrl } from "@/api/config";
import { errorCodeOf } from "@/api/errorCode";
import { locationStopReason } from "@/utils/locationStop";
import { getSessionEpoch } from "@/utils/sessionReset";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import { reserveLocationSend, pauseLocationSends, retryAfterMsOf } from "@/utils/locationSendBudget";

export const LOCATION_BATCHES_KEY = "locationBatches:v1";
// Last owner verified by a foreground or headless run: ids and origin only, no token, no name. Used only to
// SAVE a batch while offline (QA F2), never to send one.
export const LOCATION_OWNER_HINT_KEY = "locationOwnerHint:v1";
// QA F5: the old limits (20 batches, 8 attempts) lost the oldest points in any outage longer than about
// 20 minutes (one point per batch, one wake a minute) or an hour of failed retries. Policy values, raised:
//  - MAX_PENDING_BATCHES 120: about 2 h of one-point wakes at High accuracy (10 h at Low Battery Mode).
//  - MAX_PENDING_POINTS 1500: caps the stored JSON (~250 KB) however the batches are sized, well under
//    Android's AsyncStorage row limit.
//  - MAX_BATCH_ATTEMPTS 24: backoff is 30 s doubling to 30 min, so 24 attempts is about 9.5 h of
//    failures. The 7-day age cap below still ends any batch; the attempt cap only ends a poison batch.
//  - MAX_SENDS_PER_RUN 20: a reconnect drains at most 20 requests per wake (the bound QA checked
//    against the API's 60 requests / 15 min limit); the rest wait for the next wake. A 429 still backs off.
export const MAX_PENDING_BATCHES = 120;
export const MAX_PENDING_POINTS = 1500;
export const MAX_BATCH_ATTEMPTS = 24;
export const MAX_SENDS_PER_RUN = 20;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function batchBackoffMs(attempts) {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);
}

function defaultStorage() {
  const mod = require("@react-native-async-storage/async-storage");
  return mod.default || mod;
}

// Same identity as the offline queue (useOfflineSync.currentOwner): /v1/me profile + API origin.
export function currentLocationOwner() {
  try {
    const { useAuthStore } = require("@/utils/auth/store");
    const owner = ownerFromProfile(useAuthStore.getState().user);
    if (!owner) return null;
    const origin = apiOrigin(getApiBaseUrl);
    return origin ? { ...owner, origin } : owner;
  } catch {
    return null;
  }
}

export async function loadLocationBatches(storage = defaultStorage()) {
  try {
    const raw = await storage.getItem(LOCATION_BATCHES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function saveLocationBatches(list, storage) {
  if (list.length === 0) await storage.removeItem(LOCATION_BATCHES_KEY);
  else await storage.setItem(LOCATION_BATCHES_KEY, JSON.stringify(list));
}

// owner given: remove only that owner's batches. No owner: remove all (sign-out cleanup).
export async function clearLocationBatches(owner = null, storage = defaultStorage()) {
  if (!owner) {
    await storage.removeItem(LOCATION_BATCHES_KEY);
    await storage.removeItem(LOCATION_OWNER_HINT_KEY);
    return;
  }
  const list = await loadLocationBatches(storage);
  await saveLocationBatches(list.filter((b) => !ownerMatches(b.owner, owner)), storage);
}

const pointCount = (b) => (Array.isArray(b?.points) ? b.points.length : 0);

// Oldest first dropped until both caps hold. The newest batch is always kept.
function trimPending(list) {
  return trimTo(list, MAX_PENDING_BATCHES, MAX_PENDING_POINTS);
}

function trimTo(list, maxBatches, maxPoints) {
  let out = list.length > maxBatches ? list.slice(-maxBatches) : list;
  let points = out.reduce((n, b) => n + pointCount(b), 0);
  let i = 0;
  while (points > maxPoints && i < out.length - 1) {
    points -= pointCount(out[i]);
    i += 1;
  }
  return i > 0 ? out.slice(i) : out;
}

// Verified owner from the session the send would use. -> { owner } | { network: true } | { status } | {}
async function defaultResolveOwner(api) {
  if (typeof api?.call !== "function") return {};
  try {
    const res = await api.call("/v1/me", { method: "GET" });
    if (res?.ok) {
      const owner = ownerFromProfile(parseProfile(res.data));
      if (!owner) return {};
      const origin = apiOrigin(getApiBaseUrl);
      return { owner: origin ? { ...owner, origin } : owner };
    }
    const s = res?.status ?? 0;
    if (s === 0 || s === 408 || s === 429 || s >= 500) return { network: true };
    return { status: s };
  } catch {
    return { network: true };
  }
}

async function readOwnerHint(storage) {
  try {
    const raw = await storage.getItem(LOCATION_OWNER_HINT_KEY);
    const owner = ownerFromProfile(raw ? JSON.parse(raw) : null);
    const origin = apiOrigin(getApiBaseUrl);
    // A hint from another API origin is never used.
    return owner && origin && owner.origin === origin ? owner : null;
  } catch {
    return null;
  }
}

async function rememberOwnerHint(owner, storage, stale) {
  try {
    const next = JSON.stringify(owner);
    const current = await storage.getItem(LOCATION_OWNER_HINT_KEY);
    // Same guard as every other write: nothing is written once the session is gone.
    if (current !== next && !stale()) {
      await storage.setItem(LOCATION_OWNER_HINT_KEY, next);
    }
  } catch {
    // best effort: without a hint an offline headless wake simply cannot save
  }
}

const RETRY_CODES = new Set(["IDEMPOTENCY_IN_PROGRESS"]);
function verdict(res) {
  if (res?.ok) return "ok";
  if (locationStopReason(res)) return "stop";
  const s = res?.status ?? 0;
  if (s === 0 || s === 408 || s === 429 || s >= 500) return "retry";
  if (RETRY_CODES.has(errorCodeOf(res))) return "retry";
  return "drop";
}

// Serialize runs: two task wake-ups must not send the same batch at once.
let chain = Promise.resolve();
function serialized(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

async function send(api, points, key) {
  try {
    return await api.postLocationBatch(points, { idempotencyKey: key });
  } catch {
    return { ok: false, status: 0, network: true };
  }
}

/**
 * Save `points` (if any) as a new batch for `owner`, then send every due batch of that owner, oldest
 * first, each with its own saved key. Returns { sent, status, stopped, network, pending }.
 */
export function sendLocationPoints(points, opts = {}) {
  const { api, storage = defaultStorage(), now = Date.now, resolveOwner = defaultResolveOwner } = opts;
  // A caller that passes `owner` (tests, replays) is never resolved or hinted; the app itself never does.
  const explicitOwner = Object.prototype.hasOwnProperty.call(opts, "owner");
  const owner0 = explicitOwner ? opts.owner : currentLocationOwner();
  // Security M1/M2: the session is bound at CALL time, together with `owner`, not when the queued run
  // gets its turn. A run that waited behind a slow send must not read a post-sign-out epoch (M1) or
  // run under a different signed-in user's token (M2a). The epoch is also bumped by wipeLocalData, so
  // ending the wipe gate at the next sign-in cannot revive a pre-deletion run (M2b).
  const epoch = getSessionEpoch();
  let owner = owner0;
  let bound = ownerFromProfile(owner);
  // QA F2: true when the owner came from /v1/me or the offline hint because the auth store has no
  // profile yet (headless). Then "the store has no profile" is expected, but a store profile that
  // differs from the owner still makes the run stale.
  let storeless = false;
  const canResolve = !explicitOwner && bound === null;
  // Stale = the session this call was made under is gone. Checked at run start and again before
  // every save, every send and every clear: the queue never crosses users.
  const stale = () => {
    if (isLocalWipeInProgress() || getSessionEpoch() !== epoch) return true;
    if (bound === null) return false;
    const live = currentLocationOwner();
    if (live === null && storeless) return false;
    return !ownerMatches(bound, live);
  };
  return serialized(async () => {
    const out = { sent: 0, pending: 0 };
    const fresh = Array.isArray(points) && points.length > 0 ? points : null;
    if (stale()) return out; // signed out, wiped or switched user while queued: send/write nothing

    let unverified = false; // owner taken from the offline hint: save only, never send
    if (canResolve && (fresh || (await loadLocationBatches(storage)).length > 0)) {
      const r = await resolveOwner(api);
      if (stale()) return out;
      const live = currentLocationOwner();
      if (live) {
        // The store got a profile while we asked: it wins, and must agree with what /v1/me said.
        if (r.owner && !ownerMatches(r.owner, live)) return out;
        owner = live;
        bound = ownerFromProfile(live);
      } else if (r.owner) {
        owner = r.owner;
        bound = ownerFromProfile(r.owner);
        storeless = true;
      } else if (r.network) {
        const hint = await readOwnerHint(storage);
        if (stale()) return out;
        if (hint) {
          owner = hint;
          bound = ownerFromProfile(hint);
          storeless = true;
          unverified = true;
        }
      } else if (r.status === 401) {
        out.status = 401;
        out.stopped = locationStopReason({ ok: false, status: 401 });
        return out;
      }
    }

    if (!bound) {
      // No identity: send once with a fresh key, never stored.
      if (!fresh) return out;
      const res = await send(api, fresh, newIdempotencyKey());
      if (res.ok) out.sent = fresh.length;
      else {
        out.status = res.status;
        if (res.network) out.network = true;
        const stop = locationStopReason(res);
        if (stop) out.stopped = stop;
      }
      return out;
    }

    if (unverified) {
      // Offline headless wake: keep the points under the last verified owner and send nothing. Other
      // owners' batches are left exactly as they are (QA #38 L-1: neither the 7-day age filter nor the
      // overflow trim touches them); the next verified run sorts them out. The F5 caps apply to the
      // hinted owner's own batches.
      if (!fresh) return out;
      const t0 = now();
      const stored = await loadLocationBatches(storage);
      const others = stored.filter((b) => !ownerMatches(b.owner, owner));
      let mine = stored.filter((b) => ownerMatches(b.owner, owner) && t0 - (b.createdAt || 0) < MAX_AGE_MS);
      mine.push({ key: newIdempotencyKey(), owner, points: fresh, attempts: 0, nextAttemptAt: 0, createdAt: t0 });
      const before = mine.length;
      mine = trimPending(mine);
      if (mine.length < before) out.droppedOverflow = before - mine.length;
      const kept = [...others, ...mine];
      if (stale()) return out;
      await saveLocationBatches(kept, storage);
      out.pending = kept.length;
      out.network = true;
      return out;
    }

    const t = now();
    let list = await loadLocationBatches(storage);
    // Anyone else's batches are dropped unsent; stale ones too.
    list = list.filter((b) => ownerMatches(b.owner, owner) && t - (b.createdAt || 0) < MAX_AGE_MS);
    if (fresh) {
      list.push({ key: newIdempotencyKey(), owner, points: fresh, attempts: 0, nextAttemptAt: 0, createdAt: t });
      const before = list.length;
      list = trimPending(list);
      if (list.length < before) out.droppedOverflow = before - list.length; // count only
    }
    if (stale()) return out;
    await saveLocationBatches(list, storage); // saved with its key BEFORE the first send

    const remaining = [];
    let requests = 0;
    let budgetBlocked = false;
    for (let i = 0; i < list.length; i++) {
      if (stale()) return out; // session changed mid-run: send nothing more, write nothing
      const b = list[i];
      if ((b.nextAttemptAt || 0) > t || requests >= MAX_SENDS_PER_RUN || budgetBlocked) {
        remaining.push(b); // not due yet, or this wake already made its share of requests
        continue;
      }
      // QA #38 C1: rolling 15-minute budget per owner (persisted), and a 429 Retry-After pause.
      // Blocked batches are kept as they are (no attempt counted) and go out on a later run.
      const slot = await reserveLocationSend(owner, t, storage, stale);
      if (stale() || slot.reason === "stale") return out;
      if (!slot.allowed) {
        budgetBlocked = true;
        out.deferred = slot.reason;
        remaining.push(b);
        continue;
      }
      requests += 1;
      const res = await send(api, b.points, b.key);
      const v = verdict(res);
      if (v === "ok") {
        out.sent += b.points.length;
        continue;
      }
      out.status = res.status;
      if (res.network) out.network = true;
      if (v === "stop") {
        out.stopped = locationStopReason(res);
        // L1: same guard as every other write. Sign-out/deletion already cleared storage, and a
        // different user's batches must never be touched by this run.
        if (!stale()) {
          const current = await loadLocationBatches(storage);
          if (!stale()) await saveLocationBatches(current.filter((x) => !ownerMatches(x.owner, owner)), storage);
        }
        return out;
      }
      if (v === "retry") {
        const retryAfter = retryAfterMsOf(res, t);
        if (retryAfter != null) {
          // QA #38 C1: the server said when to try again; every send of this owner waits until then.
          await pauseLocationSends(owner, t + retryAfter, storage, stale);
          budgetBlocked = true;
        }
        const attempts = (b.attempts || 0) + 1;
        if (attempts < MAX_BATCH_ATTEMPTS) {
          remaining.push({ ...b, attempts, nextAttemptAt: t + batchBackoffMs(attempts) });
        }
        // Keep order and don't hammer a failing server: later batches wait for the next run.
        remaining.push(...list.slice(i + 1));
        break;
      }
      // drop: this batch can never succeed; go on with the next.
    }
    if (stale()) return out; // session changed during the requests: the wipe already cleared storage
    await saveLocationBatches(remaining, storage);
    out.pending = remaining.length;
    // QA F2: remember the verified owner for an offline headless wake (after the work, off the send path).
    if (!explicitOwner) await rememberOwnerHint(bound, storage, stale);
    return out;
  });
}
