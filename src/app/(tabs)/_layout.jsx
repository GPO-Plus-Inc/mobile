import { Tabs, router } from "expo-router";
import { v1 } from "@/api/v1";
import { useEffect } from "react";
import { View, Text } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Briefcase,
  Calendar,
  Camera,
  Home as HomeIcon,
  ScanLine,
  Handshake,
} from "lucide-react-native";
import { useQuery } from "@tanstack/react-query";
import { useLocationTracking } from "@/hooks/useLocationTracking";
import SwitchViewControl from "@/components/SwitchViewControl";
import useBranding from "@/utils/useBranding";
import { useAuthStore } from "@/utils/auth/store";
import { useVisibleStaffTabs } from "@/utils/useVisibleStaffTabs";
import { BLEND, FONT_FAMILY } from "@/constants/brand";
import { headerColor, primaryColor } from "@/theme/brand";
import { useBrandFont } from "@/theme/fonts";
import { BrandMark } from "@/components/BrandMark";
import { BetaBadge } from "@/components/BetaBadge";
import { useJobBreadcrumb } from "@/utils/jobBreadcrumb";
import { useWorkingJobHeaderHidden } from "@/utils/workingJobHeader";
import { getTabHrefOption, isStaffRole } from "@/utils/staffAccess";
import { useRoleCapabilities } from "@/utils/useRoleCapabilities";
import { queryClockStatus, CLOCK_IN } from "@/utils/workSession";
import { AppUpdateProvider } from "@/hooks/useAppUpdateCheck";
import { AppUpdateScreenLayout, SettingsTabIcon } from "@/components/AppUpdate";

// MQA-9: content height of the bottom tab bar (icon + full label), excluding the bottom inset.
export const TAB_BAR_CONTENT_HEIGHT = 64;

// vc14 item 2: the individual Job screen top bar shows the PRISM+ mark followed by the job label
// (job number or title, "Job" while loading) instead of the route name "job/[id]".
export function JobBreadcrumbTitle() {
  const label = useJobBreadcrumb();
  const heading = useBrandFont(FONT_FAMILY.heading);
  return (
    <View
      testID="job-breadcrumb"
      style={{ flexDirection: "row", alignItems: "center", maxWidth: "100%" }}
    >
      <BrandMark size={20} />
      <Text
        testID="job-breadcrumb-label"
        numberOfLines={1}
        accessibilityRole="header"
        style={[
          {
            color: BLEND.onHeader,
            fontSize: 16,
            fontWeight: "600",
            marginLeft: 10,
            flexShrink: 1,
          },
          heading,
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

// vc21 (Bryan): the Home top bar shows the PRISM+ mark followed by the understated BETA pill.
// Only the Home tab uses this title; the job screen keeps its own breadcrumb title unchanged.
export function HomeHeaderTitle() {
  return (
    <View
      testID="home-header-brand"
      style={{ flexDirection: "row", alignItems: "center", maxWidth: "100%" }}
    >
      <BrandMark size={20} />
      <BetaBadge testID="home-beta-badge" />
    </View>
  );
}

export default function TabLayout() {
  const { accent, header } = useBranding();
  // GRO-58 Blend: dark top bar with the PRISM+ mark; active tab in the accessible dark teal
  // (an organization accent_color still wins).
  const heading = useBrandFont(FONT_FAMILY.heading);
  const tabFont = useBrandFont(FONT_FAMILY.tab);
  const isReady = useAuthStore((s) => s.isReady);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const visible = useVisibleStaffTabs();
  const caps = useRoleCapabilities();
  const insets = useSafeAreaInsets();
  // vc17: hidden only while the open job is being worked (in progress / paused after Start Job).
  const workingJobHeaderHidden = useWorkingJobHeaderHidden();

  useEffect(() => {
    if (!isReady) return;
    if (!isAuthenticated || !isStaffRole(user?.role)) {
      router.replace("/sign-in-required");
    }
  }, [isReady, isAuthenticated, user]);

  const workStatusQuery = useQuery({
    queryKey: ["work-status"],
    queryFn: async () => {
      const res = await v1.getWorkStatus();
      if (!res.ok) throw new Error("Failed to load work status");
      return res.data;
    },
    enabled: isAuthenticated && isStaffRole(user?.role) && caps.clockInOut,
    refetchInterval: 15_000,
  });

  const isClockedIn = queryClockStatus(workStatusQuery) === CLOCK_IN;
  // GPS only for roles the API lets report location (tracking.report); never for view-only roles.
  const { isTracking: gpsCollecting } = useLocationTracking(null, isClockedIn && caps.gpsTracking);

  if (!isReady || !isAuthenticated || !isStaffRole(user?.role)) {
    return null;
  }

  // Gate B F-3: "GPS On" means location is being collected (a watch or the background task is running),
  // not just "clocked in". With location declined or still starting, it says "GPS Off".
  const gpsOn = isClockedIn && gpsCollecting;
  const GPSBadge = () => (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: gpsOn ? "#DCFCE7" : "#F3F4F6",
        borderWidth: 1,
        borderColor: gpsOn ? "#16A34A" : "#E5E7EB",
      }}
    >
      <Text
        style={{
          color: gpsOn ? "#166534" : "#6B7280",
          fontSize: 12,
          fontWeight: "600",
        }}
      >
        {gpsOn ? "GPS On" : "GPS Off"}
      </Text>
    </View>
  );

  return (
    // vc15: shared Android update state (banner + Settings tab badge + Settings App Update card).
    <AppUpdateProvider>
    <Tabs
      screenLayout={AppUpdateScreenLayout}
      screenOptions={{
        headerShown: true,
        headerRight: caps.gpsTracking ? () => <GPSBadge /> : undefined,
        headerLeft: () => <SwitchViewControl />,
        headerStyle: {
          backgroundColor: headerColor(header),
        },
        headerTitleStyle: {
          color: BLEND.onHeader,
          ...heading,
        },
        headerTintColor: BLEND.onHeader,
        headerTitle: () => <BrandMark size={20} />,
        tabBarStyle: {
          backgroundColor: BLEND.card,
          borderTopWidth: 1,
          borderColor: "#E5E7EB",
          paddingTop: 4,
          // MQA-9: the default bar is 49dp tall. With 5dp item padding, a 28dp icon and a 12sp label
          // (plus Android font padding) the bottom of every label was clipped. Give the bar room for
          // icon + label, on top of the system navigation inset.
          height: TAB_BAR_CONTENT_HEIGHT + insets.bottom,
        },
        tabBarAllowFontScaling: false,
        tabBarLabelStyle: {
          ...tabFont,
          fontSize: 12,
          lineHeight: 16,
          includeFontPadding: false,
          marginBottom: 2,
        },
        tabBarActiveTintColor: primaryColor(accent),
        tabBarInactiveTintColor: "#6B6B6B",
      }}
    >
      <Tabs.Screen
        name="home"
        options={{
          title: "Home",
          // vc21: BETA pill beside the PRISM+ mark on Home only.
          headerTitle: () => <HomeHeaderTitle />,
          href: getTabHrefOption(visible, "home"),
          tabBarIcon: ({ color, size }) => <HomeIcon color={color} size={24} />,
        }}
      />
      <Tabs.Screen
        name="index"
        options={{
          title: "Jobs",
          href: getTabHrefOption(visible, "jobs"),
          tabBarIcon: ({ color, size }) => (
            <Briefcase color={color} size={24} />
          ),
        }}
      />
      <Tabs.Screen
        name="schedule"
        options={{
          title: "Schedule",
          href: null,
          tabBarIcon: ({ color, size }) => <Calendar color={color} size={24} />,
        }}
      />
      <Tabs.Screen
        name="photos"
        options={{
          title: "Photos",
          href: getTabHrefOption(visible, "photos"),
          tabBarIcon: ({ color, size }) => <Camera color={color} size={24} />,
        }}
      />
      <Tabs.Screen
        name="sales"
        options={{
          title: "Sales",
          href: getTabHrefOption(visible, "sales"),
          tabBarIcon: ({ color, size }) => (
            <Handshake color={color} size={24} />
          ),
        }}
      />
      <Tabs.Screen
        name="scanner"
        options={{
          title: "Scanner",
          href: getTabHrefOption(visible, "scanner"),
          tabBarIcon: ({ color, size }) => <ScanLine color={color} size={24} />,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: "Settings",
          href: getTabHrefOption(visible, "settings"),
          tabBarIcon: ({ color }) => <SettingsTabIcon color={color} />,
        }}
      />
      <Tabs.Screen
        name="job/[id]"
        options={{
          href: null,
          // vc17 (Bryan): hide the top PRISM+ bar while the job is being worked (Start Job ->
          // in progress / paused) for maximum usable space; shown before Start and once completed.
          // The job screen resets the flag on blur / unmount, so it never leaks to other screens.
          headerShown: !workingJobHeaderHidden,
          // vc14 item 2: never fall back to the route name "job/[id]" as the title.
          title: "Job",
          headerTitle: () => <JobBreadcrumbTitle />,
        }}
      />
      {/* MQA-9: (tabs)/jobs.jsx is a second copy of the jobs list that is not the Jobs tab (that is
          "index"). Left undeclared, Expo Router adds it as an extra tab labelled "Jobs" after Settings. */}
      <Tabs.Screen
        name="jobs"
        options={{
          href: null,
        }}
      />
    </Tabs>
    </AppUpdateProvider>
  );
}
