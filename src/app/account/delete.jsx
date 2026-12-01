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
  enrichOpenJobsWithCache,
  jobDetailHref,
  keptForSetTime,
  labelOpenJob,
} from "@/constants/accountDeletion";
import { loadCachedJobs, openJobsFromCache } from "@/utils/cachedJobs";
import {
  ACCOUNT_DELETION_CONFIRM_WORD,
  ACCOUNT_DELETION_MESSAGES,
  accountDeletionCompletedAt,
  describeAccountDeletionFailure,
  describeAccountDeletionSuccess,
  v1,
} from "@/api/v1";
import { newIdempotencyKey } from "@/api/client";
import { useOfflineSync } from "@/hooks/useOfflineSync";
import { useAuthStore } from "@/utils/auth/store";
import { wipeLocalData } from "@/utils/wipeLocalData";

export function isDeletionFormValid(password, confirmText) {
  return password.length > 0 && confirmText === ACCOUNT_DELETION_CONFIRM_WORD;
}

function retryHint(retryAfter) {
  return typeof retryAfter === "number" && retryAfter > 0
    ? ` Try again in about ${Math.max(1, Math.ceil(retryAfter / 60))} min.`
    : "";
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
  // Heads-up only, from the local job cache. The server is the source of truth.
  const [cachedJobs, setCachedJobs] = useState([]);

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

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const jobs = await loadCachedJobs();
        if (mounted) setCachedJobs(jobs);
      } catch {
        if (mounted) setCachedJobs([]);
      }
    })();
    return () => {
      mounted = false;
    };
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
    try {
      // A key left over from an earlier attempt means that request's outcome is
      // unknown (network error, timeout or 5xx), so this is a RETRY with the same key.
      const isRetry = !!keyRef.current;

      // Must be online. On a fresh attempt, HEAD /v1/me also refreshes an expired
      // access token first. Skipped on a retry: the server may already have revoked
      // every session, and that probe would trigger the global sign-out.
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
          return;
        }
        if (pre.status >= 500) {
          setError({ kind: "server", message: ACCOUNT_DELETION_MESSAGES.server });
          return;
        }
      }

      if (!keyRef.current) keyRef.current = newIdempotencyKey();
      const result = await v1.deleteMyAccount(
        { password, confirm: ACCOUNT_DELETION_CONFIRM_WORD },
        { idempotencyKey: keyRef.current, isRetry },
      );

      // variant: how the confirmation screen words it.
      //   deleted | in_progress (202: server still purging) | probably (401 on a retry)
      let variant = null;
      if (result.ok) {
        variant = describeAccountDeletionSuccess(result);
      } else {
        const failure = describeAccountDeletionFailure(result, { isRetry });
        if (failure.kind === "probably_done") {
          variant = "probably";
        } else {
          if (!failure.retryable) keyRef.current = null;
          setError({
            kind: failure.kind,
            message: failure.message + retryHint(failure.retryAfter),
            jobs: failure.kind === "open_jobs"
              ? enrichOpenJobsWithCache(failure.jobs || [], cachedJobs)
              : undefined,
          });
          if (failure.kind === "wrong_password") setPassword("");
          return;
        }
      }

      // Success, accepted, or probably done: the sessions are gone, so wipe the device.
      deletedRef.current = true;
      setPassword("");
      const completedAt = accountDeletionCompletedAt(result);
      const wiped = await wipeLocalData();
      if (!wiped.ok && typeof console !== "undefined") {
        console.warn("Local wipe incomplete:", wiped.failed.join(", "));
      }
      // Drop the signed-in screens (and their sync hooks) from the stack, then
      // replace what is left so the Android back button cannot return into the app.
      try {
        router.dismissAll?.();
      } catch {}
      router.replace({ pathname: "/account-deleted", params: { completedAt, variant } });
    } finally {
      if (!deletedRef.current) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }, [password, confirmText, cachedJobs]);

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
  const cachedOpenJobs = openJobsFromCache(cachedJobs);
  const blockedJobs = error?.kind === "open_jobs" ? error.jobs || [] : [];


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
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Kept with the company</Text>
          {ACCOUNT_DELETION_KEPT.map((t) => (
            <Text key={t} style={styles.bullet}>• {t}</Text>
          ))}
          <Text style={styles.note}>
            Job records stay linked to an internal ID, not your name. Notes you wrote
            are kept as they are.
          </Text>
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

        {cachedOpenJobs.length > 0 && (
          <View style={styles.warn} testID="delete-account-open-jobs-hint">
            <Text style={styles.warnTitle}>
              You appear to have {cachedOpenJobs.length}{" "}
              {cachedOpenJobs.length === 1 ? "open job" : "open jobs"} assigned
            </Text>
            <Text style={styles.warnText}>
              Reassign them first. The server will block the deletion if any are still assigned.
            </Text>
            {cachedOpenJobs.map((job) => (
              <Pressable
                key={job.id}
                onPress={() => router.push(jobDetailHref(job.id))}
                accessibilityRole="link"
                testID={`delete-account-hint-job-${job.id}`}
                style={styles.jobRow}
              >
                <Text style={styles.jobRowText}>{labelOpenJob(job)}</Text>
              </Pressable>
            ))}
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
          autoComplete="current-password"
          textContentType="password"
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
            {blockedJobs.length > 0 && (
              <View testID="delete-account-open-jobs">
                {blockedJobs.map((job) => (
                  <Pressable
                    key={job.id}
                    onPress={() => router.push(jobDetailHref(job.id))}
                    accessibilityRole="link"
                    testID={`delete-account-open-job-${job.id}`}
                    style={styles.jobRow}
                  >
                    <Text style={styles.jobRowText}>{labelOpenJob(job)}</Text>
                  </Pressable>
                ))}
              </View>
            )}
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
  jobRow: {
    backgroundColor: "#fff",
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginTop: 8,
    borderWidth: 1,
    borderColor: "#F3F4F6",
  },
  jobRowText: { fontSize: 15, color: "#111827", fontWeight: "600" },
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
