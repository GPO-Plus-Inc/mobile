import { useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiClient } from "@/api";
import {
  API_ENVIRONMENTS,
  getApiEnvironment,
  isApiEnvironmentLocked,
  isStageToggleAllowed,
  setApiEnvironment,
} from "@/api/environments";
import { useAuthStore } from "@/utils/auth/store";
import { confirmDiscardUnsynced } from "@/utils/unsyncedChanges";

export default function SignInScreen() {
  const insets = useSafeAreaInsets();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [apiEnv, setApiEnv] = useState(() => getApiEnvironment());
  const canSwitchEnv = Platform.OS === "web" && isStageToggleAllowed() && !isApiEnvironmentLocked();

  const onSelectEnv = (env) => {
    if (loading) return;
    try {
      setApiEnvironment(env);
      setApiEnv(getApiEnvironment());
      setError(null);
      // In-memory session only. Tokens stay in per-environment storage, so a
      // production token is never sent to stage and the other way round.
      useAuthStore.getState().clearAuth();
    } catch (err) {
      setError(err?.message || "Could not switch environment");
    }
  };

  const onSubmit = async () => {
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      // A queue still on the device belongs to an earlier session; warn before a possible user switch.
      if (!(await confirmDiscardUnsynced({ kind: "signIn" }))) return;
      const result = await apiClient.signIn({ email: username.trim(), password });
      useAuthStore.getState().setAuth({
        isAuthenticated: true,
        user: result.profile ?? result.user ?? null,
        featureFlags: result.flags ?? {},
      });
      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace("/");
      }
    } catch (err) {
      setError(err?.message || "Sign in failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.root, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 16 }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <Text style={styles.title}>PRISM+ Technician</Text>
      <Text style={styles.subtitle}>Sign in with your staff account</Text>
      {canSwitchEnv ? (
        <View style={styles.envSwitch}>
          <EnvTab
            label="Production account"
            active={apiEnv === "production"}
            onPress={() => onSelectEnv("production")}
            disabled={loading}
          />
          <EnvTab
            label="Stage account"
            active={apiEnv === "stage"}
            onPress={() => onSelectEnv("stage")}
            disabled={loading}
          />
        </View>
      ) : null}
      {apiEnv === "stage" ? (
        <Text style={styles.envNote}>
          Stage account uses {API_ENVIRONMENTS.stage}. Nothing is sent to production.
        </Text>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <TextInput
        style={styles.input}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        keyboardType="email-address"
        placeholder="Email"
        placeholderTextColor="#9CA3AF"
        value={username}
        onChangeText={setUsername}
        editable={!loading}
      />
      <TextInput
        style={styles.input}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="password"
        placeholder="Password"
        placeholderTextColor="#9CA3AF"
        secureTextEntry
        value={password}
        onChangeText={setPassword}
        editable={!loading}
        onSubmitEditing={onSubmit}
      />
      <Pressable
        style={[styles.button, loading && styles.buttonDisabled]}
        onPress={onSubmit}
        disabled={loading}
      >
        {loading ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={styles.buttonText}>Sign in</Text>
        )}
      </Pressable>
    </KeyboardAvoidingView>
  );
}

function EnvTab({ label, active, onPress, disabled }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[styles.envTab, active && styles.envTabActive]}
    >
      <Text style={[styles.envTabText, active && styles.envTabTextActive]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#F8FAFC", paddingHorizontal: 24 },
  title: { fontSize: 28, fontWeight: "700", color: "#0F172A", marginBottom: 8 },
  subtitle: { fontSize: 16, color: "#475569", marginBottom: 24 },
  error: { color: "#B91C1C", marginBottom: 12 },
  input: {
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    marginBottom: 12,
    color: "#0F172A",
  },
  button: {
    backgroundColor: "#2563EB",
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: "center",
    marginTop: 8,
  },
  buttonDisabled: { opacity: 0.7 },
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
  envSwitch: {
    flexDirection: "row",
    backgroundColor: "#E2E8F0",
    borderRadius: 10,
    padding: 4,
    marginBottom: 12,
  },
  envTab: {
    flex: 1,
    paddingVertical: 8,
    alignItems: "center",
    borderRadius: 8,
  },
  envTabActive: { backgroundColor: "#fff" },
  envTabText: { fontSize: 13, color: "#475569", fontWeight: "600" },
  envTabTextActive: { color: "#0F172A" },
  envNote: { fontSize: 13, color: "#475569", marginBottom: 16 },
});
