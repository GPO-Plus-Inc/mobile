import { Redirect, Link } from "expo-router";
import { View, Text, TouchableOpacity, ActivityIndicator } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useAuth } from "@/utils/auth/useAuth";
import { Wrench } from "lucide-react-native";
import { useEffect, useState } from "react";
import useBranding from "@/utils/useBranding";

export default function HomeScreen() {
  const insets = useSafeAreaInsets();
  const { signIn, isReady, auth } = useAuth();
  const [deciding, setDeciding] = useState(false);
  const [role, setRole] = useState(null);
  const { accent } = useBranding();

  // simple helpers to derive light/dark variants
  const lighten = (hex, amount = 0.9) => {
    try {
      const h = hex.replace("#", "");
      const r = Math.min(
        255,
        Math.round(parseInt(h.slice(0, 2), 16) * amount + 255 * (1 - amount)),
      );
      const g = Math.min(
        255,
        Math.round(parseInt(h.slice(2, 4), 16) * amount + 255 * (1 - amount)),
      );
      const b = Math.min(
        255,
        Math.round(parseInt(h.slice(4, 6), 16) * amount + 255 * (1 - amount)),
      );
      const toHex = (n) => n.toString(16).padStart(2, "0");
      return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    } catch {
      return hex;
    }
  };

  useEffect(() => {
    const decide = async () => {
      if (!isReady || !auth) return;
      setDeciding(true);
      try {
        const res = await fetch("/api/user");
        const j = await res.json();
        if (!res.ok) throw new Error(j.error || "Failed to load user role");
        setRole(j.role || null);
      } catch (e) {
        console.error("Failed to determine user role", e);
        setRole(null);
      } finally {
        setDeciding(false);
      }
    };
    decide();
  }, [isReady, auth]);

  if (!isReady) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: accent,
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

  if (auth) {
    if (deciding) {
      return (
        <View
          style={{
            flex: 1,
            backgroundColor: accent,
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
    if (role === "customer") {
      return <Redirect href="/customer" />;
    }
    // Default to staff Home tab instead of Jobs tab
    return <Redirect href="/(tabs)/home" />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: accent, paddingTop: insets.top }}>
      <StatusBar style="light" />
      <View
        style={{
          flex: 1,
          justifyContent: "center",
          alignItems: "center",
          padding: 24,
        }}
      >
        <View
          style={{
            width: 80,
            height: 80,
            borderRadius: 40,
            backgroundColor: "#fff",
            justifyContent: "center",
            alignItems: "center",
            marginBottom: 24,
          }}
        >
          <Wrench size={40} color={accent} />
        </View>
        <Text
          style={{
            fontSize: 28,
            fontWeight: "bold",
            color: "#fff",
            marginBottom: 12,
            textAlign: "center",
          }}
        >
          GPO Plus Field Service
        </Text>
        <Text
          style={{
            fontSize: 16,
            color: lighten(accent, 0.2),
            marginBottom: 32,
            textAlign: "center",
          }}
        >
          Manage jobs, track progress, and serve customers on the go
        </Text>
        <TouchableOpacity
          onPress={() => signIn()}
          style={{
            backgroundColor: "#fff",
            paddingHorizontal: 32,
            paddingVertical: 16,
            borderRadius: 12,
            marginBottom: 12,
          }}
        >
          <Text style={{ fontSize: 16, fontWeight: "600", color: accent }}>
            Technician Sign In
          </Text>
        </TouchableOpacity>
        <Link
          href="/customer"
          style={{
            backgroundColor: lighten(accent, 0.9),
            paddingHorizontal: 24,
            paddingVertical: 12,
            borderRadius: 10,
          }}
        >
          <Text style={{ color: accent, fontWeight: "600" }}>
            Go to Customer Portal
          </Text>
        </Link>
      </View>
    </View>
  );
}
