import {
  View,
  Text,
  ActivityIndicator,
  ScrollView,
  TouchableOpacity,
  TextInput,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useAuth } from "@/utils/auth/useAuth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useMemo, useEffect } from "react";
import { useLocalSearchParams } from "expo-router";
import useBranding from "@/utils/useBranding";

export default function CustomerChat() {
  const insets = useSafeAreaInsets();
  const { auth, isReady, signIn } = useAuth();
  const qc = useQueryClient();
  const [selectedJobId, setSelectedJobId] = useState("");
  const [text, setText] = useState("");
  const { demo: demoParam } = useLocalSearchParams();
  const demo = useMemo(
    () =>
      String(demoParam || "") === "1" ||
      String(demoParam || "").toLowerCase() === "true",
    [demoParam],
  );
  const { accent } = useBranding();

  const jobsQ = useQuery({
    queryKey: ["customer-jobs"],
    queryFn: async () => {
      const res = await fetch("/api/customer/jobs");
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to load jobs");
      return j;
    },
    enabled: !!auth && !demo,
  });

  const messagesQ = useQuery({
    queryKey: ["customer-messages", selectedJobId],
    queryFn: async () => {
      const res = await fetch(`/api/customer/jobs/${selectedJobId}/messages`);
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to load messages");
      return j;
    },
    enabled: !!auth && !!selectedJobId && !demo,
    refetchInterval: 5000,
  });

  const sendMessage = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/customer/jobs/${selectedJobId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to send");
      return j;
    },
    onSuccess: () => {
      setText("");
      qc.invalidateQueries({ queryKey: ["customer-messages", selectedJobId] });
    },
  });

  // Demo jobs and messages
  const demoJobs = useMemo(
    () =>
      demo
        ? [
            { id: 501, title: "Quarterly Maintenance — Acme HQ" },
            { id: 502, title: "Emergency Repair — Acme Warehouse" },
          ]
        : [],
    [demo],
  );
  const demoThreads = useMemo(
    () => ({
      501: [
        {
          id: "m1",
          type: "tech_message",
          message: "We’re scheduled tomorrow 9–11am.",
          created_at: new Date(Date.now() - 1000 * 60 * 60).toISOString(),
        },
        {
          id: "m2",
          type: "customer_message",
          message: "Great, front desk will be ready.",
          created_at: new Date(Date.now() - 1000 * 60 * 30).toISOString(),
        },
      ],
      502: [
        {
          id: "m3",
          type: "tech_message",
          message: "Tech is en route (ETA 20m).",
          created_at: new Date(Date.now() - 1000 * 60 * 10).toISOString(),
        },
      ],
    }),
    [],
  );
  const [demoMessages, setDemoMessages] = useState([]);

  // Select first job in demo
  useEffect(() => {
    if (demo && !selectedJobId && demoJobs.length > 0) {
      setSelectedJobId(String(demoJobs[0].id));
    }
  }, [demo, demoJobs, selectedJobId]);

  // Load messages for demo when job changes
  useEffect(() => {
    if (demo && selectedJobId) {
      const base = demoThreads[selectedJobId] || [];
      setDemoMessages(base);
    }
  }, [demo, selectedJobId, demoThreads]);

  const onSend = () => {
    if (demo) {
      if (!text.trim()) return;
      const newMsg = {
        id: `local-${Date.now()}`,
        type: "customer_message",
        message: text,
        created_at: new Date().toISOString(),
      };
      setDemoMessages((prev) => [...prev, newMsg]);
      setText("");
      return;
    }
    if (!text.trim()) return;
    sendMessage.mutate();
  };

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
            backgroundColor: accent,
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

  const jobs = demo ? demoJobs : jobsQ.data?.jobs || [];
  const messages = demo ? demoMessages : messagesQ.data?.messages || [];

  return (
    <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: "#fff" }}>
      <StatusBar style="dark" />
      <View
        style={{
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderBottomWidth: 1,
          borderColor: "#E5E7EB",
        }}
      >
        <Text style={{ fontSize: 18, fontWeight: "700" }}>
          Messages{demo ? " • Demo" : ""}
        </Text>
      </View>

      <View
        style={{ padding: 16, borderBottomWidth: 1, borderColor: "#F3F4F6" }}
      >
        <Text style={{ color: "#374151", marginBottom: 6 }}>Select Job</Text>
        <ScrollView
          horizontal
          style={{ flexGrow: 0 }}
          showsHorizontalScrollIndicator={false}
        >
          {jobs.map((j) => (
            <TouchableOpacity
              key={j.id}
              onPress={() => setSelectedJobId(String(j.id))}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderWidth: 1,
                borderColor:
                  String(selectedJobId) === String(j.id) ? accent : "#E5E7EB",
                borderRadius: 999,
                marginRight: 8,
              }}
            >
              <Text
                style={{
                  color:
                    String(selectedJobId) === String(j.id) ? accent : "#374151",
                }}
              >
                {j.title || `Job #${j.id}`}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>

      {!selectedJobId ? (
        <View
          style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
        >
          <Text style={{ color: "#6B7280" }}>Pick a job to chat</Text>
        </View>
      ) : !demo && messagesQ.isLoading ? (
        <View
          style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
        >
          <ActivityIndicator />
        </View>
      ) : (
        <View style={{ flex: 1 }}>
          <ScrollView contentContainerStyle={{ padding: 16 }}>
            {messages.map((m) => (
              <View
                key={m.id}
                style={{
                  marginBottom: 10,
                  alignSelf:
                    m.type === "customer_message" ? "flex-end" : "flex-start",
                  maxWidth: "80%",
                }}
              >
                <View
                  style={{
                    backgroundColor:
                      m.type === "customer_message" ? accent : "#F3F4F6",
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 12,
                  }}
                >
                  <Text
                    style={{
                      color: m.type === "customer_message" ? "#fff" : "#111827",
                    }}
                  >
                    {m.message}
                  </Text>
                </View>
                <Text style={{ fontSize: 10, color: "#9CA3AF", marginTop: 4 }}>
                  {new Date(m.created_at).toLocaleTimeString()}
                </Text>
              </View>
            ))}
          </ScrollView>
          <View
            style={{
              flexDirection: "row",
              padding: 12,
              borderTopWidth: 1,
              borderColor: "#E5E7EB",
            }}
          >
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="Type a message"
              style={{
                flex: 1,
                borderWidth: 1,
                borderColor: "#E5E7EB",
                borderRadius: 10,
                paddingHorizontal: 12,
                paddingVertical: 10,
                marginRight: 8,
              }}
            />
            <TouchableOpacity
              disabled={!text.trim() || (!demo && sendMessage.isLoading)}
              onPress={onSend}
              style={{
                backgroundColor: !text.trim() ? "#F3F4F6" : accent,
                paddingHorizontal: 16,
                paddingVertical: 12,
                borderRadius: 10,
              }}
            >
              <Text
                style={{
                  color: !text.trim() ? "#9CA3AF" : "#fff",
                  fontWeight: "600",
                }}
              >
                Send
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
}
