// F2: a tiny session epoch so in-flight work started under one user cannot write
// into storage after that user signed out, and live hooks can drop their
// in-memory copies of the offline queue.
let epoch = 0;
const listeners = new Set();

export function getSessionEpoch() {
  return epoch;
}

// Call BEFORE clearing storage: in-flight writers compare epochs and skip.
export function bumpSessionEpoch() {
  epoch += 1;
  return epoch;
}

// Call AFTER storage was handled. clearedQueue=false means the queue was kept
// on purpose (a deletion is pending) and live hooks must not blank storage.
export function notifySessionReset({ clearedQueue = true } = {}) {
  for (const fn of [...listeners]) {
    try {
      fn({ clearedQueue });
    } catch {
      // listeners must not block sign-out
    }
  }
}

export function onSessionReset(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
