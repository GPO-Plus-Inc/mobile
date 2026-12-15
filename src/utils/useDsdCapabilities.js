import { useAuthStore } from "@/utils/auth/store";
import { useFeatureFlag } from "@/utils/useFeatureFlag";
import { getDsdCapabilities } from "@/utils/dsdAccess";

// DSD capabilities of the signed-in user (all false while feature_flags.dsd is off). Reads local state only.
export function useDsdCapabilities() {
  const user = useAuthStore((state) => state.user);
  const dsdEnabled = useFeatureFlag("dsd");
  return getDsdCapabilities({ role: user?.role, permissions: user?.permissions, dsdEnabled });
}

export default useDsdCapabilities;
