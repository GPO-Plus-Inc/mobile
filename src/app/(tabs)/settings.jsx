import { View, Text, TouchableOpacity, ScrollView, Alert } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useAuth } from "@/utils/auth/useAuth";
import { useUser } from "@/utils/useUser";
import { useAuthStore } from "@/utils/auth/store";
import { useLocationTracking } from "@/hooks/useLocationTracking";
import { useOfflineSync } from "@/hooks/useOfflineSync";
import { LocationControl } from "@/components/LocationControl";
import { useRoleCapabilities } from "@/utils/useRoleCapabilities";
import { OfflineSyncStatus } from "@/components/OfflineSyncStatus";
import { LogOut, User, Bluetooth, Wifi, Package } from "lucide-react-native";
import { router } from "expo-router";
import { useState } from "react";
import useBranding from "@/utils/useBranding";
import { CrashTestPanel } from "@/components/CrashTestPanel";
import { v1 } from "@/api/v1";
import { startTrackingIfClockedIn } from "@/utils/locationClockGate";
import { useAnyLocationTracking } from "@/utils/locationTrackingStatus";
import { BLEND, FONT_FAMILY } from "@/constants/brand";
import { headerColor, primaryColor } from "@/theme/brand";
import { useBrandFont } from "@/theme/fonts";
import { AppUpdateCard } from "@/components/AppUpdate";

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const { signOut } = useAuth();
  const caps = useRoleCapabilities();
  const { data: fetchedUser, loading: userLoading } = useUser();
  // Gate B F-4 / Security #56 N-2: the session profile (from sign-in / app start) only stands in WHILE /v1/me is
  // loading. After it has loaded, a failed /v1/me shows no name (the "User" placeholder), so the failure stays visible.
  const sessionUser = useAuthStore((s) => s.user);
  const user = fetchedUser || (userLoading ? sessionUser : null);
  const { accent, header } = useBranding();
  // GRO-58 Blend: primary actions use the accessible dark teal unless the org set its own accent_color.
  const primary = primaryColor(accent);
  const heading = useBrandFont(FONT_FAMILY.headingBold);
  const buttonFont = useBrandFont(FONT_FAMILY.button);
  // QA Gate B F-6: the tracking that really runs is owned by the tabs layout's hook (the F-3 GPS badge reads it),
  // not by this screen's manual hook, so the status card reads the shared flag too.
  const anyTracking = useAnyLocationTracking();

  // Location tracking hook with all new features
  const {
    location,
    isTracking,
    hasPermission,
    error: locationError,
    manualOverride,
    privacyMode,
    batteryMode,
    locationSettings,
    requestPermissions,
    getCurrentLocation,
    startTracking,
    stopTracking,
    toggleManualControl,
    togglePrivacyMode,
    toggleBatteryMode,
    getLocationConfig,
  } = useLocationTracking(null, false); // Not tied to job, manual control only

  // Offline sync functionality
  const {
    isOnline,
    isSyncing,
    syncError,
    syncNotice,
    dismissSyncNotice,
    lastSyncTime,
    pendingCount,
    syncIssues,
    dismissSyncIssue,
    forceSync,
    clearOfflineData,
  } = useOfflineSync();

  // MQA-24: the Delete account entry is tucked inside a collapsed-by-default "Manage Account" disclosure
  // at the very bottom of Settings, so it cannot be tapped by accident next to Sign Out.
  const [manageAccountOpen, setManageAccountOpen] = useState(false);

  // Scanner controls (moved here from the Scanner tab)
  const [isConnected, setIsConnected] = useState(false);
  const [connectionType, setConnectionType] = useState("bluetooth");

  const connectScanner = () => {
    setIsConnected((prev) => !prev);
  };

  const clearScannerData = () => {
    // This would clear any local cached scan data if maintained globally
    // For now, this acts as a no-op UI confirmation point
  };

  return (
    <View style={{ flex: 1, backgroundColor: "#F9FAFB" }}>
      <StatusBar style="light" />

      {/* Header */}
      <View
        style={{
          backgroundColor: headerColor(header),
          paddingTop: insets.top,
          paddingBottom: 24,
          paddingHorizontal: 20,
        }}
      >
        <View style={{ marginTop: 16 }}>
          <Text style={[{ fontSize: 24, fontWeight: "bold", color: "#fff" }, heading]}>
            Settings
          </Text>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: 16,
          paddingBottom: insets.bottom + 20,
        }}
        showsVerticalScrollIndicator={false}
      >
        {/* User Info */}
        <View
          style={{
            backgroundColor: "#fff",
            borderRadius: 12,
            padding: 16,
            marginBottom: 16,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View
              style={{
                width: 40,
                height: 40,
                borderRadius: 20,
                backgroundColor: BLEND.primary,
                alignItems: "center",
                justifyContent: "center",
                marginRight: 12,
              }}
            >
              <User size={20} color="#fff" />
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={{ fontSize: 16, fontWeight: "600", color: "#374151" }}
              >
                {user?.name || "User"}
              </Text>
              <Text style={{ fontSize: 14, color: "#6B7280", marginTop: 2 }}>
                {user?.email}
              </Text>
            </View>
          </View>
        </View>

        {/* Offline Sync Status */}
        <OfflineSyncStatus
          isOnline={isOnline}
          isSyncing={isSyncing}
          syncError={syncError}
          syncNotice={syncNotice}
          onDismissNotice={dismissSyncNotice}
          lastSyncTime={lastSyncTime}
          pendingCount={pendingCount}
          syncIssues={syncIssues}
          onDismissIssue={dismissSyncIssue}
          onForceSync={forceSync}
          onClearOfflineData={clearOfflineData}
        />

        {/* Location Control (roles without tracking.report never get GPS controls) */}
        {caps.gpsTracking && (
        <LocationControl
          isTracking={isTracking}
          trackingActive={isTracking || anyTracking}
          hasPermission={hasPermission}
          manualOverride={manualOverride}
          privacyMode={privacyMode}
          batteryMode={batteryMode}
          error={locationError}
          onToggleManualControl={toggleManualControl}
          onTogglePrivacyMode={togglePrivacyMode}
          onToggleBatteryMode={toggleBatteryMode}
          onStartTracking={() =>
            startTrackingIfClockedIn({ api: v1, start: startTracking, alert: Alert.alert })
          }
          onStopTracking={stopTracking}
          onRequestPermissions={requestPermissions}
          locationConfig={getLocationConfig}
        />
        )}

        {/* Scanner Connection & Controls (moved from bottom tab) */}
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
            Ring Scanner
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
                      connectionType === option.id ? BLEND.primaryTint : "#F9FAFB",
                    borderWidth: 1,
                    borderColor:
                      connectionType === option.id ? primary : "#E5E7EB",
                  }}
                >
                  <option.icon
                    size={20}
                    color={connectionType === option.id ? primary : "#6B7280"}
                  />
                  <View style={{ marginLeft: 12, flex: 1 }}>
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: "600",
                        color:
                          connectionType === option.id ? primary : "#111827",
                      }}
                    >
                      {option.label}
                    </Text>
                    <Text
                      style={{ fontSize: 12, color: "#6B7280", marginTop: 2 }}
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
              backgroundColor: primary,
              paddingVertical: 12,
              borderRadius: 8,
              alignItems: "center",
              marginBottom: 12,
            }}
          >
            <Text style={[{ color: "#FFFFFF", fontSize: 16, fontWeight: "600" }, buttonFont]}>
              {isConnected ? "Disconnect Scanner" : "Connect Scanner"}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={clearScannerData}
            style={{
              backgroundColor: primary,
              paddingVertical: 12,
              borderRadius: 8,
              alignItems: "center",
            }}
          >
            <Text style={[{ color: "#FFFFFF", fontSize: 16, fontWeight: "600" }, buttonFont]}>
              Clear All Data
            </Text>
          </TouchableOpacity>
        </View>

        {/* Settings Options */}
        <View
          style={{
            backgroundColor: "#fff",
            borderRadius: 12,
            marginBottom: 16,
          }}
        >
          <TouchableOpacity
            onPress={() => signOut()}
            style={{
              flexDirection: "row",
              alignItems: "center",
              padding: 16,
            }}
          >
            <LogOut size={20} color="#EF4444" />
            <Text
              style={{
                fontSize: 16,
                color: "#EF4444",
                marginLeft: 12,
                fontWeight: "500",
              }}
            >
              Sign Out
            </Text>
          </TouchableOpacity>
        </View>

        {/* App Info */}
        <View style={{ alignItems: "center", marginTop: 20 }}>
          {/* vc21 (Bryan): label this build as the beta version. */}
          <Text testID="settings-app-version" style={{ fontSize: 12, color: "#9CA3AF" }}>
            Field Service Manager v1.0 (Beta)
          </Text>
          {/* Show offline indicator in app info if needed */}
          {!isOnline && (
            <Text style={{ fontSize: 12, color: "#F59E0B", marginTop: 4 }}>
              ● Working Offline
            </Text>
          )}
        </View>
        <CrashTestPanel />

        {/* vc15: Android App Update card, above the tucked MQA-24 Manage Account section (which stays last). */}
        <AppUpdateCard />

        {/* MQA-24: low-visibility account management, last item on the screen, below the app version.
            Collapsed by default. Shown to every role (Apple 5.1.1(v) / Google Play: deletion stays reachable
            in the app). Expanding reveals a subtle text link that opens the same /account/delete flow. */}
        <View style={{ alignItems: "center", marginTop: 24 }} testID="settings-manage-account-section">
          <TouchableOpacity
            onPress={() => setManageAccountOpen((open) => !open)}
            accessibilityRole="button"
            accessibilityLabel="Manage Account"
            accessibilityState={{ expanded: manageAccountOpen }}
            accessibilityHint={manageAccountOpen ? "Hides account options" : "Shows account options"}
            testID="settings-manage-account"
            hitSlop={{ top: 8, bottom: 8, left: 16, right: 16 }}
            style={{ paddingVertical: 8, paddingHorizontal: 12 }}
          >
            <Text style={{ fontSize: 12, color: "#9CA3AF" }}>
              {manageAccountOpen ? "Manage Account \u25B4" : "Manage Account \u25BE"}
            </Text>
          </TouchableOpacity>
          {manageAccountOpen && (
            <TouchableOpacity
              onPress={() => router.push("/account/delete")}
              accessibilityRole="button"
              accessibilityLabel="Delete account"
              accessibilityHint="Opens the account deletion screen"
              testID="settings-delete-account"
              hitSlop={{ top: 6, bottom: 6, left: 16, right: 16 }}
              style={{ paddingVertical: 8, paddingHorizontal: 12, marginTop: 4 }}
            >
              <Text
                style={{
                  fontSize: 12,
                  color: "#9CA3AF",
                  textDecorationLine: "underline",
                }}
              >
                Delete account
              </Text>
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
    </View>
  );
}
