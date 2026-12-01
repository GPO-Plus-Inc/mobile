// Module-level gate so live useOfflineSync instances cannot rewrite the queue
// after wipeLocalData has started (Security M2).
let wiping = false;
const listeners = new Set();

export function isLocalWipeInProgress() {
  return wiping;
}

export function beginLocalWipe() {
  if (wiping) return;
  wiping = true;
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      // listeners must not block the wipe
    }
  }
}

export function endLocalWipe() {
  wiping = false;
}

export function onLocalWipeBegin(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
