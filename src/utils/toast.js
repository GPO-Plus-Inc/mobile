// vc16: lightweight non-blocking toast bus. Hooks and screens call showToast(...) for routine
// success / status confirmations instead of a blocking native Alert.alert that forces an OK tap.
// Genuine errors and destructive confirmations keep using Alert.alert.
//
// No timers live here: each mounted <ToastHost /> owns its own auto-dismiss timer and clears it on
// unmount or when a newer toast replaces the current one, so nothing outlives a Jest environment.

export const TOAST_DURATION_MS = 2000;

const listeners = new Set();
let seq = 0;

// Show a toast on every mounted host. Returns the toast id (0 when the message is empty).
export function showToast(message, { durationMs = TOAST_DURATION_MS } = {}) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text) return 0;
  seq += 1;
  const toast = { id: seq, message: text, durationMs: durationMs > 0 ? durationMs : TOAST_DURATION_MS };
  for (const fn of [...listeners]) {
    try {
      fn(toast);
    } catch {
      // one host must never break the others
    }
  }
  return toast.id;
}

export function subscribeToast(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Test helper.
export function __toastListenerCount() {
  return listeners.size;
}
