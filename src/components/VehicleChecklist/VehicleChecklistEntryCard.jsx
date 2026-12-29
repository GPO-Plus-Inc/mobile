// Home screen entry card for DSD drivers to open Vehicle Management & Daily Vehicle Checklist.
// Renders nothing for non-DSD roles or while feature_flags.dsd is off.
import React from "react";
import { View, Text, TouchableOpacity } from "react-native";
import { router } from "expo-router";
import { Truck, ChevronRight, AlertTriangle } from "lucide-react-native";
import { useQuery } from "@tanstack/react-query";
import { BLEND, RADIUS } from "@/constants/brand";
import { useVehicleChecklistAccess } from "@/utils/vehicleChecklistAccess";
import { vehicleInspectionsApi } from "@/api/vehicleInspections";
import {
  loadTodayVehicleCache,
  loadVehicleChecklistDrafts,
  saveTodayVehicleCache,
} from "@/utils/vehicleChecklistDrafts";
import { VEHICLE_SERVICE_STATUS } from "@/constants/vehicleChecklist";

export function VehicleChecklistEntryCard() {
  const allowed = useVehicleChecklistAccess();

  const todayQuery = useQuery({
    queryKey: ["vehicle-inspections-today"],
    queryFn: async () => {
      const res = await vehicleInspectionsApi.getToday();
      if (res.ok && res.data) {
        await saveTodayVehicleCache(res.data);
        return res.data;
      }
      const cached = await loadTodayVehicleCache();
      if (cached) return cached;
      return null;
    },
    enabled: allowed,
    staleTime: 60_000,
    retry: false,
  });

  const draftsQuery = useQuery({
    queryKey: ["vehicle-inspections-drafts"],
    queryFn: () => loadVehicleChecklistDrafts(),
    enabled: allowed,
    staleTime: 10_000,
  });

  if (!allowed) return null;

  const today = todayQuery.data;
  const drafts = draftsQuery.data || {};
  const vehicle = today?.vehicle || null;
  const isOutOfService = vehicle?.service_status === VEHICLE_SERVICE_STATUS.OUT_OF_SERVICE;
  const startDone = Boolean(today?.start_of_day);
  const endDone = Boolean(today?.end_of_day);
  const startPending = !startDone && Boolean(drafts?.start_of_day?.pendingSubmit);
  const endPending = !endDone && Boolean(drafts?.end_of_day?.pendingSubmit);

  const statusText = (done, pending) => {
    if (done) return "Done";
    if (pending) return "Saved offline";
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
