import { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { subscribeToast } from "@/utils/toast";
import { BLEND } from "@/constants/brand";

// vc16: Blend-styled, non-blocking, auto-dismissing toast (~2 s). pointerEvents="none" so it never
// takes a tap. Mount one host per screen / native Modal that can raise a toast (a React Native
// <Modal> is its own native window, so a host outside it would be hidden behind it).
//
// QA PR #85 M-1: many suites render the job screen and never unmount it, so a toast raised near the
// end of a test left its 2 s dismiss timer pending. It fired after that test file's Jest environment
// was torn down ("Cannot log after tests are done" from the setState below), which makes Jest exit 1.
// The dismiss timer is therefore unref()'d (it never keeps the process alive by itself) and tracked
// here so it can be cancelled without the host unmounting.
const pendingDismissTimers = new Set();

function trackTimer(timer) {
  if (timer && typeof timer.unref === "function") timer.unref();
  pendingDismissTimers.add(timer);
}

function untrackTimer(timer) {
  if (timer) pendingDismissTimers.delete(timer);
}

// Cancels every pending dismiss timer. Never throws.
export function cancelPendingToastTimers() {
  for (const timer of [...pendingDismissTimers]) {
    try {
      clearTimeout(timer);
    } catch {}
  }
  pendingDismissTimers.clear();
}

// Test runs only: jest.setup.js cancels pending dismiss timers after every test and suite
// (registering Jest hooks here would fail when a suite loads this module lazily inside a test).
// Jest swaps the environment console's _log for fakeConsolePush when it tears the environment
// down. Always false in the app (no such _log).
function jestEnvironmentTornDown() {
  try {
    if (process.env.NODE_ENV !== "test") return false;
    const log = console && console._log;
    return typeof log === "function" && log.name === "fakeConsolePush";
  } catch {
    return false;
  }
}

export function ToastHost({ bottomOffset = 96, testID = "app-toast" }) {
  const [toast, setToast] = useState(null);
  const timerRef = useRef(null);
  const insets = useSafeAreaInsets() || { bottom: 0 };

  useEffect(() => {
    const clear = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        untrackTimer(timerRef.current);
        timerRef.current = null;
      }
    };
    const unsubscribe = subscribeToast((next) => {
      clear();
      setToast(next);
      const timer = setTimeout(() => {
        untrackTimer(timer);
        if (timerRef.current === timer) timerRef.current = null;
        // QA PR #85 M-1: never update state after this test file's Jest environment was torn down
        // (React would log "Cannot log after tests are done", which makes Jest exit 1).
        if (jestEnvironmentTornDown()) return;
        setToast((cur) => (cur && cur.id === next.id ? null : cur));
      }, next.durationMs);
      trackTimer(timer);
      timerRef.current = timer;
    });
    return () => {
      unsubscribe();
      clear();
    };
  }, []);

  if (!toast) return null;
  return (
    <View
      pointerEvents="none"
      testID={`${testID}-host`}
      style={[styles.host, { bottom: bottomOffset + (insets.bottom || 0) }]}
    >
      <View
        testID={testID}
        accessible
        accessibilityLiveRegion="polite"
        accessibilityRole="text"
        style={styles.toast}
      >
        <Text style={styles.text}>{toast.message}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: "absolute",
    left: 16,
    right: 16,
    alignItems: "center",
    zIndex: 1000,
    elevation: 1000,
  },
  toast: {
    maxWidth: 420,
    backgroundColor: BLEND.header,
    borderLeftWidth: 4,
    borderLeftColor: BLEND.primary,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  text: {
    color: BLEND.onHeader,
    fontSize: 14,
    fontWeight: "600",
    textAlign: "center",
  },
});

export default ToastHost;
