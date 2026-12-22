import { View, Text, TouchableOpacity, ActivityIndicator } from "react-native";
import { Navigation, CheckCircle2 } from "lucide-react-native";
import { normalizeJobStatus } from "@/utils/jobStatusActions";
import { BLEND } from "@/constants/brand";

export function ActionButtons({
  statusActions,
  updating,
  onNotifyOnTheWay,
  job,
  onFinishJob,
}) {
  console.log(
    "ActionButtons received statusActions length:",
    statusActions.length,
  );

  const showOnTheWayButton =
    !!onNotifyOnTheWay &&
    ["pending", "assigned", "scheduled"].includes(normalizeJobStatus(job?.status));

  // vc18 (Bryan): after the driver completes the job, a "Finish Job" button sits above "Restart Job"
  // and takes the driver back to Home. Shown ONLY on a completed job where Restart Job is offered
  // (never scheduled / assigned / in progress / paused / cancelled). It is pure navigation: no
  // status change and no API call, so it stays enabled while a status update is in flight.
  const showFinishJobButton =
    typeof onFinishJob === "function" &&
    normalizeJobStatus(job?.status) === "completed" &&
    statusActions.some((a) => a.label === "Restart Job");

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
        // vc17: the sticky CTA sits directly above the bottom tab bar, and the tab bar already
        // includes the Android system navigation inset. Adding insets.bottom here applied it twice
        // and left a large empty white band under the buttons. Keep a slim, even 8px padding.
        paddingTop: 8,
        paddingBottom: 8,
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

      {/* vc18: Finish Job (completed only), directly above Restart Job */}
      {showFinishJobButton && (
        <TouchableOpacity
          testID="finish-job-button"
          accessibilityRole="button"
          accessibilityLabel="Finish Job"
          onPress={onFinishJob}
          style={{
            backgroundColor: BLEND.primary,
            minHeight: 44,
            paddingVertical: 12,
            borderRadius: 8,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            marginBottom: 8,
          }}
        >
          <CheckCircle2 size={18} color="#fff" />
          <Text
            style={{
              color: "#fff",
              fontWeight: "600",
              marginLeft: 8,
              fontSize: 16,
            }}
          >
            Finish Job
          </Text>
        </TouchableOpacity>
      )}

      {/* Status Action Buttons */}
      {statusActions.length > 0 && (
        <View style={{ flexDirection: "row", gap: 12 }}>
          {statusActions.map((action, index) => {
            // vc18: under Finish Job, Restart Job becomes a secondary (outlined) button so the
            // primary Finish Job action stands out.
            const secondary = showFinishJobButton && action.label === "Restart Job";
            const fg = secondary ? BLEND.primary : "#fff";
            return (
            <TouchableOpacity
              key={index}
              testID={action.label === "Restart Job" ? "restart-job-button" : undefined}
              accessibilityRole="button"
              accessibilityLabel={action.label}
              onPress={action.action}
              disabled={updating}
              style={{
                flex: 1,
                backgroundColor: secondary ? "#fff" : action.color,
                ...(secondary ? { borderWidth: 1, borderColor: BLEND.primary } : null),
                minHeight: 44,
                paddingVertical: 12,
                borderRadius: 8,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                opacity: updating ? 0.7 : 1,
              }}
            >
              {updating ? (
                <ActivityIndicator size="small" color={fg} />
              ) : (
                <>
                  <action.icon size={18} color={fg} />
                  <Text
                    style={{
                      color: fg,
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
            );
          })}
        </View>
      )}
    </View>
  );
}
