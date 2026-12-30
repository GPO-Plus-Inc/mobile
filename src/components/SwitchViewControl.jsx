import { useState, useMemo } from "react";
import { View, Text, Pressable } from "react-native";
import { usePathname, router } from "expo-router";
import { useAuthStore } from "@/utils/auth/store";
import { normalizeRole } from "@/utils/staffAccess";
import { useVisibleStaffTabs } from "@/utils/useVisibleStaffTabs";

export default function SwitchViewControl() {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const user = useAuthStore((s) => s.user);
  const visible = useVisibleStaffTabs();
  const isAdmin = ["admin", "super admin"].includes(normalizeRole(user?.role));

  const currentView = useMemo(() => {
    if (!pathname) return "Technician";
    if (pathname.includes("/sales") || pathname.endsWith("/sales"))
      return "Sales";
    if (pathname.includes("/scanner")) return "Scanner";
    return "Technician";
  }, [pathname]);

  if (!isAdmin) return null;

  const go = (href) => {
    router.replace(href);
    setMenuOpen(false);
  };

  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <Pressable
        onPress={() => setMenuOpen((s) => !s)}
        style={{
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: "#E5E7EB",
          backgroundColor: "#F9FAFB",
        }}
      >
        <Text style={{ color: "#111827", fontSize: 12, fontWeight: "600" }}>
          Switch View • {currentView}
        </Text>
      </Pressable>
      {menuOpen && (
        <View
          style={{
            position: "absolute",
            top: 44,
            left: 0,
            backgroundColor: "#fff",
            borderRadius: 8,
            borderWidth: 1,
            borderColor: "#E5E7EB",
            shadowColor: "#000",
            shadowOpacity: 0.1,
            shadowRadius: 6,
            zIndex: 20,
          }}
        >
          <Pressable
            onPress={() => go("/(tabs)/home")}
            style={{ paddingHorizontal: 12, paddingVertical: 10 }}
          >
            <Text style={{ color: "#111827" }}>Home</Text>
          </Pressable>
          {visible.sales ? (
            <Pressable
              onPress={() => go("/(tabs)/sales")}
              style={{ paddingHorizontal: 12, paddingVertical: 10 }}
            >
              <Text style={{ color: "#111827" }}>Sales</Text>
            </Pressable>
          ) : null}
          {visible.scanner ? (
            <Pressable
              onPress={() => go("/(tabs)/scanner")}
              style={{ paddingHorizontal: 12, paddingVertical: 10 }}
            >
              <Text style={{ color: "#111827" }}>Scanner</Text>
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );
}
