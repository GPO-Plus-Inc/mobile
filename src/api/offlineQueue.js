// Offline replay for queued technician writes (contract v1).
// Pure logic, no React or storage, so the drop and retry rules are testable.
//
// Every queued item carries a stable Idempotency-Key, created when it is
// queued and stored with the item. Every replay reuses it, so a replay after a
// timeout, a 5xx or an app restart cannot double-apply.
import { newIdempotencyKey } from "./client";
import { customerReviewFields } from "../utils/customerReview";
import { errorCodeOf } from "./errorCode";
import {
  validatePhoto,
  validateSignature,
  normalizePhotoType,
  isHeicType,
  peekBytes,
} from "@/utils/uploadRules";

// Offline-first (item 64). POST /v1/jobs/:id/activity-log may not be served yet: a queued activity note
// that gets 404 is PARKED (kept, retried every PARK_MS, never blocks the job). QA #61 L-1: bounded. After
// ACTIVITY_NOTE_MAX_TRIES answers of 404 it is removed (frees its queue slot and the pending badge) and the
// tech sees one fixed sync issue (ACTIVITY_NOTE_NOT_SENT).
export const PARK_MS = 6 * 60 * 60 * 1000;
export const ACTIVITY_NOTE_MAX_TRIES = 4;
export const ROUTE_NOT_AVAILABLE = "ROUTE_NOT_AVAILABLE";
export const ACTIVITY_NOTE_NOT_SENT = "ACTIVITY_NOTE_NOT_SENT";


export const MAX_ATTEMPTS = 12;
const GRANT_REUSE_MS = 240_000; // presign URLs live 300 s

export function backoffMs(retryCount) {
  return Math.min(1000 * 2 ** Math.max(0, retryCount), 300_000);
}

// F2: every queued op is bound to the {user_id, org_id} of the session that created it.
// On replay an op whose owner is missing or differs from the current session is
// dropped (never sent), so work queued by one user can't replay under the next.
// Security #58 L-1: the longest a server Retry-After can hold the queue (15 minutes).
export const MAX_RETRY_AFTER_MS = 15 * 60 * 1000;

// Retry-After (seconds as a number or string, or an HTTP-date) in ms, clamped to
// [0, MAX_RETRY_AFTER_MS]. Huge, Infinity or far-future values clamp to the cap;
// missing, negative, NaN, garbage or past values give 0 (the caller's backoff wins).
export function retryAfterMs(value, nowMs = Date.now()) {
  if (value == null || value === "" || typeof value === "boolean") return 0;
  let ms;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isNaN(n) && String(value).trim() !== "") {
    ms = n * 1000;
  } else if (typeof value === "string") {
    const at = Date.parse(value);
    if (!Number.isFinite(at)) return 0;
    ms = at - nowMs;
  } else {
    return 0;
  }
  if (Number.isNaN(ms) || ms <= 0) return 0;
  return Math.min(ms, MAX_RETRY_AFTER_MS);
}

// The hold after a retryable failure: always finite and at least the backoff.
export function retryHoldMs(retryCount, status, retryAfter, nowMs = Date.now()) {
  const base = backoffMs(retryCount);
  const ra = status === 429 ? retryAfterMs(retryAfter, nowMs) : 0;
  const hold = Math.max(base, ra);
  return Number.isFinite(hold) ? hold : MAX_RETRY_AFTER_MS;
}

export const OWNER_MISMATCH = "owner_mismatch";

const idStr = (v) => (v == null || v === "" ? null : String(v));

// -> { user_id, org_id[, origin] } | null. Accepts a /v1/me profile ({id, organizationId}) or an owner.
// `origin` (the API origin the session belongs to) is optional on the profile; when present it is
// part of the identity, so work queued against one environment never replays against another.
export function ownerFromProfile(profile) {
  if (!profile || typeof profile !== "object") return null;
  const user_id = idStr(profile.user_id ?? profile.id);
  if (!user_id) return null;
  const owner = {
    user_id,
    org_id: idStr(profile.org_id ?? profile.organizationId ?? profile.organization_id),
  };
  const origin = idStr(profile.origin);
  if (origin) owner.origin = origin;
  return owner;
}

// Canonical API origin ("https://host[:port]", lowercase, no path) from a base URL getter, or null
// when it is unset or invalid. Injected so the queue module stays free of config imports.
export function apiOrigin(getBaseUrl) {
  try {
    const base = typeof getBaseUrl === "function" ? getBaseUrl() : null;
    return base ? new URL(String(base)).origin.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function ownerMatches(owner, session) {
  const o = ownerFromProfile(owner);
  const s = ownerFromProfile(session);
  if (!o || !s) return false;
  // origin: both sides must agree, including both being absent (null === null).
  return (
    o.user_id === s.user_id &&
    o.org_id === s.org_id &&
    (o.origin ?? null) === (s.origin ?? null)
  );
}

export function createOperation(operation, now = Date.now(), owner = null) {
  return {
    id: `${now}-${Math.random().toString(36).slice(2, 10)}`,
    timestamp: new Date(now).toISOString(),
    retryCount: 0,
    nextAttemptAt: 0,
    progress: {},
    ...operation,
    // Set after the spread: callers can't forge or override the owner.
    owner: ownerFromProfile(owner),
    idempotencyKey: operation.idempotencyKey || newIdempotencyKey(),
  };
}

// Items persisted before the /v1 move have no key; give them one once.
export function ensureKeys(ops) {
  return (ops || []).map((op) =>
    op.idempotencyKey
      ? op
      : {
          ...op,
          idempotencyKey: newIdempotencyKey(),
          progress: op.progress || {},
        },
  );
}

// -> "ok" | "signout" | "retry" | "drop"
export function classify(result) {
  const s = result.status;
  if (result.ok) return "ok";
  if (s === 401) return "signout";
  if (s === 429 || s === 408 || s >= 500) return "retry";
  // 404, 409 (incl. NOT_CLOCKED_IN on location, IDEMPOTENCY_CONFLICT), 400 (legacy
  // "User not clocked in"),
  // 422 and any other 4xx can never succeed on replay.
  return "drop";
}

// Offline-first (item 64): the replay verdict refines classify() without changing it.
//  - 409 IDEMPOTENCY_IN_PROGRESS: the first copy is still running on the server -> retry (same key).
//  - 403: the session lost permission. Stop this run (later ops stay queued, untouched); the op is
//    dropped and surfaced to the user as a sync issue, never re-sent.
//  - other 4xx (conflicts, 404, 422): dropped and surfaced as a sync issue (never overwritten).
export function replayVerdict(result) {
  if (result && result.status === 409 && errorCodeOf(result) === "IDEMPOTENCY_IN_PROGRESS") return "retry";
  if (result && !result.ok && result.status === 403) return "stop";
  return classify(result);
}

// PM-7 items 8 and 9: these routes are not served (API 1.2.9+), so the app no longer calls them:
//   GET/POST /v1/jobs/:id/time-tracking, POST /v1/jobs/:id/service-report, POST /v1/jobs/:id/invoice.
// Ops already stored by an older build for them ("time_tracking", and "api_call" which only ever queued
// the two document POSTs) are dropped unsent. Nothing creates them any more.
export const RETIRED_ROUTE = "retired_route";
export function isRetiredOp(op) {
  const type = op && op.type;
  return type === "time_tracking" || type === "api_call";
}
export function dropRetiredOps(ops) {
  const list = Array.isArray(ops) ? ops : [];
  const kept = list.filter((op) => !isRetiredOp(op));
  return { kept, retired: list.length - kept.length };
}

const bad = (message) => ({ ok: false, status: 422, data: { error: message } });

async function runPhotoLike(
  op,
  api,
  deps,
  { purpose, contentType, confirm, validate },
) {
  const { jobId } = op.data;
  // Queued signatures: turn a legacy data URL / raw base64 into a cache file first
  // (Android cannot fetch() a data: URL). Invalid input is a 422 (dropped, sync issue).
  if (typeof deps.prepareSignature === "function" && purpose === "signature") {
    try {
      await deps.prepareSignature(op.data);
    } catch (e) {
      if (e && e.invalid) return bad("Queued signature is not a valid PNG");
      throw e;
    }
  }
  const key = op.idempotencyKey;
  const progress = (op.progress = op.progress || {});

  if (!progress.file_url) {
    const now = deps.now();
    const fresh = progress.grant && now - progress.grantAt < GRANT_REUSE_MS;
    if (!fresh) {
      progress.presignN = (progress.presignN || 0) + (progress.grant ? 1 : 0);
      const blob = await deps.readBlob(op.data);
      const invalid = await validate?.(blob);
      if (invalid) return bad(invalid); // 422: never retried, dropped
      progress.byteSize = blob.size;
      const grant = await api.presignUpload(
        jobId,
        { contentType, byteSize: blob.size, purpose },
        { idempotencyKey: `${key}:u${progress.presignN}` },
      );
      if (!grant.ok) return grant;
      progress.grant = grant.data;
      progress.grantAt = now;
    }
    const blob = await deps.readBlob(op.data);
    const { upload_url, method = "PUT", headers = {} } = progress.grant;
    const put = await deps.put(upload_url, { method, headers, body: blob });
    if (!put.ok) {
      // An expired or rejected grant needs a new presign next time.
      if (put.status >= 400 && put.status < 500) progress.grantAt = 0;
      // 401/403 on a PUT means an expired or used grant: presign again and retry.
      // 413/415 (and other 4xx) can never succeed, so they are dropped.
      const status =
        put.status === 401 || put.status === 403
          ? 503
          : put.status >= 400
            ? put.status
            : 503;
      return { ok: false, status, data: { error: put.message } };
    }
    progress.file_url = progress.grant.file_url;
    progress.storage_key = progress.grant.storage_key;
  }
  return confirm(
    { file_url: progress.file_url, storage_key: progress.storage_key },
    { idempotencyKey: key },
  );
}

export async function executeOperation(op, api, deps) {
  const key = { idempotencyKey: op.idempotencyKey };
  const d = op.data || {};
  switch (op.type) {
    case "location_update":
      // Contract #44 v3: replayed as a one-point batch on /v1/location-batches with the op's
      // stable Idempotency-Key. The point's timestamp falls back to when it was queued, so the
      // body is identical on every replay (the server hashes key + body).
      return api.postLocationBatch(
        [{ ...d, timestamp: d.timestamp || op.timestamp }],
        key,
      );
    case "time_tracking":
      // Retired: /v1/jobs/:id/time-tracking is not served. Never sent (dropped before execution).
      return bad("Retired route: time-tracking is not served");
    case "activity_log": {
      if (!d.jobId) return bad("Missing jobId");
      const { jobId, ...body } = d;
      return api.createActivity(jobId, body, key);
    }
    case "photo_upload": {
      if (!d.jobId) return bad("Missing jobId");
      // HEIC/HEIF are no longer accepted: convert to JPEG before replay, else drop.
      if (isHeicType(d.contentType) || /\.(heic|heif)$/i.test(d.uri || "")) {
        if (!deps.convertToJpeg) return bad("HEIC photos cannot be uploaded");
        try {
          const jpg = await deps.convertToJpeg(d.uri);
          d.uri = jpg.uri;
          d.contentType = "image/jpeg";
        } catch {
          return bad("HEIC photo could not be converted to JPEG");
        }
      }
      const purpose = d.purpose === "after" ? "after" : "before";
      return runPhotoLike(op, api, deps, {
        purpose,
        contentType: normalizePhotoType(d.contentType),
        validate: (blob) =>
          validatePhoto({
            size: blob.size,
            contentType: normalizePhotoType(d.contentType),
          }),
        confirm: (ref, opts) =>
          api.createAttachment(
            d.jobId,
            { ...ref, caption: d.caption, purpose },
            opts,
          ),
      });
    }
    case "signature_upload": {
      if (!d.jobId) return bad("Missing jobId");
      return runPhotoLike(op, api, deps, {
        purpose: "signature",
        contentType: "image/png",
        validate: async (blob) =>
          validateSignature({
            size: blob.size,
            bytes: await peekBytes(blob),
          }),
        confirm: (ref, opts) =>
          api.createSignature(
            d.jobId,
            {
              storage_key: ref.storage_key,
              ...(ref.storage_key ? {} : { signature_url: ref.file_url }),
              signer_name: d.signer_name || d.signerName,
              // Optional Customer Review captured with the signature offline (SPEC.md).
              ...customerReviewFields(d),
            },
            opts,
          ),
      });
    }
    case "checklist_update": {
      if (!d.jobId) return bad("Missing jobId");
      return api.putChecklist(d.jobId, d.items, key);
    }
    case "queued_job_status":
      // Status changes never ride the general queue: they live in the encrypted status queue
      // (src/utils/statusQueue.js, Security ruling Dec 12). A stray op here is dropped unsent.
      return bad("Status changes are not replayed from the general queue");
    case "line_item_update":
      // PUT sets an absolute quantity: replaying it cannot double-apply. Key always sent.
      if (!d.jobId || !d.lineItemId) return bad("Missing line item");
      return api.updateLineItem(d.jobId, { lineItemId: d.lineItemId, quantity: d.quantity, description: d.description }, key);
    case "line_item_remove": {
      if (!d.jobId || !d.lineItemId) return bad("Missing line item");
      const r = await api.deleteLineItem(d.jobId, d.lineItemId, key);
      // Already gone (an earlier copy landed and its key expired, or the office removed it): nothing left to do.
      if (!r.ok && r.status === 404) return { ok: true, status: 204, data: {}, alreadyGone: true };
      return r;
    }
    case "planogram_cell":
      // 404/409 (JOB_COMPLETED, IDEMPOTENCY_CONFLICT)/403/422 drop; 5xx and network retry.
      return api.updatePlanogramCell(
        d.jobId,
        d.cellId,
        { status: d.status, note: d.note },
        key,
      );
    case "api_call":
      // Retired: only ever queued POST service-report / invoice, neither served. Never sent.
      return bad("Retired route: service-report and invoice creation are not served");
    default:
      return bad(`Unknown operation type: ${op.type}`);
  }
}

// Security #31 I1: there is no queued Start/Pause. Start is online only (useJobActions shows the clock-in
// prompt on 409 NOT_CLOCKED_IN), and nothing creates a "job_status" op. A leftover one from an old build
// falls through to "Unknown operation type" (422) and is dropped unsent.

// Keep a single pending checklist write per job: later toggles replace earlier
// ones so a pinned replay cannot stamp a stale snapshot after a newer one.
export function coalesceChecklistOps(ops, incoming) {
  const jobId = incoming?.data?.jobId;
  const list = ops || [];
  if (!jobId || incoming?.type !== "checklist_update") return [...list, incoming];
  return [
    ...list.filter(
      (op) => !(op.type === "checklist_update" && op.data?.jobId === jobId),
    ),
    incoming,
  ];
}

// Best-effort refetch + a PII-free log after a stale checklist replay is dropped.
// 409 JOB_CLOSED and 403 (view-only role) are dropped like any other refusal: the op
// is never retried, and the caller marks the job's checklist read-only.
export async function onChecklistWriteDropped(api, op, result) {
  const status = result?.status;
  const errorCode = errorCodeOf(result) || `http_${status}`;
  console.info("checklist_update dropped", { status, errorCode });
  const jobId = op?.data?.jobId;
  if (!jobId || typeof api?.getJob !== "function") return null;
  try {
    return await api.getJob(jobId);
  } catch {
    return null;
  }
}

/**
 * Replay what is due. Returns { remaining, dropped, done, signedOut }.
 *  - 2xx: done. 401: forced sign-out, the whole queue is discarded.
 *  - 404/409/422/other 4xx: dropped. 429/408/5xx/network error: kept with
 *    backoff (429 honors Retry-After) and the SAME Idempotency-Key.
 *  - After a retryable failure, later items for the same job wait (ordering).
 *  - Security #132 N-2: a 429 is a per-user rate limit (replays count against it), so it STOPS the flush:
 *    nothing else is sent in this pass, and every later op that would have been sent waits at least as long
 *    as the 429'd op (Retry-After seconds or HTTP-date, else the backoff). They keep their order, keys and
 *    retry counts (only the 429'd op counts an attempt); nothing is dropped.
 */
export async function processQueue({
  ops,
  api,
  deps,
  session = null, // { user_id, org_id } of the signed-in user; required to replay
  maxAttempts = MAX_ATTEMPTS,
  // Manual sync (Sync Now / Settings): the user asked, so ordinary backoff waits are
  // skipped. A 429 Retry-After hold is still honored (Security #132 N-2, #58 L-1).
  ignoreBackoff = false,
}) {
  const now = () => deps.now();
  const remaining = [];
  const dropped = [];
  const done = [];
  const parked = [];
  const blockedJobs = new Set();
  const all = ensureKeys(ops);

  // No known session: nothing can be proven to belong to the caller, so replay
  // nothing and keep the queue as is.
  if (!ownerFromProfile(session)) {
    return { remaining: all, dropped, done, signedOut: false, held: true };
  }
  // F2: drop (never send) anything not owned by this session. Ops queued before
  // owner binding existed have no owner and are treated as mismatched. Logged by
  // count and type only (no ids, no data).
  const list = [];
  for (const op of all) {
    if (ownerMatches(op.owner, session)) list.push(op);
    // ownerless: queued by an older app version (no usable owner). Never true for another user's op.
    else dropped.push({ op, reason: OWNER_MISMATCH, ownerless: !ownerFromProfile(op?.owner) });
  }
  const ownerlessCount = dropped.filter((d) => d.ownerless).length;
  if (ownerlessCount > 0 && typeof __DEV__ !== "undefined" && __DEV__) {
    // Dev-only, count only: no ids, types, data or user information.
    console.log(`[offlineQueue] dropped ${ownerlessCount} ownerless queued op(s) from before owner binding`);
  }
  if (dropped.length > 0) {
    const types = [...new Set(dropped.map((d) => String(d.op?.type || "unknown")))];
    console.warn(
      `[offlineQueue] dropped ${dropped.length} queued op(s) not owned by the current session (${types.join(", ")})`,
    );
  }

  let rateLimited = false; // a 429 stopped this run: nothing else (status queue included) is sent now
  const forbiddenJobs = []; // jobs that answered 403 in this run
  for (let i = 0; i < list.length; i++) {
    const op = list[i];
    const jobKey = op.data?.jobId || null;

    // Retired op from an older build: dropped unsent (PM-7 items 8 and 9), never retried.
    if (isRetiredOp(op)) {
      dropped.push({ op, reason: RETIRED_ROUTE });
      continue;
    }

    // Security #58 L-1: a stored time beyond the cap (e.g. from an uncapped older build) is stale; send now.
    const heldUntil = op.nextAttemptAt || 0;
    const t = now();
    const manualSkip = ignoreBackoff && !(op.rateLimitedUntil > t);
    if (
      (!manualSkip && heldUntil > t && heldUntil <= t + MAX_RETRY_AFTER_MS) ||
      (jobKey && blockedJobs.has(jobKey))
    ) {
      remaining.push(op);
      continue;
    }

    let result;
    try {
      result = await executeOperation(op, api, deps);
    } catch (error) {
      // A local file problem (e.g. the phone could not read a queued file) is not a
      // network failure, but it is retried the same way (status 0) so work is never lost.
      result = {
        ok: false,
        status: 0,
        local: Boolean(error && error.local),
        data: { error: String(error?.message || error) },
      };
    }

    if (op.type === "activity_log" && result.status === 404) {
      // Route not served: keep it and try again later (does not hold the job), up to ACTIVITY_NOTE_MAX_TRIES.
      const tries = (op.parkCount || 0) + 1;
      if (tries >= ACTIVITY_NOTE_MAX_TRIES) {
        dropped.push({ op, reason: ACTIVITY_NOTE_NOT_SENT, status: 404 });
        continue;
      }
      if (!op.parked) parked.push(op);
      remaining.push({ ...op, parked: true, parkCount: tries, nextAttemptAt: now() + PARK_MS });
      continue;
    }
    const network = result.status === 0;
    const verdict = network ? "retry" : replayVerdict(result);
    if (verdict === "ok") {
      done.push({ op, result });
    } else if (verdict === "signout") {
      return {
        remaining: [],
        dropped: [
          ...dropped,
          ...list.slice(i).map((o) => ({ op: o, reason: "signed_out" })),
        ],
        done,
        signedOut: true,
      };
    } else if (verdict === "drop" || verdict === "stop") {
      dropped.push({
        op,
        reason: errorCodeOf(result) || `http_${result.status}`,
        status: result.status,
      });
      if (
        op.type === "checklist_update" &&
        (result.status === 400 || result.status === 409 || result.status === 403)
      ) {
        await onChecklistWriteDropped(api, op, result);
      }
      if (verdict === "stop" && jobKey) {
        // 403 (QA #61 L-3, same rule as the status queue): this op is dropped with the fixed FORBIDDEN
        // issue and the rest of THIS job's work is not sent in this run (kept, untouched, for the next
        // run); other jobs go on.
        blockedJobs.add(jobKey);
        forbiddenJobs.push(String(jobKey));
      }
    } else {
      const retryCount = (op.retryCount || 0) + 1;
      // Only server-side failures count toward the cap. A network error means "still offline", and an
      // offline device must never lose queued work by waiting.
      const serverRetries = (op.serverRetries || 0) + (network ? 0 : 1);
      if (!network && serverRetries >= maxAttempts) {
        dropped.push({ op, reason: "max_attempts", status: result.status });
      } else {
        const wait = retryHoldMs(retryCount, result.status, result.retryAfter, now());
        const held = { ...op, retryCount, serverRetries, nextAttemptAt: now() + wait };
        if (result.status === 429) held.rateLimitedUntil = now() + wait;
        else delete held.rateLimitedUntil;
        remaining.push(held);
        if (jobKey) blockedJobs.add(jobKey);
      }
      if (result.status === 429) {
        // Security #132 N-2: rate limited per user. Stop this flush; later ops wait too (order kept).
        // Security #58 L-1: the hold is capped at MAX_RETRY_AFTER_MS and always finite.
        const holdStart = now();
        const notBefore = holdStart + retryHoldMs(retryCount, 429, result.retryAfter, holdStart);
        const latest = holdStart + MAX_RETRY_AFTER_MS;
        for (const rest of list.slice(i + 1)) {
          if (isRetiredOp(rest)) {
            dropped.push({ op: rest, reason: RETIRED_ROUTE });
            continue;
          }
          const own = Number.isFinite(rest.nextAttemptAt) ? rest.nextAttemptAt : 0;
          remaining.push({
            ...rest,
            nextAttemptAt: Math.max(Math.min(own, latest), notBefore),
            rateLimitedUntil: Math.max(Math.min(own, latest), notBefore),
          });
        }
        rateLimited = true;
        break;
      }
    }
  }
  return { remaining, dropped, done, parked, signedOut: false, rateLimited, forbiddenJobs };
}
