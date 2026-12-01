import { useState, useEffect, useRef } from "react";
import { putUpload } from "@/api/uploadPut";
import { convertToJpeg } from "@/utils/photoPrep";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Alert } from "react-native";
import { v1 } from "@/api/v1";
import { createOperation, ensureKeys, processQueue, coalesceChecklistOps, notClockedInDrops } from "@/api/offlineQueue";
import { showClockInPrompt } from "@/utils/clockInPrompt";
import { router } from "expo-router";
import { apiClient } from "@/api";
import { OFFLINE_STORAGE_KEYS, clearOfflineStorage } from "@/api/offlineStorage";
import { isLocalWipeInProgress, onLocalWipeBegin } from "@/utils/wipeGate";

export function useOfflineSync() {
  const [isOnline, setIsOnline] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingOperations, setPendingOperations] = useState([]);
  const [syncError, setSyncError] = useState(null);
  const [lastSyncTime, setLastSyncTime] = useState(null);

  const syncTimeoutRef = useRef(null);
  const connectivityCheckRef = useRef(null);
  const onlineRef = useRef(true);
  const opsRef = useRef([]);
  const syncingRef = useRef(false);

  // Storage keys for offline data
  const STORAGE_KEYS = OFFLINE_STORAGE_KEYS;

  // Initialize offline sync on mount
  useEffect(() => {
    initializeOfflineSync();
    startConnectivityMonitoring();
    loadPendingOperations();
    loadLastSyncTime();

    const stopWrites = onLocalWipeBegin(() => {
      if (syncTimeoutRef.current) {
        clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = null;
      }
      if (connectivityCheckRef.current) {
        clearInterval(connectivityCheckRef.current);
        connectivityCheckRef.current = null;
      }
    });

    return () => {
      stopWrites();
      if (syncTimeoutRef.current) {
        clearTimeout(syncTimeoutRef.current);
      }
      if (connectivityCheckRef.current) {
        clearInterval(connectivityCheckRef.current);
      }
    };
  }, []);

  const initializeOfflineSync = async () => {
    try {
      // Check initial connectivity
      await checkConnectivity();
    } catch (error) {
      console.error("Error initializing offline sync:", error);
    }
  };

  // Connectivity probe: HEAD /v1/me. Any answer below 500 (including 401) means
  // the server is reachable; a network error or 5xx means offline.
  const checkConnectivity = async () => {
    try {
      const response = await v1.headMe(5000);
      const reachable = response.status > 0 && response.status < 500;
      const wasOffline = !onlineRef.current;
      onlineRef.current = reachable;
      setIsOnline(reachable);
      if (wasOffline && reachable) {
        syncWhenOnline();
      }
      return reachable;
    } catch (error) {
      onlineRef.current = false;
      setIsOnline(false);
      return false;
    }
  };

  const startConnectivityMonitoring = () => {
    // Check connectivity every 30 seconds
    connectivityCheckRef.current = setInterval(() => {
      checkConnectivity();
    }, 30000);
  };

  const persistOps = async (ops) => {
    if (isLocalWipeInProgress()) return;
    opsRef.current = ops;
    setPendingOperations(ops);
    await AsyncStorage.setItem(
      STORAGE_KEYS.PENDING_OPERATIONS,
      JSON.stringify(ops),
    );
  };

  const loadPendingOperations = async () => {
    try {
      const stored = await AsyncStorage.getItem(
        STORAGE_KEYS.PENDING_OPERATIONS,
      );
      if (stored) {
        // Items queued before /v1 have no Idempotency-Key; ensureKeys adds one.
        const operations = ensureKeys(JSON.parse(stored));
        await persistOps(operations);
      }
    } catch (error) {
      console.error("Error loading pending operations:", error);
    }
  };

  const loadLastSyncTime = async () => {
    try {
      const stored = await AsyncStorage.getItem(STORAGE_KEYS.LAST_SYNC_TIME);
      if (stored) {
        setLastSyncTime(new Date(stored));
      }
    } catch (error) {
      console.error("Error loading last sync time:", error);
    }
  };

  // Add operation to offline queue. The Idempotency-Key is created here and
  // stored with the item, so every replay sends the same key.
  const queueOperation = async (operation) => {
    try {
      const newOperation = createOperation(operation);
      await persistOps([...opsRef.current, newOperation]);

      if (onlineRef.current) {
        syncWhenOnline();
      }

      return newOperation.id;
    } catch (error) {
      console.error("Error queueing operation:", error);
      throw error;
    }
  };

  // Store data locally for offline access
  const cacheData = async (key, data) => {
    if (isLocalWipeInProgress()) return;
    try {
      const cacheKey = `${STORAGE_KEYS.CACHED_DATA}_${key}`;
      await AsyncStorage.setItem(
        cacheKey,
        JSON.stringify({
          data,
          timestamp: new Date().toISOString(),
        }),
      );
    } catch (error) {
      console.error("Error caching data:", error);
    }
  };

  // Get cached data for offline access
  const getCachedData = async (key) => {
    try {
      const cacheKey = `${STORAGE_KEYS.CACHED_DATA}_${key}`;
      const stored = await AsyncStorage.getItem(cacheKey);
      if (stored) {
        const cached = JSON.parse(stored);
        return cached.data;
      }
      return null;
    } catch (error) {
      console.error("Error getting cached data:", error);
      return null;
    }
  };

  const syncDeps = {
    now: () => Date.now(),
    // Queued photos and signatures keep a local uri (or data URL), read at replay time.
    readBlob: async (data) => {
      const source = data.uri || data.dataUrl || data.base64;
      return (await fetch(source)).blob();
    },
    // Bearer goes only to our own API host, never to presigned S3 URLs.
    put: (url, init) => putUpload(url, init),
    convertToJpeg: (uri) => convertToJpeg(uri),
  };

  // Replay due items. 401 forces sign-out and discards the queue; 404/409/422
  // and other 4xx are dropped; 429, 5xx and network errors back off and retry
  // with the same Idempotency-Key.
  const syncWhenOnline = async () => {
    if (isLocalWipeInProgress()) return;
    if (
      !onlineRef.current ||
      syncingRef.current ||
      opsRef.current.length === 0
    ) {
      return;
    }
    syncingRef.current = true;
    setIsSyncing(true);
    setSyncError(null);

    try {
      const { remaining, dropped, done, signedOut } = await processQueue({
        ops: opsRef.current,
        api: v1,
        deps: syncDeps,
      });
      if (isLocalWipeInProgress()) return;
      await persistOps(remaining);

      if (isLocalWipeInProgress()) return;
      const now = new Date();
      setLastSyncTime(now);
      await AsyncStorage.setItem(
        STORAGE_KEYS.LAST_SYNC_TIME,
        now.toISOString(),
      );

      if (notClockedInDrops(dropped).length > 0) {
        showClockInPrompt(() => router.push("/(tabs)/home"));
      }

      if (signedOut) {
        await apiClient.forceSignOut();
        setSyncError("Signed out. Sign in again to sync.");
      } else if (dropped.length > 0) {
        setSyncError(
          `${dropped.length} queued ${dropped.length === 1 ? "item was" : "items were"} rejected by the server and removed`,
        );
      }

      if (remaining.length > 0 && !signedOut) {
        const nextAt = Math.min(
          ...remaining.map((op) => op.nextAttemptAt || 0),
        );
        const delay = Math.max(1000, nextAt - Date.now());
        if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = setTimeout(syncWhenOnline, delay);
      }
      return {
        done: done.length,
        dropped: dropped.length,
        remaining: remaining.length,
      };
    } catch (error) {
      console.error("Sync process failed:", error);
      setSyncError("Sync failed: " + error.message);
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  };

  // Manual sync trigger
  const forceSync = async () => {
    // Check connectivity first
    const connected = await checkConnectivity();

    if (!connected) {
      Alert.alert(
        "No Internet Connection",
        "Cannot sync while offline. Please check your internet connection.",
        [{ text: "OK" }],
      );
      return;
    }

    await syncWhenOnline();
  };

  // Clear all offline data (for testing or reset)
  const clearOfflineData = async () => {
    try {
      // Also removes every offlineSync_cachedData_<key> entry (cacheData writes them).
      await clearOfflineStorage();
      if (syncTimeoutRef.current) {
        clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = null;
      }
      opsRef.current = [];
      setPendingOperations([]);
      setLastSyncTime(null);
      setSyncError(null);
      console.log("Offline data cleared");
    } catch (error) {
      console.error("Error clearing offline data:", error);
    }
  };

  // Helper functions for common operations
  const queueLocationUpdate = async (locationData) => {
    return await queueOperation({
      type: "location_update",
      data: locationData,
    });
  };

  const queuePhotoUpload = async (photoData) => {
    return await queueOperation({
      type: "photo_upload",
      data: photoData,
    });
  };

  const queueSignatureUpload = async (signatureData) => {
    return await queueOperation({
      type: "signature_upload",
      data: signatureData,
    });
  };

  // Same Idempotency-Key as the online attempt, so a replay can never double-apply.
  const queuePlanogramCell = async (data, idempotencyKey) => {
    return await queueOperation({ type: "planogram_cell", data, idempotencyKey });
  };

  const queueTimeTrackingUpdate = async (timeData) => {
    return await queueOperation({
      type: "time_tracking",
      data: timeData,
    });
  };

  const queueActivityLogEntry = async (activityData) => {
    return await queueOperation({
      type: "activity_log",
      data: activityData,
    });
  };

  const queueAPICall = async (endpoint, data, method = "POST") => {
    return await queueOperation({
      type: "api_call",
      endpoint,
      data,
      method,
    });
  };

  // One pending checklist write per job: a later toggle replaces an earlier
  // snapshot so a pinned replay cannot apply a stale list after a newer one.
  const queueChecklistUpdate = async (data) => {
    try {
      const newOperation = createOperation({ type: "checklist_update", data });
      await persistOps(coalesceChecklistOps(opsRef.current, newOperation));
      if (onlineRef.current) {
        syncWhenOnline();
      }
      return newOperation.id;
    } catch (error) {
      console.error("Error queueing operation");
      throw error;
    }
  };

  return {
    // Status
    isOnline,
    isSyncing,
    syncError,
    lastSyncTime,
    pendingOperations,
    pendingCount: pendingOperations.length,

    // Core functions
    queueOperation,
    cacheData,
    getCachedData,
    syncWhenOnline,
    forceSync,
    clearOfflineData,
    checkConnectivity,

    // Helper functions
    queueLocationUpdate,
    queuePhotoUpload,
    queueSignatureUpload,
    queuePlanogramCell,
    queueTimeTrackingUpdate,
    queueActivityLogEntry,
    queueAPICall,
    queueChecklistUpdate,
  };
}

