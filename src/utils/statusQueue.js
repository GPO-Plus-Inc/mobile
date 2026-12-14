// Offline-first (item 64): offline Start / Pause / Complete queue, built to the Security ruling of
// Dec 12, 2026 (handoff/mobile-offline-first/SECURITY-STATUS-QUEUE-RULING.md). Behind
// featureLocks.OFFLINE_STATUS_QUEUE_ENABLED (off). Separate from the general offline queue on purpose:
//  1. One UUIDv4 Idempotency-Key per action, made when the tech taps, stored with it, reused on every retry.
//  2. Owned by user + org (+ API origin). Wiped on sign-out / user switch (signOutCleanup, wipeLocalData) and
//     guarded by the #44 session epoch; a replay only ever reads the CURRENT session's queue.
//     Encrypted storage (expo-secure-store, already a dependency: no new native module) holding only
//     jobId, target status, key and occurredAt.
//  3. Replay oldest first, first-in first-out per job, one request in flight. A non-retryable answer stops
//     that job's queue: its later actions are never sent.
//  4. The cached role is never consulted here; the server re-checks everything at replay.
//  5. Stale-state 409 (JOB_CONFLICT, reassigned, cancelled...): never retried. That action and the rest of the
//     job's queue are dropped, and the tech sees a fixed "job changed while you were offline" message.
//     A re-send to a closed job that answers 200 counts as done.
//  6. Items older than 72 h are not sent; they are removed and shown to the tech.
//  7. Device time goes out ONLY as occurredAt (never completedAt / cancelledAt).
import * as SecureStore from "expo-secure-store";
import { withQueueLock, recordSyncIssues } from "@/api/offlineQueueStore";
import { ownerFromProfile, ownerMatches, MAX_RETRY_AFTER_MS } from "@/api/offlineQueue";
import { errorCodeOf } from "@/api/errorCode";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import { getSessionEpoch } from "@/utils/sessionReset";

export const STATUS_QUEUE_MAX_AGE_MS = 72 * 60 * 60 * 1000;
// SecureStore values should stay under ~2 KB; one action is about 120 bytes.
export const STATUS_QUEUE_MAX_ITEMS = 12;
export const STATUS_QUEUE_STATUSES = Object.freeze(["in_progress", "assigned", "completed"]);
export const STATUS_QUEUE_TYPE = "queued_job_status";
export const JOB_CHANGED_OFFLINE = "JOB_CHANGED_OFFLINE";
export const STATUS_QUEUE_EXPIRED = "STATUS_QUEUE_EXPIRED";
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

// RFC 4122 version 4. crypto.getRandomValues when the runtime has it, else Math.random (uniqueness is
// what the key needs; it is not a secret).
export function uuidv4() {
  const b = new Uint8Array(16);
  const c = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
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
    a: items.map((i) => ({ j: i.jobId, s: i.status, k: i.key, t: i.occurredAt })),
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
    return (Array.isArray(v.a) ? v.a : []).map((a) => ({ jobId: String(a.j), status: a.s, key: a.k, occurredAt: a.t }));
  } catch {
    return [];
  }
}

async function writeQueue(owner, items, storage) {
  const key = statusQueueKey(owner);
  if (items.length === 0) await storage.removeItem(key);
  else await storage.setItem(key, pack(ownerFromProfile(owner), items));
  let index = [];
  try {
    index = JSON.parse((await storage.getItem(INDEX_KEY)) || "[]");
    if (!Array.isArray(index)) index = [];
  } catch {
    index = [];
  }
  if (items.length > 0 && !index.includes(key)) await storage.setItem(INDEX_KEY, JSON.stringify([...index, key]));
  notify(owner, items);
}

// Called at tap time. Returns the stored action. Throws when there is no session or the queue is full.
export function enqueueStatusAction({ owner, jobId, status, now = Date.now(), storage = secureStatusStorage }) {
  const o = ownerFromProfile(owner);
  if (!o) return Promise.reject(new Error("Sign in before queueing offline work"));
  if (jobId == null || !STATUS_QUEUE_STATUSES.includes(status)) return Promise.reject(new Error("Invalid status change"));
  const epoch = getSessionEpoch();
  const action = { jobId: String(jobId), status, key: uuidv4(), occurredAt: new Date(now).toISOString() };
  return withQueueLock(async () => {
    if (isLocalWipeInProgress() || epoch !== getSessionEpoch()) throw new Error("Session changed");
    const items = await readStatusQueue(owner, storage);
    if (items.length >= STATUS_QUEUE_MAX_ITEMS) throw new StatusQueueFullError();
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

function issueOf(action, owner, code, status, now) {
  return {
    id: action.key,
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
  const out = { done: [], issues: [], held: 0, signedOut: false, retryAfterMs: null };
  if (!owner) return out;
  const epoch = getSessionEpoch();
  const stale = () => isLocalWipeInProgress() || epoch !== getSessionEpoch();
  let items = await readStatusQueue(session, storage);
  if (items.length === 0) return out;

  // 6. older than 72 h: never sent, shown instead.
  const fresh = [];
  for (const a of items) {
    const t = Date.parse(a.occurredAt);
    if (!Number.isFinite(t) || now() - t > STATUS_QUEUE_MAX_AGE_MS) out.issues.push(issueOf(a, session, STATUS_QUEUE_EXPIRED, null, now()));
    else fresh.push(a);
  }
  items = fresh;

  const stoppedJobs = new Set(); // 3. a non-retryable answer stops that job's queue
  const droppedJobs = new Set(); // 5. stale 409: the rest of the job's queue is dropped
  const keep = [];
  let halt = false;
  for (const a of items) {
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
    let r;
    try {
      // 1 + 7: the stored key, and the device time only as occurredAt.
      r = await api.replayJobStatus(a.jobId, { status: a.status, occurredAt: a.occurredAt }, { idempotencyKey: a.key });
    } catch {
      r = { ok: false, status: 0, data: {} };
    }
    if (stale()) {
      keep.push(a);
      halt = true;
      continue;
    }
    if (r.ok) {
      out.done.push(a); // includes the 200 no-op for a job that is already closed
    } else if (r.status === 401) {
      out.signedOut = true;
      keep.push(a);
      halt = true;
    } else if (isRetryable(r)) {
      keep.push(a);
      halt = true; // one in flight, oldest first: nothing newer goes before it
      if (r.retryAfter != null && r.retryAfter >= 0) out.retryAfterMs = Math.min(r.retryAfter * 1000, MAX_RETRY_AFTER_MS);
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
    const expired = new Set(out.issues.filter((i) => i.code === STATUS_QUEUE_EXPIRED).map((i) => i.id));
    const added = current.filter((a) => !seen.has(a.key) && !expired.has(a.key));
    await writeQueue(session, [...keep, ...added], storage);
  });
  if (out.issues.length > 0 && !stale()) await record(out.issues);
  return out;
}
