import { View, Text, TouchableOpacity } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router } from "expo-router";
import { ArrowLeft, Clock, Play, Square } from "lucide-react-native";
import { BLEND, FONT_FAMILY } from "@/constants/brand";
import useBranding from "@/utils/useBranding";
import { headerColor } from "@/theme/brand";
import { useBrandFont } from "@/theme/fonts";
import { BrandMark } from "@/components/BrandMark";

export function JobHeader({ job, formattedTime, isTimerActive, currentTime }) {
  const insets = useSafeAreaInsets();
  const { header } = useBranding();
  const heading = useBrandFont(FONT_FAMILY.headingBold);
  const body = useBrandFont(FONT_FAMILY.body);

  const formatCurrentTime = (date) => {
    if (!date) return "";
    return date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  };

  return (
    <View
      style={{
        backgroundColor: headerColor(header),
        paddingTop: insets.top,
        paddingBottom: 16,
        paddingHorizontal: 20,
      }}
    >
      <View
        style={{ flexDirection: "row", alignItems: "center", marginTop: 16 }}
      >
        <TouchableOpacity
          onPress={() => router.back()}
          style={{ marginRight: 16 }}
        >
          <ArrowLeft size={24} color="#fff" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <BrandMark size={14} style={{ marginBottom: 4 }} />
          <Text style={[{ fontSize: 18, fontWeight: "bold", color: "#fff" }, heading]}>
            {job.title}
          </Text>
          <Text style={[{ fontSize: 14, color: BLEND.onHeaderMuted, marginTop: 2 }, body]}>
            {job.client_name}
          </Text>
        </View>
      </View>

      {/* Persistent Timer Display */}
      <View
        style={{
          marginTop: 16,
          backgroundColor: BLEND.headerRaised,
          borderRadius: 12,
          padding: 16,
          borderWidth: 1,
          borderColor: isTimerActive ? BLEND.primary : BLEND.headerBorder,
        }}
      >
        {/* Current Time */}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 12,
          }}
        >
          <Text
            style={{
              fontSize: 14,
              color: BLEND.onHeaderMuted,
              fontWeight: "500",
            }}
          >
            Current Time
          </Text>
          <Text
            style={{
              fontSize: 16,
              color: "#FFFFFF",
              fontWeight: "700",
              fontVariant: ["tabular-nums"],
            }}
          >
            {formatCurrentTime(currentTime)}
          </Text>
        </View>

        {/* Job Timer */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: isTimerActive ? BLEND.header : BLEND.primary,
            borderRadius: 8,
            paddingVertical: 12,
            paddingHorizontal: 16,
          }}
        >
          {isTimerActive ? (
            <Square size={16} color="#FFFFFF" fill="#FFFFFF" />
          ) : (
            <Play size={16} color="#FFFFFF" />
          )}

          <Text
            style={{
              fontSize: 12,
              color: BLEND.onHeaderMuted,
              fontWeight: "600",
              marginLeft: 8,
              marginRight: 16,
            }}
          >
            JOB TIME:
          </Text>

          <Text
            style={{
              fontSize: 24,
              fontWeight: "800",
              color: "#FFFFFF",
              fontVariant: ["tabular-nums"],
              letterSpacing: 1,
            }}
          >
            {formattedTime || "0:00"}
          </Text>

          <View
            style={{
              marginLeft: 12,
              paddingHorizontal: 8,
              paddingVertical: 4,
              backgroundColor: isTimerActive ? "#10B981" : "#6B7280",
              borderRadius: 12,
            }}
          >
            <Text
              style={{
                fontSize: 10,
                color: "#FFFFFF",
                fontWeight: "700",
                textTransform: "uppercase",
              }}
            >
              {isTimerActive ? "LIVE" : "PAUSED"}
            </Text>
          </View>
        </View>

        {isTimerActive && (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              marginTop: 8,
            }}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: "#10B981",
                marginRight: 6,
              }}
            />
            <Text
              style={{
                fontSize: 11,
                color: BLEND.onHeaderMuted,
                fontStyle: "italic",
              }}
            >
              GPS tracking and activity logging active
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}
