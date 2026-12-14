// Android 13+ (API 33) notification permission for the location foreground service (Gate B F-1).
//
// The background-location foreground service posts a notification ("PRISM+ Technician" / "Sharing your
// location while you are clocked in."). Since Android 13 that notice is only shown when the user has
// allowed POST_NOTIFICATIONS, and the in-app disclosure and the Play answers both say "A notification shows
// while location is tracked in the background". So the app asks for it right after the user taps Continue on
// the location disclosure, next to the location requests and before background tracking starts at clock-in.
//
// Plain React Native (PermissionsAndroid, Linking, Alert): NO new native module. expo-notifications is not a
// dependency of this app (it was removed on purpose, see android-manifest-config.test.js).
//
// Denied: tracking still runs (location is not gated on notifications), only the notice is hidden. The user
// gets ONE alert per app run that says so, with an Open Settings button when Android will no longer show its
// prompt. Fixed strings only. Never throws.
import { Alert, Linking, PermissionsAndroid, Platform } from "react-native";
import {
  hasAskedNotificationPermission,
  markNotificationPermissionAsked,
} from "@/utils/notificationPermissionAsked";

export const NOTIFICATION_PERMISSION = "android.permission.POST_NOTIFICATIONS";
export const NOTIFICATIONS_OFF_TITLE = "Notifications are off";
export const NOTIFICATIONS_OFF_BODY =
  "Location sharing still works while you're clocked in, but the notice that says PRISM+ Technician is sharing your location can't show. Allow notifications for PRISM+ Technician so that notice can appear.";
export const NOTIFICATIONS_OFF_OK = "OK";
export const NOTIFICATIONS_OFF_OPEN_SETTINGS = "Open Settings";

// Notification permission is a runtime permission from Android 13 (API 33).
export function needsNotificationPermission() {
  return Platform.OS === "android" && Number(Platform.Version) >= 33;
}

let alertedThisRun = false;
export function __resetNotificationPermissionForTests() {
  alertedThisRun = false;
}

async function isGranted() {
  try {
    return (await PermissionsAndroid.check(NOTIFICATION_PERMISSION)) === true;
  } catch {
    return false;
  }
}

// Returns "granted" | "denied" | "never_ask_again" | "not_needed". Shows the OS prompt only when not granted.
export async function requestNotificationPermission() {
  if (!needsNotificationPermission()) return "not_needed";
  try {
    if (await isGranted()) return "granted";
    const res = await PermissionsAndroid.request(NOTIFICATION_PERMISSION);
    if (res === PermissionsAndroid.RESULTS.GRANTED) return "granted";
    if (res === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) return "never_ask_again";
    return "denied";
  } catch {
    return "denied";
  }
}

// One alert per app run. "never_ask_again" means Android will not show its prompt again, so offer Settings.
export function alertNotificationsOff(result) {
  if (alertedThisRun) return false;
  alertedThisRun = true;
  try {
    const buttons = [{ text: NOTIFICATIONS_OFF_OK }];
    if (result === "never_ask_again") {
      buttons.push({
        text: NOTIFICATIONS_OFF_OPEN_SETTINGS,
        onPress: () => {
          Promise.resolve(Linking.openSettings?.()).catch(() => {});
        },
      });
    }
    Alert.alert(NOTIFICATIONS_OFF_TITLE, NOTIFICATIONS_OFF_BODY, buttons);
    return true;
  } catch {
    return false;
  }
}

// Device Farm vc7 fix: ask once per install. Already granted: nothing. Asked before (and not granted): nothing,
// so clock-ins never repeat the prompt. Otherwise mark as asked, then show the OS prompt once.
// Returns "granted" | "denied" | "never_ask_again" | "not_needed" | "skipped" (asked before).
export async function requestNotificationPermissionOnce() {
  if (!needsNotificationPermission()) return "not_needed";
  if (await isGranted()) return "granted";
  if (await hasAskedNotificationPermission()) return "skipped";
  await markNotificationPermissionAsked();
  try {
    const res = await PermissionsAndroid.request(NOTIFICATION_PERMISSION);
    if (res === PermissionsAndroid.RESULTS.GRANTED) return "granted";
    if (res === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) return "never_ask_again";
    return "denied";
  } catch {
    return "denied";
  }
}
