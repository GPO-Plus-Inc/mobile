// Server answers that END location collection instead of being retried (contract #44 v3,
// API 49bb3290, controller/tracking/locationBatchController.js + trackingController.js):
//   401 on POST /v1/location-batches or /v1/location: the user is no longer Active (deactivated,
//       PendingDeletion) or the session is gone. The API client has already run its auth path
//       (one refresh; a second 401 or a refused refresh -> forceSignOut, which stops the
//       background task, wipes the session and clears the user's queued work).
//   409 NOT_CLOCKED_IN on POST /v1/location-batches (error.code, read with errorCodeOf), and the
//       legacy POST /v1/location refusal 400 { success:false, message:"User not clocked in" }
//       (no code): the user has no open time entry / attendance row. Location is only accepted
//       while clocked in, so collection stops and the work-status query is refreshed so the tabs
//       layout sees the clock-out instead of restarting tracking.
//   403 (any code, QA F4): the signed-in role may not send location (an office role). It never becomes
//       valid by retrying, so collection stops and the owner's saved batches are cleared, instead of
//       sending one refused batch on every wake. The tabs layout already gates tracking on
//       caps.gpsTracking, so this is only reachable when that gate is wrong.
// The background task and the foreground hook both route these through stopLocationForRefusal:
// the background task is stopped and every mounted useLocationTracking hook drops its watch and
// stays stopped until tracking is switched off and on again (sign-in, clock-in).
// No coordinates, ids or tokens are logged.
import { errorCodeOf } from "@/api/errorCode";

export const LOCATION_STOP = Object.freeze({
  UNAUTHORIZED: "unauthorized",
  NOT_CLOCKED_IN: "not_clocked_in",
  FORBIDDEN: "forbidden",
});

const NOT_CLOCKED_IN_MESSAGE = /not clocked in/i;

const listeners = new Set();

export function subscribeLocationStop(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// -> a LOCATION_STOP reason, or null when the answer is not a stop signal.
export function locationStopReason(result) {
  if (!result || result.ok) return null;
  if (result.status === 401) return LOCATION_STOP.UNAUTHORIZED;
  if (result.status === 403) return LOCATION_STOP.FORBIDDEN;
  const d = result.data || {};
  const code = errorCodeOf(result); // errorCode, code or error.code
  if (code === "NOT_CLOCKED_IN") return LOCATION_STOP.NOT_CLOCKED_IN;
  // Legacy /v1/location: 400 with only a message.
  if (result.status === 400 && !code && NOT_CLOCKED_IN_MESSAGE.test(String(d.error ?? d.message ?? ""))) {
    return LOCATION_STOP.NOT_CLOCKED_IN;
  }
  return null;
}

function refreshWorkStatus() {
  try {
    const { queryClient } = require("@/utils/queryClient");
    queryClient.invalidateQueries({ queryKey: ["work-status"] });
  } catch {
    // no query client in this context (headless background run)
  }
}

async function defaultStopBackground() {
  const { stopBackgroundLocationTask } = require("@/utils/stopBackgroundLocation");
  await stopBackgroundLocationTask();
}

export async function stopLocationForRefusal(
  reason,
  { stopBackground = defaultStopBackground } = {},
) {
  try {
    await stopBackground();
  } catch {
    // best-effort: the task may already be stopped (forceSignOut stops it too)
  }
  if (reason === LOCATION_STOP.NOT_CLOCKED_IN) refreshWorkStatus();
  for (const listener of [...listeners]) {
    try {
      listener(reason);
    } catch {
      // a listener must never block the stop
    }
  }
  console.warn(`[location] stopped by the server (${reason})`);
  return reason;
}
