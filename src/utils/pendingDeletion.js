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

export async function markDeletionStarted() {
  const existing = await readDeletionMarker();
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

export async function readDeletionMarker() {
  try {
    const raw = await SecureStore.getItemAsync(PENDING_DELETION_KEY, options);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export async function recordWipeFailures(failedSteps) {
  const existing = (await readDeletionMarker()) || {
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
  const marker = await readDeletionMarker();
  if (!marker) return { action: "none" };
  if (typeof probeRefresh !== "function") return { action: "unknown" };
  let probe;
  try {
    probe = await probeRefresh();
  } catch {
    probe = { ok: false, status: 0 };
  }
  if (probe?.ok) {
    await clearDeletionMarker();
    endLocalWipe();
    return { action: "cleared" };
  }
  if (probe?.status === 401 || probe?.status === 403) {
    if (typeof wipe === "function") {
      try {
        await wipe();
      } catch {
        // wipeLocalData is best-effort and should not reject; still record a retry.
      }
    }
    // wipe itself clears the marker when the critical steps succeed (S5).
    const still = await readDeletionMarker();
    return { action: still ? "unknown" : "wiped" };
  }
  return { action: "unknown" };
}
