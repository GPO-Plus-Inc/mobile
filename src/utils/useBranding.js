import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { fetchWithAuth } from "@/utils/fetcher";

const STORAGE_KEY = "branding:v1";

export default function useBranding() {
  const [cached, setCached] = useState(null);

  // Load cached branding immediately to avoid a flash before fetch
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (raw && mounted) {
          setCached(JSON.parse(raw));
        }
      } catch (e) {
        // ignore
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const query = useQuery({
    queryKey: ["branding"],
    queryFn: async () => {
      try {
        const { ok, data } = await fetchWithAuth("/api/admin/organization", {
          timeout: 8000,
        });
        if (!ok) return cached || {};
        const branding = data?.organization || {};
        try {
          await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(branding));
        } catch {}
        return branding;
      } catch (e) {
        return cached || {};
      }
    },
    staleTime: 1000 * 60 * 10,
    retry: 0,
  });

  const data = query.data || cached || {};
  const accent = data?.accent_color || "#DC2626"; // fallback only if nothing cached/fetched
  const header = data?.header_color || "#1f2937";

  const clearBranding = async () => {
    try {
      await AsyncStorage.removeItem(STORAGE_KEY);
      setCached(null);
    } catch {}
  };

  return {
    data,
    accent,
    header,
    isLoading: query.isLoading && !cached,
    refetch: query.refetch,
    clearBranding,
    STORAGE_KEY,
  };
}
