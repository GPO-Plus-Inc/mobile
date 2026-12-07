import { router } from "expo-router";
import { useCallback, useEffect } from "react";
import { apiClient, isAuthRequiredError, tokenStorage } from "@/api";
import { confirmDiscardUnsynced } from "@/utils/unsyncedChanges";
import { useAuthModal, useAuthStore } from "./store";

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
      try {
        const session = await apiClient.loadSession();
        useAuthStore.getState().setAuth({
          isAuthenticated: true,
          user: session.profile,
          featureFlags: session.flags,
        });
      } catch (error) {
        if (isAuthRequiredError(error)) {
          useAuthStore.getState().clearAuth();
        }
        // Network or missing-mock errors keep the local session flag; the
        // next API call will refresh or force sign-out. Flags stay off.
      }
    } catch {
      useAuthStore.getState().clearAuth();
    } finally {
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
