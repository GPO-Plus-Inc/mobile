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
import { onForcedSignOut } from "@/utils/onForcedSignOut";
import { loadBrandFonts } from "@/theme/fonts";
import StartupLoadingScreen, { hideNativeSplashSafely } from "@/components/StartupLoadingScreen";
import ForcedUpdateScreen from "@/components/ForcedUpdateScreen";
import { useForcedUpdateGate } from "@/hooks/useForcedUpdateGate";
import VehicleChecklistAutoSync from "@/components/VehicleChecklist/VehicleChecklistAutoSync";

// GRO-58 Blend: start loading the bundled Poppins / Open Sans fonts in the background. Never awaited,
// so the splash screen and first render never wait for fonts; on failure the system font is used.
loadBrandFonts();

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
  // Android only. Fail-open until a fresh /v1/health check says the install is below minVersionCode.
  const forcedUpdate = useForcedUpdateGate();

  useEffect(() => {
    initiate();
  }, [initiate]);

  useEffect(() => {
    return apiClient.subscribeForcedSignOut((pending, info) => {
      // S7-1: use the result forceSignOut already computed. Do not resolve
      // again after the tokens are gone.
      onForcedSignOut(pending, info);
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

  // vc16: the native splash is dismissed by the startup loading screen as soon as it lays out (see
  // StartupLoadingScreen), not after the session bootstrap finishes. Once the session is ready, make
  // sure it is hidden as well (no-op if it already is).
  useEffect(() => {
    if (isReady) {
      hideNativeSplashSafely();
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
      // A locked-out account may open the in-app delete screen (linked from the lockout screen);
      // every other screen is redirected to the lockout screen, which has Sign out and Delete.
      if (!onAuthScreen && !onDeleteAccount) {
        router.replace("/sign-in-required");
      }
    }
  }, [isReady, isAuthenticated, user, segments]);

  if (forcedUpdate.blocked) {
    // Sign-in and every other screen stay unmounted while the update is required.
    return <ForcedUpdateScreen onUpdate={forcedUpdate.openStore} />;
  }

  if (!isReady) {
    // vc16: show a moving, branded loading screen while the session is checked, so launch never looks
    // frozen on the static splash. Nothing below mounts until the session is ready (unchanged).
    return <StartupLoadingScreen />;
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
          <Stack.Screen name="vehicle/index" options={{ headerShown: false }} />
          <Stack.Screen
            name="account-deleted"
            options={{ headerShown: false, gestureEnabled: false }}
          />
        </Stack>
        <VehicleChecklistAutoSync />
        <AuthModal />
      </GestureHandlerRootView>
    </QueryClientProvider>
  );
}

export default wrapRoot(RootLayout);
