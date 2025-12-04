import { View, Text, TouchableOpacity } from "react-native";
import { History } from "lucide-react-native";
import { formatDuration, formatTime } from "@/utils/jobHelpers";

export function BreakHistoryCard({
  showBreakHistory,
  toggleBreakHistory,
  breaksToday,
}) {
  return (
    <View style={{ paddingHorizontal: 16, marginTop: 12 }}>
      <View
        style={{
          backgroundColor: "#FFFFFF",
          borderRadius: 16,
          padding: 16,
          borderWidth: 1,
          borderColor: "#E5E7EB",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <History size={16} color="#374151" />
            <Text
              style={{
                marginLeft: 8,
                fontSize: 16,
                fontWeight: "700",
                color: "#111827",
              }}
            >
              Break History (Today)
            </Text>
          </View>
          <TouchableOpacity
            onPress={toggleBreakHistory}
            style={{
              backgroundColor: "#F3F4F6",
              paddingVertical: 6,
              paddingHorizontal: 10,
              borderRadius: 8,
            }}
          >
            <Text style={{ color: "#374151", fontWeight: "600" }}>
              {showBreakHistory ? "Hide" : "Show"}
            </Text>
          </TouchableOpacity>
        </View>

        {showBreakHistory ? (
          breaksToday.length === 0 ? (
            <Text style={{ color: "#6B7280", marginTop: 8 }}>
              No breaks taken today.
            </Text>
          ) : (
            <View style={{ marginTop: 12, gap: 8 }}>
              {breaksToday.map((b) => (
                <View
                  key={b.id}
                  style={{
                    backgroundColor: "#F9FAFB",
                    borderRadius: 12,
                    padding: 12,
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ fontWeight: "700", color: "#111827" }}>
                      {b.break_type === "lunch" ? "Lunch" : "Break"}
                    </Text>
                    <Text
                      style={{
                        color: b.status === "active" ? "#F59E0B" : "#6B7280",
                        fontWeight: "600",
                      }}
                    >
                      {b.status === "active" ? "Active" : "Completed"}
                    </Text>
                  </View>
                  <View style={{ flexDirection: "row", marginTop: 6 }}>
                    <Text style={{ color: "#6B7280" }}>
                      {formatTime(b.break_start)}
                    </Text>
                    <Text style={{ color: "#6B7280" }}> – </Text>
                    <Text style={{ color: "#6B7280" }}>
                      {b.break_end ? formatTime(b.break_end) : "—"}
                    </Text>
                  </View>
                  <Text
                    style={{
                      marginTop: 4,
                      color: "#374151",
                      fontWeight: "600",
                    }}
                  >
                    {b.status === "active"
                      ? "Running…"
                      : formatDuration(b.total_duration)}
                  </Text>
                </View>
              ))}
            </View>
          )
        ) : (
          <Text style={{ color: "#6B7280", marginTop: 8 }}>
            Hidden. Tap "Show" to view today's breaks.
          </Text>
        )}
      </View>
    </View>
  );
}
