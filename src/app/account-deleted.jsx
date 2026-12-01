// Final screen after in-app account deletion (see src/app/account/delete.jsx).
// The user is already signed out and local data is wiped. The Android hardware
// back button is swallowed so it cannot return into the app.
import { useEffect } from "react";
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BRAND } from "@/constants/brand";
import {
  ACCOUNT_DELETION_KEPT,
  ACCOUNT_DELETION_KEPT_HEADING,
  ACCOUNT_DELETION_KEPT_NOTE,
  LOCATION_HISTORY_DISCLOSURE,
  keptForSetTime,
} from "@/constants/accountDeletion";
import { hasWipeComplete } from "@/utils/wipeComplete";

export function formatCompletedAt(value) {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString();
}

// variant (route param): "deleted" (default), "in_progress" (server accepted the
// request and is finishing the purge) or "probably" (a retry got 401: the account
// is most likely gone, but it was not confirmed).
export const VARIANT_COPY = {
  deleted: {
    title: "Your account has been deleted",
    body: "Your sign-in, profile, location history and sessions have been deleted from PRISM+ and from this device. Notes you wrote on jobs are kept as written and may include names you typed.",
  },
  in_progress: {
    title: "Your account deletion is being completed",
    body: "We've started deleting your account and it can't be undone. Your sign-in, profile, location history and sessions are already being removed, and this device has been cleared. Notes you wrote on jobs are kept as written and may include names you typed.",
  },
  probably: {
    title: "Your account was most likely deleted",
    body: "We couldn't get a final confirmation, but your sign-in no longer works, which means the deletion almost certainly went through. This device has been cleared. If you can still sign in, the deletion didn't finish: sign in and try again. Notes you wrote on jobs are kept as written and may include names you typed.",
  },
};

export function pickVariant(value) {
  const v = Array.isArray(value) ? value[0] : value;
  return Object.prototype.hasOwnProperty.call(VARIANT_COPY, v) ? v : "deleted";
}

export default function AccountDeletedScreen() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams();
  const completedAt = formatCompletedAt(
    Array.isArray(params?.completedAt) ? params.completedAt[0] : params?.completedAt,
  );

  // N2: ignore a spoofed deep-link variant unless a real wipe just finished.
  const wipeComplete = hasWipeComplete();
  const copy = wipeComplete
    ? VARIANT_COPY[pickVariant(params?.variant)]
    : {
        title: "Sign in to continue",
        body: "This screen is only shown after your account is deleted on this device. If you still have an account, you can sign in.",
      };

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, []);

  return (
    <View
      style={[styles.root, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 16 }]}
      testID="account-deleted-screen"
    >
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>{copy.title}</Text>
        {wipeComplete && completedAt ? <Text style={styles.body}>Deleted on {completedAt}.</Text> : null}
        <Text style={styles.body}>{copy.body}</Text>
        {wipeComplete ? <Text style={styles.body}>{LOCATION_HISTORY_DISCLOSURE}</Text> : null}
        {wipeComplete ? (
          <>
            <Text style={styles.heading}>{ACCOUNT_DELETION_KEPT_HEADING}</Text>
            {ACCOUNT_DELETION_KEPT.map((t) => (
              <Text key={t} style={styles.bullet}>• {t}</Text>
            ))}
            <Text style={styles.body}>{ACCOUNT_DELETION_KEPT_NOTE}</Text>
            {keptForSetTime().map((k) => (
              <Text key={k.label} style={styles.bullet}>• {k.label}: {k.period}</Text>
            ))}
          </>
        ) : null}
      </ScrollView>
      <Pressable
        style={styles.button}
        onPress={() => router.replace("/sign-in")}
        accessibilityRole="button"
        testID="account-deleted-sign-in"
      >
        <Text style={styles.buttonText}>Go to sign in</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#F8FAFC", paddingHorizontal: 24 },
  content: { paddingBottom: 24 },
  title: { fontSize: 28, fontWeight: "700", color: "#0F172A", marginBottom: 12 },
  body: { fontSize: 16, color: "#475569", lineHeight: 22, marginBottom: 12 },
  heading: { fontSize: 16, fontWeight: "700", color: "#0F172A", marginTop: 8, marginBottom: 6 },
  bullet: { fontSize: 15, color: "#475569", lineHeight: 22 },
  button: {
    backgroundColor: BRAND.header,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
  },
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
