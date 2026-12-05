// Background GPS task. expo-task-manager requires defineTask at MODULE scope, evaluated
// when the app's JS bundle loads (imported from index.tsx), not inside a component or
// effect, otherwise startLocationUpdatesAsync rejects because the task is undefined.
//
// The task only forwards points to POST /v1/location-batches with the session Bearer
// (never stored here). The server accepts points only while clocked in and returns
// 409 NOT_CLOCKED_IN otherwise; points that fail are not queued (breadcrumbs only).
// A 401 (user no longer Active) or 409 NOT_CLOCKED_IN (contract #44 v3) stops the task:
// see utils/locationStop.
// Nothing is logged except counts and status codes (no coordinates, no ids).
import * as TaskManager from "expo-task-manager";
import { BACKGROUND_LOCATION_TASK } from "@/constants/location";
import { v1 } from "@/api/v1";
import { newIdempotencyKey } from "@/api/client";
import { readBatteryMode, toBatteryMode } from "@/utils/locationBattery";
import { locationStopReason, stopLocationForRefusal } from "@/utils/locationStop";

const MAX_POINTS = 100; // contract: 1..100 points per batch

export function toPoints(locations, batteryMode) {
  const mode = toBatteryMode(batteryMode);
  const out = [];
  for (const l of Array.isArray(locations) ? locations : []) {
    const c = l?.coords;
    if (!c || !Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) continue;
    out.push({
      latitude: c.latitude,
      longitude: c.longitude,
      accuracy: Number.isFinite(c.accuracy) ? c.accuracy : undefined,
      timestamp: new Date(Number.isFinite(l.timestamp) ? l.timestamp : Date.now()).toISOString(),
      batteryMode: mode,
    });
  }
  return out.slice(-MAX_POINTS);
}

export async function handleBackgroundLocation({ data, error } = {}, api = v1) {
  if (error) {
    console.warn(`[bg-location] task error (code ${error.code ?? "unknown"})`);
    return { sent: 0, error: true };
  }
  const points = toPoints(data?.locations, await readBatteryMode());
  if (points.length === 0) return { sent: 0 };
  try {
    const res = await api.postLocationBatch(points, { idempotencyKey: newIdempotencyKey() });
    if (!res?.ok) {
      console.warn(`[bg-location] batch rejected (status ${res?.status})`);
      // 401 (deactivated user / session gone; the API client has already signed the user out)
      // or 409 NOT_CLOCKED_IN: stop collecting, never retry.
      const stop = locationStopReason(res);
      if (stop) {
        await stopLocationForRefusal(stop);
        return { sent: 0, status: res.status, stopped: stop };
      }
      return { sent: 0, status: res?.status };
    }
    return { sent: points.length };
  } catch {
    console.warn("[bg-location] batch failed (network)");
    return { sent: 0, network: true };
  }
}

if (!TaskManager.isTaskDefined(BACKGROUND_LOCATION_TASK)) {
  TaskManager.defineTask(BACKGROUND_LOCATION_TASK, (body) => handleBackgroundLocation(body));
}
