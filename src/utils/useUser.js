import { useState, useEffect, useCallback } from "react";
import { useAuthStore } from "./auth/store";
import { v1 } from "@/api/v1";

// The only fields a nested `user` object may fill in when the flat /v1/me body lacks them (Security #56 N-1).
const NESTED_PROFILE_FIELDS = Object.freeze(["name", "email", "phone"]);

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
        // Gate B F-4 / Security #56 N-1: the flat Me is authoritative. A profile nested under "user" (the shape
        // parseProfile also accepts) only fills a MISSING name / email / phone; it never supplies or overrides
        // id, role, organization or permissions, and the nested object itself is not kept.
        const { user: nested, ...flat } = result.data || {};
        const merged = { ...flat };
        if (nested && typeof nested === "object") {
          for (const key of NESTED_PROFILE_FIELDS) {
            if ((merged[key] === undefined || merged[key] === null || merged[key] === "") && nested[key] != null) {
              merged[key] = nested[key];
            }
          }
        }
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
