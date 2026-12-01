import { useAuth } from "@/utils/auth/useAuth";
import { AuthModal } from "@/utils/auth/useAuthModal";
import { useAuthStore } from "@/utils/auth/store";
import { apiClient } from "@/api";
import { isStaffRole } from "@/utils/staffAccess";
import { Stack, router, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/utils/queryClient";
import { initCrashReporting, setCrashUser, wrapRoot } from "@/utils/crashReporting";
import { resolvePendingDeletion } from "@/utils/pendingDeletion";
import { wipeLocalData } from "@/utils/wipeLocalData";
import { markWipeComplete } from "@/utils/wipeComplete";

// No-op unless EXPO_PUBLIC_SENTRY_DSN is set.
initCrashReporting();
SplashScreen.preventAutoHideAsync();

// account-deleted is the final screen after in-app account deletion; the user is
// signed out by then, so it must not be redirected to sign-in.
const AUTH_SCREENS = new Set(["sign-in", "sign-in-required", "account-deleted"]);

function RootLayout() {
  const { initiate, isReady } = useAuth();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const segments = useSegments();

  useEffect(() => {
    initiate();
  }, [initiate]);

  useEffect(() => {
    return apiClient.subscribeForcedSignOut(async (pending) => {
      useAuthStore.getState().clearAuth();
      // forceSignOut already resolved the marker while the refresh token
      // still existed. Trust that result. A second resolve after the token
      // wipe must not treat a missing refresh token as proof of deletion.
      if (pending?.action === "wiped") {
        markWipeComplete();
        router.replace({ pathname: "/account-deleted", params: { variant: "probably" } });
        return;
      }
      const result = await resolvePendingDeletion({
        probeRefresh: () => apiClient.probeRefresh(),
        wipe: wipeLocalData,
      });
      if (result.action === "wiped") {
        markWipeComplete();
        router.replace({ pathname: "/account-deleted", params: { variant: "probably" } });
        return;
      }
      router.replace("/sign-in-required");
    });
  }, []);

  // M1: if a deletion request was in flight when the app last closed, finish the
  // local wipe once we know the session is gone.
  useEffect(() => {
    if (!isReady) return;
    let cancelled = false;
    (async () => {
      const result = await resolvePendingDeletion({
        probeRefresh: () => apiClient.probeRefresh(),
        wipe: wipeLocalData,
      });
      if (cancelled) return;
      if (result.action === "wiped") {
        markWipeComplete();
        router.replace({ pathname: "/account-deleted", params: { variant: "probably" } });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isReady]);

  useEffect(() => {
    setCrashUser(isAuthenticated ? user : null);
  }, [isAuthenticated, user]);

  useEffect(() => {
    if (isReady) {
      SplashScreen.hideAsync();
    }
  }, [isReady]);

  useEffect(() => {
    if (!isReady) return;
    const root = segments[0];
    const onAuthScreen = AUTH_SCREENS.has(root);
    // The delete screen clears auth as part of its local wipe and then navigates to
    // account-deleted itself; do not race it with a redirect to sign-in.
    const onDeleteAccount = root === "account" && segments[1] === "delete";
    if (!isAuthenticated) {
      if (onDeleteAccount) return;
      if (!onAuthScreen) {
        router.replace("/sign-in");
      }
      return;
    }
    if (!isStaffRole(user?.role)) {
      if (!onAuthScreen) {
        router.replace("/sign-in-required");
      }
    }
  }, [isReady, isAuthenticated, user, segments]);

  if (!isReady) {
    return null;
  }

  return (
    <QueryClientProvider client={queryClient}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <Stack screenOptions={{ headerShown: false }} initialRouteName="index">
          <Stack.Screen name="index" />
          <Stack.Screen name="sign-in" options={{ headerShown: false }} />
          <Stack.Screen name="sign-in-required" options={{ headerShown: false }} />
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="account/delete" options={{ headerShown: false }} />
          <Stack.Screen
            name="account-deleted"
            options={{ headerShown: false, gestureEnabled: false }}
          />
        </Stack>
        <AuthModal />
      </GestureHandlerRootView>
    </QueryClientProvider>
  );
}

export default wrapRoot(RootLayout);
