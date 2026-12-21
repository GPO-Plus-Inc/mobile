import { View, Text, TouchableOpacity, ActivityIndicator } from "react-native";
import { Navigation } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { normalizeJobStatus } from "@/utils/jobStatusActions";
import { BLEND } from "@/constants/brand";

export function ActionButtons({
  statusActions,
  updating,
  onNotifyOnTheWay,
  job,
}) {
  const insets = useSafeAreaInsets();

  console.log(
    "ActionButtons received statusActions length:",
    statusActions.length,
  );

  const showOnTheWayButton =
    !!onNotifyOnTheWay &&
    ["pending", "assigned", "scheduled"].includes(normalizeJobStatus(job?.status));

  if (statusActions.length === 0 && !showOnTheWayButton) {
    console.log(
      "ActionButtons: No statusActions and no on-the-way button, returning null",
    );
    return null;
  }

  return (
    <View
      style={{
        position: "absolute",
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: "#fff",
        // vc16: tighter action bar; the safe-area bottom inset is kept so nothing sits under the
        // Android navigation bar.
        paddingTop: 8,
        paddingBottom: insets.bottom + 8,
        paddingHorizontal: 16,
        borderTopWidth: 1,
        borderTopColor: "#E5E7EB",
      }}
    >
      {/* Notify Customer Button - shown for pending/assigned/scheduled jobs */}
      {showOnTheWayButton && (
        <TouchableOpacity
          onPress={onNotifyOnTheWay}
          style={{
            backgroundColor: BLEND.primary,
            paddingVertical: 10,
            borderRadius: 8,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            marginBottom: statusActions.length > 0 ? 12 : 0,
          }}
        >
          <Navigation size={16} color="#fff" />
          <Text
            style={{
              color: "#fff",
              fontWeight: "600",
              marginLeft: 6,
              fontSize: 14,
            }}
          >
            Notify Customer
          </Text>
        </TouchableOpacity>
      )}

      {/* Status Action Buttons */}
      {statusActions.length > 0 && (
        <View style={{ flexDirection: "row", gap: 12 }}>
          {statusActions.map((action, index) => (
            <TouchableOpacity
              key={index}
              onPress={action.action}
              disabled={updating}
              style={{
                flex: 1,
                backgroundColor: action.color,
                paddingVertical: 12,
                borderRadius: 8,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                opacity: updating ? 0.7 : 1,
              }}
            >
              {updating ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <action.icon size={18} color="#fff" />
                  <Text
                    style={{
                      color: "#fff",
                      fontWeight: "600",
                      marginLeft: 8,
                      fontSize: 16,
                    }}
                  >
                    {action.label}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
}
