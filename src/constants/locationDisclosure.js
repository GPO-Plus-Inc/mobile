// Play background-location policy: prominent in-app disclosure shown before the first OS location
// permission prompt. Fixed strings only. Keep consistent with the approved copy ("while you're
// clocked in", 1-year location history) and the app.json permission strings.
import { LOCATION_HISTORY_DISCLOSURE } from "@/constants/accountDeletion";

export const LOCATION_DISCLOSURE_TITLE = "Location use while you're clocked in";

export const LOCATION_DISCLOSURE_BODY =
  "PRISM+ Technician collects your location in the background while you're clocked in, even when the app is closed or not in use, so your company's admins and dispatch team can see your position on the route. " +
  "They see it on a map in the PRISM+ web dashboard. " +
  "When a dispatcher opens your marker, an approximate location is sent to Google Maps to show the map. " +
  "Location is collected only between clock-in and clock-out. " +
  "A notification shows while location is tracked in the background. " +
  "Tracking stops when you clock out. " +
  LOCATION_HISTORY_DISCLOSURE;

export const LOCATION_DISCLOSURE_CONTINUE = "Continue";
export const LOCATION_DISCLOSURE_NOT_NOW = "Not now";
