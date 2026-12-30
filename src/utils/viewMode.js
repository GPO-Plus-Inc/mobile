import { create } from "zustand";
import { useAuthStore } from "@/utils/auth/store";
import { normalizeRole } from "@/utils/staffAccess";

// Optional view-mode OVERRIDE (admin demo switching). Nothing in the app sets it (setRole has no caller)
// and it defaults to null = "no override". Before, it defaulted to "technician" and nothing changed it,
// so a DSD Driver never saw the Planogram section and listed jobs as role=technician (QA O2).
const useViewModeStore = create((set) => ({
  role: null, // null | 'technician' | 'dsd' | 'sales' | 'customer'
  setRole: (role) => set({ role }),
}));

// "dsd" for a DSD Driver, Super Admin or Warehouse Manager (any spelling normalizeRole knows),
// "technician" for every other role.
const DSD_VIEW_ROLES = new Set(["dsd driver", "super admin", "warehouse manager"]);
export function viewRoleFor(userRole) {
  return DSD_VIEW_ROLES.has(normalizeRole(userRole)) ? "dsd" : "technician";
}

// Same shape as before ({ role, setRole }), but `role` is the effective view mode: an explicit override
// if one was set, otherwise derived from the signed-in user's session role (from /v1/me). Callers
// (useJobs, PlanogramSection, the job screen) are unchanged.
export function useViewMode() {
  const override = useViewModeStore((s) => s.role);
  const setRole = useViewModeStore((s) => s.setRole);
  const userRole = useAuthStore((s) => s.user?.role);
  return { role: override || viewRoleFor(userRole), setRole };
}
// Store access for tests and the (unused) override: useViewMode.setState({ role }) / .getState().
useViewMode.setState = useViewModeStore.setState;
useViewMode.getState = useViewModeStore.getState;
