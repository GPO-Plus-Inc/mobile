import { useState, useMemo } from "react";
import { View, Text, Pressable } from "react-native";
import { usePathname, router } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { useViewMode } from "@/utils/viewMode";

export default function SwitchViewControl() {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const { role, setRole } = useViewMode();

  // Determine current view from the route
  const currentView = useMemo(() => {
    if (!pathname) return "Technician";
    if (pathname.startsWith("/customer")) return "Customer";
    if (pathname.includes("/(tabs)/sales") || pathname.endsWith("/sales"))
      return "Sales Manager";
    return role === "dsd" ? "DSD Driver" : "Technician";
  }, [pathname, role]);

  // Admin role check to enable Switch View
  const { data: orgInfo } = useQuery({
    queryKey: ["org-info-mobile"],
    queryFn: async () => {
      const res = await fetch("/api/admin/organization");
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to load organization");
      return j;
    },
  });
  const isAdmin = orgInfo?.role === "admin";

  if (!isAdmin) return null;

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
          }}
        >
          <Pressable
            onPress={() => {
              setRole("technician");
              router.replace("/(tabs)");
              setMenuOpen(false);
            }}
            style={{ paddingHorizontal: 12, paddingVertical: 10 }}
          >
            <Text style={{ color: "#111827" }}>View as Technician</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              setRole("dsd");
              router.replace("/(tabs)");
              setMenuOpen(false);
            }}
            style={{ paddingHorizontal: 12, paddingVertical: 10 }}
          >
            <Text style={{ color: "#111827" }}>View as DSD Driver</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              setRole("sales");
              router.replace("/(tabs)/sales");
              setMenuOpen(false);
            }}
            style={{ paddingHorizontal: 12, paddingVertical: 10 }}
          >
            <Text style={{ color: "#111827" }}>View as Sales Manager</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              // Pass a demo flag so customer screens can render sample data without a customer session
              setRole("customer");
              router.replace("/customer?demo=1");
              setMenuOpen(false);
            }}
            style={{ paddingHorizontal: 12, paddingVertical: 10 }}
          >
            <Text style={{ color: "#111827" }}>View as Customer</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}
