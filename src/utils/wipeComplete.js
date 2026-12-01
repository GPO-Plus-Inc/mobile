// In-memory flag set only after a real local wipe (or a confirmed deletion).
// The account-deleted screen ignores a spoofed deep-link variant unless this is set.
let complete = false;

export function markWipeComplete() {
  complete = true;
}

export function hasWipeComplete() {
  return complete;
}

export function clearWipeComplete() {
  complete = false;
}
