import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  ScrollView,
  Image,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useAuth } from "@/utils/auth/useAuth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useCallback, useMemo } from "react";
import * as RNImagePicker from "expo-image-picker";
import useUpload from "@/utils/useUpload";
import { useLocalSearchParams } from "expo-router";
import useBranding from "@/utils/useBranding";

export default function CustomerRequests() {
  const insets = useSafeAreaInsets();
  const { auth, isReady, signIn } = useAuth();
  const qc = useQueryClient();
  const [upload, { loading: uploading }] = useUpload();
  const { demo: demoParam } = useLocalSearchParams();
  const demo = useMemo(
    () =>
      String(demoParam || "") === "1" ||
      String(demoParam || "").toLowerCase() === "true",
    [demoParam],
  );
  const { accent } = useBranding();

  // helper to make a light accent background
  const withAlpha = (hex, alpha = 0.15) => {
    const h = (hex || "").replace("#", "");
    if (h.length !== 6) return hex;
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  };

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

  const [clientId, setClientId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [attachments, setAttachments] = useState([]); // array of URLs
  const [err, setErr] = useState(null);
  const [okMsg, setOkMsg] = useState(null);
  const [selected, setSelected] = useState({}); // serviceId -> qty
  // NEW: quick category filter
  const [activeCat, setActiveCat] = useState("All");

  const pickImages = useCallback(async () => {
    try {
      const result = await RNImagePicker.launchImageLibraryAsync({
        mediaTypes: RNImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        quality: 0.9,
        allowsMultipleSelection: true,
        selectionLimit: 5,
      });
      if (result.canceled) return;

      // Upload each selected asset sequentially for simplicity
      for (const asset of result.assets) {
        const { url, mimeType, error } = await upload({
          reactNativeAsset: asset,
        });
        if (error) {
          setErr(error);
          break;
        }
        setAttachments((prev) => [...prev, url]);
      }
    } catch (e) {
      console.error(e);
      setErr("Could not pick or upload photos");
    }
  }, [upload]);

  // Load services for the selected client (or demo)
  const { data: svcResp, isLoading: svcLoading } = useQuery({
    queryKey: ["customer-services", clientId],
    queryFn: async () => {
      const res = await fetch(`/api/customer/services?clientId=${clientId}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to load services");
      return j;
    },
    enabled: !!clientId && !demo && !!auth,
  });

  const services = demo
    ? [
        {
          id: 9001,
          name: "Quarterly Maintenance",
          description: "Standard PM visit",
          category: "Maintenance",
          special_instructions: "Ensure equipment room is accessible.",
          unit_price: 249.5,
          price: 249.5,
          is_on_sale: true,
        },
        {
          id: 9002,
          name: "Emergency Repair",
          description: "Priority response",
          category: "Repairs",
          special_instructions: "Provide best contact on site.",
          unit_price: 89.0,
          price: 89.0,
          is_on_sale: false,
        },
        {
          id: 9003,
          name: "Filter Replacement",
          description: "Swap standard filters",
          category: "Supplies",
          special_instructions: "Filters will be provided by tech.",
          unit_price: 29.0,
          price: 29.0,
          is_on_sale: false,
        },
      ]
    : svcResp?.services || [];

  const addSvc = (id) =>
    setSelected((m) => ({ ...m, [id]: Number(m[id] || 0) + 1 }));
  const subSvc = (id) =>
    setSelected((m) => {
      const next = { ...m };
      const v = Number(next[id] || 0) - 1;
      if (v <= 0) delete next[id];
      else next[id] = v;
      return next;
    });

  const selectedCount = useMemo(
    () => Object.values(selected).reduce((a, b) => a + Number(b || 0), 0),
    [selected],
  );

  const priceMap = useMemo(() => {
    return new Map(
      services.map((s) => [
        String(s.id),
        Number((s.price ?? s.unit_price) || 0),
      ]),
    );
  }, [services]);

  const groupedServices = useMemo(() => {
    const groups = {};
    for (const s of services) {
      const cat = s.category || "Other";
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(s);
    }
    const orderedCats = Object.keys(groups).sort((a, b) => a.localeCompare(b));
    for (const cat of orderedCats) {
      groups[cat].sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    }
    return { groups, orderedCats };
  }, [services]);

  const estTotal = useMemo(() => {
    return Object.entries(selected).reduce((sum, [id, qty]) => {
      const unit = priceMap.get(String(id)) || 0;
      return sum + unit * Number(qty || 0);
    }, 0);
  }, [priceMap, selected]);

  const createReq = useMutation({
    mutationFn: async () => {
      if (demo) {
        return { ok: true, id: 9999 };
      }
      const servicesPayload = Object.entries(selected).map(([sid, qty]) => ({
        service_id: Number(sid),
        quantity: Number(qty),
      }));
      const res = await fetch("/api/customer/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: Number(clientId),
          title: title || "Service request",
          description,
          attachments,
          services: servicesPayload,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to submit request");
      return j;
    },
    onSuccess: () => {
      setTitle("");
      setDescription("");
      setAttachments([]);
      setSelected({});
      setOkMsg(
        demo
          ? "Demo: request submitted for Acme HQ."
          : "Request submitted. We'll be in touch.",
      );
      qc.invalidateQueries({ queryKey: ["customer-jobs"] });
    },
    onError: (e) => {
      setErr(e?.message || "Failed to submit request");
    },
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

  const clients = demo
    ? [
        {
          id: 5001,
          name: "Acme HQ",
          address: "123 Main St, Springfield, IL",
        },
        {
          id: 5002,
          name: "Acme Warehouse",
          address: "45 Warehouse Rd, Springfield, IL",
        },
      ]
    : data?.clients || [];

  // NEW: category pill list built from groupedServices + On Sale
  const categoryPills = ["All", "On Sale", ...groupedServices.orderedCats];

  return (
    <ScrollView contentContainerStyle={{ paddingTop: insets.top, padding: 16 }}>
      <StatusBar style="dark" />
      <Text style={{ fontSize: 20, fontWeight: "700", marginBottom: 12 }}>
        Request Service{demo ? " • Demo" : ""}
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
          <View
            style={{
              borderWidth: 1,
              borderColor: "#E5E7EB",
              borderRadius: 10,
              marginBottom: 12,
            }}
          >
            <ScrollView style={{ maxHeight: 160 }}>
              {clients.map((c) => (
                <TouchableOpacity
                  key={c.id}
                  onPress={() => setClientId(String(c.id))}
                  style={{
                    padding: 12,
                    backgroundColor:
                      String(c.id) === String(clientId)
                        ? withAlpha(accent, 0.15)
                        : "#fff",
                    borderBottomWidth: 1,
                    borderColor: "#F3F4F6",
                  }}
                >
                  <Text style={{ fontWeight: "600" }}>{c.name}</Text>
                  {c.address ? (
                    <Text style={{ color: "#6B7280" }}>{c.address}</Text>
                  ) : null}
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>

          {/* NEW: Category filter pills */}
          {clientId ? (
            <ScrollView
              horizontal
              style={{ flexGrow: 0, marginBottom: 8 }}
              showsHorizontalScrollIndicator={false}
            >
              {categoryPills.map((cat) => (
                <TouchableOpacity
                  key={cat}
                  onPress={() => setActiveCat(cat)}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    backgroundColor: activeCat === cat ? "#111827" : "#FFFFFF",
                    marginRight: 8,
                  }}
                >
                  <Text
                    style={{
                      color: activeCat === cat ? "#FFFFFF" : "#111827",
                      fontWeight: "600",
                    }}
                  >
                    {cat}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          ) : null}

          {/* Services menu */}
          {clientId ? (
            <View style={{ marginBottom: 12 }}>
              <Text style={{ color: "#374151", marginBottom: 6 }}>
                Select Services
              </Text>
              {svcLoading && !demo ? (
                <ActivityIndicator />
              ) : services.length === 0 ? (
                <Text style={{ color: "#6B7280" }}>No services available.</Text>
              ) : (
                <View
                  style={{
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    borderRadius: 10,
                  }}
                >
                  <ScrollView style={{ maxHeight: 360 }}>
                    {activeCat === "On Sale"
                      ? (() => {
                          const saleList = services
                            .filter((s) => !!s.is_on_sale)
                            .sort((a, b) =>
                              (a.name || "").localeCompare(b.name || ""),
                            );
                          return (
                            <View key="__onsale" style={{ paddingVertical: 6 }}>
                              <Text
                                style={{
                                  fontWeight: "700",
                                  color: "#111827",
                                  paddingHorizontal: 12,
                                  paddingVertical: 4,
                                }}
                              >
                                On Sale
                              </Text>
                              {saleList.map((s) => {
                                const qty = Number(selected[s.id] || 0);
                                const unit = priceMap.get(String(s.id)) || 0;
                                return (
                                  <View
                                    key={s.id}
                                    style={{
                                      paddingHorizontal: 12,
                                      paddingVertical: 10,
                                      borderTopWidth: 1,
                                      borderColor: "#F3F4F6",
                                    }}
                                  >
                                    <View
                                      style={{
                                        flexDirection: "row",
                                        justifyContent: "space-between",
                                        alignItems: "center",
                                      }}
                                    >
                                      <View
                                        style={{ flex: 1, paddingRight: 8 }}
                                      >
                                        <Text style={{ fontWeight: "600" }}>
                                          {s.name}
                                        </Text>
                                        {s.description ? (
                                          <Text
                                            style={{
                                              color: "#6B7280",
                                              marginTop: 2,
                                            }}
                                          >
                                            {s.description}
                                          </Text>
                                        ) : null}
                                        {s.special_instructions ? (
                                          <Text
                                            style={{
                                              color: "#4B5563",
                                              marginTop: 2,
                                              fontSize: 12,
                                            }}
                                          >
                                            {s.special_instructions}
                                          </Text>
                                        ) : null}
                                      </View>
                                      <View style={{ alignItems: "flex-end" }}>
                                        <Text style={{ fontWeight: "600" }}>
                                          ${unit.toFixed(2)}
                                        </Text>
                                        <View
                                          style={{
                                            marginTop: 4,
                                            backgroundColor: "#FEF3C7",
                                            borderColor: "#F59E0B",
                                            borderWidth: 1,
                                            paddingHorizontal: 6,
                                            paddingVertical: 2,
                                            borderRadius: 6,
                                          }}
                                        >
                                          <Text
                                            style={{
                                              color: "#92400E",
                                              fontSize: 11,
                                              fontWeight: "700",
                                            }}
                                          >
                                            Sale
                                          </Text>
                                        </View>
                                      </View>
                                    </View>
                                    <View
                                      style={{
                                        flexDirection: "row",
                                        justifyContent: "flex-end",
                                        marginTop: 8,
                                        gap: 8,
                                      }}
                                    >
                                      <TouchableOpacity
                                        onPress={() => subSvc(s.id)}
                                        style={{
                                          backgroundColor: "#F3F4F6",
                                          paddingHorizontal: 12,
                                          paddingVertical: 6,
                                          borderRadius: 8,
                                        }}
                                      >
                                        <Text style={{ fontWeight: "700" }}>
                                          −
                                        </Text>
                                      </TouchableOpacity>
                                      <Text
                                        style={{
                                          alignSelf: "center",
                                          minWidth: 24,
                                          textAlign: "center",
                                        }}
                                      >
                                        {qty}
                                      </Text>
                                      <TouchableOpacity
                                        onPress={() => addSvc(s.id)}
                                        style={{
                                          backgroundColor: accent,
                                          paddingHorizontal: 12,
                                          paddingVertical: 6,
                                          borderRadius: 8,
                                        }}
                                      >
                                        <Text
                                          style={{
                                            color: "#fff",
                                            fontWeight: "700",
                                          }}
                                        >
                                          +
                                        </Text>
                                      </TouchableOpacity>
                                    </View>
                                  </View>
                                );
                              })}
                            </View>
                          );
                        })()
                      : groupedServices.orderedCats
                          .filter(
                            (cat) => activeCat === "All" || cat === activeCat,
                          )
                          .map((cat) => (
                            <View key={cat} style={{ paddingVertical: 6 }}>
                              <Text
                                style={{
                                  fontWeight: "700",
                                  color: "#111827",
                                  paddingHorizontal: 12,
                                  paddingVertical: 4,
                                }}
                              >
                                {cat}
                              </Text>
                              {groupedServices.groups[cat].map((s) => {
                                const qty = Number(selected[s.id] || 0);
                                const unit = priceMap.get(String(s.id)) || 0;
                                return (
                                  <View
                                    key={s.id}
                                    style={{
                                      paddingHorizontal: 12,
                                      paddingVertical: 10,
                                      borderTopWidth: 1,
                                      borderColor: "#F3F4F6",
                                    }}
                                  >
                                    <View
                                      style={{
                                        flexDirection: "row",
                                        justifyContent: "space-between",
                                        alignItems: "center",
                                      }}
                                    >
                                      <View
                                        style={{ flex: 1, paddingRight: 8 }}
                                      >
                                        <Text style={{ fontWeight: "600" }}>
                                          {s.name}
                                        </Text>
                                        {s.description ? (
                                          <Text
                                            style={{
                                              color: "#6B7280",
                                              marginTop: 2,
                                            }}
                                          >
                                            {s.description}
                                          </Text>
                                        ) : null}
                                        {s.special_instructions ? (
                                          <Text
                                            style={{
                                              color: "#4B5563",
                                              marginTop: 2,
                                              fontSize: 12,
                                            }}
                                          >
                                            {s.special_instructions}
                                          </Text>
                                        ) : null}
                                      </View>
                                      <View style={{ alignItems: "flex-end" }}>
                                        <Text style={{ fontWeight: "600" }}>
                                          ${unit.toFixed(2)}
                                        </Text>
                                        {s.is_on_sale ? (
                                          <View
                                            style={{
                                              marginTop: 4,
                                              backgroundColor: "#FEF3C7",
                                              borderColor: "#F59E0B",
                                              borderWidth: 1,
                                              paddingHorizontal: 6,
                                              paddingVertical: 2,
                                              borderRadius: 6,
                                            }}
                                          >
                                            <Text
                                              style={{
                                                color: "#92400E",
                                                fontSize: 11,
                                                fontWeight: "700",
                                              }}
                                            >
                                              Sale
                                            </Text>
                                          </View>
                                        ) : null}
                                      </View>
                                    </View>
                                    <View
                                      style={{
                                        flexDirection: "row",
                                        justifyContent: "flex-end",
                                        marginTop: 8,
                                        gap: 8,
                                      }}
                                    >
                                      <TouchableOpacity
                                        onPress={() => subSvc(s.id)}
                                        style={{
                                          backgroundColor: "#F3F4F6",
                                          paddingHorizontal: 12,
                                          paddingVertical: 6,
                                          borderRadius: 8,
                                        }}
                                      >
                                        <Text style={{ fontWeight: "700" }}>
                                          −
                                        </Text>
                                      </TouchableOpacity>
                                      <Text
                                        style={{
                                          alignSelf: "center",
                                          minWidth: 24,
                                          textAlign: "center",
                                        }}
                                      >
                                        {qty}
                                      </Text>
                                      <TouchableOpacity
                                        onPress={() => addSvc(s.id)}
                                        style={{
                                          backgroundColor: accent,
                                          paddingHorizontal: 12,
                                          paddingVertical: 6,
                                          borderRadius: 8,
                                        }}
                                      >
                                        <Text
                                          style={{
                                            color: "#fff",
                                            fontWeight: "700",
                                          }}
                                        >
                                          +
                                        </Text>
                                      </TouchableOpacity>
                                    </View>
                                  </View>
                                );
                              })}
                            </View>
                          ))}
                  </ScrollView>
                </View>
              )}
              <View style={{ marginTop: 8 }}>
                <Text style={{ color: "#374151" }}>
                  Selected: {selectedCount} • Est. total ${estTotal.toFixed(2)}
                </Text>
              </View>
            </View>
          ) : null}

          <Text style={{ color: "#374151", marginBottom: 6 }}>
            Title (optional)
          </Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="e.g., Schedule quarterly maintenance"
            style={{
              borderWidth: 1,
              borderColor: "#E5E7EB",
              borderRadius: 10,
              paddingHorizontal: 12,
              paddingVertical: 10,
              marginBottom: 12,
            }}
          />

          <Text style={{ color: "#374151", marginBottom: 6 }}>Description</Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder="Optional details"
            multiline
            style={{
              borderWidth: 1,
              borderColor: "#E5E7EB",
              borderRadius: 10,
              paddingHorizontal: 12,
              paddingVertical: 10,
              minHeight: 100,
            }}
          />

          <View style={{ marginTop: 12 }}>
            <Text style={{ color: "#374151", marginBottom: 6 }}>
              Photos (optional)
            </Text>
            <ScrollView horizontal style={{ flexGrow: 0 }}>
              {attachments.map((url, idx) => (
                <Image
                  key={idx}
                  source={{ uri: url }}
                  style={{
                    width: 72,
                    height: 72,
                    borderRadius: 8,
                    marginRight: 8,
                  }}
                />
              ))}
            </ScrollView>
            <TouchableOpacity
              onPress={pickImages}
              style={{
                marginTop: 10,
                backgroundColor: "#F3F4F6",
                paddingHorizontal: 16,
                paddingVertical: 10,
                borderRadius: 10,
                alignSelf: "flex-start",
              }}
            >
              <Text style={{ color: "#111827", fontWeight: "600" }}>
                {uploading ? "Uploading…" : "Add Photos"}
              </Text>
            </TouchableOpacity>
            {err ? (
              <Text style={{ color: "#B91C1C", marginTop: 6 }}>{err}</Text>
            ) : null}
            {okMsg ? (
              <Text style={{ color: "#065F46", marginTop: 6 }}>{okMsg}</Text>
            ) : null}
          </View>

          <TouchableOpacity
            disabled={!clientId || selectedCount === 0 || createReq.isLoading}
            onPress={() => createReq.mutate()}
            style={{
              marginTop: 16,
              backgroundColor:
                !clientId || selectedCount === 0 ? "#F3F4F6" : accent,
              paddingHorizontal: 20,
              paddingVertical: 12,
              borderRadius: 10,
            }}
          >
            <Text
              style={{
                color: !clientId || selectedCount === 0 ? "#9CA3AF" : "#fff",
                fontWeight: "600",
              }}
            >
              {createReq.isLoading ? "Submitting..." : "Submit Request"}
            </Text>
          </TouchableOpacity>
        </View>
      )}
    </ScrollView>
  );
}
