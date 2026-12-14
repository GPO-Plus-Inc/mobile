import { View, Text } from "react-native";

// Offline-first (item 64): fixed text only. Shows when the API is unreachable, when the screen shows a
// saved copy, or when changes are waiting to sync. Renders nothing otherwise.
export function formatLastUpdated(date, now = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const mins = Math.floor((now - date) / 60000);
  if (mins < 1) return "Last updated just now";
  if (mins < 60) return `Last updated ${mins} min ago`;
  if (mins < 1440) return `Last updated ${Math.floor(mins / 60)} h ago`;
  return `Last updated ${date.toLocaleDateString()}`;
}

export function pendingSyncLabel(count) {
  if (!count || count < 1) return null;
  return count === 1 ? "1 change waiting to sync" : `${count} changes waiting to sync`;
}

export const OFFLINE_TEXT = "You're offline. Changes are saved on this phone and sync when you reconnect.";
export const SAVED_COPY_TEXT = "Showing the copy saved on this phone.";

export function PendingSyncBadge({ count }) {
  const label = pendingSyncLabel(count);
  if (!label) return null;
  return (
    <View testID="pending-sync-badge" style={{ alignSelf: "flex-start", backgroundColor: "#FEF3C7", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 2, marginTop: 4 }}>
      <Text style={{ color: "#92400E", fontSize: 12, fontWeight: "600" }}>{label}</Text>
    </View>
  );
}

export function OfflineBanner({ offline, fromCache, lastUpdated, pendingCount = 0, pendingStatus = null, now }) {
  const updated = formatLastUpdated(lastUpdated, now);
  if (!offline && !fromCache && !(pendingCount > 0) && !pendingStatus) return null;
  return (
    <View testID="offline-banner" style={{ backgroundColor: offline ? "#FFFBEB" : "#F3F4F6", paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: "#E5E7EB" }}>
      {offline ? <Text style={{ color: "#92400E", fontSize: 13 }}>{OFFLINE_TEXT}</Text> : null}
      {fromCache ? <Text style={{ color: "#374151", fontSize: 13 }}>{SAVED_COPY_TEXT}</Text> : null}
      {(offline || fromCache) && updated ? <Text style={{ color: "#6B7280", fontSize: 12 }}>{updated}</Text> : null}
      {pendingStatus ? (
        <Text testID="pending-status" style={{ color: "#92400E", fontSize: 13, fontWeight: "600" }}>{pendingStatus}</Text>
      ) : null}
      <PendingSyncBadge count={pendingCount} />
    </View>
  );
}

export default OfflineBanner;
