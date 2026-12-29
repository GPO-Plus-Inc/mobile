import { View, ActivityIndicator, ScrollView, Text } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useUser } from "@/utils/useUser";
import { useWorkStatus } from "@/hooks/useWorkStatus";
import { useJobs } from "@/hooks/useJobs";
import { useBreakHistory } from "@/hooks/useBreakHistory";
import { Header } from "@/components/JobsScreen/Header";
import { DashboardCard } from "@/components/JobsScreen/DashboardCard";
import { NextJobCard } from "@/components/JobsScreen/NextJobCard";
import { VehicleChecklistEntryCard } from "@/components/VehicleChecklist/VehicleChecklistEntryCard";
import { BreakHistoryCard } from "@/components/JobsScreen/BreakHistoryCard";
import useBranding from "@/utils/useBranding";
import { useRoleCapabilities } from "@/utils/useRoleCapabilities";
import { BLEND } from "@/constants/brand";
import { accentColor } from "@/theme/brand";

export default function MobileHome() {
  const insets = useSafeAreaInsets();
  const { data: user, loading: userLoading } = useUser();
  const { accent } = useBranding();
  const caps = useRoleCapabilities();

  const {
    workStatusQuery,
    clockMutation,
    lunchMutation,
    breakMutation,
    timeToday,
    lunchToday,
    restToday,
    isClockedIn,
    lunchActive,
    breakActive,
    breaksToday,
  } = useWorkStatus({ enabled: caps.clockInOut });

  const { jobs, loading, refreshing, onRefresh, nextJob } = useJobs(user);

  const { showBreakHistory, toggleBreakHistory } = useBreakHistory();

  const isBootLoading = userLoading || loading; // don't block on workStatusQuery

  if (isBootLoading) {
    return (
      <View
        style={{ flex: 1, backgroundColor: "#F9FAFB", paddingTop: insets.top }}
      >
        <StatusBar style="dark" />
        <View
          style={{ flex: 1, justifyContent: "center", alignItems: "center" }}
        >
          <ActivityIndicator size="large" color={accentColor(accent)} />
        </View>
      </View>
    );
  }

  const jobsForToday = jobs.filter((j) => {
    // naive check: compare local date string of scheduled_start
    try {
      const d = j.scheduled_start ? new Date(j.scheduled_start) : null;
      if (!d) return false;
      const today = new Date();
      return (
        d.getFullYear() === today.getFullYear() &&
        d.getMonth() === today.getMonth() &&
        d.getDate() === today.getDate()
      );
    } catch (e) {
      return false;
    }
  });
  const completedToday = jobsForToday.filter(
    (j) => (j.status || "").toLowerCase() === "completed",
  ).length;
  const totalToday = jobsForToday.length || 0;
  const pct = totalToday ? Math.round((completedToday / totalToday) * 100) : 0;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: "#F9FAFB" }}
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      refreshControl={undefined}
    >
      <StatusBar style="light" />

      <Header userName={user?.name} insets={insets} />

      {caps.clockInOut ? (
      <DashboardCard
        isClockedIn={isClockedIn}
        timeToday={timeToday}
        lunchToday={lunchToday}
        restToday={restToday}
        jobsCount={jobs.length}
        lunchActive={lunchActive}
        breakActive={breakActive}
        clockMutation={clockMutation}
        lunchMutation={lunchMutation}
        breakMutation={breakMutation}
        workSession={workStatusQuery.data}
        workSessionFetchedAt={workStatusQuery.dataUpdatedAt}
        loading={workStatusQuery.isLoading}
      />
      ) : (
        <View
          testID="view-only-summary"
          style={{
            marginHorizontal: 16,
            marginTop: 8,
            backgroundColor: "#fff",
            borderRadius: 12,
            borderWidth: 1,
            borderColor: "#E5E7EB",
            padding: 12,
          }}
        >
          <Text style={{ fontSize: 14, fontWeight: "700", color: "#111827" }}>
            View only
          </Text>
          <Text style={{ fontSize: 12, color: "#6B7280", marginTop: 4 }}>
            Your role can view jobs in this app. Clock-in, GPS and job updates are not available.
          </Text>
        </View>
      )}

      {/* Daily overview with simple progress bar graph */}
      <View
        style={{
          marginHorizontal: 16,
          marginTop: 8,
          backgroundColor: "#fff",
          borderRadius: 12,
          borderWidth: 1,
          borderColor: "#E5E7EB",
          padding: 12,
        }}
      >
        <Text
          style={{
            fontSize: 14,
            fontWeight: "700",
            color: "#111827",
            marginBottom: 6,
          }}
        >
          Today
        </Text>
        <Text style={{ fontSize: 12, color: "#6B7280", marginBottom: 8 }}>
          {completedToday} of {totalToday} jobs completed ({pct}%)
        </Text>
        <View
          style={{
            height: 10,
            backgroundColor: "#F3F4F6",
            borderRadius: 6,
            overflow: "hidden",
          }}
        >
          <View
            style={{ height: 10, width: `${pct}%`, backgroundColor: BLEND.primary }}
          />
        </View>
      </View>

      <NextJobCard nextJob={nextJob} />

      <VehicleChecklistEntryCard />

      {caps.clockInOut && (
        <BreakHistoryCard
          showBreakHistory={showBreakHistory}
          toggleBreakHistory={toggleBreakHistory}
          breaksToday={breaksToday}
        />
      )}
    </ScrollView>
  );
}
