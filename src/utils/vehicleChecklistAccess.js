// Driver role & permission gating for the Daily Vehicle Checklist & Vehicle Management section.
// Contract (/workspace/prism/handoff/dsd-vehicle-management/CONTRACT.md):
//   Caller must be a DSD driver (only DSD drivers may call driver inspection routes; anyone else gets 403).
//   GET  /v1/dsd/vehicle-inspections/today    inventory.view.scoped
//   POST /v1/dsd/vehicle-inspections/uploads  any of stock.load, stock.deliver, stock.return
//   POST /v1/dsd/vehicle-inspections          any of stock.load, stock.deliver, stock.return
// All routes answer 404 while DSD_ENABLED is off.
import { isStaffRole, normalizeRole } from "./staffAccess";
import { getDsdCapabilities } from "./dsdAccess";
import { useAuthStore } from "@/utils/auth/store";
import { useFeatureFlag } from "@/utils/useFeatureFlag";

export const VEHICLE_CHECKLIST_VIEW_KEY = "inventory.view.scoped";
export const DSD_DRIVER_ROLE = "dsd driver";

function permissionKeys(permissions) {
  if (!Array.isArray(permissions)) return new Set();
  const out = new Set();
  for (const item of permissions) {
    let name = null;
    if (typeof item === "string") name = item;
    else if (item && typeof item === "object") {
      name = item.name ?? item.key ?? item.permission ?? item.code ?? null;
    }
    if (typeof name === "string" && name) out.add(name.trim().toLowerCase());
  }
  return out;
}

export function getVehicleChecklistCapabilities({
  role,
  permissions = [],
  dsdEnabled = false,
} = {}) {
  if (dsdEnabled !== true || !isStaffRole(role)) {
    return Object.freeze({ canView: false, canSubmit: false });
  }
  if (normalizeRole(role) !== DSD_DRIVER_ROLE) {
    return Object.freeze({ canView: false, canSubmit: false });
  }
  const keys = permissionKeys(permissions);
  const canView = keys.has(VEHICLE_CHECKLIST_VIEW_KEY);
  const dsdCaps = getDsdCapabilities({ role, permissions, dsdEnabled });
  const canSubmit = canView && (dsdCaps.load || dsdCaps.deliver || dsdCaps.return);
  return Object.freeze({ canView, canSubmit });
}

export function canAccessVehicleChecklist(input = {}) {
  return getVehicleChecklistCapabilities(input).canView;
}

export function useVehicleChecklistCapabilities() {
  const user = useAuthStore((state) => state.user);
  const dsdEnabled = useFeatureFlag("dsd");
  return getVehicleChecklistCapabilities({
    role: user?.role,
    permissions: user?.permissions,
    dsdEnabled,
  });
}

export function useVehicleChecklistAccess() {
  return useVehicleChecklistCapabilities().canView;
}

export default useVehicleChecklistAccess;
