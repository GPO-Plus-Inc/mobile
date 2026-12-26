import { View, ActivityIndicator } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useUser } from "@/utils/useUser";
import { useWorkStatus } from "@/hooks/useWorkStatus";
import { useCallback } from "react";
import { useJobs } from "@/hooks/useJobs";
import { useCurrentDriverLocation } from "@/hooks/useCurrentDriverLocation";
import { Header } from "@/components/JobsScreen/Header";
import { JobsList } from "@/components/JobsScreen/JobsList";
import useBranding from "@/utils/useBranding";
import { accentColor, primaryColor } from "@/theme/brand";
import { OfflineBanner } from "@/components/OfflineBanner";
import { useIsOffline } from "@/hooks/useNetworkState";
import { usePendingSyncCount } from "@/hooks/usePendingSyncCount";

export default function JobsScreen() {
  const insets = useSafeAreaInsets();
  const { data: user, loading: userLoading } = useUser();
  const { accent } = useBranding();

  const { workStatusQuery } = useWorkStatus();

  const {
    jobs,
    loading,
    refreshing,
    onRefresh,
    loadMore,
    hasMore,
    loadingMore,
    lastUpdated,
    fromCache,
  } = useJobs(user);
  // vc21: read-only driver position for the "Nearest" pin. Never prompts for location permission.
  const { driverLocation, refreshDriverLocation } = useCurrentDriverLocation();
  const handleRefresh = useCallback(() => {
    refreshDriverLocation();
    return onRefresh();
  }, [refreshDriverLocation, onRefresh]);
  const offline = useIsOffline();
  const pendingCount = usePendingSyncCount();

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

  return (
    <View style={{ flex: 1, backgroundColor: "#F9FAFB" }}>
      <StatusBar style="light" />

      <Header userName={user?.name} insets={insets} />
      <OfflineBanner offline={offline} fromCache={fromCache} lastUpdated={lastUpdated} pendingCount={pendingCount} />

      <JobsList
        jobs={jobs}
        refreshing={refreshing || workStatusQuery.isFetching}
        onRefresh={handleRefresh}
        driverLocation={driverLocation}
        insets={insets}
        accent={primaryColor(accent)}
        hasMore={hasMore}
        onLoadMore={loadMore}
        loadingMore={loadingMore}
      />
    </View>
  );
}
