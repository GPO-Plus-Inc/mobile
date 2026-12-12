// In-app account deletion (Apple 5.1.1(v), Google Play). Settings > Delete account.
// Flow: explanation, unsynced-work check, password + typed DELETE, POST
// /v1/me/account-deletion (contract in src/api/v1.js), full local wipe, then the
// account-deleted screen. Self-serve and immediate: no admin approval, no grace window.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { BRAND } from "@/constants/brand";
import {
  ACCOUNT_DELETION_DELETED,
  ACCOUNT_DELETION_KEPT,
  ACCOUNT_DELETION_KEPT_HEADING,
  ACCOUNT_DELETION_KEPT_NOTE,
  LOCATION_HISTORY_DISCLOSURE,
  keptForSetTime,
} from "@/constants/accountDeletion";
import {
  ACCOUNT_DELETION_CONFIRM_WORD,
  ACCOUNT_DELETION_MESSAGES,
  accountDeletionCompletedAt,
  describeAccountDeletionFailure,
  describeAccountDeletionSuccess,
  newDeletionIdempotencyKey,
  v1,
} from "@/api/v1";
import { apiClient } from "@/api";
import { useOfflineSync } from "@/hooks/useOfflineSync";
import { useAuthStore } from "@/utils/auth/store";
import { wipeLocalData } from "@/utils/wipeLocalData";
import { markDeletionStarted, clearDeletionMarker, beginDeletionAttempt, endDeletionAttempt } from "@/utils/pendingDeletion";
import { markWipeComplete } from "@/utils/wipeComplete";

export function isDeletionFormValid(password, confirmText) {
  return password.length > 0 && confirmText === ACCOUNT_DELETION_CONFIRM_WORD;
}

function retryHint(retryAfter) {
  return typeof retryAfter === "number" && retryAfter > 0
    ? ` Try again in about ${Math.max(1, Math.ceil(retryAfter / 60))} min.`
    : "";
}

// M6-1: drop the pending-deletion marker after a definitive (non-retryable)
// failure so a later ordinary sign-out cannot be mistaken for a successful
// deletion. Keep it only while the outcome is unknown (network / timeout / 5xx).
async function dropDeletionMarker() {
  try {
    await clearDeletionMarker();
  } catch {
    // best-effort
  }
}

export default function DeleteAccountScreen() {
  const insets = useSafeAreaInsets();
  const isReady = useAuthStore((s) => s.isReady);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const { isOnline, isSyncing, pendingCount, syncError, forceSync } =
    useOfflineSync();

  const [password, setPassword] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const submittingRef = useRef(false);
  // Set once the server confirmed the deletion: the wipe signs the user out, and the
  // sign-in guard below must not fire during it.
  const deletedRef = useRef(false);
  // Reused only after a network error or 5xx (outcome unknown), so a retry cannot
  // double-apply. A new key is used after any real answer (e.g. a wrong password).
  const keyRef = useRef(null);

  const valid = isDeletionFormValid(password, confirmText);
  const hasUnsynced = pendingCount > 0;
  const canSubmit = valid && isOnline && !submitting && !hasUnsynced;
  const canDiscard = valid && isOnline && !submitting && hasUnsynced && !isSyncing;

  useEffect(() => {
    if (isReady && !isAuthenticated && !deletedRef.current) {
      router.replace("/sign-in");
    }
  }, [isReady, isAuthenticated]);

  // S2: drop the password and typed DELETE when the screen unmounts.
  useEffect(() => () => {
    setPassword("");
    setConfirmText("");
  }, []);

  // Hardware back is blocked while the request and the wipe run.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () =>
      submittingRef.current ? true : false,
    );
    return () => sub.remove();
  }, []);

  const submit = useCallback(async () => {
    if (submittingRef.current) return;
    if (!isDeletionFormValid(password, confirmText)) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    let completedAt = "";
    let variant = null;
    try {
      // A key left over from an earlier attempt means that request's outcome is
      // unknown (network error, timeout or 5xx), so this is a RETRY with the same key.
      const isRetry = !!keyRef.current;

      // Must be online. On a fresh attempt, HEAD /v1/me also refreshes an expired
      // access token first (200 empty body if the token is already fresh, else 401).
      // Skipped on a retry: the server may already have revoked every session.
      if (!isRetry) {
        let pre = null;
        try {
          pre = await v1.headMe();
        } catch {
          pre = { status: 0 };
        }
        if (!pre || !pre.status) {
          setError({ kind: "offline", message: ACCOUNT_DELETION_MESSAGES.offline });
          return;
        }
        if (pre.status === 401) {
          setError({ kind: "session_ended", message: ACCOUNT_DELETION_MESSAGES.sessionEnded });
          setPassword("");
          setConfirmText("");
          await dropDeletionMarker();
          return;
        }
        if (pre.status >= 500) {
          setError({ kind: "server", message: ACCOUNT_DELETION_MESSAGES.server });
          return;
        }
      }

      if (!keyRef.current) {
        try {
          keyRef.current = newDeletionIdempotencyKey();
        } catch {
          // Security #54 L-1: no secure random source. Fixed message, nothing sent.
          setError({ kind: "unknown", message: ACCOUNT_DELETION_MESSAGES.generic });
          return;
        }
      }
      // M1: persist a non-secret marker before the request, so a lost response
      // can still finish the local wipe on the next launch.
      try {
        await markDeletionStarted();
      } catch {
        // A marker failure must not block the request.
      }
      beginDeletionAttempt();

      const send = (retrying) =>
        v1.deleteMyAccount(
          { password, confirm: ACCOUNT_DELETION_CONFIRM_WORD },
          { idempotencyKey: keyRef.current, isRetry: retrying },
        );

      let result = await send(isRetry);

      // S1: a retry 401 might only mean the 15-minute access token expired. Probe
      // refresh without signing out; if the session is still alive, re-send once
      // with the same key. If refresh is also 401, the session was revoked and
      // the account is probably gone.
      if (!result.ok) {
        const first = describeAccountDeletionFailure(result, { isRetry });
        if (first.kind === "probably_done") {
          const probe = await apiClient.probeRefresh();
          if (probe?.ok) {
            result = await send(true);
          } else if (probe?.status !== 401 && probe?.status !== 403) {
            setError({ kind: "offline", message: ACCOUNT_DELETION_MESSAGES.networkLost });
            return;
          }
          // probe 401: fall through and classify the original 401 as probably done.
        }
      }

      if (result.ok) {
        variant = describeAccountDeletionSuccess(result);
      } else {
        const failure = describeAccountDeletionFailure(result, { isRetry: !!keyRef.current && isRetry });
        if (failure.kind === "probably_done") {
          variant = "probably";
        } else {
          if (!failure.retryable) {
            keyRef.current = null;
            // S2: clear secrets after every finished (non-retryable) outcome.
            setPassword("");
            setConfirmText("");
            // M6-1 (a): 400, 403, 409, 422, 429, fresh 401.
            await dropDeletionMarker();
          }
          setError({
            kind: failure.kind,
            message: failure.message + retryHint(failure.retryAfter),
          });
          return;
        }
      }

      // Success, accepted, or probably done: wipe the device. Navigation runs in
      // finally (QA N3) so a rejected wipe cannot leave the spinner hanging.
      deletedRef.current = true;
      setPassword("");
      setConfirmText("");
      completedAt = accountDeletionCompletedAt(result);
      try {
        const wiped = await wipeLocalData();
        if (!wiped.ok && typeof console !== "undefined") {
          console.warn("Local wipe incomplete:", wiped.failed.join(", "));
        }
      } catch (wipeError) {
        if (typeof console !== "undefined") {
          console.warn("Local wipe rejected:", wipeError?.message || wipeError);
        }
      }
      markWipeComplete();
    } finally {
      endDeletionAttempt();
      if (deletedRef.current) {
        try {
          router.dismissAll?.();
        } catch {}
        router.replace({ pathname: "/account-deleted", params: { completedAt, variant } });
      } else {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }, [password, confirmText]);


  const confirmDiscard = () => {
    Alert.alert(
      `Discard ${pendingCount} unsent ${pendingCount === 1 ? "item" : "items"}?`,
      "These changes have not reached PRISM+ yet. If you continue they are permanently lost and your account is deleted. This can't be undone.",
      [
        { text: "Go back", style: "cancel" },
        { text: "Discard and delete", style: "destructive", onPress: submit },
      ],
    );
  };

  const kept = keptForSetTime();

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      testID="delete-account-screen"
    >
      <StatusBar style="light" />
      <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
        <Pressable
          onPress={() => router.back()}
          disabled={submitting}
          accessibilityRole="button"
          accessibilityLabel="Back"
          testID="delete-account-back"
        >
          <Text style={styles.headerBack}>Back</Text>
        </Pressable>
        <Text style={styles.headerTitle}>Delete account</Text>
      </View>

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.lead}>
          This permanently deletes your PRISM+ account. It happens immediately and
          can't be undone.
        </Text>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Deleted</Text>
          {ACCOUNT_DELETION_DELETED.map((t) => (
            <Text key={t} style={styles.bullet}>• {t}</Text>
          ))}
          <Text style={styles.note}>{LOCATION_HISTORY_DISCLOSURE}</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>{ACCOUNT_DELETION_KEPT_HEADING}</Text>
          {ACCOUNT_DELETION_KEPT.map((t) => (
            <Text key={t} style={styles.bullet}>• {t}</Text>
          ))}
          <Text style={styles.note}>{ACCOUNT_DELETION_KEPT_NOTE}</Text>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Kept for a set time</Text>
          {kept.map((k) => (
            <Text key={k.label} style={styles.bullet}>• {k.label}: {k.period}</Text>
          ))}
          <Text style={styles.note}>
            Kept for legal and payroll reasons, then deleted.
          </Text>
        </View>

        {!isOnline && (
          <View style={styles.warn} testID="delete-account-offline">
            <Text style={styles.warnText}>{ACCOUNT_DELETION_MESSAGES.offline}</Text>
          </View>
        )}


        {hasUnsynced && (
          <View style={styles.warn} testID="delete-account-unsynced">
            <Text style={styles.warnTitle}>
              {pendingCount} {pendingCount === 1 ? "item hasn't" : "items haven't"} uploaded yet
            </Text>
            <Text style={styles.warnText}>
              Upload your offline work before you delete your account, or it will be lost.
            </Text>
            {!!syncError && <Text style={styles.warnText}>{syncError}</Text>}
            <Pressable
              style={[styles.secondaryButton, (!isOnline || isSyncing) && styles.disabled]}
              onPress={forceSync}
              disabled={!isOnline || isSyncing}
              accessibilityRole="button"
              testID="delete-account-upload-now"
            >
              {isSyncing ? (
                <ActivityIndicator color={BRAND.header} />
              ) : (
                <Text style={styles.secondaryButtonText}>Upload now</Text>
              )}
            </Pressable>
          </View>
        )}

        <Text style={styles.label}>Your password</Text>
        <TextInput
          style={styles.input}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          textContentType="none"
          importantForAutofill="no"
          editable={!submitting}
          placeholder="Current password"
          placeholderTextColor="#9CA3AF"
          testID="delete-account-password"
        />

        <Text style={styles.label}>
          Type {ACCOUNT_DELETION_CONFIRM_WORD} to confirm
        </Text>
        <TextInput
          style={styles.input}
          value={confirmText}
          onChangeText={setConfirmText}
          autoCapitalize="characters"
          autoCorrect={false}
          editable={!submitting}
          placeholder={ACCOUNT_DELETION_CONFIRM_WORD}
          placeholderTextColor="#9CA3AF"
          testID="delete-account-confirm"
        />

        {!!error && (
          <View testID="delete-account-error-block">
            <Text style={styles.error} accessibilityRole="alert" testID="delete-account-error">
              {error.message}
            </Text>
          </View>
        )}

        <Pressable
          style={[styles.deleteButton, !canSubmit && styles.disabled]}
          onPress={submit}
          disabled={!canSubmit}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSubmit, busy: submitting }}
          testID="delete-account-submit"
        >
          {submitting ? (
            <ActivityIndicator color="#fff" testID="delete-account-loading" />
          ) : (
            <Text style={styles.deleteButtonText}>Delete my account</Text>
          )}
        </Pressable>

        {hasUnsynced && (
          <Pressable
            style={[styles.discardButton, !canDiscard && styles.disabled]}
            onPress={confirmDiscard}
            disabled={!canDiscard}
            accessibilityRole="button"
            testID="delete-account-discard"
          >
            <Text style={styles.discardButtonText}>
              Discard {pendingCount} {pendingCount === 1 ? "item" : "items"} and delete
            </Text>
          </Pressable>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#F9FAFB" },
  header: {
    backgroundColor: BRAND.header,
    paddingHorizontal: 20,
    paddingBottom: 20,
  },
  headerBack: { color: BRAND.onBackground, fontSize: 16, paddingVertical: 8 },
  headerTitle: { color: BRAND.onBackground, fontSize: 24, fontWeight: "700", marginTop: 4 },
  content: { padding: 16 },
  lead: { fontSize: 16, color: "#111827", lineHeight: 22, marginBottom: 16 },
  card: { backgroundColor: "#fff", borderRadius: 12, padding: 16, marginBottom: 12 },
  cardTitle: { fontSize: 16, fontWeight: "700", color: "#111827", marginBottom: 8 },
  bullet: { fontSize: 15, color: "#374151", lineHeight: 22 },
  note: { fontSize: 13, color: "#6B7280", marginTop: 8, lineHeight: 18 },
  warn: {
    backgroundColor: "#FEF3C7",
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
  },
  warnTitle: { fontSize: 15, fontWeight: "700", color: "#92400E", marginBottom: 4 },
  warnText: { fontSize: 14, color: "#92400E", lineHeight: 20, marginBottom: 8 },
  label: { fontSize: 14, fontWeight: "600", color: "#374151", marginTop: 12, marginBottom: 6 },
  input: {
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#D1D5DB",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    color: "#111827",
  },
  error: { color: BRAND.accent, fontSize: 14, marginTop: 12, lineHeight: 20 },
  deleteButton: {
    backgroundColor: BRAND.accent,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
    marginTop: 20,
  },
  deleteButtonText: { color: "#fff", fontSize: 16, fontWeight: "700" },
  discardButton: {
    borderWidth: 1,
    borderColor: BRAND.accent,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
    marginTop: 12,
  },
  discardButtonText: { color: BRAND.accent, fontSize: 15, fontWeight: "600" },
  secondaryButton: {
    backgroundColor: "#fff",
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
    borderWidth: 1,
    borderColor: BRAND.header,
  },
  secondaryButtonText: { color: BRAND.header, fontSize: 15, fontWeight: "600" },
  disabled: { opacity: 0.4 },
});
