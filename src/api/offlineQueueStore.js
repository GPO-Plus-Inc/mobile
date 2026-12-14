// Offline-first (item 64): the ONE owner of the stored offline queue.
// Before this module every useOfflineSync instance (job screen, Settings, account deletion) kept its
// own in-memory copy and wrote the whole list back, so one instance could overwrite ops another had
// just queued (lost writes). Now every change is a read-modify-write of the STORED list under one
// module-level lock, and every instance is told the new list.
//  - Owner binding stays per op (offlineQueue.createOperation); replay drops ops not owned by the session.
//  - Wipe gate + session epoch: no write after a wipe began or after a sign-out/account switch.
//  - Size caps: a full queue refuses NEW work (QUEUE_FULL) instead of silently evicting unsynced work.
//    Only GPS points (lossy by design, like locationBatchBuffer) are trimmed oldest-first to make room.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { OFFLINE_STORAGE_KEYS } from "./offlineStorage";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import { getSessionEpoch } from "@/utils/sessionReset";
import { ownerFromProfile, ownerMatches } from "./offlineQueue";

export const MAX_QUEUE_OPS = 300;
export const MAX_QUEUE_BYTES = 1_500_000; // stays well under Android's ~2 MB per-row AsyncStorage limit
export const MAX_SYNC_ISSUES = 50;
export const SYNC_ISSUES_KEY = `${OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS}_issues`; // offlineSync_* => wiped on sign-out

export class QueueFullError extends Error {
  constructor() {
    super("QUEUE_FULL");
    this.name = "QueueFullError";
    this.code = "QUEUE_FULL";
  }
}
export const QUEUE_FULL_MESSAGE =
  "Too many changes are waiting to sync. Reconnect to sync them before adding more.";

// Fixed user text for a replay that threw (never the exception's message).
export const SYNC_FAILED_MESSAGE = "Sync didn't finish. It will try again automatically.";

let chain = Promise.resolve();
const listeners = new Set();
let replaying = false;

// Serialize every queue mutation. fn runs after all earlier ones finished (or failed).
export function withQueueLock(fn) {
  const run = chain.then(fn, fn);
  chain = run.then(() => undefined, () => undefined);
  return run;
}

export function onQueueChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify(ops) {
  for (const fn of [...listeners]) {
    try {
      fn(ops);
    } catch {
      // ignore
    }
  }
}

export async function readStoredOps(storage = AsyncStorage) {
  try {
    const raw = await storage.getItem(OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export const queueBytes = (ops) => JSON.stringify(ops || []).length;

// -> ops within the caps, or throws QueueFullError. Only location_update ops are ever trimmed.
export function enforceCaps(ops, { maxOps = MAX_QUEUE_OPS, maxBytes = MAX_QUEUE_BYTES } = {}) {
  let list = [...(ops || [])];
  const over = () => list.length > maxOps || queueBytes(list) > maxBytes;
  while (over()) {
    const i = list.findIndex((op) => op && op.type === "location_update");
    if (i === -1) throw new QueueFullError();
    list.splice(i, 1);
  }
  return list;
}

// Read the stored list, apply fn(list) -> next list, enforce caps (only when the list grew), write it,
// tell every instance. Returns the next list, or null when a wipe or a session change made it moot.
export function mutateStoredOps(fn, { storage = AsyncStorage, caps } = {}) {
  const epoch = getSessionEpoch();
  return withQueueLock(async () => {
    if (isLocalWipeInProgress() || epoch !== getSessionEpoch()) return null;
    const current = await readStoredOps(storage);
    let next = await fn(current);
    if (!Array.isArray(next)) return current;
    if (next.length > current.length || queueBytes(next) > queueBytes(current)) next = enforceCaps(next, caps);
    if (isLocalWipeInProgress() || epoch !== getSessionEpoch()) return null;
    await storage.setItem(OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS, JSON.stringify(next));
    notify(next);
    return next;
  });
}

// After a replay of `processed` (the snapshot that was sent), keep the stored order, replace each
// processed op with its `remaining` version (backoff state) or remove it (done / dropped), and keep
// every op queued meanwhile untouched.
export function mergeAfterReplay(stored, processed, remaining) {
  const processedIds = new Set((processed || []).map((op) => op && op.id));
  const byId = new Map((remaining || []).map((op) => [op.id, op]));
  const out = [];
  for (const op of stored || []) {
    if (!op || !processedIds.has(op.id)) out.push(op);
    else if (byId.has(op.id)) out.push(byId.get(op.id));
  }
  return out;
}

// One replay at a time across all instances (two replays of the same op would race into
// 409 IDEMPOTENCY_IN_PROGRESS).
export function tryBeginReplay() {
  if (replaying) return false;
  replaying = true;
  return true;
}
export function endReplay() {
  replaying = false;
}

// ---- Sync issues: writes the server refused for good (conflicts, 403, 422, gave up). Surfaced to
// the user with FIXED text keyed on the error code (never the server's message), never re-sent.
const ISSUE_TEXT = Object.freeze({
  JOB_CHANGED: "The job was changed by someone else, so this change wasn't applied.",
  CHECKLIST_CHANGED: "The checklist was changed by someone else, so this change wasn't applied.",
  JOB_CLOSED: "The job was already closed, so this change wasn't applied.",
  JOB_COMPLETED: "The job was already completed, so this change wasn't applied.",
  JOB_CANCELLED: "The job was cancelled, so this change wasn't applied.",
  COMPLETION_CONFLICT: "The job changed while it was being completed. Open it and try again.",
  INVALID_STATUS_TRANSITION: "The job's status had changed, so this change wasn't applied.",
  IDEMPOTENCY_CONFLICT: "This change didn't match an earlier copy and wasn't applied.",
  FORBIDDEN: "You no longer have permission to make this change.",
  NOT_FOUND: "This job is no longer available to you.",
  max_attempts: "This change couldn't be synced after several tries.",
  JOB_CHANGED_OFFLINE: "This job changed while you were offline, so your status change wasn't applied. Open the job to see its current status.",
  STATUS_QUEUE_STOPPED: "An earlier status change for this job wasn't accepted, so this one wasn't sent.",
  NOT_CLOCKED_IN: "You weren't clocked in, so this status change wasn't applied.",
  STATUS_QUEUE_EXPIRED: "A status change from more than 3 days ago couldn't sync. Please redo it.",
  ROUTE_NOT_AVAILABLE: "Activity notes can't be sent to the server yet. They are kept on this phone and will be sent later.",
  ACTIVITY_NOTE_NOT_SENT: "An activity note couldn't be sent to the server after several tries, so it was removed from this phone.",
  ACTIVITY_NOTE_NOT_SENT: "An activity note couldn't be sent to the server after several tries, so it was removed from this phone.",
});
const TYPE_TEXT = Object.freeze({
  checklist_update: "Checklist",
  photo_upload: "Photo",
  signature_upload: "Signature",
  planogram_cell: "Planogram",
  activity_log: "Activity note",
  location_update: "Location",
  queued_job_status: "Job status",
  line_item_update: "Line item",
  line_item_remove: "Line item",
});
export function syncIssueMessage(code, status) {
  if (code && ISSUE_TEXT[code]) return ISSUE_TEXT[code];
  if (status === 403) return ISSUE_TEXT.FORBIDDEN;
  if (status === 404) return ISSUE_TEXT.NOT_FOUND;
  if (status === 409) return "This change conflicted with a newer change and wasn't applied.";
  return "The server didn't accept this change.";
}
// Informational notes (kind "note"): shown apart from the refused changes, never alarming, fixed text.
const NOTE_TEXT = Object.freeze({
  STATUS_SAVED_AT_SERVER_TIME: "Synced. This change was saved at the time it reached the server.",
});
export const isSyncNote = (issue) => Boolean(issue && issue.kind === "note");
export function syncNoteMessage(code) {
  return NOTE_TEXT[code] || "Synced.";
}
export function syncIssueTitle(type) {
  return TYPE_TEXT[type] || "Change";
}

// dropped entries from processQueue -> issue rows (no payload, no server text).
export function issuesFromDropped(dropped, owner, now = Date.now()) {
  const skip = new Set(["owner_mismatch", "retired_route", "signed_out"]);
  return (dropped || [])
    .filter((d) => d && d.op && !skip.has(d.reason))
    .map((d) => ({
      id: String(d.op.id),
      type: String(d.op.type || "unknown"),
      jobId: d.op.data && d.op.data.jobId != null ? String(d.op.data.jobId) : null,
      code: String(d.reason || ""),
      status: typeof d.status === "number" ? d.status : null,
      at: new Date(now).toISOString(),
      owner: ownerFromProfile(owner),
    }));
}

export async function readSyncIssues(owner, storage = AsyncStorage) {
  try {
    const raw = await storage.getItem(SYNC_ISSUES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return (Array.isArray(list) ? list : []).filter((i) => i && ownerMatches(i.owner, owner));
  } catch {
    return [];
  }
}

export function recordSyncIssues(issues, storage = AsyncStorage) {
  if (!issues || issues.length === 0) return Promise.resolve(null);
  const epoch = getSessionEpoch();
  return withQueueLock(async () => {
    if (isLocalWipeInProgress() || epoch !== getSessionEpoch()) return null;
    let list = [];
    try {
      const raw = await storage.getItem(SYNC_ISSUES_KEY);
      list = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(list)) list = [];
    } catch {
      list = [];
    }
    const ids = new Set(issues.map((i) => i.id));
    const next = [...list.filter((i) => i && !ids.has(i.id)), ...issues].slice(-MAX_SYNC_ISSUES);
    await storage.setItem(SYNC_ISSUES_KEY, JSON.stringify(next));
    return next;
  });
}

export function dismissSyncIssue(id, storage = AsyncStorage) {
  // Security #61 N-4: a dismissal racing a sign-out / wipe must not rewrite the list afterwards.
  const epoch = getSessionEpoch();
  return withQueueLock(async () => {
    if (isLocalWipeInProgress() || epoch !== getSessionEpoch()) return null;
    try {
      const raw = await storage.getItem(SYNC_ISSUES_KEY);
      const list = raw ? JSON.parse(raw) : [];
      const next = (Array.isArray(list) ? list : []).filter((i) => i && i.id !== id);
      await storage.setItem(SYNC_ISSUES_KEY, JSON.stringify(next));
      return next;
    } catch {
      return null;
    }
  });
}

// Test helper.
export function __resetQueueStoreForTests() {
  chain = Promise.resolve();
  listeners.clear();
  replaying = false;
}
