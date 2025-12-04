import { useState, useEffect } from "react";
import { useAuthStore } from "./auth/store";

export function useUser() {
  const { auth, isReady } = useAuthStore();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    const fetchUser = async () => {
      if (!isReady) {
        return;
      }

      if (!auth) {
        setData(null);
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        const response = await fetch("/api/user", {
          headers: {
            Authorization: `Bearer ${auth.token}`,
          },
        });

        if (response.ok) {
          const userData = await response.json();
          // Preserve existing shape but include allowed_job_types from the API
          const merged = {
            ...(userData.user || {}),
            allowed_job_types: userData.allowed_job_types || null,
          };
          setData(merged);
        } else {
          setData(null);
        }
      } catch (err) {
        console.error("Failed to fetch user:", err);
        setError(err);
        setData(null);
      } finally {
        setLoading(false);
      }
    };

    fetchUser();
  }, [auth, isReady]);

  const refetch = async () => {
    if (!auth) {
      setData(null);
      return;
    }

    try {
      setLoading(true);
      const response = await fetch("/api/user", {
        headers: {
          Authorization: `Bearer ${auth.token}`,
        },
      });

      if (response.ok) {
        const userData = await response.json();
        const merged = {
          ...(userData.user || {}),
          allowed_job_types: userData.allowed_job_types || null,
        };
        setData(merged);
      }
    } catch (err) {
      console.error("Failed to refetch user:", err);
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  return { data, loading, error, refetch };
}
