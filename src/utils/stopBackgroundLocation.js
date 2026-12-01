import * as Location from "expo-location";
import { BACKGROUND_LOCATION_TASK } from "@/constants/location";

// Stop the expo-location background task. Used by the deletion wipe (errors
// surface as a failed backgroundLocation step) and by forced sign-out (the
// caller swallows errors so a signed-out user still loses their session).
export async function stopBackgroundLocationTask() {
  const started = await Location.hasStartedLocationUpdatesAsync?.(
    BACKGROUND_LOCATION_TASK,
  );
  if (started === false) return;
  await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
}
