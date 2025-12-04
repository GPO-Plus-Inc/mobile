import {
  View,
  Text,
  ActivityIndicator,
  ScrollView,
  TouchableOpacity,
  Modal,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useAuth } from "@/utils/auth/useAuth";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { WebView } from "react-native-webview";
import * as Linking from "expo-linking";
import { useLocalSearchParams } from "expo-router"; // NEW: demo support
import useBranding from "@/utils/useBranding"; // ADDED

export default function CustomerReports() {
  const insets = useSafeAreaInsets();
  const { auth, isReady, signIn } = useAuth();
  const { demo: demoParam } = useLocalSearchParams();
  const demo =
    String(demoParam || "").toLowerCase() === "1" ||
    String(demoParam || "").toLowerCase() === "true";
  const [pdfUrl, setPdfUrl] = useState(null);
  const { accent } = useBranding(); // ADDED

  const { data, isLoading, error } = useQuery({
    queryKey: ["customer-service-reports"],
    queryFn: async () => {
      const res = await fetch("/api/customer/service-reports");
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to load reports");
      return j;
    },
    enabled: !!auth && !demo, // UPDATED: skip network in demo
  });

  if (!isReady) return null;
  if (!auth && !demo) {
    return (
      <View
        style={{
          flex: 1,
          paddingTop: insets.top,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <StatusBar style="dark" />
        <TouchableOpacity
          onPress={() => signIn()}
          style={{
            backgroundColor: accent /* CHANGED from #DC2626 */,
            paddingHorizontal: 24,
            paddingVertical: 12,
            borderRadius: 10,
          }}
        >
          <Text style={{ color: "#fff", fontWeight: "600" }}>Sign In</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const reports = demo
    ? [
        {
          id: 9001,
          report_number: "SR-2025-001",
          created_at: new Date().toISOString(),
          client_name: "Acme HQ",
        },
        {
          id: 9002,
          report_number: "SR-2025-002",
          created_at: new Date(Date.now() - 86400000).toISOString(),
          client_name: "Acme Warehouse",
        },
      ]
    : data?.serviceReports || [];

  const authHeader =
    auth?.token || auth?.jwt
      ? { Authorization: `Bearer ${auth.token || auth.jwt}` }
      : undefined;

  const downloadPdf = (id) => {
    if (demo) return; // disabled in demo
    const baseUrl =
      process.env.EXPO_PUBLIC_BASE_URL ||
      process.env.EXPO_PUBLIC_PROXY_BASE_URL ||
      "";
    const url = `${baseUrl}/api/service-reports/${id}/pdf?download=1`;
    if (url)
      Linking.openURL(url).catch((e) => console.error("OpenURL error", e));
  };

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top, padding: 16 }}
      >
        <StatusBar style="dark" />
        <Text style={{ fontSize: 20, fontWeight: "700", marginBottom: 12 }}>
          Service Reports{demo ? " • Demo" : ""}
        </Text>
        {isLoading && !demo ? (
          <ActivityIndicator />
        ) : error && !demo ? (
          <Text style={{ color: "#B91C1C" }}>Failed to load</Text>
        ) : reports.length === 0 ? (
          <Text style={{ color: "#6B7280" }}>No reports yet.</Text>
        ) : (
          reports.map((r) => (
            <View
              key={r.id}
              style={{
                borderWidth: 1,
                borderColor: "#E5E7EB",
                borderRadius: 10,
                padding: 12,
                marginBottom: 10,
              }}
            >
              <Text style={{ fontWeight: "600", marginBottom: 4 }}>
                #{r.report_number}
              </Text>
              <Text style={{ color: "#6B7280", marginBottom: 8 }}>
                Created {new Date(r.created_at).toLocaleDateString()}
                {r.client_name ? ` · ${r.client_name}` : ""}
              </Text>
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <TouchableOpacity
                  disabled={demo}
                  onPress={() => setPdfUrl(`/api/service-reports/${r.id}/pdf`)}
                  style={{
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderRadius: 10,
                    alignSelf: "flex-start",
                    marginRight: 8,
                    opacity: demo ? 0.6 : 1,
                  }}
                >
                  <Text style={{ color: "#111827", fontWeight: "600" }}>
                    {demo ? "View (demo)" : "View PDF"}
                  </Text>
                </TouchableOpacity>
                {/* Download disabled in demo */}
                <TouchableOpacity
                  disabled={demo}
                  onPress={() => downloadPdf(r.id)}
                  style={{
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderRadius: 10,
                    alignSelf: "flex-start",
                    opacity: demo ? 0.6 : 1,
                  }}
                >
                  <Text style={{ color: "#111827", fontWeight: "600" }}>
                    Download PDF
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          ))
        )}
      </ScrollView>

      {/* PDF modal */}
      <Modal
        visible={!!pdfUrl}
        animationType="slide"
        onRequestClose={() => setPdfUrl(null)}
      >
        <View
          style={{ flex: 1, paddingTop: insets.top, backgroundColor: "#fff" }}
        >
          <View
            style={{
              padding: 12,
              borderBottomWidth: 1,
              borderColor: "#E5E7EB",
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <Text style={{ fontSize: 16, fontWeight: "700" }}>
              Service Report PDF
            </Text>
            <TouchableOpacity
              onPress={() => setPdfUrl(null)}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderWidth: 1,
                borderColor: "#E5E7EB",
                borderRadius: 8,
              }}
            >
              <Text>Close</Text>
            </TouchableOpacity>
          </View>
          {pdfUrl ? (
            <WebView
              sharedCookiesEnabled
              source={{ uri: pdfUrl, headers: authHeader }}
              style={{ flex: 1 }}
            />
          ) : null}
        </View>
      </Modal>
    </View>
  );
}
