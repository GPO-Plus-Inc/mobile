import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import { v1 } from "@/api/v1";
import { BRAND } from "@/constants/brand";

const STORAGE_KEY = "branding:v1";
const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function isHexColor(value) {
  return typeof value === "string" && HEX_COLOR_RE.test(value);
}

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
        const { ok, data } = await v1.getOrganization();
        if (!ok) return cached || {};
        // /v1/organization is the organization itself (flat), not { organization }.
        const branding = data || {};
        try {
          if (isLocalWipeInProgress()) return branding;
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
  // Only hex colors (#rgb, #rrggbb, #rrggbbaa) from org branding; anything else falls back to BRAND.
  const accent = isHexColor(data?.accent_color) ? data.accent_color : BRAND.accent;
  const header = isHexColor(data?.header_color) ? data.header_color : BRAND.header;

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
