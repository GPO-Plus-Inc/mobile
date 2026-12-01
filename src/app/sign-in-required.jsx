import { Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

export default function SignInRequiredScreen() {
  const insets = useSafeAreaInsets();

  return (
    <View style={[styles.root, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 16 }]}>
      <Text style={styles.title}>Sign in required</Text>
      <Text style={styles.body}>
        Your session ended or is no longer valid. Sign in again to continue.
      </Text>
      <Pressable
        style={styles.button}
        onPress={() => router.replace("/sign-in")}
      >
        <Text style={styles.buttonText}>Sign in</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#F8FAFC", paddingHorizontal: 24 },
  title: { fontSize: 28, fontWeight: "700", color: "#0F172A", marginBottom: 12 },
  body: { fontSize: 16, color: "#475569", lineHeight: 22, marginBottom: 24 },
  button: {
    backgroundColor: "#2563EB",
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
  },
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
