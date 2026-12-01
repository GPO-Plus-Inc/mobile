import { useAuthStore } from "@/utils/auth/store";
import { getRoleCapabilities } from "@/utils/roleCapabilities";

// The signed-in role's action matrix (see roleCapabilities.js / ROLE-MATRIX.md).
export function useRoleCapabilities() {
  const role = useAuthStore((s) => s.user?.role);
  return getRoleCapabilities(role);
}

export default useRoleCapabilities;
