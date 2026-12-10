import { View, ActivityIndicator } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useUser } from "@/utils/useUser";
import { useWorkStatus } from "@/hooks/useWorkStatus";
import { useJobs } from "@/hooks/useJobs";
import { Header } from "@/components/JobsScreen/Header";
import { JobsList } from "@/components/JobsScreen/JobsList";
import useBranding from "@/utils/useBranding";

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
  } = useJobs(user);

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
          <ActivityIndicator size="large" color={accent} />
        </View>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: "#F9FAFB" }}>
      <StatusBar style="dark" />

      <Header userName={user?.name} insets={insets} />

      <JobsList
        jobs={jobs}
        refreshing={refreshing || workStatusQuery.isFetching}
        onRefresh={onRefresh}
        insets={insets}
        accent={accent}
        hasMore={hasMore}
        onLoadMore={loadMore}
        loadingMore={loadingMore}
      />
    </View>
  );
}
