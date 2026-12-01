import { useEffect, useState, useCallback } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { isLocalWipeInProgress } from "@/utils/wipeGate";

const STORAGE_KEY = "OFFLINE_MODE";

export default function useOfflineMode() {
  const [offlineMode, setOfflineModeState] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const val = await AsyncStorage.getItem(STORAGE_KEY);
        if (!mounted) return;
        setOfflineModeState(val === "true");
      } catch (e) {
        // default false
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const setOfflineMode = useCallback(async (value) => {
    try {
      setOfflineModeState(value);
      if (isLocalWipeInProgress()) return;
      await AsyncStorage.setItem(STORAGE_KEY, value ? "true" : "false");
    } catch (e) {
      // ignore
    }
  }, []);

  return { offlineMode, setOfflineMode, loading };
}
