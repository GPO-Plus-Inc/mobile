import { useState, useEffect, useRef } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Alert } from "react-native";

export function useOfflineSync() {
  const [isOnline, setIsOnline] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingOperations, setPendingOperations] = useState([]);
  const [syncError, setSyncError] = useState(null);
  const [lastSyncTime, setLastSyncTime] = useState(null);

  const syncTimeoutRef = useRef(null);
  const connectivityCheckRef = useRef(null);
  const retryAttempts = useRef(0);
  const maxRetryAttempts = 3;

  // Storage keys for offline data
  const STORAGE_KEYS = {
    PENDING_OPERATIONS: "offlineSync_pendingOperations",
    LAST_SYNC_TIME: "offlineSync_lastSyncTime",
    CACHED_DATA: "offlineSync_cachedData",
  };

  // Initialize offline sync on mount
  useEffect(() => {
    initializeOfflineSync();
    startConnectivityMonitoring();
    loadPendingOperations();
    loadLastSyncTime();

    return () => {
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

  // Simple connectivity check using fetch with timeout
  const checkConnectivity = async () => {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000); // 5 second timeout

      const response = await fetch("/api/user", {
        method: "HEAD",
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      const wasOffline = !isOnline;
      setIsOnline(response.ok);

      // If we just came back online, start sync process
      if (wasOffline && response.ok) {
        console.log("Connectivity restored - starting sync...");
        syncWhenOnline();
      }

      return response.ok;
    } catch (error) {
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

  const loadPendingOperations = async () => {
    try {
      const stored = await AsyncStorage.getItem(
        STORAGE_KEYS.PENDING_OPERATIONS,
      );
      if (stored) {
        const operations = JSON.parse(stored);
        setPendingOperations(operations);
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

  // Add operation to offline queue
  const queueOperation = async (operation) => {
    try {
      const newOperation = {
        id: Date.now() + Math.random(),
        timestamp: new Date().toISOString(),
        retryCount: 0,
        ...operation,
      };

      const updatedOperations = [...pendingOperations, newOperation];
      setPendingOperations(updatedOperations);

      await AsyncStorage.setItem(
        STORAGE_KEYS.PENDING_OPERATIONS,
        JSON.stringify(updatedOperations),
      );

      // If online, try to sync immediately
      if (isOnline) {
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

  // Sync all pending operations when online
  const syncWhenOnline = async () => {
    if (!isOnline || isSyncing || pendingOperations.length === 0) {
      return;
    }

    setIsSyncing(true);
    setSyncError(null);

    try {
      console.log(`Starting sync of ${pendingOperations.length} operations...`);

      const results = [];
      for (const operation of pendingOperations) {
        try {
          const result = await executeOperation(operation);
          results.push({ operation, success: true, result });
        } catch (error) {
          console.error(`Failed to sync operation ${operation.id}:`, error);

          // Increment retry count
          operation.retryCount = (operation.retryCount || 0) + 1;

          if (operation.retryCount >= maxRetryAttempts) {
            results.push({
              operation,
              success: false,
              error: error.message,
              abandoned: true,
            });
          } else {
            results.push({
              operation,
              success: false,
              error: error.message,
              willRetry: true,
            });
          }
        }
      }

      // Remove successful operations and abandoned operations
      const remainingOperations = pendingOperations.filter((op) => {
        const result = results.find((r) => r.operation.id === op.id);
        return result && !result.success && !result.abandoned;
      });

      setPendingOperations(remainingOperations);
      await AsyncStorage.setItem(
        STORAGE_KEYS.PENDING_OPERATIONS,
        JSON.stringify(remainingOperations),
      );

      // Update last sync time
      const now = new Date();
      setLastSyncTime(now);
      await AsyncStorage.setItem(
        STORAGE_KEYS.LAST_SYNC_TIME,
        now.toISOString(),
      );

      const successCount = results.filter((r) => r.success).length;
      const failedCount = results.filter(
        (r) => !r.success && r.abandoned,
      ).length;
      const retryCount = results.filter(
        (r) => !r.success && r.willRetry,
      ).length;

      console.log(
        `Sync completed: ${successCount} successful, ${failedCount} failed, ${retryCount} will retry`,
      );

      if (failedCount > 0) {
        setSyncError(
          `${failedCount} operations failed after ${maxRetryAttempts} attempts`,
        );
      }

      retryAttempts.current = 0;
    } catch (error) {
      console.error("Sync process failed:", error);
      setSyncError("Sync failed: " + error.message);

      // Retry sync with exponential backoff
      retryAttempts.current++;
      if (retryAttempts.current < maxRetryAttempts) {
        const retryDelay = Math.min(
          1000 * Math.pow(2, retryAttempts.current),
          30000,
        );
        syncTimeoutRef.current = setTimeout(() => {
          syncWhenOnline();
        }, retryDelay);
      }
    } finally {
      setIsSyncing(false);
    }
  };

  // Execute a single operation
  const executeOperation = async (operation) => {
    const { type, data, endpoint, method = "POST" } = operation;

    switch (type) {
      case "api_call":
        const response = await fetch(endpoint, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });

        if (!response.ok) {
          throw new Error(
            `API call failed: ${response.status} ${response.statusText}`,
          );
        }

        return await response.json();

      case "location_update":
        return await syncLocationUpdate(data);

      case "photo_upload":
        return await syncPhotoUpload(data);

      case "signature_upload":
        return await syncSignatureUpload(data);

      case "time_tracking":
        return await syncTimeTracking(data);

      case "activity_log":
        return await syncActivityLog(data);

      default:
        throw new Error(`Unknown operation type: ${type}`);
    }
  };

  // Specific sync functions for different data types
  const syncLocationUpdate = async (data) => {
    const response = await fetch("/api/location/update", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });

    if (!response.ok) {
      throw new Error("Failed to sync location update");
    }

    return await response.json();
  };

  const syncPhotoUpload = async (data) => {
    const response = await fetch(`/api/jobs/${data.jobId}/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });

    if (!response.ok) {
      throw new Error("Failed to sync photo upload");
    }

    return await response.json();
  };

  const syncSignatureUpload = async (data) => {
    const response = await fetch(`/api/jobs/${data.jobId}/signatures`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });

    if (!response.ok) {
      throw new Error("Failed to sync signature upload");
    }

    return await response.json();
  };

  const syncTimeTracking = async (data) => {
    const response = await fetch(`/api/jobs/${data.jobId}/time-tracking`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });

    if (!response.ok) {
      throw new Error("Failed to sync time tracking");
    }

    return await response.json();
  };

  const syncActivityLog = async (data) => {
    const response = await fetch(`/api/jobs/${data.jobId}/activity-log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });

    if (!response.ok) {
      throw new Error("Failed to sync activity log");
    }

    return await response.json();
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
      await AsyncStorage.multiRemove(Object.values(STORAGE_KEYS));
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
    queueTimeTrackingUpdate,
    queueActivityLogEntry,
    queueAPICall,
  };
}
