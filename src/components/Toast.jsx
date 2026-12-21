import { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { subscribeToast } from "@/utils/toast";
import { BLEND } from "@/constants/brand";

// vc16: Blend-styled, non-blocking, auto-dismissing toast (~2 s). pointerEvents="none" so it never
// takes a tap. Mount one host per screen / native Modal that can raise a toast (a React Native
// <Modal> is its own native window, so a host outside it would be hidden behind it).
export function ToastHost({ bottomOffset = 96, testID = "app-toast" }) {
  const [toast, setToast] = useState(null);
  const timerRef = useRef(null);
  const insets = useSafeAreaInsets() || { bottom: 0 };

  useEffect(() => {
    const clear = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    const unsubscribe = subscribeToast((next) => {
      clear();
      setToast(next);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setToast((cur) => (cur && cur.id === next.id ? null : cur));
      }, next.durationMs);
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
