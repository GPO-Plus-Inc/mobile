import { Redirect } from "expo-router";
import { View, ActivityIndicator } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useAuth } from "@/utils/auth/useAuth";
import useBranding from "@/utils/useBranding";
import { headerColor } from "@/theme/brand";
import { getDefaultStaffHref, isStaffRole } from "@/utils/staffAccess";
import { useVisibleStaffTabs } from "@/utils/useVisibleStaffTabs";

export default function HomeScreen() {
  const insets = useSafeAreaInsets();
  const { isReady, isAuthenticated, user } = useAuth();
  const { header } = useBranding();
  const visible = useVisibleStaffTabs();

  if (!isReady) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: headerColor(header),
          paddingTop: insets.top,
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        <StatusBar style="light" />
        <ActivityIndicator size="large" color="#fff" />
      </View>
    );
  }

  if (!isAuthenticated) {
    return <Redirect href="/sign-in" />;
  }

  if (!isStaffRole(user?.role)) {
    return <Redirect href="/sign-in-required" />;
  }

  return <Redirect href={getDefaultStaffHref(visible)} />;
}
