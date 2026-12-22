import { View, Text, TouchableOpacity } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router } from "expo-router";
import { ArrowLeft, Play, Square } from "lucide-react-native";
import { BLEND, FONT_FAMILY } from "@/constants/brand";
import useBranding from "@/utils/useBranding";
import { headerColor } from "@/theme/brand";
import { useBrandFont } from "@/theme/fonts";

// vc17: while the job is being worked the top PRISM+ tab bar is hidden (job/[id] headerShown: false),
// so this header owns the top of the screen and applies the status-bar inset exactly once.
// Otherwise it sits below the visible tab bar and adds no inset.
export const JOB_HEADER_BACK_SIZE = 44;

export function JobHeader({ job, formattedTime, isTimerActive, currentTime, topHeaderHidden = false }) {
  const insets = useSafeAreaInsets();
  const { header } = useBranding();
  const heading = useBrandFont(FONT_FAMILY.headingBold);
  const body = useBrandFont(FONT_FAMILY.bodySemiBold);

  const formatCurrentTime = (date) => {
    if (!date) return "";
    return date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  };

  const statusLabel = isTimerActive ? "Live" : "Paused";
  const timeLabel = formattedTime || "0:00";

  return (
    <View
      testID="job-header"
      style={{
        backgroundColor: headerColor(header),
        // Top PRISM+ bar hidden (job being worked): this header is under the status bar, so apply
        // the top inset exactly once. Top bar visible: it already covers the status bar, so only a
        // compact gap. Never both.
        paddingTop: topHeaderHidden ? insets.top + 4 : 6,
        paddingBottom: 6,
        paddingHorizontal: 8,
      }}
    >
      {/* Row 1: back button + full job title. The client-name subtitle that used to sit under the
          title is gone: it repeated the JobInfo card and its line was clipped to a sliver. */}
      <View
        testID="job-header-title-row"
        style={{ flexDirection: "row", alignItems: "center" }}
      >
        <TouchableOpacity
          testID="job-header-back"
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
          hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
          style={{
            width: JOB_HEADER_BACK_SIZE,
            height: JOB_HEADER_BACK_SIZE,
            alignItems: "center",
            justifyContent: "center",
            marginRight: 4,
          }}
        >
          <ArrowLeft size={24} color="#fff" />
        </TouchableOpacity>
        <Text
          testID="job-header-title"
          accessibilityRole="header"
          numberOfLines={2}
          style={[
            {
              flex: 1,
              fontSize: 18,
              // Explicit line height so Poppins ascenders/descenders are never clipped.
              lineHeight: 24,
              fontWeight: "bold",
              color: "#fff",
              paddingRight: 8,
            },
            heading,
          ]}
        >
          {job?.title}
        </Text>
      </View>

      {/* Row 2: ultra-compact single-line timer strip (JOB TIME + status on the left, current time
          on the right). */}
      <View
        testID="job-header-timer-strip"
        style={{
          marginTop: 4,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          backgroundColor: BLEND.headerRaised,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: isTimerActive ? BLEND.primary : BLEND.headerBorder,
          paddingVertical: 4,
          paddingHorizontal: 10,
          marginHorizontal: 4,
          minHeight: 34,
        }}
      >
        <View
          accessible
          accessibilityLabel={`Job time ${timeLabel}, ${statusLabel}`}
          style={{ flexDirection: "row", alignItems: "center", flexShrink: 1 }}
        >
          {isTimerActive ? (
            <Square size={14} color="#FFFFFF" fill="#FFFFFF" />
          ) : (
            <Play size={14} color="#FFFFFF" />
          )}
          <Text
            numberOfLines={1}
            style={[
              {
                fontSize: 12,
                color: BLEND.onHeaderMuted,
                fontWeight: "600",
                marginLeft: 6,
                marginRight: 8,
              },
              body,
            ]}
          >
            JOB TIME:
          </Text>
          <Text
            testID="job-header-job-time"
            numberOfLines={1}
            style={{
              fontSize: 18,
              lineHeight: 24,
              fontWeight: "800",
              color: "#FFFFFF",
              fontVariant: ["tabular-nums"],
              letterSpacing: 1,
            }}
          >
            {timeLabel}
          </Text>
          <View
            style={{
              marginLeft: 10,
              paddingHorizontal: 8,
              paddingVertical: 2,
              backgroundColor: isTimerActive ? BLEND.primary : "#6B7280",
              borderRadius: 12,
            }}
          >
            <Text
              testID="job-header-status"
              numberOfLines={1}
              style={{
                fontSize: 10,
                lineHeight: 14,
                color: "#FFFFFF",
                fontWeight: "700",
                textTransform: "uppercase",
              }}
            >
              {statusLabel}
            </Text>
          </View>
        </View>

        <Text
          testID="job-header-current-time"
          numberOfLines={1}
          accessibilityLabel={`Current time ${formatCurrentTime(currentTime)}`}
          style={[
            {
              fontSize: 14,
              lineHeight: 20,
              color: "#FFFFFF",
              fontWeight: "700",
              fontVariant: ["tabular-nums"],
              marginLeft: 8,
            },
            body,
          ]}
        >
          {formatCurrentTime(currentTime)}
        </Text>
      </View>
    </View>
  );
}
