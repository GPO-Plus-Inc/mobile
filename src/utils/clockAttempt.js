// Clock in / clock out attempts for Prism API #108 (offline clock; Prism main 3affcda6,
// apps/api/docs/offline-clock.md). The clock stays online only: nothing here is queued or persisted.
//
// One attempt = one tap. It holds the Idempotency-Key (a CSPRNG UUID v4 made in plain JS) and the
// device time captured AT THE TAP (ISO-8601 UTC with a zone, which the server accepts within
// [server time - 72 h, server time + 2 min]). Every retry of that tap (React Query's automatic retries,
// or the tech tapping the same button again after a network or 5xx failure) sends the same key and the
// same deviceTime, so the server replays the first answer instead of recording a second punch.
// The attempt is cleared on success and on a final 4xx; the next tap then gets a new key and a new time.
// A pending attempt is never carried across a sign-out (session epoch, and cleared by signOutCleanup,
// Security #54 I-2) or reused after RETRY_WINDOW_MS.
// Security #54 I-3: a 422 DEVICE_TIME_OUT_OF_WINDOW (phone clock off by more than the server allows) is retried
// ONCE, at once, with a NEW key and no deviceTime, so the server's own time is used. Never more than once.
import { newClockIdempotencyKey, errorCodeOf } from "@/api/v1";
import { getSessionEpoch } from "@/utils/sessionReset";

export const CLOCK_ACTIONS = Object.freeze(["clock_in", "clock_out"]);
// A re-tap later than this is a new punch (new key, new tap time), not a retry. Kept at the server's
// 10-minute skew threshold (TIME_SKEW_FLAG_MS) so reusing a tap time never trips the payroll skew flag.
export const RETRY_WINDOW_MS = 10 * 60 * 1000;

export function createClockAttempts({
  now = () => Date.now(),
  newKey = newClockIdempotencyKey,
  epoch = getSessionEpoch,
} = {}) {
  let pending = null;
  return {
    // The attempt for a tap of this action: the pending one when this is a retry of it, else a new one.
    begin(action) {
      const t = now();
      if (
        pending &&
        pending.action === action &&
        pending.epoch === epoch() &&
        t - pending.tappedAt >= 0 &&
        t - pending.tappedAt <= RETRY_WINDOW_MS
      ) {
        return { action, idempotencyKey: pending.idempotencyKey, deviceTime: pending.deviceTime };
      }
      pending = {
        action,
        idempotencyKey: newKey(),
        tappedAt: t,
        deviceTime: new Date(t).toISOString(),
        epoch: epoch(),
      };
      return { action, idempotencyKey: pending.idempotencyKey, deviceTime: pending.deviceTime };
    },
    // I-3: replace the attempt with a server-time one (new key, no deviceTime). Its own retries reuse it.
    beginServerTime(action) {
      pending = { action, idempotencyKey: newKey(), tappedAt: now(), deviceTime: null, epoch: epoch() };
      return { action, idempotencyKey: pending.idempotencyKey, deviceTime: null };
    },
    // Success or a final 4xx: forget the attempt (only if it is still the one that was sent).
    clear(idempotencyKey) {
      if (!idempotencyKey || (pending && pending.idempotencyKey === idempotencyKey)) pending = null;
    },
    peek() {
      return pending ? { ...pending } : null;
    },
  };
}

export const clockAttempts = createClockAttempts();

// Security #54 I-2: forget the held key and tap time on sign-out (called from signOutCleanup).
export function clearClockAttempt() {
  clockAttempts.clear();
}

// Fixed strings keyed on the server's error code. Raw server messages are never shown.
export const CLOCK_ERROR_MESSAGES = Object.freeze({
  ALREADY_CLOCKED_IN: "You're already clocked in.",
  NOT_CLOCKED_IN: "You're not clocked in.",
  CLOCK_OUT_BEFORE_CLOCK_IN: "This clock-out is earlier than your clock-in. Check your phone's clock, or ask the office to fix your hours.",
  CLOCK_IN_BEFORE_OPEN_ENTRY: "This clock-in is earlier than your open shift. Ask the office to fix your hours.",
  TIME_ENTRY_OVERLAP: "This time overlaps another time entry. Ask the office to fix your hours.",
  ATTENDANCE_NOT_FOUND: "No clock-in was found for this shift. Ask the office to check your hours.",
  // Only reached if the server-time retry (I-3) is refused too: no fix-your-clock wording (orchestrator call, #54 I-3).
  DEVICE_TIME_OUT_OF_WINDOW: "Your punch couldn't be recorded. Try again, or ask the office to add it.",
  DEVICE_TIME_INVALID: "Your phone's date and time couldn't be read. Check your phone's clock and try again.",
  IDEMPOTENCY_CONFLICT: "That punch couldn't be recorded. Tap again to retry.",
  INVALID_IDEMPOTENCY_KEY: "That punch couldn't be recorded. Tap again to retry.",
  IDEMPOTENCY_IN_PROGRESS: "Your last punch is still being recorded. Wait a moment and try again.",
  UNAUTHENTICATED: "Your session expired. Sign in again.",
  FORBIDDEN: "You don't have permission to clock in or out.",
  CSPRNG_UNAVAILABLE: "This phone couldn't secure your punch. Restart the app and try again, or ask the office to add it.",
});
export const CLOCK_NETWORK_MESSAGE = "Couldn't reach the server. Check your connection and tap again.";
export const CLOCK_FALLBACK_MESSAGES = Object.freeze({
  clock_in: "Couldn't clock in. Try again.",
  clock_out: "Couldn't clock out. Try again.",
});

// Not final (keep the key and tap time for the retry): 5xx, 408, 429 and 409 IDEMPOTENCY_IN_PROGRESS.
// Every other 4xx is final: the server wrote nothing and released the key.
export function isRetryableClockFailure(status, code) {
  if (status >= 500 || status === 408 || status === 429) return true;
  return status === 409 && code === "IDEMPOTENCY_IN_PROGRESS";
}

export class ClockActionError extends Error {
  constructor(message, { code = null, status = null, retryable = false } = {}) {
    super(message);
    this.name = "ClockActionError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

function messageFor(action, status, code) {
  if (code && CLOCK_ERROR_MESSAGES[code]) return CLOCK_ERROR_MESSAGES[code];
  if (status === 401) return CLOCK_ERROR_MESSAGES.UNAUTHENTICATED;
  if (status === 403) return CLOCK_ERROR_MESSAGES.FORBIDDEN;
  if (status >= 500) return CLOCK_NETWORK_MESSAGE;
  return CLOCK_FALLBACK_MESSAGES[action] || CLOCK_FALLBACK_MESSAGES.clock_in;
}

// One send of a clock tap (or of its retry). Returns the 200 body; throws ClockActionError with a fixed
// message and retryable set. The attempt is cleared on success and on a final 4xx only.
function csprngError() {
  return new ClockActionError(CLOCK_ERROR_MESSAGES.CSPRNG_UNAVAILABLE, { code: "CSPRNG_UNAVAILABLE", retryable: false });
}

export async function runClockAction(api, action, attempts = clockAttempts) {
  if (!CLOCK_ACTIONS.includes(action)) throw new Error("Unknown clock action: " + action);
  let attempt;
  try {
    attempt = attempts.begin(action);
  } catch {
    // Security #54 L-1: no secure random source (no global crypto, no expo-crypto). Nothing is sent.
    throw csprngError();
  }
  return sendClockAttempt(api, action, attempts, attempt, true);
}

async function sendClockAttempt(api, action, attempts, attempt, mayRetryWithServerTime) {
  let result;
  try {
    result = await api.workAction(action, undefined, {
      idempotencyKey: attempt.idempotencyKey,
      deviceTime: attempt.deviceTime,
    });
  } catch {
    // Offline, timeout or abort: the request may or may not have landed. Keep the key for the retry.
    throw new ClockActionError(CLOCK_NETWORK_MESSAGE, { retryable: true });
  }
  const { ok, status, data } = result || {};
  if (ok) {
    attempts.clear(attempt.idempotencyKey);
    return data;
  }
  const code = errorCodeOf(result) || null;
  if (mayRetryWithServerTime && attempt.deviceTime && code === "DEVICE_TIME_OUT_OF_WINDOW") {
    // I-3: one retry, new key, no deviceTime (the server's time). No fix-your-clock message.
    let serverTime;
    try {
      serverTime = attempts.beginServerTime(action);
    } catch {
      attempts.clear();
      throw csprngError();
    }
    return sendClockAttempt(api, action, attempts, serverTime, false);
  }
  const retryable = isRetryableClockFailure(status, code);
  if (!retryable) attempts.clear(attempt.idempotencyKey);
  throw new ClockActionError(messageFor(action, status, code), { code, status, retryable });
}

// Lunch and break: fixed strings too (never the server's message).
export const WORK_ACTION_ERROR_MESSAGES = Object.freeze({
  CSPRNG_UNAVAILABLE: "This phone couldn't secure your request. Restart the app and try again, or ask the office to add it.",
  NOT_CLOCKED_IN: "Clock in first.",
  start_lunch: "Couldn't start lunch. Try again.",
  end_lunch: "Couldn't end lunch. Try again.",
  start_break: "Couldn't start your break. Try again.",
  end_break: "Couldn't end your break. Try again.",
});
// Gate B / #54 I-1: lunch and break taps send the same kind of key as the clock: a CSPRNG UUID v4 (global crypto,
// then expo-crypto), never Math.random. One key per tap (these mutations do not auto-retry). With no secure
// source nothing is sent and the fixed CSPRNG_UNAVAILABLE message is thrown.
export async function runWorkAction(api, action) {
  let idempotencyKey;
  try {
    idempotencyKey = newClockIdempotencyKey();
  } catch {
    throw new Error(WORK_ACTION_ERROR_MESSAGES.CSPRNG_UNAVAILABLE);
  }
  const result = await api.workAction(action, undefined, { idempotencyKey });
  if (!result.ok) throw new Error(workActionErrorMessage(action, result));
  return result.data;
}

export function workActionErrorMessage(action, result) {
  const code = errorCodeOf(result);
  if (code === "NOT_CLOCKED_IN") return WORK_ACTION_ERROR_MESSAGES.NOT_CLOCKED_IN;
  return WORK_ACTION_ERROR_MESSAGES[action] || "Failed to update status";
}
