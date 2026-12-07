// M1: a non-secret marker written before the deletion request is sent. If the
// response is lost and the user leaves the screen, the next app start (or a
// forced sign-out) can finish the local wipe when the session is already revoked.
// S5: failed wipe step names are stored on the same marker and retried later.
// The marker never holds a password or Idempotency-Key.
//
// Kept in SecureStore under its own key (not the access/refresh tokens), so a
// successful AsyncStorage clear is not dirtied by recording failures, and a
// failed token wipe does not delete the marker.
import * as SecureStore from "expo-secure-store";
import { endLocalWipe } from "@/utils/wipeGate";

export const PENDING_DELETION_KEY = "prism.v1.pendingDeletion";

const options = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

// In-memory only: a deletion POST is still being classified. A 401 on that
// request may force sign-out before the screen can clear the marker; that
// must not be treated as "probably deleted". Survives no process death, so a
// lost 200 still wipes on the next launch.
let deletionAttemptInFlight = false;

export function beginDeletionAttempt() {
  deletionAttemptInFlight = true;
}

export function endDeletionAttempt() {
  deletionAttemptInFlight = false;
}

export function isDeletionAttemptInFlight() {
  return deletionAttemptInFlight;
}

export async function markDeletionStarted() {
  // An unreadable marker must not stop a deletion from recording its own marker.
  const existing = (await readDeletionMarkerSafe()).marker;
  const payload = {
    startedAt: existing?.startedAt || new Date().toISOString(),
    failedSteps: existing?.failedSteps || [],
  };
  await SecureStore.setItemAsync(
    PENDING_DELETION_KEY,
    JSON.stringify(payload),
    options,
  );
  return payload;
}

// Tri-state (L1):
//   - present:    resolves to the marker object. A stored value that is not valid JSON still counts as
//                 present (a marker exists, its details are unknown), never as absent.
//   - absent:     resolves to null.
//   - unreadable: REJECTS (SecureStore threw, e.g. a locked keychain). The caller cannot tell whether a
//                 deletion is pending and must keep data / not guess; see signOutCleanup and
//                 resolvePendingDeletion. Use readDeletionMarkerSafe() where "unknown" is fine.
export async function readDeletionMarker() {
  const raw = await SecureStore.getItemAsync(PENDING_DELETION_KEY, options);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // fall through: present but malformed
  }
  return { startedAt: null, failedSteps: [] };
}

// Same as readDeletionMarker but never rejects: { state: "present" | "absent" | "unreadable", marker }.
export async function readDeletionMarkerSafe() {
  try {
    const marker = await readDeletionMarker();
    return marker ? { state: "present", marker } : { state: "absent", marker: null };
  } catch {
    return { state: "unreadable", marker: null };
  }
}

// True when an account deletion may be pending: a deletion request is being classified right now, a marker is
// stored, or the marker cannot be read (cannot tell). Used to leave local data alone (the same "hold" rule as
// signOutCleanup); it never writes. Resolves false only when no deletion is pending for certain.
export async function isDeletionPending() {
  if (deletionAttemptInFlight) return true;
  const { state } = await readDeletionMarkerSafe();
  return state !== "absent";
}

export async function recordWipeFailures(failedSteps) {
  const existing = (await readDeletionMarkerSafe()).marker || {
    startedAt: new Date().toISOString(),
  };
  await SecureStore.setItemAsync(
    PENDING_DELETION_KEY,
    JSON.stringify({
      startedAt: existing.startedAt,
      failedSteps: Array.isArray(failedSteps) ? failedSteps : [],
    }),
    options,
  );
}

export async function clearDeletionMarker() {
  try {
    const raw = await SecureStore.getItemAsync(PENDING_DELETION_KEY, options);
    if (!raw) return;
    await SecureStore.deleteItemAsync(PENDING_DELETION_KEY, options);
  } catch {
    // best-effort
  }
}

// probeRefresh: { ok, status } and must NOT force sign-out.
// wipe: the wipeLocalData function.
// Returns { action: "none" | "cleared" | "wiped" | "unknown" }.
export async function resolvePendingDeletion({
  probeRefresh,
  wipe,
} = {}) {
  // L1: an unreadable marker is "cannot tell": do nothing destructive, retry on a later start.
  const { state, marker } = await readDeletionMarkerSafe();
  if (state === "unreadable") return { action: "unknown" };
  if (!marker) return { action: "none" };
  if (typeof probeRefresh !== "function") return { action: "unknown" };
  let probe;
  try {
    probe = await probeRefresh();
  } catch {
    probe = { ok: false, status: 0 };
  }
  // M6-1 (b): a 401 caused by our own token deletion (no refresh token
  // left to probe) is not proof the account was deleted. Clear the marker
  // and do not wipe unsynced work.
  if (probe?.noRefreshToken) {
    await clearDeletionMarker();
    return { action: "cleared" };
  }
  if (probe?.ok) {
    await clearDeletionMarker();
    endLocalWipe();
    return { action: "cleared" };
  }
  if (probe?.status === 401 || probe?.status === 403) {
    if (deletionAttemptInFlight) {
      // Fresh deletion 401: the screen will treat this as session-ended and
      // drop the marker. Do not wipe unsynced work.
      return { action: "deferred" };
    }
    if (typeof wipe === "function") {
      try {
        await wipe();
      } catch {
        // wipeLocalData is best-effort and should not reject; still record a retry.
      }
    }
    // wipe itself clears the marker when the critical steps succeed (S5).
    const after = await readDeletionMarkerSafe();
    return { action: after.state === "absent" ? "wiped" : "unknown" };
  }
  return { action: "unknown" };
}
