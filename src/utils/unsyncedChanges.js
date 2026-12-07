// PM-7 (2): warn before signing out or switching users while offline work is still queued.
// Sign-out clears the offline queue (signOutCleanup), and a queue left by an earlier user is dropped
// at the next sign-in as an owner mismatch, so those changes would be lost without a warning.
// Counts only the stored offline queue (offlineSync_pendingOperations); never reads its contents out.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Alert } from "react-native";
import { OFFLINE_STORAGE_KEYS } from "@/api/offlineStorage";
import { dropRetiredOps } from "@/api/offlineQueue";

// Number of queued operations still waiting to sync. 0 when there is none or the store can't be read.
export async function countUnsyncedChanges(storage = AsyncStorage) {
  try {
    const raw = await storage.getItem(OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS);
    if (!raw) return 0;
    const ops = JSON.parse(raw);
    // Ops for retired routes are dropped unsent at the next load, so they are not "unsynced work".
    return Array.isArray(ops) ? dropRetiredOps(ops).kept.length : 0;
  } catch {
    return 0;
  }
}

function plural(count) {
  return count === 1 ? "1 change that hasn't" : `${count} changes that haven't`;
}

// The wording per moment. `signOut`: the user is leaving. `signIn`: a queue is still on the device from an
// earlier session, and a different user signing in will not be able to send it.
export function unsyncedWarning(count, kind) {
  if (kind === "signIn") {
    return {
      title: "Unsynced changes on this device",
      message: `This device still has ${plural(count)} synced from an earlier session. If you sign in as a different user, they will be discarded.`,
      confirmLabel: "Sign in anyway",
    };
  }
  return {
    title: "Sign out with unsynced changes?",
    message: `You have ${plural(count)} synced to the server. Signing out will discard them. Stay signed in and reconnect to sync first.`,
    confirmLabel: "Sign out anyway",
  };
}

// Resolves true when it is fine to go on: nothing is queued, or the user confirmed. Resolves false when the
// user cancelled or dismissed the dialog. `kind` is "signOut" (default) or "signIn" (user switch).
export async function confirmDiscardUnsynced({ kind = "signOut", alert = Alert.alert, storage = AsyncStorage } = {}) {
  const count = await countUnsyncedChanges(storage);
  if (count === 0) return true;
  const { title, message, confirmLabel } = unsyncedWarning(count, kind);
  return new Promise((resolve) => {
    alert(
      title,
      message,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: confirmLabel, style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
