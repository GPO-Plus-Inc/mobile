// F3: bounded retries for starting GPS tracking. A failed start (for example the
// background task is unavailable) must not loop forever and must be visible.
export const MAX_START_ATTEMPTS = 3;
const BASE_MS = 15_000;
const CAP_MS = 5 * 60_000;

// attempt = number of failures so far (1, 2, ...). 15 s, 30 s, 60 s ... capped at 5 min.
export function startBackoffMs(attempt) {
  return Math.min(BASE_MS * 2 ** Math.max(0, attempt - 1), CAP_MS);
}

export function hasGivenUp(failures) {
  return failures >= MAX_START_ATTEMPTS;
}
