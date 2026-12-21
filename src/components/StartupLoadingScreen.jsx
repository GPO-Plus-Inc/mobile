// vc16: startup loading screen. Shown by the root layout while the session bootstrap (useAuth
// initiate -> token check -> loadSession) is still running, instead of rendering nothing behind the
// static native splash. Same dark #1F2937 background as the native splash (app.json), so there is no
// white flash between the native splash and this screen. The native splash is dismissed as soon as
// this screen has laid out (onLayout), so the user sees the spinner moving right away.
import { useEffect, useRef, useState } from "react";
import { View, Text, ActivityIndicator, StyleSheet } from "react-native";
import PropTypes from "prop-types";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { BLEND, FONT_FAMILY } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";
import { BrandMark } from "@/components/BrandMark";

export const STARTUP_LOADING_TEST_ID = "startup-loading-screen";
export const STARTUP_STATUS_BOOT = "Loading PRISM+…";
export const STARTUP_STATUS_SESSION = "Checking session…";
// How long the first paint says "Loading PRISM+…" before switching to "Checking session…".
export const STARTUP_BOOT_TEXT_MS = 600;

/**
 * Hide the native splash without ever throwing: hideAsync can reject (or throw) when the splash is
 * already hidden or the native module is unavailable, and that must never crash startup.
 */
export function hideNativeSplashSafely() {
  try {
    const result = SplashScreen.hideAsync();
    if (result && typeof result.catch === "function") {
      result.catch(() => {});
    }
  } catch {
    // Ignore: the JS startup screen is already visible underneath.
  }
}

export function StartupLoadingScreen({ status, onReady }) {
  const body = useBrandFont(FONT_FAMILY.heading);
  const [bootTextDone, setBootTextDone] = useState(false);
  const hiddenRef = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setBootTextDone(true), STARTUP_BOOT_TEXT_MS);
    return () => clearTimeout(timer);
  }, []);

  // Fallback for platforms where onLayout is late: dismiss on mount as well (once).
  useEffect(() => {
    if (hiddenRef.current) return;
    hiddenRef.current = true;
    hideNativeSplashSafely();
  }, []);

  const handleLayout = () => {
    hiddenRef.current = true;
    hideNativeSplashSafely();
    if (typeof onReady === "function") onReady();
  };

  const text = status || (bootTextDone ? STARTUP_STATUS_SESSION : STARTUP_STATUS_BOOT);

  return (
    <View
      testID={STARTUP_LOADING_TEST_ID}
      onLayout={handleLayout}
      style={styles.container}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={text}
      accessibilityState={{ busy: true }}
      accessibilityLiveRegion="polite"
    >
      <StatusBar style="light" />
      <BrandMark size={40} />
      <ActivityIndicator
        testID="startup-loading-spinner"
        size="large"
        color={BLEND.teal}
        style={styles.spinner}
      />
      <Text testID="startup-loading-status" style={[styles.status, body]}>
        {text}
      </Text>
    </View>
  );
}

StartupLoadingScreen.propTypes = {
  status: PropTypes.string,
  onReady: PropTypes.func,
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: BLEND.header,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  spinner: {
    marginTop: 28,
  },
  status: {
    marginTop: 14,
    color: BLEND.onHeaderMuted,
    fontSize: 15,
    textAlign: "center",
  },
});

export default StartupLoadingScreen;
