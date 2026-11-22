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
import { useEffect, useState, useMemo } from "react";
import { useLocalSearchParams } from "expo-router";

export default function CustomerProfile() {
  const insets = useSafeAreaInsets();
  const { auth, isReady, signIn } = useAuth();
  const qc = useQueryClient();
  const { demo: demoParam } = useLocalSearchParams();
  const demo = useMemo(
    () =>
      String(demoParam || "") === "1" ||
      String(demoParam || "").toLowerCase() === "true",
    [demoParam],
  );

  const { data, isLoading } = useQuery({
    queryKey: ["customer-clients"],
    queryFn: async () => {
      const res = await fetch("/api/customer/clients");
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to load clients");
      return j;
    },
    enabled: !!auth && !demo,
  });

  // Demo clients for My Info & Services
  const demoClients = useMemo(
    () =>
      demo
        ? [
            {
              id: 301,
              name: "Acme HQ",
              address: "123 Main St",
              city: "Springfield",
              state: "IL",
              zip: "62704",
              phone: "(217) 555-0110",
              company: "Acme Industries",
              first_name: "Jamie",
              last_name: "Cole",
              custom_fields: {
                billing_preferences: "Email invoices, Net 30",
                services: "Maintenance, Installation",
              },
            },
            {
              id: 302,
              name: "Acme Warehouse",
              address: "45 Warehouse Rd",
              city: "Springfield",
              state: "IL",
              zip: "62703",
              phone: "(217) 555-0199",
              company: "Acme Industries",
              first_name: "Jamie",
              last_name: "Cole",
              custom_fields: {
                billing_preferences: "Paperless, CC on file",
                services: "Repair",
              },
            },
          ]
        : [],
    [demo],
  );

  const clients = demo ? demoClients : data?.clients || [];
  const [selectedId, setSelectedId] = useState("");
  const selected = clients.find((c) => String(c.id) === String(selectedId));

  // Auto-select first client in demo
  useEffect(() => {
    if (demo && !selectedId && clients.length > 0) {
      setSelectedId(String(clients[0].id));
    }
  }, [demo, clients, selectedId]);

  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    company: "",
    phone: "",
    address: "",
    city: "",
    state: "",
    zip: "",
    billing_preferences: "",
    services: "",
  });

  useEffect(() => {
    if (selected) {
      const cf = selected.custom_fields || {};
      setForm({
        firstName: selected.first_name || "",
        lastName: selected.last_name || "",
        company: selected.company || "",
        phone: selected.phone || "",
        address: selected.address || "",
        city: selected.city || "",
        state: selected.state || "",
        zip: selected.zip || "",
        billing_preferences: cf.billing_preferences || "",
        services: cf.services || "",
      });
    }
  }, [selectedId, selected]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/customer/clients/${selectedId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to save");
      return j;
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["customer-clients"] });
    },
  });

  const presetServices = useMemo(
    () => ["Maintenance", "Installation", "Repair", "Emergency"],
    [],
  );
  const selectedServices = useMemo(
    () =>
      (form.services || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    [form.services],
  );
  const toggleService = (s) => {
    const exists = selectedServices.includes(s);
    const next = exists
      ? selectedServices.filter((x) => x !== s)
      : [...selectedServices, s];
    setForm((p) => ({ ...p, services: next.join(", ") }));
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
            backgroundColor: "#DC2626",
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

  return (
    <ScrollView contentContainerStyle={{ paddingTop: insets.top, padding: 16 }}>
      <StatusBar style="dark" />
      <Text style={{ fontSize: 20, fontWeight: "700", marginBottom: 12 }}>
        Profile & Preferences{demo ? " • Demo" : ""}
      </Text>
      {isLoading && !demo ? (
        <ActivityIndicator />
      ) : clients.length === 0 ? (
        <Text style={{ color: "#6B7280" }}>No linked locations.</Text>
      ) : (
        <View>
          <Text style={{ color: "#374151", marginBottom: 6 }}>
            Select Location
          </Text>
          <ScrollView
            horizontal
            style={{ flexGrow: 0 }}
            showsHorizontalScrollIndicator={false}
          >
            {clients.map((c) => (
              <TouchableOpacity
                key={c.id}
                onPress={() => setSelectedId(String(c.id))}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderWidth: 1,
                  borderColor:
                    String(selectedId) === String(c.id) ? "#DC2626" : "#E5E7EB",
                  borderRadius: 999,
                  marginRight: 8,
                }}
              >
                <Text
                  style={{
                    color:
                      String(selectedId) === String(c.id)
                        ? "#DC2626"
                        : "#374151",
                  }}
                >
                  {c.name}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {selected ? (
            <View style={{ marginTop: 16 }}>
              {[
                { key: "firstName", label: "First Name" },
                { key: "lastName", label: "Last Name" },
                { key: "company", label: "Company" },
                { key: "phone", label: "Phone" },
                { key: "address", label: "Address" },
                { key: "city", label: "City" },
                { key: "state", label: "State" },
                { key: "zip", label: "ZIP" },
              ].map((f) => (
                <View key={f.key} style={{ marginBottom: 12 }}>
                  <Text style={{ color: "#374151", marginBottom: 6 }}>
                    {f.label}
                  </Text>
                  <TextInput
                    value={form[f.key]}
                    onChangeText={(v) => setForm((p) => ({ ...p, [f.key]: v }))}
                    editable={!demo}
                    style={{
                      borderWidth: 1,
                      borderColor: "#E5E7EB",
                      borderRadius: 10,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      backgroundColor: demo ? "#F9FAFB" : "#fff",
                    }}
                  />
                </View>
              ))}

              <View style={{ marginBottom: 12 }}>
                <Text style={{ color: "#374151", marginBottom: 6 }}>
                  Billing Preferences
                </Text>
                <TextInput
                  value={form.billing_preferences}
                  onChangeText={(v) =>
                    setForm((p) => ({ ...p, billing_preferences: v }))
                  }
                  editable={!demo}
                  multiline
                  style={{
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    minHeight: 90,
                    backgroundColor: demo ? "#F9FAFB" : "#fff",
                  }}
                />
              </View>

              <View style={{ marginBottom: 12 }}>
                <Text style={{ color: "#374151", marginBottom: 6 }}>
                  Services You Receive
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                  {presetServices.map((s) => {
                    const active = selectedServices.includes(s);
                    return (
                      <TouchableOpacity
                        key={s}
                        disabled={demo}
                        onPress={() => toggleService(s)}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          borderWidth: 1,
                          borderColor: active ? "#DC2626" : "#E5E7EB",
                          borderRadius: 999,
                          marginRight: 8,
                          marginBottom: 8,
                          backgroundColor: active ? "#FEE2E2" : "#fff",
                          opacity: demo ? 0.6 : 1,
                        }}
                      >
                        <Text style={{ color: active ? "#DC2626" : "#374151" }}>
                          {s}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              <TouchableOpacity
                disabled={!selectedId || saveMutation.isLoading || demo}
                onPress={() => saveMutation.mutate()}
                style={{
                  marginTop: 8,
                  backgroundColor: !selectedId || demo ? "#F3F4F6" : "#DC2626",
                  paddingHorizontal: 20,
                  paddingVertical: 12,
                  borderRadius: 10,
                  alignSelf: "flex-start",
                }}
              >
                <Text
                  style={{
                    color: !selectedId || demo ? "#9CA3AF" : "#fff",
                    fontWeight: "600",
                  }}
                >
                  {demo
                    ? "Save (disabled in demo)"
                    : saveMutation.isLoading
                      ? "Saving..."
                      : "Save Changes"}
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <Text style={{ color: "#6B7280", marginTop: 12 }}>
              Pick a location above.
            </Text>
          )}
        </View>
      )}
    </ScrollView>
  );
}
