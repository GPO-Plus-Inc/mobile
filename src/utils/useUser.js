import { useState, useEffect, useCallback } from "react";
import { useAuthStore } from "./auth/store";
import { fetchWithAuth } from "./fetcher";

export function useUser() {
  const isReady = useAuthStore((s) => s.isReady);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadUser = useCallback(async () => {
    if (!isAuthenticated) {
      setData(null);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const result = await fetchWithAuth("/api/user");
      if (result.ok) {
        const userData = result.data || {};
        const merged = {
          ...(userData.user || {}),
          allowed_job_types: userData.allowed_job_types || null,
        };
        setData(merged);
      } else {
        setData(null);
      }
    } catch (err) {
      setError(err);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isReady) {
      return;
    }
    loadUser();
  }, [isReady, loadUser]);

  return { data, loading, error, refetch: loadUser };
}
