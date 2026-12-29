// Driver-facing Vehicle Management section:
// Displays assigned vehicle details, In Service / Out of Service status,
// today's Start of Day & End of Day inspection status + Warehouse Manager review decision,
// and offline pending draft indicators.
import React from "react";
import { View, Text, TouchableOpacity, Image } from "react-native";
import { Truck, AlertTriangle, CheckCircle2, Clock, RefreshCw } from "lucide-react-native";
import { BLEND, RADIUS } from "@/constants/brand";
import { safePhotoUrl } from "@/utils/photosGallery";
import {
  OUT_OF_SERVICE_RULE,
  VEHICLE_INSPECTION_PHASES,
  VEHICLE_SERVICE_STATUS,
} from "@/constants/vehicleChecklist";

function formatMileage(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value.toLocaleString()} mi`;
}

function reviewLabel(inspection) {
  if (!inspection) return null;
  if (inspection.review_status === "pending") {
    return { text: "Warehouse Manager Review: Pending", color: "#B45309", bg: "#FEF3C7" };
  }
  if (inspection.review_status === "reviewed" && inspection.review) {
    if (inspection.review.decision === "out_of_service") {
      return { text: "Reviewed: Held Out of Service", color: BLEND.alert, bg: "#FEF2F2" };
    }
    return { text: "Reviewed: Safe to Drive", color: BLEND.primary, bg: BLEND.primaryTint };
  }
  return null;
}

function SubmittedSummary({ title, inspection, draft, onSelectPhase, onRetryPending, retrying }) {
  const review = reviewLabel(inspection);
  const failedGroups = Array.isArray(inspection?.groups)
    ? inspection.groups.filter((g) => g.result === "fail")
    : [];

  return (
    <View
      testID={`vehicle-summary-${title.toLowerCase().replace(/\s+/g, "-")}`}
      style={{
        backgroundColor: BLEND.screen,
        borderRadius: RADIUS.control,
        borderWidth: 1,
        borderColor: BLEND.border,
        padding: 12,
        marginTop: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontSize: 13, fontWeight: "700", color: BLEND.text }}>{title}</Text>
        {inspection ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <CheckCircle2 size={14} color={BLEND.primary} />
            <Text style={{ fontSize: 12, fontWeight: "700", color: BLEND.primary }}>Submitted</Text>
          </View>
        ) : draft?.pendingSubmit ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Clock size={14} color={BLEND.primary} />
            <Text style={{ fontSize: 12, fontWeight: "700", color: BLEND.primary }}>
              Waiting to send
            </Text>
          </View>
        ) : (
          <Text style={{ fontSize: 12, color: BLEND.textMuted }}>Not submitted</Text>
        )}
      </View>

      {inspection ? (
        <View style={{ marginTop: 6 }}>
          <Text style={{ fontSize: 12, color: BLEND.textSecondary }}>
            Mileage: {formatMileage(inspection.mileage)} · Signed by{" "}
            {inspection.sign_off?.name || inspection.driver?.name || "Driver"}
          </Text>
          <Text
            style={{
              fontSize: 12,
              fontWeight: "600",
              color: inspection.has_fail ? BLEND.alert : BLEND.primary,
              marginTop: 2,
            }}
          >
            {inspection.has_fail
              ? `${failedGroups.length} failed group(s) reported`
              : "All inspection groups passed"}
          </Text>
          {failedGroups.map((g) => (
            <View
              key={g.key}
              style={{
                marginTop: 6,
                padding: 8,
                borderRadius: 8,
                backgroundColor: "#FEF2F2",
                borderWidth: 1,
                borderColor: "#FECACA",
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "700", color: BLEND.alert }}>
                {g.number}. {g.label} — Fail
              </Text>
              {Boolean(g.note) && (
                <Text style={{ fontSize: 12, color: BLEND.textSecondary, marginTop: 2 }}>
                  {g.note}
                </Text>
              )}
              {Array.isArray(g.photos) && g.photos.length > 0 && (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                  {g.photos.map((photo, idx) => {
                    // Security I-2: only render server photo links that pass safePhotoUrl.
                    const photoSrc = safePhotoUrl(photo?.url);
                    return (
                    <View
                      key={photo.id || `photo-${idx}`}
                      style={{
                        borderRadius: 6,
                        overflow: "hidden",
                        borderWidth: 1,
                        borderColor: BLEND.border,
                        backgroundColor: BLEND.card,
                      }}
                    >
                      {photoSrc ? (
                        <Image
                          source={{ uri: photoSrc }}
                          accessibilityLabel={photo.filename || "Defect photo"}
                          style={{ width: 52, height: 52 }}
                        />
                      ) : (
                        <View
                          style={{
                            width: 52,
                            height: 52,
                            alignItems: "center",
                            justifyContent: "center",
                            padding: 4,
                          }}
                        >
                          <Text style={{ fontSize: 10, color: BLEND.textMuted }} numberOfLines={2}>
                            {photo.filename || "Photo"}
                          </Text>
                        </View>
                      )}
                    </View>
                    );
                  })}
                </View>
              )}
            </View>
          ))}
          {review && (
            <View
              style={{
                marginTop: 8,
                paddingHorizontal: 8,
                paddingVertical: 5,
                borderRadius: 6,
                backgroundColor: review.bg,
              }}
            >
              <Text style={{ fontSize: 12, fontWeight: "700", color: review.color }}>
                {review.text}
              </Text>
              {Boolean(inspection.review?.note) && (
                <Text style={{ fontSize: 11, color: BLEND.textSecondary, marginTop: 2 }}>
                  {inspection.review.note}
                </Text>
              )}
            </View>
          )}
        </View>
      ) : (
        <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
          <TouchableOpacity
            onPress={onSelectPhase}
            style={{
              flex: 1,
              backgroundColor: BLEND.primary,
              paddingVertical: 9,
              borderRadius: RADIUS.control,
              alignItems: "center",
            }}
          >
            <Text style={{ fontSize: 12, fontWeight: "700", color: BLEND.onPrimary }}>
              {draft ? `Resume ${title}` : `Start ${title}`}
            </Text>
          </TouchableOpacity>
          {draft?.pendingSubmit && onRetryPending && (
            <TouchableOpacity
              onPress={onRetryPending}
              disabled={retrying}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 9,
                borderRadius: RADIUS.control,
                borderWidth: 1,
                borderColor: BLEND.primary,
                backgroundColor: BLEND.card,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
              }}
            >
              <RefreshCw size={13} color={BLEND.primary} />
              <Text style={{ fontSize: 12, fontWeight: "700", color: BLEND.primary }}>
                {retrying ? "Sending..." : "Submit Now"}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}
    </View>
  );
}

export function VehicleManagementCard({
  todayData,
  drafts = {},
  onOpenPhase,
  onRetryDraft,
  retryingPhase,
}) {
  const vehicle = todayData?.vehicle || null;

  if (!vehicle) {
    return (
      <View
        testID="vehicle-unassigned-card"
        style={{
          backgroundColor: BLEND.card,
          borderRadius: RADIUS.card,
          borderWidth: 1,
          borderColor: BLEND.border,
          padding: 16,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Truck size={22} color={BLEND.textMuted} />
          <Text style={{ fontSize: 15, fontWeight: "700", color: BLEND.text }}>
            No Vehicle Assigned
          </Text>
        </View>
        <Text style={{ fontSize: 13, color: BLEND.textMuted, marginTop: 8, lineHeight: 19 }}>
          You do not currently have an active fleet vehicle assigned to your account. Contact your
          Warehouse Manager to assign your vehicle before completing a daily inspection.
        </Text>
      </View>
    );
  }

  const isOutOfService = vehicle.service_status === VEHICLE_SERVICE_STATUS.OUT_OF_SERVICE;
  const vehicleSubtitle = [vehicle.year, vehicle.make, vehicle.model].filter(Boolean).join(" ");

  return (
    <View
      testID="vehicle-management-card"
      style={{
        backgroundColor: BLEND.card,
        borderRadius: RADIUS.card,
        borderWidth: 1,
        borderColor: isOutOfService ? BLEND.alert : BLEND.border,
        padding: 16,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <View style={{ flexDirection: "row", alignItems: "center", flex: 1, marginRight: 8 }}>
          <View
            style={{
              width: 38,
              height: 38,
              borderRadius: RADIUS.control,
              backgroundColor: isOutOfService ? "#FEF2F2" : BLEND.primaryTint,
              alignItems: "center",
              justifyContent: "center",
              marginRight: 10,
            }}
          >
            {isOutOfService ? (
              <AlertTriangle size={20} color={BLEND.alert} />
            ) : (
              <Truck size={20} color={BLEND.primary} />
            )}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 16, fontWeight: "700", color: BLEND.text }}>
              {vehicle.name}
            </Text>
            {Boolean(vehicleSubtitle) && (
              <Text style={{ fontSize: 12, color: BLEND.textMuted, marginTop: 1 }}>
                {vehicleSubtitle}
              </Text>
            )}
          </View>
        </View>
        <View
          testID="vehicle-service-status-badge"
          style={{
            paddingHorizontal: 10,
            paddingVertical: 4,
            borderRadius: RADIUS.pill,
            backgroundColor: isOutOfService ? "#FEF2F2" : BLEND.primaryTint,
            borderWidth: 1,
            borderColor: isOutOfService ? "#FECACA" : BLEND.primaryTintBorder,
          }}
        >
          <Text
            style={{
              fontSize: 11,
              fontWeight: "700",
              color: isOutOfService ? BLEND.alert : BLEND.primary,
            }}
          >
            {isOutOfService ? "Out of Service" : "In Service"}
          </Text>
        </View>
      </View>

      {isOutOfService && (
        <View
          testID="vehicle-out-of-service-warning"
          style={{
            marginTop: 12,
            padding: 10,
            borderRadius: 8,
            backgroundColor: "#FEF2F2",
            borderWidth: 1,
            borderColor: "#FECACA",
          }}
        >
          <Text style={{ fontSize: 13, fontWeight: "700", color: BLEND.alert }}>
            DO NOT DRIVE — Vehicle Held Out of Service
          </Text>
          <Text style={{ fontSize: 12, color: BLEND.textSecondary, marginTop: 4, lineHeight: 17 }}>
            {OUT_OF_SERVICE_RULE}
          </Text>
        </View>
      )}

      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          marginTop: 12,
          paddingTop: 12,
          borderTopWidth: 1,
          borderTopColor: BLEND.border,
          rowGap: 10,
        }}
      >
        <View style={{ width: "50%" }}>
          <Text style={{ fontSize: 11, color: BLEND.textMuted }}>License Plate</Text>
          <Text style={{ fontSize: 13, fontWeight: "600", color: BLEND.text, marginTop: 2 }}>
            {vehicle.license_plate || "—"}
          </Text>
        </View>
        <View style={{ width: "50%" }}>
          <Text style={{ fontSize: 11, color: BLEND.textMuted }}>Hub / Location</Text>
          <Text style={{ fontSize: 13, fontWeight: "600", color: BLEND.text, marginTop: 2 }}>
            {vehicle.hub_location || "—"}
          </Text>
        </View>
        <View style={{ width: "50%" }}>
          <Text style={{ fontSize: 11, color: BLEND.textMuted }}>Current Mileage</Text>
          <Text style={{ fontSize: 13, fontWeight: "600", color: BLEND.text, marginTop: 2 }}>
            {formatMileage(vehicle.current_mileage)}
          </Text>
        </View>
        <View style={{ width: "50%" }}>
          <Text style={{ fontSize: 11, color: BLEND.textMuted }}>VIN</Text>
          <Text
            style={{ fontSize: 12, fontWeight: "600", color: BLEND.text, marginTop: 2 }}
            numberOfLines={1}
          >
            {vehicle.vin || "—"}
          </Text>
        </View>
      </View>

      <Text
        style={{
          fontSize: 13,
          fontWeight: "700",
          color: BLEND.text,
          marginTop: 14,
        }}
      >
        Today's Inspections ({todayData?.date || "Today"})
      </Text>

      <SubmittedSummary
        title="Start of Day"
        inspection={todayData?.start_of_day || null}
        draft={drafts[VEHICLE_INSPECTION_PHASES.START_OF_DAY]}
        onSelectPhase={() => onOpenPhase?.(VEHICLE_INSPECTION_PHASES.START_OF_DAY)}
        onRetryPending={
          onRetryDraft ? () => onRetryDraft(VEHICLE_INSPECTION_PHASES.START_OF_DAY) : undefined
        }
        retrying={retryingPhase === VEHICLE_INSPECTION_PHASES.START_OF_DAY}
      />

      <SubmittedSummary
        title="End of Day"
        inspection={todayData?.end_of_day || null}
        draft={drafts[VEHICLE_INSPECTION_PHASES.END_OF_DAY]}
        onSelectPhase={() => onOpenPhase?.(VEHICLE_INSPECTION_PHASES.END_OF_DAY)}
        onRetryPending={
          onRetryDraft ? () => onRetryDraft(VEHICLE_INSPECTION_PHASES.END_OF_DAY) : undefined
        }
        retrying={retryingPhase === VEHICLE_INSPECTION_PHASES.END_OF_DAY}
      />
    </View>
  );
}

export default VehicleManagementCard;
