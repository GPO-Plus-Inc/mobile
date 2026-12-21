import { View, Text, Switch, TouchableOpacity, Alert } from "react-native";
import {
  MapPin,
  Shield,
  Battery,
  Settings,
  Eye,
  EyeOff,
  Zap,
  ZapOff,
} from "lucide-react-native";
import { LOCATION_HISTORY_DISCLOSURE } from "@/constants/accountDeletion";
import { BLEND } from "@/constants/brand";

export function LocationControl({
  isTracking,
  trackingActive = isTracking,
  hasPermission,
  manualOverride,
  privacyMode,
  batteryMode,
  error,
  onToggleManualControl,
  onTogglePrivacyMode,
  onToggleBatteryMode,
  onStartTracking,
  onStopTracking,
  onRequestPermissions,
  locationConfig,
}) {
  const handleManualControlToggle = (value) => {
    if (value) {
      Alert.alert(
        "Enable Manual Control?",
        "This will disable automatic GPS tracking with the timer. You'll need to start and stop tracking manually.",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Enable", onPress: () => onToggleManualControl(true) },
        ],
      );
    } else {
      onToggleManualControl(false);
    }
  };

  const handlePrivacyModeToggle = (value) => {
    if (value) {
      Alert.alert(
        "Enable Privacy Mode?",
        "This will immediately stop location tracking and prevent any GPS recording until disabled.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Enable Privacy Mode",
            onPress: () => onTogglePrivacyMode(true),
          },
        ],
      );
    } else {
      onTogglePrivacyMode(false);
    }
  };

  const getTrackingStatus = () => {
    if (!hasPermission) return "No Permission";
    if (privacyMode) return "Privacy Mode";
    if (trackingActive) return batteryMode ? "Active (Battery Save)" : "Active";
    return "Stopped";
  };

  const getStatusColor = () => {
    if (!hasPermission) return "#EF4444"; // Red
    if (privacyMode) return "#F59E0B"; // Yellow
    if (trackingActive) return "#10B981"; // Green
    return "#6B7280"; // Gray
  };

  const getConfigInfo = () => {
    if (!locationConfig) return null;
    const config = locationConfig();

    if (batteryMode) {
      return `Battery Mode: ${config.foreground.timeInterval / 1000}s intervals, ±${config.foreground.distanceInterval}m`;
    } else {
      return `High Accuracy: ${config.foreground.timeInterval / 1000}s intervals, ±${config.foreground.distanceInterval}m`;
    }
  };

  return (
    <View
      style={{
        backgroundColor: "white",
        borderRadius: 12,
        padding: 16,
        marginBottom: 16,
      }}
    >
      {/* Header */}
      <View
        style={{ flexDirection: "row", alignItems: "center", marginBottom: 16 }}
      >
        <View
          style={{
            width: 40,
            height: 40,
            backgroundColor: BLEND.primaryTint,
            borderRadius: 20,
            justifyContent: "center",
            alignItems: "center",
            marginRight: 12,
          }}
        >
          <MapPin size={20} color={BLEND.primary} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 18, fontWeight: "600", color: "#111827" }}>
            Location Tracking
          </Text>
          <View
            style={{ flexDirection: "row", alignItems: "center", marginTop: 4 }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                backgroundColor: getStatusColor(),
                borderRadius: 4,
                marginRight: 8,
              }}
            />
            <Text style={{ fontSize: 14, color: "#6B7280" }}>
              {getTrackingStatus()}
            </Text>
          </View>
        </View>
      </View>

      {/* Error Display */}
      {error && (
        <View
          style={{
            backgroundColor: "#FEF2F2",
            borderColor: "#F87171",
            borderWidth: 1,
            borderRadius: 8,
            padding: 12,
            marginBottom: 16,
          }}
        >
          <Text style={{ color: "#DC2626", fontSize: 14 }}>{error}</Text>
        </View>
      )}

      <Text style={{ color: "#6B7280", fontSize: 13, marginBottom: 12, lineHeight: 18 }}>
        {LOCATION_HISTORY_DISCLOSURE}
      </Text>

      {/* Permission Status */}
      {!hasPermission && (
        <View
          style={{
            backgroundColor: "#FEF3C7",
            borderColor: "#F59E0B",
            borderWidth: 1,
            borderRadius: 8,
            padding: 12,
            marginBottom: 16,
          }}
        >
          <Text style={{ color: "#92400E", fontSize: 14, marginBottom: 8 }}>
            Location permission required for GPS tracking
          </Text>
          <TouchableOpacity
            onPress={onRequestPermissions}
            style={{
              backgroundColor: "#F59E0B",
              borderRadius: 6,
              padding: 8,
              alignItems: "center",
            }}
          >
            <Text style={{ color: "white", fontWeight: "600", fontSize: 14 }}>
              Grant Permission
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Controls */}
      {hasPermission && (
        <View>
          {/* Manual Control Toggle */}
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              paddingVertical: 12,
              borderBottomWidth: 1,
              borderBottomColor: "#F3F4F6",
            }}
          >
            <View
              style={{ flexDirection: "row", alignItems: "center", flex: 1 }}
            >
              <Settings size={20} color="#6B7280" style={{ marginRight: 12 }} />
              <View>
                <Text
                  style={{ fontSize: 16, fontWeight: "500", color: "#111827" }}
                >
                  Manual Control
                </Text>
                <Text style={{ fontSize: 14, color: "#6B7280" }}>
                  Override automatic timer-based tracking
                </Text>
              </View>
            </View>
            <Switch
              value={manualOverride}
              onValueChange={handleManualControlToggle}
              trackColor={{ false: "#D1D5DB", true: BLEND.primaryTintBorder }}
              thumbColor={manualOverride ? BLEND.primary : "#F9FAFB"}
            />
          </View>

          {/* Privacy Mode Toggle */}
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              paddingVertical: 12,
              borderBottomWidth: 1,
              borderBottomColor: "#F3F4F6",
            }}
          >
            <View
              style={{ flexDirection: "row", alignItems: "center", flex: 1 }}
            >
              {privacyMode ? (
                <EyeOff size={20} color="#F59E0B" style={{ marginRight: 12 }} />
              ) : (
                <Eye size={20} color="#6B7280" style={{ marginRight: 12 }} />
              )}
              <View>
                <Text
                  style={{ fontSize: 16, fontWeight: "500", color: "#111827" }}
                >
                  Privacy Mode
                </Text>
                <Text style={{ fontSize: 14, color: "#6B7280" }}>
                  Temporarily pause all location tracking
                </Text>
              </View>
            </View>
            <Switch
              value={privacyMode}
              onValueChange={handlePrivacyModeToggle}
              trackColor={{ false: "#D1D5DB", true: "#FCD34D" }}
              thumbColor={privacyMode ? "#F59E0B" : "#F9FAFB"}
            />
          </View>

          {/* Battery Mode Toggle */}
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              paddingVertical: 12,
              borderBottomWidth: 1,
              borderBottomColor: "#F3F4F6",
            }}
          >
            <View
              style={{ flexDirection: "row", alignItems: "center", flex: 1 }}
            >
              {batteryMode ? (
                <Battery
                  size={20}
                  color="#10B981"
                  style={{ marginRight: 12 }}
                />
              ) : (
                <Zap size={20} color="#6B7280" style={{ marginRight: 12 }} />
              )}
              <View>
                <Text
                  style={{ fontSize: 16, fontWeight: "500", color: "#111827" }}
                >
                  Battery Saver
                </Text>
                <Text style={{ fontSize: 14, color: "#6B7280" }}>
                  Reduce GPS accuracy to save battery
                </Text>
              </View>
            </View>
            <Switch
              value={batteryMode}
              onValueChange={onToggleBatteryMode}
              trackColor={{ false: "#D1D5DB", true: "#86EFAC" }}
              thumbColor={batteryMode ? "#10B981" : "#F9FAFB"}
            />
          </View>

          {/* Manual Start/Stop Buttons (only show in manual mode) */}
          {manualOverride && !privacyMode && (
            <View
              style={{
                flexDirection: "row",
                marginTop: 16,
                gap: 12,
              }}
            >
              <TouchableOpacity
                onPress={onStartTracking}
                disabled={isTracking}
                style={{
                  flex: 1,
                  backgroundColor: isTracking ? "#D1D5DB" : "#10B981",
                  borderRadius: 8,
                  padding: 12,
                  alignItems: "center",
                  opacity: isTracking ? 0.6 : 1,
                }}
              >
                <Text
                  style={{
                    color: "white",
                    fontWeight: "600",
                    fontSize: 16,
                  }}
                >
                  Start Tracking
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={onStopTracking}
                disabled={!isTracking}
                style={{
                  flex: 1,
                  backgroundColor: !isTracking ? "#D1D5DB" : "#EF4444",
                  borderRadius: 8,
                  padding: 12,
                  alignItems: "center",
                  opacity: !isTracking ? 0.6 : 1,
                }}
              >
                <Text
                  style={{
                    color: "white",
                    fontWeight: "600",
                    fontSize: 16,
                  }}
                >
                  Stop Tracking
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Configuration Info */}
          {getConfigInfo() && (
            <View
              style={{
                marginTop: 16,
                padding: 12,
                backgroundColor: "#F9FAFB",
                borderRadius: 8,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  color: "#6B7280",
                  textAlign: "center",
                }}
              >
                {getConfigInfo()}
              </Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}
