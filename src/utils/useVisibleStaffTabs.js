import { useAuthStore } from "@/utils/auth/store";
import { useFeatureFlag } from "@/utils/useFeatureFlag";
import { getVisibleStaffTabs } from "@/utils/staffAccess";

export function useVisibleStaffTabs() {
  const user = useAuthStore((state) => state.user);
  const dsdEnabled = useFeatureFlag("dsd");
  return getVisibleStaffTabs({
    role: user?.role,
    permissions: user?.permissions,
    dsdEnabled,
  });
}

export default useVisibleStaffTabs;
