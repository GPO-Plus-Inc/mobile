import { useState, useEffect } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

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
        const res = await fetch("/api/user/settings");
        if (!res.ok) return;
        const j = await res.json();
        const server = j?.settings || {};
        if (typeof server.showBreakHistory === "boolean") {
          setShowBreakHistory(server.showBreakHistory);
          await AsyncStorage.setItem(
            "showBreakHistory",
            server.showBreakHistory ? "1" : "0",
          );
        }
      } catch (e) {
        console.error("Failed to load user settings", e);
      }
    })();
  }, []);

  const persistBreakPref = async (next) => {
    try {
      fetch("/api/user/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: { showBreakHistory: next } }),
      }).catch(() => {});
    } catch (e) {
      // ignore
    }
    try {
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
