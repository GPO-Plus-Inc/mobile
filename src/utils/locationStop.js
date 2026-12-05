// Server answers that END location collection instead of being retried (contract #44 v3,
// API 49bb3290, controller/tracking/locationBatchController.js + trackingController.js):
//   401 on POST /v1/location-batches or /v1/location: the user is no longer Active (deactivated,
//       PendingDeletion) or the session is gone. The API client has already run its auth path
//       (one refresh; a second 401 or a refused refresh -> forceSignOut, which stops the
//       background task, wipes the session and clears the user's queued work).
// The background task and the foreground hook both route these through stopLocationForRefusal:
// the background task is stopped and every mounted useLocationTracking hook drops its watch and
// stays stopped until tracking is switched off and on again (sign-in, clock-in).
// No coordinates, ids or tokens are logged.
export const LOCATION_STOP = Object.freeze({
  UNAUTHORIZED: "unauthorized",
});

const listeners = new Set();

export function subscribeLocationStop(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// -> a LOCATION_STOP reason, or null when the answer is not a stop signal.
export function locationStopReason(result) {
  if (!result || result.ok) return null;
  if (result.status === 401) return LOCATION_STOP.UNAUTHORIZED;
  return null;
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
