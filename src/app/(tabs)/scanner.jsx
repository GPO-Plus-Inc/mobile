import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Alert,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useState, useRef, useEffect } from "react";
import { v1 } from "@/api/v1";
import {
  Scan,
  Package,
  History,
  Settings,
  Camera,
  Bluetooth,
  Wifi,
} from "lucide-react-native";
import KeyboardAvoidingAnimatedView from "@/components/KeyboardAvoidingAnimatedView";
import useBranding from "@/utils/useBranding";
import { Redirect } from "expo-router";
import { useVisibleStaffTabs } from "@/utils/useVisibleStaffTabs";
import { useDsdCapabilities } from "@/utils/useDsdCapabilities";
import { dsdModesFor } from "@/utils/dsdAccess";
import DsdModeBar from "@/components/Dsd/DsdModeBar";
import DsdFlow, { DSD_FLOW_TEXT } from "@/components/Dsd/DsdFlow";
import DsdStockView from "@/components/Dsd/DsdStockView";
import { ToastHost } from "@/components/Toast";
import { BLEND } from "@/constants/brand";
import { accentColor, headerColor, primaryColor } from "@/theme/brand";
import { FONT_FAMILY } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";

// v1.1: quantity_on_hand is an int for the caller's vehicle, or null with no vehicle.
function formatStock(quantity) {
  return Number.isInteger(quantity)
    ? `Stock: ${quantity}`
    : "Stock: not available (no vehicle)";
}

export default function ScannerScreen() {
  const insets = useSafeAreaInsets();
  const [activeTab, setActiveTab] = useState("scanner");
  const [barcode, setBarcode] = useState("");
  const [scanMode, setScanMode] = useState("instant");
  const [foundItems, setFoundItems] = useState([]);
  const [batchHistory, setBatchHistory] = useState([]);
  const [isConnected, setIsConnected] = useState(false);
  const [connectionType, setConnectionType] = useState("bluetooth");
  const inputRef = useRef(null);
  const { accent, header } = useBranding();
  const heading = useBrandFont(FONT_FAMILY.headingBold);
  // GRO-58 Blend: teal primary/accents unless the org set its own accent_color.
  const primary = primaryColor(accent);
  const brandAccent = accentColor(accent);
  const visible = useVisibleStaffTabs();
  const dsd = useDsdCapabilities();
  const [dsdMode, setDsdMode] = useState("lookup");
  const [selectedDsdJob, setSelectedDsdJob] = useState(null);
  if (!visible.scanner) {
    return <Redirect href="/(tabs)/home" />;
  }

  const handleBarcodeChange = (value) => {
    setBarcode(value);

    // Auto-process when barcode length suggests completion
    if (value.length >= 8) {
      setTimeout(() => {
        processBarcodeInstant(value);
      }, 200);
    }
  };

  const processBarcodeInstant = async (scannedBarcode) => {
    if (!scannedBarcode) return;

    try {
      const { data: result } = await v1.lookupBarcode(scannedBarcode);

      if (result.found) {
        setFoundItems((prev) => [
          {
            ...result.item,
            scanned_at: new Date().toISOString(),
          },
          ...prev.slice(0, 49),
        ]);

        // Show success feedback
        Alert.alert(
          "Item Found",
          `${result.item.name} - ${formatStock(result.item.quantity_on_hand)}`,
        );
      } else {
        Alert.alert("Item Not Found", "No inventory item matches this barcode");
      }

      // Clear input for next scan
      setBarcode("");
      if (inputRef.current) {
        inputRef.current.focus();
      }
    } catch (error) {
      console.error("Barcode scan error:", error);
      Alert.alert("Error", "Failed to process barcode scan");
    }
  };

  const handleManualSearch = () => {
    if (barcode.trim()) {
      processBarcodeInstant(barcode.trim());
    }
  };

  const connectScanner = () => {
    // Simulate connection
    setIsConnected(!isConnected);
    Alert.alert(
      isConnected ? "Disconnected" : "Connected",
      `Ring scanner ${isConnected ? "disconnected from" : "connected via"} ${connectionType}`,
    );
  };

  const clearData = () => {
    setFoundItems([]);
    setBatchHistory([]);
    Alert.alert("Success", "All scan data cleared");
  };

  const TabButton = ({ id, icon: Icon, label, count = 0 }) => (
    <TouchableOpacity
      onPress={() => setActiveTab(id)}
      style={{
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderBottomWidth: 2,
        borderBottomColor: activeTab === id ? BLEND.primary : "transparent",
        alignItems: "center",
        flex: 1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Icon size={16} color={activeTab === id ? BLEND.primary : "#6B7280"} />
        <Text
          style={{
            marginLeft: 6,
            fontSize: 14,
            fontWeight: "500",
            color: activeTab === id ? BLEND.primary : "#6B7280",
          }}
        >
          {label} {count > 0 && `(${count})`}
        </Text>
      </View>
    </TouchableOpacity>
  );

  // DSD (stage only): with feature_flags.dsd on and a stock.* key, the Scanner tab gets Load / Deliver / Return /
  // Truck stock modes next to the existing barcode lookup. Without them nothing below changes.
  const dsdModes = dsdModesFor(dsd);
  const dsdView = dsd.any && dsdMode !== "lookup" && dsdModes.includes(dsdMode) ? dsdMode : null;
  if (dsdView) {
    return (
      <View style={{ flex: 1, backgroundColor: "#F9FAFB" }}>
        <StatusBar style="light" />
        <View
          style={{
            backgroundColor: headerColor(header),
            paddingTop: insets.top + 16,
            paddingBottom: 12,
            paddingHorizontal: 16,
          }}
        >
          <Text style={[{ fontSize: 20, fontWeight: "bold", color: BLEND.onHeader }, heading]}>
            {dsdView === "stock" ? "Truck stock" : DSD_FLOW_TEXT[dsdView].title}
          </Text>
        </View>
        <DsdModeBar modes={dsdModes} mode={dsdMode} onChange={setDsdMode} />
        <KeyboardAvoidingAnimatedView style={{ flex: 1 }} behavior="padding">
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 20 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {dsdView === "stock" ? <DsdStockView /> : <DsdFlow key={dsdView} mode={dsdView} initialJob={selectedDsdJob} onSelectJob={setSelectedDsdJob} />}
          </ScrollView>
        </KeyboardAvoidingAnimatedView>
        <ToastHost />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: "#F9FAFB" }}>
      <StatusBar style="light" />

      {/* Header */}
      <View
        style={{
          backgroundColor: headerColor(header),
          paddingTop: insets.top + 16,
          paddingBottom: 16,
          paddingHorizontal: 16,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <View
              style={{
                padding: 8,
                backgroundColor: BLEND.primaryTint,
                borderRadius: 8,
              }}
            >
              <Scan size={24} color={BLEND.primary} />
            </View>
            <View>
              <Text
                style={[{ fontSize: 20, fontWeight: "bold", color: BLEND.onHeader }, heading]}
              >
                Barcode Scanner
              </Text>
              <Text style={{ fontSize: 14, color: BLEND.onHeaderMuted }}>
                HW0010 Ring Scanner
              </Text>
            </View>
          </View>

          {/* Connection Status */}
          <TouchableOpacity
            onPress={connectScanner}
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 12,
              paddingVertical: 6,
              backgroundColor: isConnected ? "#DCFCE7" : "#F3F4F6",
              borderRadius: 20,
              borderWidth: 1,
              borderColor: isConnected ? "#16A34A" : brandAccent,
            }}
          >
            {connectionType === "bluetooth" ? (
              <Bluetooth size={14} color={isConnected ? "#16A34A" : brandAccent} />
            ) : (
              <Wifi size={14} color={isConnected ? "#16A34A" : brandAccent} />
            )}
            <Text
              style={{
                marginLeft: 4,
                fontSize: 12,
                fontWeight: "600",
                color: isConnected ? "#16A34A" : brandAccent,
              }}
            >
              {isConnected ? "Connected" : "Tap to Connect"}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {dsd.any ? (
        <DsdModeBar modes={dsdModes} mode={dsdMode} onChange={setDsdMode} />
      ) : null}

      {/* Tab Navigation */}
      <View
        style={{
          backgroundColor: "#FFFFFF",
          borderBottomWidth: 1,
          borderBottomColor: "#E5E7EB",
        }}
      >
        <View style={{ flexDirection: "row" }}>
          <TabButton id="scanner" icon={Scan} label="Scanner" />
          <TabButton
            id="items"
            icon={Package}
            label="Items"
            count={foundItems.length}
          />
          <TabButton
            id="history"
            icon={History}
            label="History"
            count={batchHistory.length}
          />
          <TabButton id="settings" icon={Settings} label="Settings" />
        </View>
      </View>

      <KeyboardAvoidingAnimatedView style={{ flex: 1 }} behavior="padding">
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            padding: 16,
            paddingBottom: insets.bottom + 20,
          }}
          showsVerticalScrollIndicator={false}
        >
          {activeTab === "scanner" && (
            <View>
              {/* Scanner Interface */}
              <View
                style={{
                  backgroundColor: "#FFFFFF",
                  borderRadius: 12,
                  padding: 16,
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  marginBottom: 16,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    marginBottom: 16,
                  }}
                >
                  <View
                    style={{
                      padding: 8,
                      backgroundColor: BLEND.primaryTint,
                      borderRadius: 8,
                    }}
                  >
                    <Scan size={20} color={BLEND.primary} />
                  </View>
                  <View style={{ marginLeft: 12, flex: 1 }}>
                    <Text
                      style={{
                        fontSize: 16,
                        fontWeight: "600",
                        color: "#111827",
                      }}
                    >
                      Scan Mode: {scanMode === "instant" ? "Instant" : "Batch"}
                    </Text>
                    <Text style={{ fontSize: 14, color: "#6B7280" }}>
                      Focus input and scan barcodes
                    </Text>
                  </View>
                </View>

                {/* Barcode Input */}
                <View style={{ marginBottom: 16 }}>
                  <TextInput
                    ref={inputRef}
                    value={barcode}
                    onChangeText={handleBarcodeChange}
                    placeholder="Scan barcode or type manually..."
                    style={{
                      borderWidth: 1,
                      borderColor: "#D1D5DB",
                      borderRadius: 8,
                      paddingHorizontal: 12,
                      paddingVertical: 10,
                      fontSize: 16,
                      backgroundColor: "#FFFFFF",
                    }}
                    autoFocus={true}
                    onSubmitEditing={handleManualSearch}
                    returnKeyType="search"
                  />
                </View>

                <TouchableOpacity
                  onPress={handleManualSearch}
                  disabled={!barcode.trim()}
                  style={{
                    backgroundColor: barcode.trim() ? BLEND.primary : "#D1D5DB",
                    paddingVertical: 12,
                    borderRadius: 8,
                    alignItems: "center",
                    marginBottom: 16,
                  }}
                >
                  <Text
                    style={{
                      color: "#FFFFFF",
                      fontSize: 16,
                      fontWeight: "600",
                    }}
                  >
                    Search
                  </Text>
                </TouchableOpacity>

                {/* Instructions */}
                <View
                  style={{
                    backgroundColor: BLEND.primaryTint,
                    borderRadius: 8,
                    padding: 12,
                    borderWidth: 1,
                    borderColor: BLEND.primaryTintBorder,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "600",
                      color: BLEND.primaryPressed,
                      marginBottom: 8,
                    }}
                  >
                    Ring Scanner Instructions:
                  </Text>
                  <Text
                    style={{ fontSize: 12, color: BLEND.primaryPressed, lineHeight: 16 }}
                  >
                    • Connect via Bluetooth, 2.4G wireless, or USB{"\n"}• Focus
                    this input field and scan items{"\n"}• Supports 1D, 2D, and
                    QR codes{"\n"}• Items appear immediately after scanning
                  </Text>
                </View>
              </View>

              {/* Mode Toggle */}
              <View
                style={{
                  backgroundColor: "#FFFFFF",
                  borderRadius: 12,
                  padding: 16,
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                }}
              >
                <Text
                  style={{
                    fontSize: 16,
                    fontWeight: "600",
                    color: "#111827",
                    marginBottom: 12,
                  }}
                >
                  Scanning Mode
                </Text>
                <View
                  style={{
                    flexDirection: "row",
                    borderRadius: 8,
                    overflow: "hidden",
                    borderWidth: 1,
                    borderColor: "#D1D5DB",
                  }}
                >
                  <TouchableOpacity
                    onPress={() => setScanMode("instant")}
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      alignItems: "center",
                      backgroundColor:
                        scanMode === "instant" ? BLEND.primary : "#FFFFFF",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: "600",
                        color: scanMode === "instant" ? "#FFFFFF" : "#6B7280",
                      }}
                    >
                      Instant
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setScanMode("batch")}
                    style={{
                      flex: 1,
                      paddingVertical: 10,
                      alignItems: "center",
                      backgroundColor:
                        scanMode === "batch" ? BLEND.primary : "#FFFFFF",
                      borderLeftWidth: 1,
                      borderLeftColor: "#D1D5DB",
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: "600",
                        color: scanMode === "batch" ? "#FFFFFF" : "#6B7280",
                      }}
                    >
                      Batch
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          )}

          {activeTab === "items" && (
            <View>
              {foundItems.length === 0 ? (
                <View
                  style={{
                    backgroundColor: "#FFFFFF",
                    borderRadius: 12,
                    padding: 32,
                    alignItems: "center",
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                  }}
                >
                  <Package size={48} color="#D1D5DB" />
                  <Text
                    style={{
                      fontSize: 18,
                      fontWeight: "600",
                      color: "#111827",
                      marginTop: 12,
                    }}
                  >
                    No Items Found
                  </Text>
                  <Text
                    style={{
                      fontSize: 14,
                      color: "#6B7280",
                      textAlign: "center",
                      marginTop: 8,
                    }}
                  >
                    Start scanning items to see them appear here
                  </Text>
                  <TouchableOpacity
                    onPress={() => setActiveTab("scanner")}
                    style={{
                      backgroundColor: BLEND.primary,
                      paddingHorizontal: 16,
                      paddingVertical: 8,
                      borderRadius: 8,
                      marginTop: 16,
                    }}
                  >
                    <Text
                      style={{
                        color: "#FFFFFF",
                        fontSize: 14,
                        fontWeight: "600",
                      }}
                    >
                      Start Scanning
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View>
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 16,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 18,
                        fontWeight: "600",
                        color: "#111827",
                      }}
                    >
                      Recently Found Items
                    </Text>
                    <TouchableOpacity onPress={() => setFoundItems([])}>
                      <Text
                        style={{
                          fontSize: 14,
                          color: primary,
                          fontWeight: "600",
                        }}
                      >
                        Clear All
                      </Text>
                    </TouchableOpacity>
                  </View>
                  {foundItems.map((item, index) => (
                    <View
                      key={index}
                      style={{
                        backgroundColor: "#FFFFFF",
                        borderRadius: 8,
                        padding: 16,
                        marginBottom: 12,
                        borderWidth: 1,
                        borderColor: "#E5E7EB",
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
                      <Text
                        style={{ fontSize: 14, color: "#6B7280", marginTop: 4 }}
                      >
                        {item.description}
                      </Text>
                      <View
                        style={{
                          flexDirection: "row",
                          justifyContent: "space-between",
                          marginTop: 8,
                        }}
                      >
                        <View>
                          <Text style={{ fontSize: 12, color: "#6B7280" }}>
                            SKU: {item.sku} | {formatStock(item.quantity_on_hand)}
                          </Text>
                          <Text
                            style={{
                              fontSize: 12,
                              color: "#6B7280",
                              marginTop: 2,
                            }}
                          >
                            {new Date(item.scanned_at).toLocaleString()}
                          </Text>
                        </View>
                        <Text
                          style={{
                            fontSize: 16,
                            fontWeight: "600",
                            color: "#059669",
                          }}
                        >
                          ${parseFloat(item.unit_price || 0).toFixed(2)}
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </View>
          )}

          {activeTab === "settings" && (
            <View>
              <View
                style={{
                  backgroundColor: "#FFFFFF",
                  borderRadius: 12,
                  padding: 16,
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  marginBottom: 16,
                }}
              >
                <Text
                  style={{
                    fontSize: 18,
                    fontWeight: "600",
                    color: "#111827",
                    marginBottom: 16,
                  }}
                >
                  HW0010 Ring Scanner
                </Text>

                <View style={{ marginBottom: 16 }}>
                  <Text
                    style={{
                      fontSize: 16,
                      fontWeight: "600",
                      color: "#111827",
                      marginBottom: 8,
                    }}
                  >
                    Connection Type
                  </Text>
                  <View style={{ gap: 8 }}>
                    {[
                      {
                        id: "bluetooth",
                        label: "Bluetooth",
                        icon: Bluetooth,
                        desc: "Pair with device in Bluetooth settings",
                      },
                      {
                        id: "wireless",
                        label: "2.4G Wireless",
                        icon: Wifi,
                        desc: "Use included USB dongle",
                      },
                      {
                        id: "usb",
                        label: "USB Wired",
                        icon: Package,
                        desc: "Plug and play, no setup required",
                      },
                    ].map((option) => (
                      <TouchableOpacity
                        key={option.id}
                        onPress={() => setConnectionType(option.id)}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          padding: 12,
                          borderRadius: 8,
                          backgroundColor:
                            connectionType === option.id
                              ? BLEND.primaryTint
                              : "#F9FAFB",
                          borderWidth: 1,
                          borderColor:
                            connectionType === option.id
                              ? BLEND.primary
                              : "#E5E7EB",
                        }}
                      >
                        <option.icon
                          size={20}
                          color={
                            connectionType === option.id ? BLEND.primary : "#6B7280"
                          }
                        />
                        <View style={{ marginLeft: 12, flex: 1 }}>
                          <Text
                            style={{
                              fontSize: 14,
                              fontWeight: "600",
                              color:
                                connectionType === option.id
                                  ? BLEND.primary
                                  : "#111827",
                            }}
                          >
                            {option.label}
                          </Text>
                          <Text
                            style={{
                              fontSize: 12,
                              color: "#6B7280",
                              marginTop: 2,
                            }}
                          >
                            {option.desc}
                          </Text>
                        </View>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>

                <TouchableOpacity
                  onPress={connectScanner}
                  style={{
                    backgroundColor: isConnected ? brandAccent : BLEND.primary,
                    paddingVertical: 12,
                    borderRadius: 8,
                    alignItems: "center",
                    marginBottom: 16,
                  }}
                >
                  <Text
                    style={{
                      color: "#FFFFFF",
                      fontSize: 16,
                      fontWeight: "600",
                    }}
                  >
                    {isConnected ? "Disconnect Scanner" : "Connect Scanner"}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  onPress={clearData}
                  style={{
                    backgroundColor: primary,
                    paddingVertical: 12,
                    borderRadius: 8,
                    alignItems: "center",
                  }}
                >
                  <Text
                    style={{
                      color: "#FFFFFF",
                      fontSize: 16,
                      fontWeight: "600",
                    }}
                  >
                    Clear All Data
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingAnimatedView>
    </View>
  );
}
