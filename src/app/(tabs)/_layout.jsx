import { Tabs, router } from "expo-router";
import { useEffect, useState } from "react";
import { View, Text } from "react-native";
import {
  Briefcase,
  Calendar,
  Camera,
  Settings,
  Home as HomeIcon,
} from "lucide-react-native";
import { useQuery } from "@tanstack/react-query";
import { useLocationTracking } from "@/hooks/useLocationTracking";
import SwitchViewControl from "@/components/SwitchViewControl";
import useBranding from "@/utils/useBranding";

export default function TabLayout() {
  const [checked, setChecked] = useState(false);
  const { accent } = useBranding();

  useEffect(() => {
    let isMounted = true;
    const checkRole = async () => {
      try {
        const res = await fetch("/api/user");
        const j = await res.json();
        if (res.ok && j.role === "customer") {
          router.replace("/customer");
          return;
        }
      } catch (e) {
        console.error("Failed to check role for tabs", e);
      } finally {
        if (isMounted) setChecked(true);
      }
    };
    checkRole();
    return () => {
      isMounted = false;
    };
  }, []);

  // Track work-day status to drive GPS
  const workStatusQuery = useQuery({
    queryKey: ["work-status"],
    queryFn: async () => {
      const res = await fetch("/api/work-sessions");
      if (!res.ok) throw new Error("Failed to load work status");
      return res.json();
    },
    refetchInterval: 15_000,
  });

  const isClockedIn = !!workStatusQuery.data?.isClockedIn;

  // Mount global location tracking for the work day (starts on Clock In, stops on Clock Out)
  useLocationTracking(null, isClockedIn);

  // Render nothing while deciding (prevents a brief flash of tabs for customers)
  if (!checked) return null;

  // Tiny GPS badge for header
  const GPSBadge = () => (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: isClockedIn ? "#DCFCE7" : "#F3F4F6",
        borderWidth: 1,
        borderColor: isClockedIn ? "#16A34A" : "#E5E7EB",
      }}
    >
      <Text
        style={{
          color: isClockedIn ? "#166534" : "#6B7280",
          fontSize: 12,
          fontWeight: "600",
        }}
      >
        {isClockedIn ? "GPS On" : "GPS Off"}
      </Text>
    </View>
  );

  return (
    <Tabs
      screenOptions={{
        headerShown: true,
        headerRight: () => <GPSBadge />,
        headerLeft: () => <SwitchViewControl />,
        headerStyle: {
          backgroundColor: "#fff",
        },
        headerTitleStyle: {
          color: "#111827",
        },
        tabBarStyle: {
          backgroundColor: "#fff",
          borderTopWidth: 1,
          borderColor: "#E5E7EB",
          paddingTop: 4,
        },
        tabBarActiveTintColor: accent,
        tabBarInactiveTintColor: "#6B6B6B",
        tabBarLabelStyle: {
          fontSize: 12,
        },
      }}
    >
      {/* Home tab */}
      <Tabs.Screen
        name="home"
        options={{
          title: "Home",
          tabBarIcon: ({ color, size }) => <HomeIcon color={color} size={24} />,
        }}
      />
      {/* Jobs tab */}
      <Tabs.Screen
        name="index"
        options={{
          title: "Jobs",
          tabBarIcon: ({ color, size }) => (
            <Briefcase color={color} size={24} />
          ),
        }}
      />
      {/* Schedule tab */}
      <Tabs.Screen
        name="schedule"
        options={{
          title: "Schedule",
          tabBarIcon: ({ color, size }) => <Calendar color={color} size={24} />,
        }}
      />
      {/* Photos tab */}
      <Tabs.Screen
        name="photos"
        options={{
          title: "Photos",
          tabBarIcon: ({ color, size }) => <Camera color={color} size={24} />,
        }}
      />
      {/* Settings tab */}
      <Tabs.Screen
        name="settings"
        options={{
          title: "Settings",
          tabBarIcon: ({ color, size }) => <Settings color={color} size={24} />,
        }}
      />
      {/* Hidden job details route */}
      <Tabs.Screen
        name="job/[id]"
        options={{
          href: null,
        }}
      />
    </Tabs>
  );
}
