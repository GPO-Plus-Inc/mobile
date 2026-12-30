import { useState, useRef, useEffect } from "react";
import { View, Text, TouchableOpacity, Alert } from "react-native";
import { BLEND } from "@/constants/brand";
import { SYNC_REFRESH_FAILED_MESSAGE as SYNC_REFRESH_FAILED } from "@/hooks/useOfflineSync";
import { syncIssueMessage, syncIssueTitle, isSyncNote, syncNoteMessage } from "@/api/offlineQueueStore";
import {
  Wifi,
  WifiOff,
  RefreshCw,
  Clock,
  AlertTriangle,
  CheckCircle,
  Upload,
  Download,
} from "lucide-react-native";

const CLEAR_CACHE_MESSAGES = Object.freeze({
  OK: "Cache cleared. Your data is up to date.",
  OFFLINE: "Connect to the internet to clear the cache.",
  REFRESH_FAILED: "Cache cleared, but the latest data couldn't be loaded. Try Sync Now again.",
  CLEAR_FAILED: "Couldn't clear all of the cache. Try again. Unsynced work is kept.",
  UNAVAILABLE: "Couldn't clear the cache right now. Try again.",
});

export function OfflineSyncStatus({
  isOnline,
  isSyncing,
  syncError,
  syncNotice,
  onDismissNotice,
  lastSyncTime,
  pendingCount,
  syncIssues = [],
  onDismissIssue,
  onForceSync,
  onClearCache,
}) {
  const formatLastSyncTime = (time) => {
    if (!time) return "Never";
    const now = new Date();
    const diffMs = now - time;
    const diffMinutes = Math.floor(diffMs / (1000 * 60));

    if (diffMinutes < 1) return "Just now";
    if (diffMinutes < 60) return `${diffMinutes}m ago`;
    if (diffMinutes < 1440) return `${Math.floor(diffMinutes / 60)}h ago`;
    return time.toLocaleDateString();
  };

  const [syncResult, setSyncResult] = useState(null);
  // Sync Now = full bidirectional sync. Show fixed-copy result text.
  const handleSyncNow = async () => {
    setSyncResult(null);
    if (typeof onForceSync !== "function") return;
    let r;
    try {
      r = await onForceSync();
    } catch {
      r = null;
    }
    if (!r || r.offline) return; // offline: forceSync already showed its own message
    if (!r.ok) setSyncResult(SYNC_REFRESH_FAILED);
    else if (r.pending > 0)
      setSyncResult(`${r.pending} ${r.pending === 1 ? "item is" : "items are"} still waiting to sync. It will try again automatically.`);
    else setSyncResult("Sync complete. Your data is up to date.");
  };

  const [clearingCache, setClearingCache] = useState(false);
  const [cacheMessage, setCacheMessage] = useState(null);
  const clearingCacheRef = useRef(false);
  const clearOnlineRef = useRef(isOnline);
  useEffect(() => {
    clearOnlineRef.current = isOnline;
  }, [isOnline]);

  const confirmClearCache = async () => {
    if (clearingCacheRef.current || typeof onClearCache !== "function") return;
    if (!clearOnlineRef.current) {
      setCacheMessage(CLEAR_CACHE_MESSAGES.OFFLINE);
      return;
    }
    clearingCacheRef.current = true;
    setClearingCache(true);
    setSyncResult(null);
    setCacheMessage(null);
    let r;
    try {
      r = await onClearCache();
    } catch {
      r = null;
    }
    if (r && r.ok) setCacheMessage(CLEAR_CACHE_MESSAGES.OK);
    else if (r && Object.prototype.hasOwnProperty.call(CLEAR_CACHE_MESSAGES, r.code))
      setCacheMessage(CLEAR_CACHE_MESSAGES[r.code]);
    else setCacheMessage(CLEAR_CACHE_MESSAGES.CLEAR_FAILED);
    clearingCacheRef.current = false;
    setClearingCache(false);
  };

  const handleClearData = () => {
    if (!isOnline || clearingCacheRef.current) return;
    Alert.alert(
      "Clear cache?",
      "This removes saved job and image data from this device and downloads fresh copies. Unsynced work, photos and location updates are kept.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear Cache",
          onPress: confirmClearCache,
        },
      ],
    );
  };

  const getStatusColor = () => {
    if (syncError) return "#EF4444"; // Red
    if (!isOnline) return "#F59E0B"; // Yellow
    if (isSyncing) return BLEND.primary; // Blue
    if (pendingCount > 0) return "#F59E0B"; // Yellow
    return "#10B981"; // Green
  };

  const syncNotes = syncIssues.filter(isSyncNote);
  const refusedIssues = syncIssues.filter((i) => !isSyncNote(i));

  const getStatusText = () => {
    if (syncError) return "Sync Error";
    if (!isOnline) return "Offline";
    if (isSyncing) return "Syncing...";
    if (pendingCount > 0) return `${pendingCount} Pending`;
    return "Online";
  };

  const getStatusIcon = () => {
    if (syncError) return <AlertTriangle size={20} color="#EF4444" />;
    if (!isOnline) return <WifiOff size={20} color="#F59E0B" />;
    if (isSyncing) return <RefreshCw size={20} color={BLEND.primary} />;
    if (pendingCount > 0) return <Upload size={20} color="#F59E0B" />;
    return <CheckCircle size={20} color="#10B981" />;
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
            backgroundColor: isOnline ? BLEND.primaryTint : "#FEF3C7",
            borderRadius: 20,
            justifyContent: "center",
            alignItems: "center",
            marginRight: 12,
          }}
        >
          {isOnline ? (
            <Wifi size={20} color={BLEND.primary} />
          ) : (
            <WifiOff size={20} color="#F59E0B" />
          )}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 18, fontWeight: "600", color: "#111827" }}>
            Sync Status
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
              {getStatusText()}
            </Text>
          </View>
        </View>
        <View style={{ alignItems: "center" }}>{getStatusIcon()}</View>
      </View>

      {/* One-time info notice (not an error) */}
      {!!syncNotice && (
        <View
          testID="sync-notice"
          style={{
            backgroundColor: BLEND.primaryTint,
            borderColor: BLEND.primaryTintBorder,
            borderWidth: 1,
            borderRadius: 8,
            padding: 12,
            marginBottom: 16,
          }}
        >
          <Text style={{ color: BLEND.primaryPressed, fontSize: 12 }}>{syncNotice}</Text>
          {!!onDismissNotice && (
            <TouchableOpacity testID="sync-notice-dismiss" onPress={onDismissNotice}>
              <Text style={{ color: BLEND.primaryPressed, fontSize: 12, marginTop: 6, fontWeight: "600" }}>Dismiss</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* Error Display */}
      {syncError && (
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
          <Text style={{ color: "#DC2626", fontSize: 14, fontWeight: "500" }}>
            Sync Error
          </Text>
          <Text style={{ color: "#DC2626", fontSize: 12, marginTop: 4 }}>
            {syncError}
          </Text>
        </View>
      )}

      {/* Offline Warning */}
      {!isOnline && (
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
          <Text style={{ color: "#92400E", fontSize: 14, fontWeight: "500" }}>
            Working Offline
          </Text>
          <Text style={{ color: "#92400E", fontSize: 12, marginTop: 4 }}>
            Your data will sync automatically when internet connection is
            restored.
          </Text>
        </View>
      )}

      {/* Sync Information */}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          marginBottom: 16,
        }}
      >
        <View>
          <Text style={{ fontSize: 14, color: "#6B7280" }}>Last Sync</Text>
          <Text
            style={{
              fontSize: 16,
              fontWeight: "500",
              color: "#111827",
              marginTop: 2,
            }}
          >
            {formatLastSyncTime(lastSyncTime)}
          </Text>
        </View>

        <View style={{ alignItems: "flex-end" }}>
          <Text style={{ fontSize: 14, color: "#6B7280" }}>Pending Items</Text>
          <Text
            style={{
              fontSize: 16,
              fontWeight: "500",
              color: "#111827",
              marginTop: 2,
            }}
          >
            {pendingCount}
          </Text>
        </View>
      </View>

      {/* Action Buttons */}
      <View style={{ flexDirection: "row", gap: 12 }}>
        <TouchableOpacity
          onPress={handleSyncNow}
          disabled={isSyncing || !isOnline}
          style={{
            flex: 1,
            backgroundColor: !isOnline || isSyncing ? "#D1D5DB" : BLEND.primary,
            borderRadius: 8,
            padding: 12,
            alignItems: "center",
            flexDirection: "row",
            justifyContent: "center",
            opacity: !isOnline || isSyncing ? 0.6 : 1,
          }}
        >
          {isSyncing ? (
            <RefreshCw size={16} color="white" style={{ marginRight: 8 }} />
          ) : (
            <Download size={16} color="white" style={{ marginRight: 8 }} />
          )}
          <Text
            style={{
              color: "white",
              fontWeight: "600",
              fontSize: 14,
            }}
          >
            {isSyncing ? "Syncing..." : "Sync Now"}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          testID="clear-cache"
          accessibilityRole="button"
          accessibilityState={{ disabled: !isOnline || clearingCache }}
          onPress={handleClearData}
          disabled={!isOnline || clearingCache}
          style={{
            flex: 1,
            backgroundColor: !isOnline || clearingCache ? BLEND.disabled : BLEND.primary,
            borderRadius: 8,
            padding: 12,
            alignItems: "center",
            flexDirection: "row",
            justifyContent: "center",
            opacity: !isOnline || clearingCache ? 0.6 : 1,
          }}
        >
          <RefreshCw size={16} color={BLEND.onPrimary} style={{ marginRight: 8 }} />
          <Text
            style={{
              color: BLEND.onPrimary,
              fontWeight: "600",
              fontSize: 14,
            }}
          >
            {clearingCache ? "Clearing..." : "Clear Cache"}
          </Text>
        </TouchableOpacity>
      </View>
      {!isOnline ? (
        <Text testID="clear-cache-offline" style={{ fontSize: 12, color: BLEND.textSecondary, marginTop: 10 }}>
          {CLEAR_CACHE_MESSAGES.OFFLINE}
        </Text>
      ) : cacheMessage ? (
        <Text testID="clear-cache-result" style={{ fontSize: 13, color: cacheMessage === CLEAR_CACHE_MESSAGES.OK ? BLEND.textSecondary : BLEND.alert, marginTop: 10 }}>
          {cacheMessage}
        </Text>
      ) : null}
      {syncResult && !isSyncing ? (
        <Text testID="sync-result" style={{ fontSize: 13, color: "#374151", marginTop: 10 }}>
          {syncResult}
        </Text>
      ) : null}

      {/* Pending Operations Detail */}
      {pendingCount > 0 && (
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
            {pendingCount} operations waiting to sync: photos, locations, time
            entries, and activity logs
          </Text>
        </View>
      )}

      {/* Offline-first: fixed informational notes (e.g. saved at the server's time), one per action. */}
      {syncNotes.length > 0 && (
        <View testID="sync-notes" style={{ marginTop: 16 }}>
          {syncNotes.map((note) => (
            <View key={note.id} testID="sync-note" style={{ padding: 10, backgroundColor: BLEND.primaryTint, borderRadius: 8, marginBottom: 6 }}>
              <Text style={{ fontSize: 13, fontWeight: "600", color: BLEND.primaryPressed }}>{syncIssueTitle(note.type)}</Text>
              <Text style={{ fontSize: 12, color: BLEND.primaryPressed, marginTop: 2 }}>{syncNoteMessage(note.code)}</Text>
              {onDismissIssue ? (
                <TouchableOpacity accessibilityRole="button" onPress={() => onDismissIssue(note.id)} style={{ marginTop: 6 }}>
                  <Text style={{ fontSize: 12, color: BLEND.primary }}>Dismiss</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ))}
        </View>
      )}

      {/* Offline-first: changes the server refused (fixed text keyed on the error code). */}
      {refusedIssues.length > 0 && (
        <View testID="sync-issues" style={{ marginTop: 16 }}>
          <Text style={{ fontSize: 14, fontWeight: "600", color: "#991B1B", marginBottom: 6 }}>
            {refusedIssues.length === 1 ? "1 change wasn't applied" : refusedIssues.length + " changes weren't applied"}
          </Text>
          {refusedIssues.map((issue) => (
            <View key={issue.id} testID="sync-issue" style={{ padding: 10, backgroundColor: "#FEF2F2", borderRadius: 8, marginBottom: 6 }}>
              <Text style={{ fontSize: 13, fontWeight: "600", color: "#7F1D1D" }}>{syncIssueTitle(issue.type)}</Text>
              <Text style={{ fontSize: 12, color: "#7F1D1D", marginTop: 2 }}>{syncIssueMessage(issue.code, issue.status)}</Text>
              {onDismissIssue ? (
                <TouchableOpacity accessibilityRole="button" onPress={() => onDismissIssue(issue.id)} style={{ marginTop: 6 }}>
                  <Text style={{ fontSize: 12, color: BLEND.primary }}>Dismiss</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}
