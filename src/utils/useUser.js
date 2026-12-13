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
        // v1.1: GET /v1/me is the flat Me { id, name, email, role,
        // organization_id, permissions[] }. Jobs are scoped server-side, so there
        // is no allowed_job_types.
        // Gate B F-4: also accept the profile nested under "user" (the shape parseProfile accepts), so Settings
        // never shows the placeholder name when /v1/me answered.
        const body = result.data || {};
        const nested = body.user && typeof body.user === "object" ? body.user : null;
        const merged = { ...body, ...(nested || {}) };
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

// Screens import the named `useUser`. The default alias stays as a safety net:
// a default import of this module once crashed every tab after sign-in (QA B13).
export default useUser;
