import { Redirect } from "expo-router";
import StartupLoadingScreen from "@/components/StartupLoadingScreen";
import { useAuth } from "@/utils/auth/useAuth";
import { getDefaultStaffHref, isStaffRole } from "@/utils/staffAccess";
import { useVisibleStaffTabs } from "@/utils/useVisibleStaffTabs";

export default function HomeScreen() {
  const { isReady, isAuthenticated, user } = useAuth();
  const visible = useVisibleStaffTabs();

  if (!isReady) {
    // vc16: same branded startup loading screen as the root layout (normally not reached, because the
    // root layout holds this route until the session is ready).
    return <StartupLoadingScreen />;
  }

  if (!isAuthenticated) {
    return <Redirect href="/sign-in" />;
  }

  if (!isStaffRole(user?.role)) {
    return <Redirect href="/sign-in-required" />;
  }

  return <Redirect href={getDefaultStaffHref(visible)} />;
}
