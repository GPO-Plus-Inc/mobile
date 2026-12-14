// Offline-first (item 64): offline Start / Pause / Complete queue, built to the Security ruling of
// Dec 12, 2026 (handoff/mobile-offline-first/SECURITY-STATUS-QUEUE-RULING.md). Behind
// featureLocks.OFFLINE_STATUS_QUEUE_ENABLED (off). Separate from the general offline queue on purpose:
//  1. One UUIDv4 Idempotency-Key per action, made when the tech taps, stored with it, reused on every retry.
//  2. Owned by user + org (+ API origin). Wiped on sign-out / user switch (signOutCleanup, wipeLocalData) and
//     guarded by the #44 session epoch; a replay only ever reads the CURRENT session's queue.
//     Encrypted storage (expo-secure-store, already a dependency: no new native module) holding only
//     jobId, target status, key and occurredAt.
//  3. Replay oldest first, first-in first-out per job, one request in flight. A non-retryable answer stops
//     that job's queue: its later actions are never sent. 403 (QA #61 L-3) is the same in both queues: that
//     action is dropped with the fixed FORBIDDEN issue and the rest of that job is not sent; other jobs go on.
//  4. The cached role is never consulted here; the server re-checks everything at replay.
//  5. Stale-state 409 (JOB_CONFLICT, reassigned, cancelled...): never retried. That action and the rest of the
//     job's queue are dropped, and the tech sees a fixed "job changed while you were offline" message.
//     A re-send to a closed job that answers 200 counts as done.
//  6a. Local maximum age (Security #61 L-3, Grokbot ruling Dec 14): an action whose TAP time is more than
//     72 h ago is never sent. It is dropped, the job's later actions are not sent, and the tech sees a
//     fixed "redo it" issue (STATUS_QUEUE_EXPIRED).
//  6b. Under 72 h (e.g. a phone clock that is off): every action is sent with its occurredAt; the SERVER judges the
//     window on its own clock (400 VALIDATION_ERROR, details[{code: too_old | in_future, path: occurredAt}]:
//     more than 72 h old or more than 2 min ahead; no clamping). On exactly those two codes the action is
//     re-sent ONCE without occurredAt (the server records it at its own time). The "occurredAt dropped" mark
//     is saved with the action BEFORE the re-send, so no pass, restart or retry can send occurredAt again
//     or fall back twice: at most one fallback per action, ever.
//     Key: the SAME Idempotency-Key. The API only keeps 2xx answers under a key; a 400 releases the claim
//     (mobileJobsController idempotent(): non-2xx -> idempotency.release), so the next request with that key
//     and a different body is a fresh claim, not an IDEMPOTENCY_CONFLICT (409 on this API, not 422). Reusing
//     it also means a lost 2xx of the re-send replays instead of applying twice.
//     When the re-send is accepted the tech gets one fixed, non-alarming note (STATUS_SAVED_AT_SERVER_TIME,
//     Security I-r2-2 pattern), once per action (the note's id is the action's key).
//  Server idempotency retention (Security #61 N-2): the mobile job routes keep a stored 2xx for 24 h
//  (utils/idempotency -> idempotencyRecordModal), not 7 days (only the clock keys live 7 days). A lost 2xx
//  retried after 24 h is evaluated again by the server's state machine: normally a stale-state 409 (dropped,
//  never retried) or a closed-job 200 (done). The 72 h local cap bounds that window.
//  Retry-After (Security #61 N-1): honored on 429 only, capped at MAX_RETRY_AFTER_MS, like main #58.
//  7. Device time goes out ONLY as occurredAt (never the server-owned completion / cancellation times, actual_start or actual_end).
import * as SecureStore from "expo-secure-store";
import { withQueueLock, recordSyncIssues } from "@/api/offlineQueueStore";
import { ownerFromProfile, ownerMatches, MAX_RETRY_AFTER_MS } from "@/api/offlineQueue";
import { errorCodeOf } from "@/api/errorCode";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import { getSessionEpoch } from "@/utils/sessionReset";
import { secureRandomBytes } from "@/utils/secureRandom";

// SecureStore values should stay under ~2 KB; one action is about 120 bytes.
export const STATUS_QUEUE_MAX_ITEMS = 12;
// QA #61 M-1: the job screen's Pause sends "scheduled" (jobStatusActions), which the API maps to Assigned;
// "assigned" stays accepted (same server result).
export const STATUS_QUEUE_STATUSES = Object.freeze(["in_progress", "scheduled", "assigned", "completed"]);
// QA #61 L-2: an action the server keeps failing with 5xx is given up after this many 5xx answers
// (network errors, 408, 429 and IDEMPOTENCY_IN_PROGRESS don't count), like the general queue's MAX_ATTEMPTS.
export const STATUS_QUEUE_MAX_SERVER_RETRIES = 12;
export const STATUS_QUEUE_TYPE = "queued_job_status";
export const JOB_CHANGED_OFFLINE = "JOB_CHANGED_OFFLINE";
// Security #61 L-3: local maximum age by tap time.
export const STATUS_QUEUE_MAX_AGE_MS = 72 * 60 * 60 * 1000;
export const STATUS_QUEUE_EXPIRED = "STATUS_QUEUE_EXPIRED";
// One fixed note after an accepted #120 re-send without occurredAt.
export const STATUS_SAVED_AT_SERVER_TIME = "STATUS_SAVED_AT_SERVER_TIME";
// API #120 L-1: the occurredAt window codes that trigger the one re-send without occurredAt.
export const OCCURRED_AT_WINDOW_CODES = Object.freeze(["too_old", "in_future"]);
const KEY_PREFIX = "prism_status_queue_";
const INDEX_KEY = "prism_status_queue_index";

export class StatusQueueFullError extends Error {
  constructor() {
    super("STATUS_QUEUE_FULL");
    this.code = "STATUS_QUEUE_FULL";
  }
}

const SECURE_OPTS = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY ?? SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};
export const secureStatusStorage = {
  getItem: (k) => SecureStore.getItemAsync(k, SECURE_OPTS),
  setItem: (k, v) => SecureStore.setItemAsync(k, v, SECURE_OPTS),
  removeItem: (k) => SecureStore.deleteItemAsync(k, SECURE_OPTS),
};

// RFC 4122 version 4 from the app's secure random source (global crypto, then expo-crypto; never
// Math.random). No source: throws CsprngUnavailableError and nothing is queued.
export function uuidv4() {
  const b = secureRandomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}
export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function hash(s) {
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = (Math.imul(h2, 33) + c) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
const idStr = (v) => (v == null ? "" : String(v));
// SecureStore keys allow only [A-Za-z0-9._-]: the owner is hashed into the key AND stored in the value,
// and a read only accepts a value whose stored owner matches the session.
export function statusQueueKey(owner) {
  const o = ownerFromProfile(owner);
  if (!o) return null;
  return KEY_PREFIX + hash(o.user_id + "|" + idStr(o.org_id) + "|" + idStr(o.origin));
}

const listeners = new Set();
export function onStatusQueueChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify(owner, items) {
  for (const fn of [...listeners]) {
    try {
      fn(owner, items);
    } catch {
      // ignore
    }
  }
}

const pack = (owner, items) =>
  JSON.stringify({
    u: owner.user_id,
    o: owner.org_id ?? null,
    r: owner.origin ?? null,
    a: items.map((i) => ({
      j: i.jobId,
      s: i.status,
      k: i.key,
      t: i.occurredAt,
      ...(i.noOccurredAt ? { x: 1 } : {}),
      ...(i.serverRetries ? { n: i.serverRetries } : {}),
    })),
  });

// -> the current owner's actions [{ jobId, status, key, occurredAt }], oldest first. Never throws.
export async function readStatusQueue(owner, storage = secureStatusStorage) {
  const key = statusQueueKey(owner);
  if (!key) return [];
  try {
    const raw = await storage.getItem(key);
    if (!raw) return [];
    const v = JSON.parse(raw);
    if (!ownerMatches({ user_id: v.u, org_id: v.o, ...(v.r ? { origin: v.r } : {}) }, owner)) return [];
    return (Array.isArray(v.a) ? v.a : []).map((a) => ({
      jobId: String(a.j),
      status: a.s,
      key: a.k,
      occurredAt: a.t,
      ...(a.x ? { noOccurredAt: true } : {}),
      ...(Number.isInteger(a.n) && a.n > 0 ? { serverRetries: a.n } : {}),
    }));
  } catch {
    return [];
  }
}

// The index lists every queue key ever written on this device (SecureStore can't list or scan keys by
// prefix, so the index is how the wipe finds them). Security #61 L-1: the index entry is written BEFORE the
// queue value, so a queue key can never exist without being listed. Fail closed: when the index can't be
// read as a list, or its write fails, the queue value is NOT written (the tap reports "Not saved").
async function readIndex(storage) {
  const raw = await storage.getItem(INDEX_KEY);
  if (raw == null) return [];
  const index = JSON.parse(raw);
  if (!Array.isArray(index)) throw new Error("STATUS_QUEUE_INDEX_UNREADABLE");
  return index;
}

async function writeQueue(owner, items, storage) {
  const key = statusQueueKey(owner);
  if (items.length === 0) {
    await storage.removeItem(key); // the index entry stays until the wipe; harmless
  } else {
    const index = await readIndex(storage);
    if (!index.includes(key)) await storage.setItem(INDEX_KEY, JSON.stringify([...index, key]));
    await storage.setItem(key, pack(ownerFromProfile(owner), items));
  }
  notify(owner, items);
}

// Called at tap time. Returns the stored action. Throws when there is no session or the queue is full.
export function enqueueStatusAction({ owner, jobId, status, now = Date.now(), storage = secureStatusStorage }) {
  const o = ownerFromProfile(owner);
  if (!o) return Promise.reject(new Error("Sign in before queueing offline work"));
  if (jobId == null || !STATUS_QUEUE_STATUSES.includes(status)) return Promise.reject(new Error("Invalid status change"));
  const epoch = getSessionEpoch();
  let key;
  try {
    key = uuidv4();
  } catch (e) {
    return Promise.reject(e);
  }
  // Full ISO 8601 with Z (toISOString), the format API #120 accepts.
  const action = { jobId: String(jobId), status, key, occurredAt: new Date(now).toISOString() };
  const stale = () => isLocalWipeInProgress() || epoch !== getSessionEpoch();
  return withQueueLock(async () => {
    if (stale()) throw new Error("Session changed");
    const items = await readStatusQueue(owner, storage);
    if (items.length >= STATUS_QUEUE_MAX_ITEMS) throw new StatusQueueFullError();
    // Security #61 L-2: a sign-out / switch during the read must not re-create the queue after the wipe.
    if (stale()) throw new Error("Session changed");
    await writeQueue(owner, [...items, action], storage);
    return action;
  });
}

// Sign-out, user switch and account deletion: remove every owner's queue on this device.
export async function wipeStatusQueues(storage = secureStatusStorage) {
  let index = [];
  let raw = null;
  try {
    raw = await storage.getItem(INDEX_KEY);
    index = JSON.parse(raw || "[]");
    if (!Array.isArray(index)) index = [];
  } catch {
    index = [];
  }
  index = index.filter((k) => typeof k === "string" && k.startsWith(KEY_PREFIX));
  for (const k of index) {
    try {
      await storage.removeItem(k);
    } catch {
      // keep going
    }
  }
  if (raw != null) await storage.removeItem(INDEX_KEY);
  notify(null, []);
  return index.length;
}

const isRetryable = (r) =>
  r.status === 0 ||
  r.status === 408 ||
  r.status === 429 ||
  r.status >= 500 ||
  (r.status === 409 && errorCodeOf(r) === "IDEMPOTENCY_IN_PROGRESS");

// 400 VALIDATION_ERROR whose details name occurredAt with too_old / in_future (API #120).
export function isOccurredAtWindowRejection(r) {
  if (!r || r.ok || r.status !== 400) return false;
  const d = r.data || {};
  const details = [
    ...(Array.isArray(d.errorDetails) ? d.errorDetails : []),
    ...(d.error && typeof d.error === "object" && Array.isArray(d.error.details) ? d.error.details : []),
  ];
  return details.some((x) => {
    if (!x || typeof x !== "object") return false;
    const path = Array.isArray(x.path) ? x.path.join(".") : x.path;
    return path === "occurredAt" && OCCURRED_AT_WINDOW_CODES.includes(x.code);
  });
}

// Saves the "occurredAt dropped" mark on one action (by key) before the re-send. -> true when saved.
async function markNoOccurredAt(session, key, storage, stale) {
  return withQueueLock(async () => {
    if (stale()) return false;
    const current = await readStatusQueue(session, storage);
    if (!current.some((a) => a.key === key)) return false;
    try {
      await writeQueue(session, current.map((a) => (a.key === key ? { ...a, noOccurredAt: true } : a)), storage);
    } catch {
      return false; // mark not saved: no re-send
    }
    return true;
  });
}

const send = async (api, a) => {
  try {
    // 1 + 7: the stored key, and the device time only as occurredAt (absent after the #120 fallback).
    const body = a.noOccurredAt ? { status: a.status } : { status: a.status, occurredAt: a.occurredAt };
    return await api.replayJobStatus(a.jobId, body, { idempotencyKey: a.key });
  } catch {
    return { ok: false, status: 0, data: {} };
  }
};

function issueOf(action, owner, code, status, now, kind) {
  return {
    id: action.key,
    ...(kind ? { kind } : {}),
    type: STATUS_QUEUE_TYPE,
    jobId: action.jobId,
    code,
    status: status ?? null,
    at: new Date(now).toISOString(),
    owner: ownerFromProfile(owner),
  };
}

/**
 * Replay the current session's queue. Returns { done, issues, held, signedOut, retryAfterMs }.
 *  deferJobIds: jobs that still have general-queue work (photos, checklist...) waiting; their status changes
 *  wait too, so a queued Complete never reaches the server before its proof.
 */
export async function replayStatusQueue({ api, session, now = () => Date.now(), storage = secureStatusStorage, deferJobIds = new Set(), record = recordSyncIssues }) {
  const owner = ownerFromProfile(session);
  const out = { done: [], issues: [], notes: [], held: 0, signedOut: false, retryAfterMs: null };
  if (!owner) return out;
  const epoch = getSessionEpoch();
  const stale = () => isLocalWipeInProgress() || epoch !== getSessionEpoch();
  const items = await readStatusQueue(session, storage);
  if (items.length === 0) return out;

  const stoppedJobs = new Set(); // 3. a non-retryable answer stops that job's queue
  const droppedJobs = new Set(); // 5. stale 409: the rest of the job's queue is dropped
  const keep = [];
  let halt = false;
  for (let a of items) {
    if (halt || stale()) {
      keep.push(a);
      continue;
    }
    if (droppedJobs.has(a.jobId) || stoppedJobs.has(a.jobId)) {
      out.issues.push(issueOf(a, session, droppedJobs.has(a.jobId) ? JOB_CHANGED_OFFLINE : "STATUS_QUEUE_STOPPED", null, now()));
      continue;
    }
    if (deferJobIds.has(a.jobId) || keep.some((k) => k.jobId === a.jobId)) {
      keep.push(a); // FIFO per job: never pass an earlier action of the same job
      continue;
    }
    // 6a (L-3): older than 72 h by its tap time (or no readable tap time): never sent. The job's later
    // actions are not sent either (they'd run on top of a step the tech has to redo).
    const tapped = Date.parse(a.occurredAt);
    if (!Number.isFinite(tapped) || now() - tapped > STATUS_QUEUE_MAX_AGE_MS) {
      out.issues.push(issueOf(a, session, STATUS_QUEUE_EXPIRED, null, now()));
      stoppedJobs.add(a.jobId);
      continue;
    }
    let r = await send(api, a);
    // 6 (#120 L-1): one re-send without occurredAt, only if this action still carried it. The mark is
    // saved first; if it can't be saved (session changed, action gone), nothing is re-sent.
    if (!a.noOccurredAt && isOccurredAtWindowRejection(r) && !stale()) {
      if (await markNoOccurredAt(session, a.key, storage, stale)) {
        a = { ...a, noOccurredAt: true };
        r = await send(api, a);
      }
    }
    if (stale()) {
      keep.push(a);
      halt = true;
      continue;
    }
    if (r.ok) {
      out.done.push(a); // includes the 200 no-op for a job that is already closed
      // Saved at the server's time (this pass's re-send, or an earlier pass's mark): one fixed note.
      if (a.noOccurredAt) out.notes.push(issueOf(a, session, STATUS_SAVED_AT_SERVER_TIME, r.status, now(), "note"));
    } else if (r.status === 401) {
      out.signedOut = true;
      keep.push(a);
      halt = true;
    } else if (r.status >= 500 && (a.serverRetries || 0) + 1 >= STATUS_QUEUE_MAX_SERVER_RETRIES) {
      // L-2: given up after repeated server errors; the job's later actions are not sent.
      out.issues.push(issueOf(a, session, "max_attempts", r.status, now()));
      stoppedJobs.add(a.jobId);
    } else if (isRetryable(r)) {
      keep.push(r.status >= 500 ? { ...a, serverRetries: (a.serverRetries || 0) + 1 } : a);
      halt = true; // one in flight, oldest first: nothing newer goes before it
      // N-1: Retry-After on 429 only (main #58); other retryable answers use the caller's backoff.
      if (r.status === 429 && r.retryAfter != null && r.retryAfter >= 0) out.retryAfterMs = Math.min(r.retryAfter * 1000, MAX_RETRY_AFTER_MS);
    } else if (r.status === 409) {
      const code = errorCodeOf(r);
      out.issues.push(issueOf(a, session, code === "NOT_CLOCKED_IN" ? "NOT_CLOCKED_IN" : JOB_CHANGED_OFFLINE, 409, now()));
      droppedJobs.add(a.jobId);
    } else {
      out.issues.push(issueOf(a, session, errorCodeOf(r) || "http_" + r.status, r.status, now()));
      stoppedJobs.add(a.jobId);
    }
  }
  out.held = keep.length;
  if (stale()) return out; // a sign-out / switch during the replay: write nothing back
  await withQueueLock(async () => {
    if (stale()) return;
    // Actions queued during the replay (not in our snapshot) are kept, after ours.
    const current = await readStatusQueue(session, storage);
    const seen = new Set(items.map((a) => a.key));
    const added = current.filter((a) => !seen.has(a.key));
    if (stale()) return;
    await writeQueue(session, [...keep, ...added], storage);
  });
  const shown = [...out.issues, ...out.notes];
  if (shown.length > 0 && !stale()) await record(shown);
  return out;
}
