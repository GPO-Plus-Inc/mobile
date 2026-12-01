import { useState, useMemo } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Alert,
} from "react-native";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import KeyboardAvoidingAnimatedView from "@/components/KeyboardAvoidingAnimatedView";
import useBranding from "@/utils/useBranding";
import { Redirect } from "expo-router";
import { useVisibleStaffTabs } from "@/utils/useVisibleStaffTabs";

export default function SalesScreen() {
  const visible = useVisibleStaffTabs();
  if (!visible.sales) {
    return <Redirect href="/(tabs)/home" />;
  }
  return <SalesScreenBody />;
}

function SalesScreenBody() {
  const qc = useQueryClient();
  const { accent } = useBranding();

  const clientsQuery = useQuery({
    queryKey: ["clients-sales"],
    queryFn: async () => {
      const res = await fetch("/api/clients");
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to load clients");
      return j.clients || [];
    },
  });

  const [selectedClient, setSelectedClient] = useState(null);

  // New customer form
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newAddress, setNewAddress] = useState("");
  const [newCity, setNewCity] = useState("");
  const [newState, setNewState] = useState("");
  const [newZip, setNewZip] = useState("");

  const createClient = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName?.trim(),
          email: newEmail?.trim() || null,
          phone: newPhone?.trim() || null,
          address: newAddress?.trim() || null,
          city: newCity?.trim() || null,
          state: newState?.trim() || null,
          zip: newZip?.trim() || null,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to create customer");
      return j.client;
    },
    onSuccess: (client) => {
      qc.invalidateQueries({ queryKey: ["clients-sales"] });
      setSelectedClient(client.id);
      Alert.alert("Success", "Customer created");
    },
    onError: (e) =>
      Alert.alert("Error", e?.message || "Failed to create customer"),
  });

  // Line items
  const [items, setItems] = useState([]);
  const [desc, setDesc] = useState("");
  const [qty, setQty] = useState("1");
  const [unit, setUnit] = useState("0");

  const addItem = () => {
    if (!desc.trim()) return;
    const quantity = Number(qty) || 1;
    const price = Number(unit) || 0;
    setItems([
      ...(items || []),
      { description: desc.trim(), quantity, unit_price: price },
    ]);
    setDesc("");
    setQty("1");
    setUnit("0");
  };

  const removeItem = (idx) => {
    const clone = [...items];
    clone.splice(idx, 1);
    setItems(clone);
  };

  const subtotal = (items || []).reduce(
    (acc, it) => acc + Number(it.quantity) * Number(it.unit_price || 0),
    0,
  );

  // Create estimate / quote
  const createEstimate = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/estimates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: Number(selectedClient),
          notes: null,
          subtotal,
          tax: 0,
          total: subtotal,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to create estimate");
      for (const it of items) {
        // eslint-disable-next-line no-await-in-loop
        await fetch(`/api/estimates/${j.estimate.id}/line-items`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            description: it.description,
            quantity: it.quantity,
            unit_price: it.unit_price,
          }),
        });
      }
      return j.estimate;
    },
    onSuccess: () => {
      setItems([]);
      Alert.alert("Success", "Estimate created");
    },
    onError: (e) =>
      Alert.alert("Error", e?.message || "Could not create estimate"),
  });

  const createQuote = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/quotes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: Number(selectedClient),
          notes: null,
          subtotal,
          tax: 0,
          total: subtotal,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to create quote");
      for (const it of items) {
        // eslint-disable-next-line no-await-in-loop
        await fetch(`/api/quotes/${j.quote.id}/line-items`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            description: it.description,
            quantity: it.quantity,
            unit_price: it.unit_price,
          }),
        });
      }
      return j.quote;
    },
    onSuccess: () => {
      setItems([]);
      Alert.alert("Success", "Quote created");
    },
    onError: (e) =>
      Alert.alert("Error", e?.message || "Could not create quote"),
  });

  // Polished client picker
  const [search, setSearch] = useState("");
  const results = useMemo(() => {
    const list = clientsQuery.data || [];
    const q = (search || "").toLowerCase();
    if (!q) return list.slice(0, 20);
    return list
      .filter((c) => (c.name || "").toLowerCase().includes(q))
      .slice(0, 20);
  }, [clientsQuery.data, search]);

  return (
    <KeyboardAvoidingAnimatedView style={{ flex: 1 }} behavior="padding">
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <Text
          style={{
            fontSize: 20,
            fontWeight: "700",
            color: "#111827",
            marginBottom: 12,
          }}
        >
          Sales
        </Text>

        {/* Select or create customer */}
        <View
          style={{
            backgroundColor: "#fff",
            borderWidth: 1,
            borderColor: "#E5E7EB",
            borderRadius: 12,
            padding: 12,
            marginBottom: 12,
          }}
        >
          <Text
            style={{
              fontSize: 16,
              fontWeight: "600",
              color: "#111827",
              marginBottom: 8,
            }}
          >
            Customer
          </Text>
          <Text style={{ fontSize: 12, color: "#6B7280", marginBottom: 8 }}>
            Search and pick an existing customer or create a new one below.
          </Text>

          {/* Search input */}
          <TextInput
            placeholder="Search customers by name"
            value={search}
            onChangeText={setSearch}
            style={{
              borderWidth: 1,
              borderColor: "#D1D5DB",
              borderRadius: 8,
              padding: 10,
              marginBottom: 8,
            }}
          />
          {/* Results list */}
          <View
            style={{
              maxHeight: 200,
              borderWidth: 1,
              borderColor: "#E5E7EB",
              borderRadius: 8,
              overflow: "hidden",
              marginBottom: 10,
            }}
          >
            <ScrollView>
              {(results || []).map((c) => (
                <TouchableOpacity
                  key={c.id}
                  onPress={() => setSelectedClient(c.id)}
                  style={{
                    padding: 10,
                    backgroundColor:
                      selectedClient === c.id ? "#EFF6FF" : "#fff",
                    borderBottomWidth: 1,
                    borderColor: "#F3F4F6",
                  }}
                >
                  <Text style={{ color: "#111827", fontWeight: "600" }}>
                    {c.name || `Client #${c.id}`}
                  </Text>
                  {c.email ? (
                    <Text style={{ color: "#6B7280", fontSize: 12 }}>
                      {c.email}
                    </Text>
                  ) : null}
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>

          {/* New customer form */}
          <Text
            style={{
              fontSize: 14,
              fontWeight: "600",
              color: "#111827",
              marginTop: 6,
              marginBottom: 6,
            }}
          >
            Or create new
          </Text>
          <TextInput
            placeholder="Customer Name"
            value={newName}
            onChangeText={setNewName}
            style={{
              borderWidth: 1,
              borderColor: "#D1D5DB",
              borderRadius: 8,
              padding: 10,
              marginBottom: 8,
            }}
          />
          <TextInput
            placeholder="Email (optional)"
            value={newEmail}
            onChangeText={setNewEmail}
            keyboardType="email-address"
            style={{
              borderWidth: 1,
              borderColor: "#D1D5DB",
              borderRadius: 8,
              padding: 10,
              marginBottom: 8,
            }}
          />
          <TextInput
            placeholder="Phone (optional)"
            value={newPhone}
            onChangeText={setNewPhone}
            keyboardType="phone-pad"
            style={{
              borderWidth: 1,
              borderColor: "#D1D5DB",
              borderRadius: 8,
              padding: 10,
              marginBottom: 8,
            }}
          />
          <TextInput
            placeholder="Address (optional)"
            value={newAddress}
            onChangeText={setNewAddress}
            style={{
              borderWidth: 1,
              borderColor: "#D1D5DB",
              borderRadius: 8,
              padding: 10,
              marginBottom: 8,
            }}
          />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <TextInput
              placeholder="City"
              value={newCity}
              onChangeText={setNewCity}
              style={{
                flex: 1,
                borderWidth: 1,
                borderColor: "#D1D5DB",
                borderRadius: 8,
                padding: 10,
                marginBottom: 8,
              }}
            />
            <TextInput
              placeholder="State"
              value={newState}
              onChangeText={setNewState}
              style={{
                width: 80,
                borderWidth: 1,
                borderColor: "#D1D5DB",
                borderRadius: 8,
                padding: 10,
                marginBottom: 8,
              }}
            />
            <TextInput
              placeholder="ZIP"
              value={newZip}
              onChangeText={setNewZip}
              keyboardType="number-pad"
              style={{
                width: 100,
                borderWidth: 1,
                borderColor: "#D1D5DB",
                borderRadius: 8,
                padding: 10,
                marginBottom: 8,
              }}
            />
          </View>
          <TouchableOpacity
            onPress={() => {
              if (!newName.trim()) {
                Alert.alert("Missing", "Customer name is required");
                return;
              }
              createClient.mutate();
            }}
            disabled={createClient.isLoading}
            style={{
              backgroundColor: "#111827",
              paddingVertical: 10,
              borderRadius: 8,
            }}
          >
            <Text
              style={{ color: "#fff", textAlign: "center", fontWeight: "600" }}
            >
              {createClient.isLoading ? "Creating…" : "Create Customer"}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Items */}
        <View
          style={{
            backgroundColor: "#fff",
            borderWidth: 1,
            borderColor: "#E5E7EB",
            borderRadius: 12,
            padding: 12,
            marginBottom: 12,
          }}
        >
          <Text
            style={{
              fontSize: 16,
              fontWeight: "600",
              color: "#111827",
              marginBottom: 8,
            }}
          >
            Items
          </Text>
          <View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}>
            <TextInput
              placeholder="Description"
              value={desc}
              onChangeText={setDesc}
              style={{
                flex: 1,
                borderWidth: 1,
                borderColor: "#D1D5DB",
                borderRadius: 8,
                padding: 10,
              }}
            />
          </View>
          <View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}>
            <TextInput
              placeholder="Qty"
              value={qty}
              onChangeText={setQty}
              keyboardType="number-pad"
              style={{
                flex: 1,
                borderWidth: 1,
                borderColor: "#D1D5DB",
                borderRadius: 8,
                padding: 10,
              }}
            />
            <TextInput
              placeholder="Unit Price"
              value={unit}
              onChangeText={setUnit}
              keyboardType="decimal-pad"
              style={{
                flex: 1,
                borderWidth: 1,
                borderColor: "#D1D5DB",
                borderRadius: 8,
                padding: 10,
              }}
            />
            <TouchableOpacity
              onPress={addItem}
              style={{
                backgroundColor: "#3B82F6",
                paddingVertical: 10,
                paddingHorizontal: 12,
                borderRadius: 8,
                justifyContent: "center",
              }}
            >
              <Text style={{ color: "#fff", fontWeight: "600" }}>Add</Text>
            </TouchableOpacity>
          </View>

          {(items || []).map((it, idx) => (
            <View
              key={idx}
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 8,
                borderTopWidth: 1,
                borderColor: "#E5E7EB",
              }}
            >
              <Text style={{ color: "#111827" }}>{it.description}</Text>
              <Text style={{ color: "#6B7280" }}>
                {it.quantity} x ${Number(it.unit_price || 0).toFixed(2)}
              </Text>
              <TouchableOpacity onPress={() => removeItem(idx)}>
                <Text style={{ color: accent }}>Remove</Text>
              </TouchableOpacity>
            </View>
          ))}

          <Text
            style={{
              textAlign: "right",
              marginTop: 8,
              fontWeight: "700",
              color: "#111827",
            }}
          >
            Subtotal: ${subtotal.toFixed(2)}
          </Text>
        </View>

        {/* Actions */}
        <View style={{ flexDirection: "row", gap: 12 }}>
          <TouchableOpacity
            onPress={() => {
              if (!selectedClient) {
                Alert.alert("Missing", "Select or create a customer first");
                return;
              }
              createEstimate.mutate();
            }}
            disabled={createEstimate.isLoading}
            style={{
              flex: 1,
              backgroundColor: "#2563EB",
              paddingVertical: 12,
              borderRadius: 8,
            }}
          >
            <Text
              style={{ color: "#fff", textAlign: "center", fontWeight: "700" }}
            >
              {createEstimate.isLoading ? "Creating…" : "Create Estimate"}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => {
              if (!selectedClient) {
                Alert.alert("Missing", "Select or create a customer first");
                return;
              }
              createQuote.mutate();
            }}
            disabled={createQuote.isLoading}
            style={{
              flex: 1,
              backgroundColor: "#10B981",
              paddingVertical: 12,
              borderRadius: 8,
            }}
          >
            <Text
              style={{ color: "#fff", textAlign: "center", fontWeight: "700" }}
            >
              {createQuote.isLoading ? "Creating…" : "Create Quote"}
            </Text>
          </TouchableOpacity>
        </View>

        <Text style={{ fontSize: 12, color: "#6B7280", marginTop: 12 }}>
          Tip: An Estimate is optional. You can create a Quote directly if you
          already know the final price.
        </Text>
      </ScrollView>
    </KeyboardAvoidingAnimatedView>
  );
}
