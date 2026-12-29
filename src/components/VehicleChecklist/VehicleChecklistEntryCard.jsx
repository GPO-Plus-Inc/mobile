// Home screen entry card for DSD drivers to open Vehicle Management & Daily Vehicle Checklist.
// Renders nothing for non-DSD roles or while feature_flags.dsd is off.
import React, { useEffect, useState } from "react";
import { View, Text, TouchableOpacity } from "react-native";
import { router } from "expo-router";
import { Truck, ChevronRight, AlertTriangle, Clock } from "lucide-react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BLEND, RADIUS } from "@/constants/brand";
import { useAuthStore } from "@/utils/auth/store";
import { currentOwner } from "@/utils/sessionOwner";
import { useVehicleChecklistAccess } from "@/utils/vehicleChecklistAccess";
import { vehicleInspectionsApi } from "@/api/vehicleInspections";
import {
  isVehicleChecklistDraftPending,
  loadTodayVehicleCache,
  loadVehicleChecklistDrafts,
  onVehicleChecklistChange,
  saveTodayVehicleCache,
  vehicleChecklistOwnerKey,
} from "@/utils/vehicleChecklistDrafts";
import { VEHICLE_SERVICE_STATUS } from "@/constants/vehicleChecklist";

export function VehicleChecklistEntryCard() {
  const allowed = useVehicleChecklistAccess();
  useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const owner = allowed ? currentOwner() : null;
  const ownerKey = vehicleChecklistOwnerKey(owner);

  const todayQuery = useQuery({
    queryKey: ["vehicle-inspections-today", ownerKey],
    queryFn: async () => {
      const requestOwner = currentOwner();
      const res = await vehicleInspectionsApi.getToday();
      if (vehicleChecklistOwnerKey(currentOwner()) !== ownerKey || !allowed) {
        return null;
      }
      if (res.ok && res.data) {
        await saveTodayVehicleCache(res.data, requestOwner);
        return res.data;
      }
      const cached = await loadTodayVehicleCache(requestOwner);
      if (cached) return cached;
      return null;
    },
    enabled: allowed,
    staleTime: 60_000,
    retry: false,
  });

  const [draftState, setDraftState] = useState({ ownerKey: "", drafts: {} });

  useEffect(() => {
    let active = true;
    let sequence = 0;
    if (!allowed) {
      setDraftState({ ownerKey: "", drafts: {} });
      return undefined;
    }
    const refresh = () => {
      const seq = ++sequence;
      const current = currentOwner();
      loadVehicleChecklistDrafts(current)
        .then((stored) => {
          if (
            active &&
            seq === sequence &&
            vehicleChecklistOwnerKey(currentOwner()) === ownerKey
          ) {
            setDraftState({ ownerKey, drafts: stored });
          }
        })
        .catch(() => {});
    };
    refresh();
    const stop = onVehicleChecklistChange((event) => {
      if (event?.type === "session") {
        sequence += 1;
        setDraftState({ ownerKey, drafts: {} });
        return;
      }
      if (event?.owner && vehicleChecklistOwnerKey(event.owner) !== ownerKey)
        return;
      if (event?.type === "submitted" && event.today) {
        queryClient.cancelQueries({
          queryKey: ["vehicle-inspections-today", ownerKey],
        });
        queryClient.setQueryData(
          ["vehicle-inspections-today", ownerKey],
          event.today,
        );
      }
      refresh();
      if (
        event?.type === "conflict" ||
        (event?.type === "submitted" && (!event.today || !event.inspection))
      ) {
        queryClient.invalidateQueries({
          queryKey: ["vehicle-inspections-today", ownerKey],
        });
      }
    });
    return () => {
      active = false;
      stop();
    };
  }, [allowed, ownerKey, queryClient]);

  if (!allowed) return null;

  const today = todayQuery.data;
  const drafts = draftState.ownerKey === ownerKey ? draftState.drafts : {};
  const vehicle = today?.vehicle || null;
  const isOutOfService = vehicle?.service_status === VEHICLE_SERVICE_STATUS.OUT_OF_SERVICE;
  const startDone = Boolean(today?.start_of_day);
  const endDone = Boolean(today?.end_of_day);
  const startPending = isVehicleChecklistDraftPending(drafts?.start_of_day);
  const endPending = isVehicleChecklistDraftPending(drafts?.end_of_day);
  const pendingCount = (startPending ? 1 : 0) + (endPending ? 1 : 0);
  const stopped = ["start_of_day", "end_of_day"].some(
    (phase) =>
      drafts?.[phase]?.retryStopped && drafts[phase]?.pendingSubmit === false,
  );

  const statusText = (done, pending) => {
    if (pending) return "Waiting to send";
    if (done) return "Done";
    return "Needed";
  };

  return (
    <TouchableOpacity
      testID="home-vehicle-checklist-card"
      accessibilityRole="button"
      onPress={() => router.push("/vehicle")}
      activeOpacity={0.85}
      style={{
        marginHorizontal: 16,
        marginTop: 8,
        backgroundColor: BLEND.card,
        borderRadius: RADIUS.card,
        borderWidth: 1,
        borderColor: isOutOfService ? BLEND.alert : BLEND.border,
        padding: 14,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: RADIUS.control,
            backgroundColor: isOutOfService ? "#FEF2F2" : BLEND.primaryTint,
            alignItems: "center",
            justifyContent: "center",
            marginRight: 12,
          }}
        >
          {isOutOfService ? (
            <AlertTriangle size={20} color={BLEND.alert} />
          ) : (
            <Truck size={20} color={BLEND.primary} />
          )}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 14, fontWeight: "700", color: BLEND.text }}>
            Vehicle & Daily Checklist
          </Text>
          <Text style={{ fontSize: 12, color: BLEND.textMuted, marginTop: 2 }}>
            {vehicle?.name
              ? `${vehicle.name}${vehicle.license_plate ? ` · ${vehicle.license_plate}` : ""}`
              : "Start & end of day vehicle inspection (LD-001)"}
          </Text>
        </View>
        <ChevronRight size={20} color={BLEND.textMuted} />
      </View>

      {isOutOfService && (
        <View
          testID="home-vehicle-out-of-service-banner"
          style={{
            marginTop: 10,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 8,
            backgroundColor: "#FEF2F2",
            borderWidth: 1,
            borderColor: "#FECACA",
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: "700", color: BLEND.alert }}>
            Out of Service — Do Not Drive until cleared by Warehouse Manager
          </Text>
        </View>
      )}

      {pendingCount > 0 && (
        <View
          testID="home-vehicle-pending-submission"
          accessibilityLiveRegion="polite"
          style={{
            marginTop: 10,
            padding: 10,
            borderRadius: RADIUS.control,
            backgroundColor: BLEND.primaryTint,
            borderWidth: 1,
            borderColor: BLEND.primaryTintBorder,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
          }}
        >
          <Clock size={16} color={BLEND.primary} />
          <View style={{ flex: 1 }}>
            <Text
              style={{ fontSize: 13, fontWeight: "700", color: BLEND.primary }}
            >
              {pendingCount === 1
                ? "1 inspection waiting to send"
                : "2 inspections waiting to send"}
            </Text>
            <Text
              style={{ fontSize: 12, color: BLEND.textSecondary, marginTop: 2 }}
            >
              Saved on this device. It will send automatically when the app is
              online.
            </Text>
          </View>
        </View>
      )}

      {stopped && (
        <Text
          testID="home-vehicle-stopped-submission"
          style={{ marginTop: 10, fontSize: 12, color: BLEND.alert }}
        >
          An inspection could not be sent. Open Vehicle & Daily Checklist to
          review it.
        </Text>
      )}

      <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
        <View
          style={{
            flex: 1,
            paddingVertical: 6,
            paddingHorizontal: 10,
            borderRadius: 8,
            backgroundColor: startDone ? BLEND.primaryTint : BLEND.screen,
            borderWidth: 1,
            borderColor: startDone ? BLEND.primaryTintBorder : BLEND.border,
          }}
        >
          <Text style={{ fontSize: 11, color: BLEND.textMuted }}>Start of Day</Text>
          <Text
            style={{
              fontSize: 12,
              fontWeight: "700",
              color: startDone ? BLEND.primary : BLEND.textSecondary,
              marginTop: 2,
            }}
          >
            {statusText(startDone, startPending)}
          </Text>
        </View>
        <View
          style={{
            flex: 1,
            paddingVertical: 6,
            paddingHorizontal: 10,
            borderRadius: 8,
            backgroundColor: endDone ? BLEND.primaryTint : BLEND.screen,
            borderWidth: 1,
            borderColor: endDone ? BLEND.primaryTintBorder : BLEND.border,
          }}
        >
          <Text style={{ fontSize: 11, color: BLEND.textMuted }}>End of Day</Text>
          <Text
            style={{
              fontSize: 12,
              fontWeight: "700",
              color: endDone ? BLEND.primary : BLEND.textSecondary,
              marginTop: 2,
            }}
          >
            {statusText(endDone, endPending)}
          </Text>
        </View>
      </View>
    </TouchableOpacity>
  );
}

export default VehicleChecklistEntryCard;
