import { useAuthStore } from "@/utils/auth/store";
import { isFeatureEnabled } from "@/api/session";

/**
 * Feature flags come from GET /v1/bootstrap and live in non-token session
 * state. Unknown or missing flags are off, so DSD UI stays hidden until
 * the server turns `dsd` on. This hook does not load any DSD screens.
 */
export function useFeatureFlag(name) {
  return useAuthStore((state) => isFeatureEnabled(state.featureFlags, name));
}

export function getFeatureFlag(name) {
  return isFeatureEnabled(useAuthStore.getState().featureFlags, name);
}

export default useFeatureFlag;
