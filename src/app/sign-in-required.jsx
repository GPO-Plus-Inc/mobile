import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "@/utils/auth/useAuth";
import { useAuthStore } from "@/utils/auth/store";

// Web account deletion (https only). Fallback for a locked-out account; the in-app flow is primary.
export const WEB_DELETE_ACCOUNT_URL = "https://prismplus.ai/delete-account";

// Gate B F-4: only a session that really ended (forced sign-out) says so. A first launch, or any other way here,
// just asks the user to sign in.
export const SIGN_IN_REQUIRED_ENDED_BODY = "Your session ended or is no longer valid. Sign in again to continue.";
export const SIGN_IN_REQUIRED_BODY = "Sign in to continue.";

export default function SignInRequiredScreen() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams?.() || {};
  const sessionEnded = params.reason === "session-ended";
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const { signOut } = useAuth();

  // Signed in but the role is not allowed in this app (fail-closed gate), or unknown.
  // That user must still be able to leave: Sign out, and delete their account in-app
  // (the delete screen needs no role, the server decides) or on the web.
  if (isAuthenticated) {
    return (
      <View
        testID="role-lockout"
        style={[styles.root, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 16 }]}
      >
        <Text style={styles.title}>This account can't use the Technician app</Text>
        <Text style={styles.body}>
          Your role isn't set up for this app. Ask your administrator for access, or sign out
          below. You can also delete your account.
        </Text>
        <Pressable
          testID="lockout-sign-out"
          accessibilityRole="button"
          style={styles.button}
          onPress={() => signOut()}
        >
          <Text style={styles.buttonText}>Sign out</Text>
        </Pressable>
        <Pressable
          testID="lockout-delete-account"
          accessibilityRole="button"
          style={styles.secondary}
          onPress={() => router.push("/account/delete")}
        >
          <Text style={styles.secondaryText}>Delete account</Text>
        </Pressable>
        <Pressable
          testID="lockout-delete-account-web"
          accessibilityRole="link"
          style={styles.link}
          onPress={() => Linking.openURL(WEB_DELETE_ACCOUNT_URL)}
        >
          <Text style={styles.linkText}>Or delete it on the web: prismplus.ai/delete-account</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 16 }]}>
      <Text style={styles.title}>Sign in required</Text>
      <Text style={styles.body}>
        {sessionEnded ? SIGN_IN_REQUIRED_ENDED_BODY : SIGN_IN_REQUIRED_BODY}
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
  secondary: {
    marginTop: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#B91C1C",
    paddingVertical: 14,
    alignItems: "center",
  },
  secondaryText: { color: "#B91C1C", fontSize: 16, fontWeight: "600" },
  link: { marginTop: 16, alignItems: "center" },
  linkText: { color: "#2563EB", fontSize: 14 },
});
