import { useState, useEffect, useCallback } from "react";
import { useAuthStore } from "./auth/store";
import { v1 } from "@/api/v1";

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
      const result = await v1.call("/v1/me");
      if (result.ok) {
        // /v1/me is flat: { id, name, role, organizationId, permissions }.
        const userData = result.data || {};
        const merged = {
          ...(userData.user || userData),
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
