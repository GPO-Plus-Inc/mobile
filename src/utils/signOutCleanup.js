// F2: clear one user's cached work from the device on sign-out (normal and forced),
// through the existing wipe utilities. Tokens are handled by the API client.
//
// Deletion safety: if an account deletion is in flight or its marker is present
// (pending/deferred/unknown), the queue, queued files and caches are LEFT ALONE so
// resolvePendingDeletion / wipeLocalData (M6-1, S7-1) can still find and delete them.
// Replay is protected either way: queued ops are bound to {user_id, org_id} and an
// op that does not match the next session is dropped.
//
// Never throws: a failed step is logged by name only (no PII) and the rest still run.
import { queryClient } from "@/utils/queryClient";
import { clearOfflineStorage, clearJobCaches } from "@/api/offlineStorage";
import { bumpSessionEpoch, notifySessionReset } from "@/utils/sessionReset";
import { isDeletionAttemptInFlight, readDeletionMarker } from "@/utils/pendingDeletion";
import { deleteQueuedFiles } from "@/utils/wipeLocalData";
import { clearLocationBatches } from "@/utils/locationBatchBuffer";
import { clearLocationDisclosureAck } from "@/utils/locationDisclosureAck";
import { clearClockAttempt } from "@/utils/clockAttempt";
import { resetConfirmedJobStatuses } from "@/utils/jobsListSync";

export async function clearUserDataOnSignOut() {
  const result = { held: false, failed: [] };
  bumpSessionEpoch();

  // Security #54 I-2: the held clock attempt (Idempotency-Key + tap time) is per user. In memory only, never throws.
  try {
    clearClockAttempt();
  } catch {
    result.failed.push("clockAttempt");
  }

  try {
    queryClient.clear();
  } catch {
    result.failed.push("queryCache");
  }

  // vc20: job statuses confirmed for the previous user never carry over to the next sign-in.
  try {
    resetConfirmedJobStatuses();
  } catch {
    result.failed.push("jobStatusOverlay");
  }

  // Security L-1 (mobile #51): the next user on this phone sees the location disclosure again. Always
  // cleared, even when a deletion holds the data below (it is not needed to finish a deletion).
  // Best-effort and never throws; the stored acknowledgement only counts for its own user id anyway.
  await clearLocationDisclosureAck();

  let hold = false;
  try {
    hold = isDeletionAttemptInFlight() || Boolean(await readDeletionMarker());
  } catch {
    hold = true; // cannot tell: keep the data rather than risk the deletion wipe
  }
  if (hold) {
    result.held = true;
    notifySessionReset({ clearedQueue: false });
    return result;
  }

  const steps = [
    ["queuedFiles", deleteQueuedFiles],
    ["offlineStorage", () => clearOfflineStorage()],
    ["jobCaches", () => clearJobCaches()],
    ["locationBatches", () => clearLocationBatches()],
    ["statusQueue", () => require("@/utils/statusQueue").wipeStatusQueues()],
    // Lazy, like statusQueue: importing the drafts module loads AsyncStorage at startup.
    ["vehicleChecklist", () => require("@/utils/vehicleChecklistDrafts").clearVehicleChecklistLocalData()],
  ];
  for (const [name, run] of steps) {
    try {
      await run();
    } catch {
      result.failed.push(name);
    }
  }
  if (result.failed.length > 0) {
    console.warn(`[signOut] cleanup steps failed: ${result.failed.join(", ")}`);
  }
  notifySessionReset({
    clearedQueue: !result.failed.includes("offlineStorage"),
  });
  return result;
}

export default clearUserDataOnSignOut;
