import { View, Text, TouchableOpacity, Alert } from "react-native";
import {
  isCrashTestEnabled,
  isCrashReportingEnabled,
  triggerJsTestCrash,
  triggerNativeTestCrash,
} from "@/utils/crashReporting";

// Dev/QA only. Renders nothing unless isCrashTestEnabled() (see crashReporting.js).
export function CrashTestPanel({ enabled = isCrashTestEnabled() }) {
  if (!enabled) return null;
  const confirmNative = () =>
    Alert.alert("Native crash test", "This closes the app immediately.", [
      { text: "Cancel", style: "cancel" },
      { text: "Crash", style: "destructive", onPress: triggerNativeTestCrash },
    ]);
  return (
    <View testID="crash-test-panel" style={{ marginTop: 20, padding: 12, borderWidth: 1, borderColor: "#F59E0B", borderRadius: 8 }}>
      <Text style={{ fontSize: 12, color: "#92400E", marginBottom: 8 }}>
        Crash test (dev/QA only). Sentry {isCrashReportingEnabled() ? "on" : "off (no DSN)"}
      </Text>
      <TouchableOpacity testID="crash-test-js" onPress={triggerJsTestCrash} style={{ paddingVertical: 8 }}>
        <Text style={{ color: "#B45309" }}>Throw JS error</Text>
      </TouchableOpacity>
      <TouchableOpacity testID="crash-test-native" onPress={confirmNative} style={{ paddingVertical: 8 }}>
        <Text style={{ color: "#B45309" }}>Native crash (Sentry.nativeCrash)</Text>
      </TouchableOpacity>
    </View>
  );
}

export default CrashTestPanel;
