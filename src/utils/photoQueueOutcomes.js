// vc16: remembers how queued photo uploads left the offline queue, so the job screen can tell a
// photo that was uploaded (replace its local "Syncing..." thumbnail with the refreshed server copy)
// from one that is still waiting. In memory only; bounded.
const MAX_ENTRIES = 200;
const outcomes = new Map(); // op id -> "done" | "dropped"

function remember(id, outcome) {
  if (id === undefined || id === null) return;
  outcomes.set(String(id), outcome);
  while (outcomes.size > MAX_ENTRIES) {
    const oldest = outcomes.keys().next().value;
    outcomes.delete(oldest);
  }
}

// Called by useOfflineSync after a replay. Never throws.
export function recordPhotoQueueOutcomes(done = [], dropped = []) {
  try {
    for (const entry of Array.isArray(done) ? done : []) {
      const op = entry && entry.op ? entry.op : entry;
      if (op && op.type === "photo_upload") remember(op.id, "done");
    }
    for (const entry of Array.isArray(dropped) ? dropped : []) {
      const op = entry && entry.op ? entry.op : entry;
      if (op && op.type === "photo_upload") remember(op.id, "dropped");
    }
  } catch {}
}

// "done" | "dropped" | null (still queued, or unknown)
export function photoQueueOutcome(id) {
  if (id === undefined || id === null) return null;
  return outcomes.get(String(id)) || null;
}

export function __resetPhotoQueueOutcomesForTests() {
  outcomes.clear();
}
