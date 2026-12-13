// S7-1: honour the result forceSignOut already computed while the refresh
// token still existed. Never call resolvePendingDeletion from this path —
// tokens may already be gone, and a second resolve with noRefreshToken would
// clear a "deferred" or pending marker. Only the app-start path may resolve
// independently (tokens are still present there).
import { router } from "expo-router";
import { useAuthStore } from "@/utils/auth/store";
import { markWipeComplete } from "@/utils/wipeComplete";

// info.hadSession (from apiClient.forceSignOut): true only when a session really existed and was ended (a refused
// refresh, a revoked session). With no session (fresh install, relaunch after Sign Out) the screen just asks the user
// to sign in; the "session ended" wording needs hadSession === true (QA Gate B F-5).
export function onForcedSignOut(pending, info) {
  useAuthStore.getState().clearAuth();
  if (pending?.action === "wiped") {
    markWipeComplete();
    router.replace({ pathname: "/account-deleted", params: { variant: "probably" } });
    return;
  }
  // deferred, pending, cleared, none, or missing: leave the marker untouched
  // and send the user to the signed-out screen.
  if (info?.hadSession === true) {
    router.replace({ pathname: "/sign-in-required", params: { reason: "session-ended" } });
  } else {
    router.replace("/sign-in-required");
  }
}
