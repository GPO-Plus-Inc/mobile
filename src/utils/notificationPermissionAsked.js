// Device Farm vc7 fix: the Android 13+ notification prompt (POST_NOTIFICATIONS, for the location
// foreground-service notice) is asked at most once per install. Android reports a plain denial and a
// denial the system will not ask about again the same way, and a second clock-in must not ask again.
// One AsyncStorage flag, set just before the OS prompt is shown. Cleared with other local data only if
// the wipe does so; a missing or unreadable flag counts as "not asked yet".
import AsyncStorage from "@react-native-async-storage/async-storage";

export const NOTIFICATION_ASKED_FLAG = "prism_notification_permission_asked_v1";

export async function hasAskedNotificationPermission(storage = AsyncStorage) {
  try {
    return (await storage.getItem(NOTIFICATION_ASKED_FLAG)) === "1";
  } catch {
    return false;
  }
}

export async function markNotificationPermissionAsked(storage = AsyncStorage) {
  try {
    await storage.setItem(NOTIFICATION_ASKED_FLAG, "1");
    return true;
  } catch {
    return false;
  }
}
