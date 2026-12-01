import { useState, useEffect } from "react";
import { v1 } from "@/api/v1";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { isLocalWipeInProgress } from "@/utils/wipeGate";

export function useBreakHistory() {
  const [showBreakHistory, setShowBreakHistory] = useState(false);

  // Load local (fallback) preference first for snappy UI
  useEffect(() => {
    (async () => {
      try {
        const v = await AsyncStorage.getItem("showBreakHistory");
        if (v === "1") setShowBreakHistory(true);
        if (v === "0") setShowBreakHistory(false);
      } catch (e) {
        // ignore
      }
    })();
  }, []);

  // Fetch server preference and override local when available
  useEffect(() => {
    (async () => {
      try {
        const res = await v1.getUserSettings();
        if (!res.ok) return;
        const j = res.data;
        const server = j?.settings || {};
        if (typeof server.showBreakHistory === "boolean") {
          setShowBreakHistory(server.showBreakHistory);
          if (!isLocalWipeInProgress()) {
            await AsyncStorage.setItem(
              "showBreakHistory",
              server.showBreakHistory ? "1" : "0",
            );
          }
        }
      } catch (e) {
        console.error("Failed to load user settings", e);
      }
    })();
  }, []);

  const persistBreakPref = async (next) => {
    try {
      v1.patchUserSettings({ showBreakHistory: next }).catch(() => {});
    } catch (e) {
      // ignore
    }
    try {
      if (isLocalWipeInProgress()) return;
      await AsyncStorage.setItem("showBreakHistory", next ? "1" : "0");
    } catch (e) {
      // ignore
    }
  };

  const toggleBreakHistory = async () => {
    const next = !showBreakHistory;
    setShowBreakHistory(next);
    await persistBreakPref(next);
  };

  return {
    showBreakHistory,
    toggleBreakHistory,
  };
}
