import { View, Text, TouchableOpacity } from "react-native";
import {
  Clock as ClockIcon,
  Power,
  Utensils,
  Coffee,
} from "lucide-react-native";
import { FONT_FAMILY } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";
import { useLiveTicker } from "@/hooks/useLiveTicker";
import {
  liveHoursWorkedSeconds,
  liveBreakSeconds,
  liveLunchSeconds,
  formatLiveDuration,
} from "@/utils/liveWorkTimers";

// vc16: steady-width digits so the per-second counters do not jitter horizontally.
const TIMER_TEXT = { fontVariant: ["tabular-nums"] };

export function DashboardCard({
  isClockedIn,
  timeToday,
  lunchToday,
  restToday,
  jobsCount,
  lunchActive,
  breakActive,
  clockMutation,
  lunchMutation,
  breakMutation,
  workSession,
  workSessionFetchedAt,
}) {
  const heading = useBrandFont(FONT_FAMILY.heading);
  const buttonFont = useBrandFont(FONT_FAMILY.button);
  // vc16: one shared 1 s ticker drives the wall clock, Hours Today, Lunch and Break, so they stay in sync.
  // It pauses while the screen is blurred or the app is in the background and re-syncs on return.
  const { now: nowMs } = useLiveTicker();
  const now = new Date(nowMs);
  const sessionReady = !!workSession && Number(workSessionFetchedAt) > 0;
  const hoursText = sessionReady
    ? formatLiveDuration(liveHoursWorkedSeconds(workSession, workSessionFetchedAt, nowMs))
    : timeToday;
  const lunchText = sessionReady
    ? formatLiveDuration(liveLunchSeconds(workSession, workSessionFetchedAt, nowMs))
    : lunchToday;
  const breakText = sessionReady
    ? formatLiveDuration(liveBreakSeconds(workSession, workSessionFetchedAt, nowMs))
    : restToday;

  return (
    // Move card down below the header instead of overlapping it
    <View style={{ paddingHorizontal: 16, marginTop: 16 }}>
      <View
        style={{
          backgroundColor: "#FFFFFF",
          borderRadius: 16,
          padding: 16,
          borderWidth: 1,
          borderColor: "#E5E7EB",
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.1,
          shadowRadius: 8,
          elevation: 3,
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
            <ClockIcon size={20} color={isClockedIn ? "#10B981" : "#6B7280"} />
            <Text
              style={[{
                marginLeft: 8,
                color: "#374151",
                fontSize: 16,
                fontWeight: "700",
              }, heading]}
            >
              {now.toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })}
            </Text>
          </View>

          <TouchableOpacity
            onPress={() =>
              clockMutation.mutate(isClockedIn ? "clock_out" : "clock_in")
            }
            disabled={clockMutation.isPending}
            style={{
              backgroundColor: isClockedIn ? "#EF4444" : "#10B981",
              paddingVertical: 10,
              paddingHorizontal: 14,
              borderRadius: 10,
              flexDirection: "row",
              alignItems: "center",
              opacity: clockMutation.isPending ? 0.7 : 1,
            }}
          >
            <Power size={16} color="#FFFFFF" />
            <Text
              style={[{ color: "#FFFFFF", fontWeight: "700", marginLeft: 8 }, buttonFont]}
            >
              {isClockedIn ? "Clock Out" : "Clock In"}
            </Text>
          </TouchableOpacity>
        </View>

        <View
          style={{
            flexDirection: "row",
            marginTop: 12,
            justifyContent: "space-between",
          }}
        >
          <View>
            <Text style={{ fontSize: 12, color: "#6B7280" }}>Hours Today</Text>
            <Text
              style={[{
                fontSize: 18,
                fontWeight: "800",
                color: "#111827",
                marginTop: 2,
              }, TIMER_TEXT]}
            >
              {hoursText}
            </Text>
          </View>
          <View>
            <Text style={{ fontSize: 12, color: "#6B7280" }}>Lunch</Text>
            <Text
              style={[{
                fontSize: 18,
                fontWeight: "800",
                color: "#111827",
                marginTop: 2,
              }, TIMER_TEXT]}
            >
              {lunchText}
            </Text>
          </View>
          <View>
            <Text style={{ fontSize: 12, color: "#6B7280" }}>Break</Text>
            <Text
              style={[{
                fontSize: 18,
                fontWeight: "800",
                color: "#111827",
                marginTop: 2,
              }, TIMER_TEXT]}
            >
              {breakText}
            </Text>
          </View>
          <View>
            <Text style={{ fontSize: 12, color: "#6B7280" }}>
              Jobs Assigned
            </Text>
            <Text
              style={{
                fontSize: 18,
                fontWeight: "800",
                color: "#111827",
                marginTop: 2,
              }}
            >
              {jobsCount}
            </Text>
          </View>
        </View>

        {/* Lunch & Break controls */}
        <View style={{ flexDirection: "row", marginTop: 12, gap: 8 }}>
          <TouchableOpacity
            onPress={() => lunchMutation.mutate("start_lunch")}
            disabled={!isClockedIn || lunchActive || lunchMutation.isLoading}
            style={{
              flex: 1,
              backgroundColor:
                !isClockedIn || lunchActive ? "#E5E7EB" : "#F59E0B",
              paddingVertical: 10,
              borderRadius: 10,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Utensils
              size={16}
              color={!isClockedIn || lunchActive ? "#9CA3AF" : "#FFFFFF"}
            />
            <Text
              style={{
                marginLeft: 8,
                color: !isClockedIn || lunchActive ? "#9CA3AF" : "#FFFFFF",
                fontWeight: "700",
              }}
            >
              Start Lunch
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => lunchMutation.mutate("end_lunch")}
            disabled={!lunchActive || lunchMutation.isLoading}
            style={{
              flex: 1,
              backgroundColor: lunchActive ? "#10B981" : "#E5E7EB",
              paddingVertical: 10,
              borderRadius: 10,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Utensils size={16} color={lunchActive ? "#FFFFFF" : "#9CA3AF"} />
            <Text
              style={{
                marginLeft: 8,
                color: lunchActive ? "#FFFFFF" : "#9CA3AF",
                fontWeight: "700",
              }}
            >
              End Lunch
            </Text>
          </TouchableOpacity>
        </View>

        <View style={{ flexDirection: "row", marginTop: 8, gap: 8 }}>
          <TouchableOpacity
            onPress={() => breakMutation.mutate("start_break")}
            disabled={!isClockedIn || breakActive || breakMutation.isLoading}
            style={{
              flex: 1,
              backgroundColor:
                !isClockedIn || breakActive ? "#E5E7EB" : "#6B7280",
              paddingVertical: 10,
              borderRadius: 10,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Coffee
              size={16}
              color={!isClockedIn || breakActive ? "#9CA3AF" : "#FFFFFF"}
            />
            <Text
              style={{
                marginLeft: 8,
                color: !isClockedIn || breakActive ? "#9CA3AF" : "#FFFFFF",
                fontWeight: "700",
              }}
            >
              Start Break
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => breakMutation.mutate("end_break")}
            disabled={!breakActive || breakMutation.isLoading}
            style={{
              flex: 1,
              backgroundColor: breakActive ? "#10B981" : "#E5E7EB",
              paddingVertical: 10,
              borderRadius: 10,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Coffee size={16} color={breakActive ? "#FFFFFF" : "#9CA3AF"} />
            <Text
              style={{
                marginLeft: 8,
                color: breakActive ? "#FFFFFF" : "#9CA3AF",
                fontWeight: "700",
              }}
            >
              End Break
            </Text>
          </TouchableOpacity>
        </View>

        {(clockMutation.isError ||
          lunchMutation.isError ||
          breakMutation.isError) && (
          <Text style={{ color: "#EF4444", marginTop: 8 }}>
            {clockMutation.error?.message ||
              lunchMutation.error?.message ||
              breakMutation.error?.message ||
              "Failed to update status"}
          </Text>
        )}
      </View>
    </View>
  );
}
