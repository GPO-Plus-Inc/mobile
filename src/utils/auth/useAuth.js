import { router } from "expo-router";
import { useCallback, useEffect } from "react";
import { apiClient, isAuthRequiredError, tokenStorage } from "@/api";
import { getSessionGeneration, bumpSessionGeneration } from "@/api/tokenStorage";
import { confirmDiscardUnsynced } from "@/utils/unsyncedChanges";
import { useAuthModal, useAuthStore } from "./store";

// vc19: how long startup waits for /v1/me before falling back to the cached staff profile.
export const STARTUP_BUDGET_MS = 4500;

/**
 * Session bootstrap and sign-in / sign-out. Tokens never leave secure storage
 * and are not returned from this hook.
 */
export const useAuth = () => {
  const isReady = useAuthStore((s) => s.isReady);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const auth = useAuthStore((s) => s.auth);
  const user = useAuthStore((s) => s.user);
  const { isOpen, close, open } = useAuthModal();

  const initiate = useCallback(async () => {
    let budgetTimer = null;
    // M-1: the session this startup belongs to. Any sign-out, wipe, forced sign-out, deletion or
    // new sign-in bumps the generation, so late results from this startup can be dropped.
    const startGen = getSessionGeneration();
    // True only while the session captured at start is still current, a refresh token is still
    // stored, and the UI has not been signed out locally.
    const startupSessionStillCurrent = async () => {
      if (getSessionGeneration() !== startGen) return false;
      let hasToken = false;
      try {
        hasToken = await tokenStorage.hasRefreshToken();
      } catch {
        hasToken = false;
      }
      return hasToken && getSessionGeneration() === startGen;
    };
    try {
      const hasSession = await tokenStorage.hasRefreshToken();
      if (!hasSession) {
        useAuthStore.getState().clearAuth();
        return;
      }
      useAuthStore.getState().setAuth({
        isAuthenticated: true,
        user: useAuthStore.getState().user,
      });

      const applySession = (session) => {
        // M-1: a stale result (session ended while /v1/me was in flight) is never applied.
        if (!session || session.stale) return;
        useAuthStore.getState().setAuth({
          isAuthenticated: true,
          user: session.profile,
          // Deferred bootstrap returns flags {} now; don't clobber flags that already arrived.
          ...(session.flagsPromise ? {} : { featureFlags: session.flags }),
        });
        if (session.flagsPromise) {
          session.flagsPromise
            .then((flags) => {
              // Only apply flags if this session is still signed in (a forced sign-out clears them).
              const state = useAuthStore.getState();
              if (state.isAuthenticated && flags && typeof flags === "object") {
                state.setFeatureFlags(flags);
              }
            })
            .catch(() => {});
        }
      };
      const handleError = (error) => {
        if (isAuthRequiredError(error)) {
          useAuthStore.getState().clearAuth();
        }
        // Network or missing-mock errors keep the local session flag; the
        // next API call will refresh or force sign-out. Flags stay off.
      };

      // vc19: /v1/bootstrap no longer blocks startup; flags arrive in the background.
      const sessionPromise = Promise.resolve().then(() =>
        apiClient.loadSession({ deferBootstrap: true, startup: true }),
      );
      // Always attach a handler so a late rejection is never unhandled.
      const settled = sessionPromise.then(
        (session) => ({ session }),
        (error) => ({ error }),
      );

      // vc19: on a slow network, if a refresh token AND a cached staff profile for this origin
      // exist, finish startup with the cached profile after the startup budget and keep verifying
      // /v1/me in the background. The background result still applies the normal rules: a 401/403
      // (isAuthRequiredError) clears auth, and a non-staff role replaces the user so the root
      // layout's staff-role lockout applies.
      let cached = null;
      if (typeof apiClient.getCachedStartupProfile === "function") {
        try {
          cached = await apiClient.getCachedStartupProfile();
        } catch {
          cached = null;
        }
      }

      let outcome;
      if (cached) {
        const budget = new Promise((resolve) => {
          budgetTimer = setTimeout(() => resolve({ budgetExpired: true }), STARTUP_BUDGET_MS);
          budgetTimer?.unref?.();
        });
        outcome = await Promise.race([settled, budget]);
        if (budgetTimer) {
          clearTimeout(budgetTimer);
          budgetTimer = null;
        }
      } else {
        outcome = await settled;
      }

      if (outcome.budgetExpired) {
        // Re-check the session still exists before showing the cached profile.
        let stillHasSession = false;
        try {
          stillHasSession = await tokenStorage.hasRefreshToken();
        } catch {
          stillHasSession = false;
        }
        const genUnchanged = getSessionGeneration() === startGen;
        if (stillHasSession && genUnchanged) {
          useAuthStore.getState().setAuth({ isAuthenticated: true, user: cached });
        } else if (!stillHasSession) {
          // The session was wiped while we waited (forced sign-out): stay signed out.
          useAuthStore.getState().clearAuth();
        }
        // else: the session changed to a newer one (e.g. another sign-in); leave that state alone.
        settled.then(async (late) => {
          // M-1: if sign-out / wipe / a new sign-in happened while the background /v1/me was in
          // flight, drop the late result. Never sign the UI back in without a session.
          if (!(await startupSessionStillCurrent())) {
            if (late.error) late.error = null;
            return;
          }
          if (late.error) handleError(late.error);
          else applySession(late.session);
        });
        return;
      }
      if (!(await startupSessionStillCurrent())) {
        // M-1: session ended or changed while /v1/me ran. Only clear when no session remains.
        let hasToken = false;
        try {
          hasToken = await tokenStorage.hasRefreshToken();
        } catch {
          hasToken = false;
        }
        if (!hasToken) useAuthStore.getState().clearAuth();
        return;
      }
      if (outcome.error) handleError(outcome.error);
      else applySession(outcome.session);
    } catch {
      useAuthStore.getState().clearAuth();
    } finally {
      if (budgetTimer) clearTimeout(budgetTimer);
      useAuthStore.getState().setReady(true);
    }
  }, []);

  useEffect(() => {
    return apiClient.subscribeForcedSignOut(() => {
      useAuthStore.getState().clearAuth();
    });
  }, []);

  const signIn = useCallback(() => {
    open({ mode: "signin" });
    router.push("/sign-in");
  }, [open]);

  const signUp = useCallback(() => {
    open({ mode: "signup" });
    router.push("/sign-in");
  }, [open]);

  // Returns false when the user cancelled the "unsynced changes" warning and stayed signed in.
  const signOut = useCallback(async () => {
    if (!(await confirmDiscardUnsynced({ kind: "signOut" }))) return false;
    // M-1: bump synchronously as soon as sign-out is confirmed, before any async cleanup, so an
    // in-flight startup /v1/me that resolves mid-sign-out is rejected immediately.
    bumpSessionGeneration();
    try {
      await apiClient.logout();
    } finally {
      useAuthStore.getState().clearAuth();
      close();
    }
    return true;
  }, [close]);

  return {
    isReady,
    isAuthenticated: isReady ? isAuthenticated : null,
    signIn,
    signOut,
    signUp,
    auth,
    user,
    initiate,
    isOpen,
    close,
  };
};

export const useRequireAuth = () => {
  const { isAuthenticated, isReady } = useAuth();

  useEffect(() => {
    if (!isAuthenticated && isReady) {
      router.replace("/sign-in-required");
    }
  }, [isAuthenticated, isReady]);
};

export default useAuth;
