import { Tabs } from "expo-router";
import { StatusBar } from "expo-status-bar";
import {
  Home,
  FileText,
  MessageCircle,
  ClipboardList,
  User,
} from "lucide-react-native";
import { useEffect } from "react";
// TODO(push): expo-notifications was removed from package.json (it added POST_NOTIFICATIONS,
// RECEIVE_BOOT_COMPLETED and firebase-messaging). This legacy customer layout is not routed or
// bundled; re-add the package (and decide those permissions) when push ships.
import * as Notifications from "expo-notifications";
import { Platform, View, Text } from "react-native";
import { useAuth } from "@/utils/auth/useAuth";
import SwitchViewControl from "@/components/SwitchViewControl";
import { useLocalSearchParams } from "expo-router";
import useBranding from "@/utils/useBranding";

export default function CustomerTabLayout() {
  const { auth, isReady } = useAuth();
  const { demo: demoParam } = useLocalSearchParams();
  const isDemo =
    String(demoParam || "").toLowerCase() === "1" ||
    String(demoParam || "").toLowerCase() === "true";

  const { accent } = useBranding();

  useEffect(() => {
    // Register push token for customers
    async function register() {
      try {
        if (!isReady || !auth) return;
        if (Platform.OS === "android") {
          await Notifications.setNotificationChannelAsync("default", {
            name: "default",
            importance: Notifications.AndroidImportance.MAX,
          });
        }
        const { status } = await Notifications.getPermissionsAsync();
        let finalStatus = status;
        if (status !== "granted") {
          const req = await Notifications.requestPermissionsAsync();
          finalStatus = req.status;
        }
        if (finalStatus !== "granted") return;
        const token = (await Notifications.getExpoPushTokenAsync()).data;
        await fetch("/api/customer/push-token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
      } catch (e) {
        console.error("Failed to register push token", e);
      }
    }
    register();
  }, [auth, isReady]);

  // Simple right header with optional Demo badge
  const HeaderRight = () => (
    <View style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
      {isDemo ? (
        <View
          style={{
            backgroundColor: "#EFF6FF",
            borderColor: "#BFDBFE",
            borderWidth: 1,
            paddingHorizontal: 8,
            paddingVertical: 2,
            borderRadius: 999,
          }}
        >
          <Text style={{ color: "#1D4ED8", fontSize: 12, fontWeight: "700" }}>
            Demo
          </Text>
        </View>
      ) : (
        <Text style={{ color: "#6B7280", fontSize: 12 }}></Text>
      )}
    </View>
  );

  return (
    <>
      <StatusBar style="dark" />
      <Tabs
        screenOptions={{
          headerShown: true,
          headerLeft: () => <SwitchViewControl />,
          headerRight: () => <HeaderRight />,
          headerStyle: { backgroundColor: "#fff" },
          headerTitleStyle: { color: "#111827" },
          tabBarActiveTintColor: accent,
          tabBarInactiveTintColor: "#6B7280",
          tabBarStyle: {
            backgroundColor: "#fff",
            borderTopWidth: 1,
            borderColor: "#E5E7EB",
          },
          tabBarLabelStyle: { fontSize: 12 },
        }}
      >
        <Tabs.Screen
          name="home"
          options={{
            title: "Home",
            tabBarIcon: ({ color }) => <Home size={22} color={color} />,
          }}
        />
        <Tabs.Screen
          name="requests"
          options={{
            title: "Request",
            tabBarIcon: ({ color }) => (
              <ClipboardList size={22} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="reports"
          options={{
            title: "Reports",
            tabBarIcon: ({ color }) => <FileText size={22} color={color} />,
          }}
        />
        <Tabs.Screen
          name="invoices"
          options={{
            title: "Invoices",
            tabBarIcon: ({ color }) => <FileText size={22} color={color} />,
          }}
        />
        <Tabs.Screen
          name="chat"
          options={{
            title: "Chat",
            tabBarIcon: ({ color }) => (
              <MessageCircle size={22} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{
            title: "Profile",
            tabBarIcon: ({ color }) => <User size={22} color={color} />,
          }}
        />
        {/* hidden route for Upload Photos */}
        <Tabs.Screen name="upload" options={{ href: null }} />
      </Tabs>
    </>
  );
}
