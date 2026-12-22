import React from "react";
import { View, Text } from "react-native";
import { AlertTriangle, Camera } from "lucide-react-native";
import { removalReasonLabel } from "@/utils/removals";

// emptyState: show the "No removed items" state instead of rendering nothing (job detail keeps it hidden).
export function RemovedItemsSection({ removals = [], emptyState = false }) {
  if (!Array.isArray(removals) || removals.length === 0) {
    if (!emptyState) return null;
    return (
      <View testID="removed-items-empty" style={{ padding: 16, marginBottom: 16 }}>
        <Text style={{ fontSize: 14, color: "#6B7280" }}>No removed items</Text>
      </View>
    );
  }

  return (
    <View
      testID="removed-items-section"
      style={{
        backgroundColor: "#FFFFFF",
        borderRadius: 12,
        padding: 16,
        marginBottom: 16,
        borderWidth: 1,
        borderColor: "#FED7AA",
        shadowColor: "#000",
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.05,
        shadowRadius: 2,
        elevation: 1,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 10,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <AlertTriangle size={18} color="#C2410C" />
          <Text
            style={{
              fontSize: 16,
              fontWeight: "700",
              color: "#111827",
              marginLeft: 8,
            }}
          >
            Removed Items
          </Text>
        </View>
        <View
          style={{
            backgroundColor: "#FFF7ED",
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: "#FDBA74",
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: "700", color: "#C2410C" }}>
            {removals.length}
          </Text>
        </View>
      </View>

      {removals.map((r, idx) => {
        const key = String(r.id || idx);
        const reasonText = r.reasonLabel || removalReasonLabel(r.reason);
        const pendingOffload = r.offloadStatus === "pending_offload";
        return (
          <View
            key={key}
            testID={"removed-item-" + key}
            style={{
              paddingVertical: 10,
              borderTopWidth: idx === 0 ? 0 : 1,
              borderTopColor: "#F3F4F6",
            }}
          >
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: 8,
              }}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: "600", color: "#111827" }}>
                  {r.itemName || "Item"}
                </Text>
                {r.sku ? (
                  <Text style={{ fontSize: 12, color: "#6B7280", marginTop: 1 }}>
                    SKU {r.sku}
                  </Text>
                ) : null}
              </View>
              <View
                style={{
                  backgroundColor: "#FEF2F2",
                  borderWidth: 1,
                  borderColor: "#FECACA",
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: 6,
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: "700", color: "#B91C1C" }}>
                  {"Removed " + r.quantity}
                </Text>
              </View>
            </View>

            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                gap: 6,
                marginTop: 6,
              }}
            >
              <View
                style={{
                  backgroundColor: "#F3F4F6",
                  paddingHorizontal: 8,
                  paddingVertical: 2,
                  borderRadius: 999,
                }}
              >
                <Text style={{ fontSize: 12, fontWeight: "600", color: "#374151" }}>
                  {reasonText}
                </Text>
              </View>

              {pendingOffload ? (
                <View
                  testID={"removed-item-offload-" + key}
                  style={{
                    backgroundColor: "#FEF3C7",
                    borderWidth: 1,
                    borderColor: "#FDE68A",
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                    borderRadius: 999,
                  }}
                >
                  <Text style={{ fontSize: 11, fontWeight: "600", color: "#92400E" }}>
                    Pending offload
                  </Text>
                </View>
              ) : null}

              {r.hasPhoto ? (
                <View
                  testID={"removed-item-photo-" + key}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    backgroundColor: "#F3F4F6",
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                    borderRadius: 999,
                    gap: 4,
                  }}
                >
                  <Camera size={12} color="#374151" />
                  <Text style={{ fontSize: 11, fontWeight: "600", color: "#374151" }}>
                    Photo attached
                  </Text>
                </View>
              ) : null}
            </View>

            {r.reasonNote || r.note ? (
              <Text testID={"removed-item-note-" + key} style={{ fontSize: 13, color: "#4B5563", marginTop: 6 }}>
                {r.reasonNote || r.note}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

export default RemovedItemsSection;
