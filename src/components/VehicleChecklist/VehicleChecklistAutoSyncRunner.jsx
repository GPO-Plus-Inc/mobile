// App-level retry for signed-off vehicle inspections saved locally.
// Mounted once in the root layout; listens only for DSD drivers who can submit.
import { useEffect } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/utils/auth/store";
import { isFeatureEnabled } from "@/api/session";
import {
  getVehicleChecklistCapabilities,
  useVehicleChecklistCapabilities,
} from "@/utils/vehicleChecklistAccess";
import { currentOwner } from "@/utils/sessionOwner";
import { isProbablyOnline, onNetworkChange } from "@/utils/networkState";
import { onLocalWipeBegin } from "@/utils/wipeGate";
import { vehicleInspectionsApi } from "@/api/vehicleInspections";
import { VEHICLE_INSPECTION_PHASES } from "@/constants/vehicleChecklist";
import {
  isVehicleChecklistDraftPending,
  loadTodayVehicleCache,
  loadVehicleChecklistDrafts,
  onVehicleChecklistSessionEnd,
  saveTodayVehicleCache,
  submitOrQueueVehicleChecklistDraft,
  vehicleChecklistOwnerKey,
} from "@/utils/vehicleChecklistDrafts";

export const VEHICLE_RECONNECT_CHECK_MS = 30000;

function driverCanSubmit(ownerKey) {
  const state = useAuthStore.getState();
  if (!state.isAuthenticated || !state.user) return false;
  const owner = currentOwner();
  if (!owner || vehicleChecklistOwnerKey(owner) !== ownerKey) return false;
  return getVehicleChecklistCapabilities({
    role: state.user.role,
    permissions: state.user.permissions,
    dsdEnabled: isFeatureEnabled(state.featureFlags, "dsd"),
  }).canSubmit;
}

export default function VehicleChecklistAutoSync() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isReady = useAuthStore((s) => s.isReady);
  const { canSubmit } = useVehicleChecklistCapabilities();
  const owner = currentOwner();
  const ownerKey =
    isReady !== false && isAuthenticated && canSubmit && owner
      ? vehicleChecklistOwnerKey(owner)
      : "";
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!ownerKey) return undefined;
    const sessionOwner = currentOwner();
    let active = true;
    let running = null;
    let probing = false;
    let foreground = AppState.currentState !== "background" && AppState.currentState !== "inactive";
    let previousState = AppState.currentState;
    const cleanups = [];
    const isActive = () => active && driverCanSubmit(ownerKey);

    const stop = () => {
      if (!active) return;
      active = false;
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch {
          // Remove the remaining listeners.
        }
      }
    };

    const offlineModeOn = async () => {
      try {
        return (await AsyncStorage.getItem("OFFLINE_MODE")) === "true";
      } catch {
        return false;
      }
    };

    const retryPending = () => {
      if (running) return running;
      if (!isActive()) return Promise.resolve();
      running = (async () => {
        try {
          if (await offlineModeOn()) return;
          if (!isActive()) return;
          const initial = await loadVehicleChecklistDrafts(sessionOwner);
          const phases = [
            VEHICLE_INSPECTION_PHASES.START_OF_DAY,
            VEHICLE_INSPECTION_PHASES.END_OF_DAY,
          ];
          if (!phases.some((phase) => isVehicleChecklistDraftPending(initial[phase]))) return;
          const cached = await loadTodayVehicleCache(sessionOwner);
          for (const phase of phases) {
            if (!isActive()) return;
            // Read the latest stored draft immediately before each submission.
            const latest = await loadVehicleChecklistDrafts(sessionOwner);
            if (!isActive()) return;
            const draft = latest[phase];
            if (!isVehicleChecklistDraftPending(draft)) continue;
            const result = await submitOrQueueVehicleChecklistDraft(draft, {
              owner: sessionOwner,
              serverGroups: cached?.groups,
              online: true,
              automatic: true,
              isActive,
            });
            if (!isActive()) return;
            if (result?.ok || result?.alreadySubmitted) {
              // Refresh from the server so Home shows the confirmed inspection and service status.
              try {
                const today = await vehicleInspectionsApi.getToday();
                if (!isActive()) return;
                if (today.ok && today.data) {
                  await saveTodayVehicleCache(today.data, sessionOwner);
                  if (!isActive()) return;
                  queryClient.setQueryData(["vehicle-inspections-today"], today.data);
                  queryClient.setQueryData(["vehicle-inspections-today", ownerKey], today.data);
                }
              } catch {
                // The submission itself succeeded; the cached result is already shown.
              }
            }
          }
        } catch {
          // Drafts remain on the device for the next reconnect or foreground.
        }
      })().finally(() => {
        running = null;
        if (isActive()) {
          queryClient.invalidateQueries({
            queryKey: ["vehicle-inspections-drafts"],
          });
        }
      });
      return running;
    };

    // Existing connectivity monitoring only runs on some screens. While a driver has an
    // inspection waiting and the app last saw the network offline, probe so Home also detects reconnection.
    const probeIfWaiting = async () => {
      if (!isActive() || !foreground || probing || running || isProbablyOnline()) return;
      probing = true;
      try {
        const drafts = await loadVehicleChecklistDrafts(sessionOwner);
        if (!isActive()) return;
        if (!Object.values(drafts).some(isVehicleChecklistDraftPending)) return;
        if (await offlineModeOn()) return;
        if (!isActive()) return;
        await vehicleInspectionsApi.checkConnection();
      } catch {
        // Try again on the next check.
      } finally {
        probing = false;
      }
    };

    cleanups.push(
      onNetworkChange((state, info) => {
        if (state?.online === true && info?.cameOnline) retryPending();
      }),
    );
    const appSub = AppState.addEventListener("change", (next) => {
      const returned = next === "active" && previousState !== "active";
      previousState = next;
      foreground = next === "active";
      if (returned) retryPending();
    });
    cleanups.push(() => appSub?.remove?.());
    cleanups.push(onVehicleChecklistSessionEnd(stop));
    cleanups.push(onLocalWipeBegin(stop));
    cleanups.push(
      useAuthStore.subscribe(() => {
        if (!driverCanSubmit(ownerKey)) stop();
      }),
    );

    const timer = setInterval(probeIfWaiting, VEHICLE_RECONNECT_CHECK_MS);
    cleanups.push(() => clearInterval(timer));

    // Resume inspections left pending when the app or the driver's session starts.
    if (foreground) {
      if (isProbablyOnline()) retryPending();
      else probeIfWaiting();
    }

    return stop;
  }, [ownerKey, queryClient]);

  return null;
}
