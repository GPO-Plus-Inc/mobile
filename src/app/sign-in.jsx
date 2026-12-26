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
import { StatusBar } from "expo-status-bar";
import { BLEND, FONT_FAMILY, RADIUS } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";
import { BrandMark } from "@/components/BrandMark";
import { BetaBadge } from "@/components/BetaBadge";

export default function SignInScreen() {
  const insets = useSafeAreaInsets();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [apiEnv, setApiEnv] = useState(() => getApiEnvironment());
  const canSwitchEnv = Platform.OS === "web" && isStageToggleAllowed() && !isApiEnvironmentLocked();
  // GRO-58 Blend: Poppins headings, Open Sans body/inputs/buttons (system font until loaded).
  const heading = useBrandFont(FONT_FAMILY.headingBold);
  const body = useBrandFont(FONT_FAMILY.body);
  const buttonFont = useBrandFont(FONT_FAMILY.button);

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
      style={[styles.root, { paddingBottom: insets.bottom + 16 }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <StatusBar style="light" />
      <View style={[styles.header, { paddingTop: insets.top + 24 }]} testID="sign-in-header">
        {/* vc21: BETA pill beside the PRISM+ mark. */}
        <View style={styles.headerBrandRow} testID="sign-in-brand-row">
          <BrandMark size={32} />
          <BetaBadge testID="sign-in-beta-badge" style={{ marginLeft: 10 }} />
        </View>
      </View>
      <View style={styles.content}>
      <Text style={[styles.title, heading]}>Sign in</Text>
      <Text style={[styles.subtitle, body]}>Sign in with your staff account</Text>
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
        <Text style={[styles.envNote, body]}>
          Stage account uses {API_ENVIRONMENTS.stage}. Nothing is sent to production.
        </Text>
      ) : null}
      {error ? <Text style={[styles.error, body]}>{error}</Text> : null}
      <TextInput
        style={[styles.input, body]}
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
        style={[styles.input, body]}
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
        style={({ pressed }) => [styles.button, pressed && styles.buttonPressed, loading && styles.buttonDisabled]}
        onPress={onSubmit}
        disabled={loading}
      >
        {loading ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={[styles.buttonText, buttonFont]}>Sign in</Text>
        )}
      </Pressable>
      </View>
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
  root: { flex: 1, backgroundColor: BLEND.screen },
  header: {
    backgroundColor: BLEND.header,
    paddingHorizontal: 24,
    paddingBottom: 24,
  },
  headerBrandRow: { flexDirection: "row", alignItems: "center" },
  headerSubtitle: { color: BLEND.onHeaderMuted, fontSize: 14, marginTop: 4, letterSpacing: 0.5 },
  content: { flex: 1, paddingHorizontal: 24, paddingTop: 24 },
  title: { fontSize: 26, fontWeight: "700", color: BLEND.text, marginBottom: 8 },
  subtitle: { fontSize: 16, color: BLEND.textSecondary, marginBottom: 24 },
  error: { color: BLEND.alert, marginBottom: 12 },
  input: {
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: BLEND.border,
    borderRadius: RADIUS.control,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    marginBottom: 12,
    color: "#0F172A",
  },
  button: {
    backgroundColor: BLEND.primary,
    borderRadius: RADIUS.pill,
    paddingVertical: 14,
    alignItems: "center",
    marginTop: 8,
  },
  buttonPressed: { backgroundColor: BLEND.primaryPressed },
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
