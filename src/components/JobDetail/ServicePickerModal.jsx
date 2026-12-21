import { v1 } from "@/api/v1";
import { useAuthStore } from "@/utils/auth/store";
import { servicesVisibleToRole } from "@/utils/serviceVisibility";
import { useEffect, useState } from "react";
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  FlatList,
  Platform,
} from "react-native";
import { X, Search, Plus } from "lucide-react-native";
import { StatusBar } from "expo-status-bar";
import { BLEND } from "@/constants/brand";

// GET /v1/services items carry {id, name, price} (contract 1.2.11+): the field is
// `price`, not `unit_price`. A missing or non-numeric price shows 0.00.
export function servicePriceText(service) {
  const n = Number(service?.price);
  return (Number.isFinite(n) ? n : 0).toFixed(2);
}

export default function ServicePickerModal({ visible, onClose, onSelect }) {
  const [services, setServices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  // Field roles (DSD Driver, Technician) never see a service flagged hidden-from-drivers.
  const role = useAuthStore((st) => st.user?.role);

  useEffect(() => {
    if (!visible) return;
    let mounted = true;
    const load = async () => {
      try {
        setLoading(true);
        const res = await v1.listServices();
        if (mounted)
          setServices(
            res.ok && Array.isArray(res.data.services) ? res.data.services : [],
          );
      } catch (e) {
        console.error("Failed to load services", e);
      } finally {
        if (mounted) setLoading(false);
      }
    };
    load();
    return () => {
      mounted = false;
    };
  }, [visible]);

  const filtered = servicesVisibleToRole(services, role).filter((s) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      s.name?.toLowerCase().includes(q) ||
      s.description?.toLowerCase().includes(q) ||
      s.category?.toLowerCase().includes(q)
    );
  });

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <StatusBar style="dark" />
      <View
        style={{
          flex: 1,
          backgroundColor: "#F9FAFB",
          paddingTop: Platform.OS === "ios" ? 60 : 40,
        }}
      >
        {/* Header */}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            paddingHorizontal: 20,
            paddingBottom: 20,
            borderBottomWidth: 1,
            borderBottomColor: "#E5E7EB",
            backgroundColor: "white",
          }}
        >
          <Text style={{ fontSize: 24, fontWeight: "bold", color: "#111827" }}>
            Add Services
          </Text>
          <TouchableOpacity
            onPress={onClose}
            style={{
              width: 32,
              height: 32,
              borderRadius: 16,
              backgroundColor: "#F3F4F6",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <X size={18} color="#374151" />
          </TouchableOpacity>
        </View>

        {/* Search */}
        <View
          style={{
            backgroundColor: "white",
            marginHorizontal: 20,
            marginTop: 20,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: "#E5E7EB",
            padding: 16,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Search
              size={20}
              color="#6B7280"
              style={{ position: "absolute", left: 12, zIndex: 1 }}
            />
            <TextInput
              style={{
                flex: 1,
                borderWidth: 2,
                borderColor: "#E5E7EB",
                borderRadius: 12,
                paddingLeft: 40,
                paddingRight: 16,
                paddingVertical: 12,
                fontSize: 16,
                backgroundColor: "#FAFBFC",
              }}
              placeholder="Search services by name or description"
              value={search}
              onChangeText={setSearch}
              autoCapitalize="none"
              autoCorrect={false}
              clearButtonMode="while-editing"
            />
          </View>
        </View>

        {/* List */}
        <View style={{ flex: 1, paddingHorizontal: 20, marginTop: 12 }}>
          {loading ? (
            <View style={{ alignItems: "center", marginTop: 40 }}>
              <ActivityIndicator size="large" color={BLEND.alert} />
              <Text style={{ marginTop: 12, color: "#6B7280" }}>
                Loading services…
              </Text>
            </View>
          ) : (
            <FlatList
              data={filtered}
              keyExtractor={(item) => item.id.toString()}
              renderItem={({ item }) => (
                <TouchableOpacity
                  onPress={() => onSelect?.(item)}
                  style={{
                    backgroundColor: "white",
                    padding: 16,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    marginBottom: 10,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 16,
                      fontWeight: "600",
                      color: "#111827",
                    }}
                  >
                    {item.name}
                  </Text>
                  {!!item.description && (
                    <Text
                      style={{ marginTop: 4, fontSize: 14, color: "#6B7280" }}
                      numberOfLines={2}
                    >
                      {item.description}
                    </Text>
                  )}
                  <View
                    style={{
                      marginTop: 8,
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ fontSize: 14, color: "#6B7280" }}>
                      ${servicePriceText(item)}
                    </Text>
                    <View
                      style={{
                        backgroundColor: BLEND.alert,
                        borderRadius: 8,
                        paddingVertical: 6,
                        paddingHorizontal: 10,
                        flexDirection: "row",
                        alignItems: "center",
                      }}
                    >
                      <Plus size={16} color="white" />
                      <Text
                        style={{
                          color: "white",
                          fontWeight: "600",
                          marginLeft: 6,
                        }}
                      >
                        Add
                      </Text>
                    </View>
                  </View>
                </TouchableOpacity>
              )}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingBottom: 24 }}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}
