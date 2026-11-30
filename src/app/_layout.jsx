import { useAuth } from "@/utils/auth/useAuth";
import { AuthModal } from "@/utils/auth/useAuthModal";
import { useAuthStore } from "@/utils/auth/store";
import { apiClient } from "@/api";
import { isStaffRole } from "@/utils/staffAccess";
import { Stack, router, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { initCrashReporting, setCrashUser, wrapRoot } from "@/utils/crashReporting";

// No-op unless EXPO_PUBLIC_SENTRY_DSN is set.
initCrashReporting();
SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      cacheTime: 1000 * 60 * 30, // 30 minutes
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

const AUTH_SCREENS = new Set(["sign-in", "sign-in-required"]);

function RootLayout() {
  const { initiate, isReady } = useAuth();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const segments = useSegments();

  useEffect(() => {
    initiate();
  }, [initiate]);

  useEffect(() => {
    return apiClient.subscribeForcedSignOut(() => {
      useAuthStore.getState().clearAuth();
      router.replace("/sign-in-required");
    });
  }, []);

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
    if (!isAuthenticated) {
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
        </Stack>
        <AuthModal />
      </GestureHandlerRootView>
    </QueryClientProvider>
  );
}

export default wrapRoot(RootLayout);
