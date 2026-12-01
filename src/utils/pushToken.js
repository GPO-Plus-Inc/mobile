// S6: best-effort DELETE /v1/devices/push-token, called from the local wipe
// BEFORE tokens are cleared. Skipped when no token is registered.
//
// TODO(push): when in-app push registration ships, persist the token under
// PUSH_TOKEN_STORAGE_KEY and call this from the wipe (already wired). There is
// no registration in the routed app today, so this is a no-op until then.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { v1 } from "@/api/v1";

export const PUSH_TOKEN_STORAGE_KEY = "prism.v1.pushToken";

export async function deleteRegisteredPushToken({
  api = v1,
  storage = AsyncStorage,
} = {}) {
  let token = null;
  try {
    token = await storage.getItem(PUSH_TOKEN_STORAGE_KEY);
  } catch {
    token = null;
  }
  if (!token) return { skipped: true };
  try {
    if (typeof api.deletePushToken === "function") {
      await api.deletePushToken();
    }
  } catch {
    // best-effort; still drop the local copy so we don't retry with a stale token
  }
  try {
    await storage.removeItem(PUSH_TOKEN_STORAGE_KEY);
  } catch {
    // ignore
  }
  return { skipped: false };
}
