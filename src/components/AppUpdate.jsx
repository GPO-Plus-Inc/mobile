// vc15: Blend-styled Android update UI. AppUpdateBanner (non-blocking, above the tab content) and
// AppUpdateCard (Settings). Copy is fixed; no server text is ever shown.
import { View, Text, TouchableOpacity, ActivityIndicator } from "react-native";
import { Download, Settings as SettingsGlyph, X } from "lucide-react-native";
import { BLEND, FONT_FAMILY } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";
import { UPDATE_STATUS } from "@/utils/appUpdate";
import { useAppUpdate } from "@/hooks/useAppUpdateCheck";

export function latestLabel(latestVersionName, latestVersionCode) {
  const code = latestVersionCode != null ? " (Build " + latestVersionCode + ")" : "";
  return latestVersionName ? "v" + latestVersionName + code : "Build " + latestVersionCode;
}

export function AppUpdateBanner() {
  const u = useAppUpdate();
  const buttonFont = useBrandFont(FONT_FAMILY.button);
  if (!u.showBanner) return null;
  return (
    <View
      testID="app-update-banner"
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        alignItems: "center",
        backgroundColor: BLEND.primaryTint,
        borderBottomWidth: 1,
        borderBottomColor: BLEND.primaryTintBorder,
        paddingVertical: 10,
        paddingHorizontal: 14,
      }}
    >
      <Download size={20} color={BLEND.primary} />
      <View style={{ flex: 1, marginLeft: 10, marginRight: 8 }}>
        <Text style={{ fontSize: 14, fontWeight: "700", color: BLEND.text }}>Update available</Text>
        <Text testID="app-update-banner-detail" style={{ fontSize: 12, color: BLEND.textSecondary, marginTop: 2 }}>
          {"PRISM+ " + latestLabel(u.latestVersionName, u.latestVersionCode) + " is ready on Google Play."}
        </Text>
      </View>
      <TouchableOpacity
        testID="app-update-banner-update"
        onPress={() => u.openStore()}
        accessibilityRole="button"
        accessibilityLabel="Update"
        style={{ backgroundColor: BLEND.primary, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8 }}
      >
        <Text style={[{ color: BLEND.onPrimary, fontSize: 14, fontWeight: "600" }, buttonFont]}>Update</Text>
      </TouchableOpacity>
      <TouchableOpacity
        testID="app-update-banner-dismiss"
        onPress={() => u.dismiss()}
        accessibilityRole="button"
        accessibilityLabel="Dismiss update notification"
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        style={{ padding: 6, marginLeft: 6 }}
      >
        <X size={18} color={BLEND.textMuted} />
      </TouchableOpacity>
    </View>
  );
}

/** Wraps each tab screen so the banner sits between the top header and the screen content. */
export function AppUpdateScreenLayout({ children }) {
  return (
    <View style={{ flex: 1 }}>
      <AppUpdateBanner />
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  );
}

export function AppUpdateTabBadge() {
  return (
    <View
      testID="settings-tab-update-badge"
      accessibilityLabel="Update available"
      style={{
        position: "absolute",
        top: -4,
        right: -8,
        minWidth: 16,
        height: 16,
        borderRadius: 8,
        paddingHorizontal: 3,
        backgroundColor: BLEND.alert,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: "#FFFFFF", fontSize: 10, fontWeight: "700", lineHeight: 12 }}>!</Text>
    </View>
  );
}

export function SettingsTabIcon({ color }) {
  const u = useAppUpdate();
  return (
    <View>
      <SettingsGlyph color={color} size={24} />
      {u.showBadge ? <AppUpdateTabBadge /> : null}
    </View>
  );
}


/**
 * vc20: "Checked just now" when the last successful check finished less than 60 s ago, otherwise
 * "Checked " + the local time (plus a short date when it was on an earlier day). "" when never checked.
 */
export function formatLastChecked(lastCheckedAt, now = Date.now()) {
  if (typeof lastCheckedAt !== "number" || !Number.isFinite(lastCheckedAt) || lastCheckedAt <= 0) return "";
  const age = now - lastCheckedAt;
  if (age < 60_000) return "Checked just now";
  const d = new Date(lastCheckedAt);
  if (Number.isNaN(d.getTime())) return "";
  let time;
  try {
    time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  } catch {
    time = d.toLocaleTimeString();
  }
  const n = new Date(now);
  const sameDay =
    d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  if (!sameDay) {
    let day;
    try {
      day = d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    } catch {
      day = d.toLocaleDateString();
    }
    return "Checked " + day + ", " + time;
  }
  return "Checked " + time;
}

export function appUpdateStatusText(u) {
  let base = "";
  if (u.updateAvailable) {
    base = "Update available: " + latestLabel(u.latestVersionName, u.latestVersionCode);
  } else if (u.status === UPDATE_STATUS.UP_TO_DATE) base = "Up to date";
  else if (u.status === UPDATE_STATUS.CHECKING) return "Checking for updates\u2026";
  else if (u.status === UPDATE_STATUS.UNKNOWN) return "Couldn\u2019t check for updates";
  if (!base) return "";
  // Append the last-checked time only to a confirmed result, never to failure / in-progress copy.
  const checked = formatLastChecked(u.lastCheckedAt);
  return checked ? base + " \u00b7 " + checked : base;
}

export function AppUpdateCard() {
  const u = useAppUpdate();
  const buttonFont = useBrandFont(FONT_FAMILY.button);
  if (!u.supported) return null;
  const statusText = appUpdateStatusText(u);
  const secondary = {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 8,
    alignItems: "center",
    borderWidth: 1,
    borderColor: BLEND.primary,
    backgroundColor: BLEND.card,
  };
  const secondaryText = [{ color: BLEND.primary, fontSize: 14, fontWeight: "600" }, buttonFont];
  return (
    <View
      testID="settings-app-update-card"
      style={{
        backgroundColor: BLEND.card,
        borderRadius: 12,
        padding: 16,
        borderWidth: 1,
        borderColor: BLEND.border,
        marginBottom: 16,
      }}
    >
      <Text style={{ fontSize: 18, fontWeight: "600", color: BLEND.text, marginBottom: 8 }}>App Update</Text>
      <Text testID="settings-app-update-installed" style={{ fontSize: 14, color: BLEND.textSecondary }}>
        {"Installed: " + u.installedLabel}
      </Text>
      {statusText ? (
        <Text
          testID="settings-app-update-status"
          style={{
            fontSize: 14,
            fontWeight: u.updateAvailable ? "700" : "500",
            color: u.updateAvailable ? BLEND.primary : BLEND.textMuted,
            marginTop: 4,
          }}
        >
          {statusText}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
        {/* vc20: "Check for Updates" on the left, Play Store / "Update App" on the right. */}
        <TouchableOpacity
          testID="settings-app-update-check"
          onPress={() => u.check()}
          disabled={Boolean(u.isChecking)}
          accessibilityRole="button"
          accessibilityLabel={u.isChecking ? "Checking for updates" : "Check for Updates"}
          accessibilityState={{ disabled: Boolean(u.isChecking), busy: Boolean(u.isChecking) }}
          style={[secondary, u.isChecking ? { opacity: 0.7 } : null]}
        >
          {u.isChecking ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <ActivityIndicator testID="settings-app-update-check-spinner" size="small" color={BLEND.primary} />
              <Text style={secondaryText}>{"Checking\u2026"}</Text>
            </View>
          ) : (
            <Text style={secondaryText}>Check for Updates</Text>
          )}
        </TouchableOpacity>
        {u.updateAvailable ? (
          <TouchableOpacity
            testID="settings-app-update-update"
            onPress={() => u.openStore()}
            accessibilityRole="button"
            accessibilityLabel="Update App"
            style={{ flex: 1, paddingVertical: 12, borderRadius: 8, alignItems: "center", backgroundColor: BLEND.primary }}
          >
            <Text style={[{ color: BLEND.onPrimary, fontSize: 14, fontWeight: "600" }, buttonFont]}>Update App</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            testID="settings-app-update-open-store"
            onPress={() => u.openStore()}
            accessibilityRole="button"
            accessibilityLabel="Open Play Store"
            style={secondary}
          >
            <Text style={secondaryText}>Open Play Store</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}
