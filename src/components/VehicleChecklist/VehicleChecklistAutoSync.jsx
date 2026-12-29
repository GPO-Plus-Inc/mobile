// Lightweight root-layout gate. Loads the retry runner only for a signed-in DSD driver who can submit,
// so other roles do not load vehicle checklist storage or APIs at app startup.
import React from "react";
import { useAuthStore } from "@/utils/auth/store";
import { isFeatureEnabled } from "@/api/session";

function canRun(state) {
  if (state.isReady === false || !state.isAuthenticated || !state.user) return false;
  if (!isFeatureEnabled(state.featureFlags, "dsd")) return false;
  const { getVehicleChecklistCapabilities } = require("@/utils/vehicleChecklistAccess");
  return getVehicleChecklistCapabilities({
    role: state.user.role,
    permissions: state.user.permissions,
    dsdEnabled: true,
  }).canSubmit;
}

export default function VehicleChecklistAutoSync() {
  const eligible = useAuthStore(canRun);
  if (!eligible) return null;
  const Runner = require("./VehicleChecklistAutoSyncRunner").default;
  return <Runner />;
}
