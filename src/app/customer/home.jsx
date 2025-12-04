import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  TextInput,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useAuth } from "@/utils/auth/useAuth";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocalSearchParams } from "expo-router";
import {
  CreditCard,
  ClipboardList,
  Image as ImageIcon,
  MessageCircle,
  UserCog,
} from "lucide-react-native";
import * as Clipboard from "expo-clipboard";
import { useState, useMemo } from "react";
import useBranding from "@/utils/useBranding";

export default function CustomerHome() {
  const insets = useSafeAreaInsets();
  const { isReady, auth, signIn, signOut } = useAuth();
  const { demo: demoParam } = useLocalSearchParams();
  const demo = useMemo(
    () =>
      String(demoParam || "") === "1" ||
      String(demoParam || "").toLowerCase() === "true",
    [demoParam],
  );

  const { accent } = useBranding();

  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState("request");
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState(null);
  const [err, setErr] = useState(null);

  const { data, isLoading, error } = useQuery({
    queryKey: ["customer-clients"],
    queryFn: async () => {
      const res = await fetch("/api/customer/clients");
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to load your locations");
      return j;
    },
    // In demo mode, skip network and just render tiles
    enabled: !!auth && !demo,
  });

  if (!isReady) return null;

  const Tile = ({
    href,
    title,
    subtitle,
    Icon,
    bg = "#FEE2E2",
    fg = "#7F1D1D",
  }) => (
    <Link href={href} asChild>
      <TouchableOpacity
        style={{
          backgroundColor: bg,
          borderRadius: 16,
          padding: 16,
          marginBottom: 12,
          flexDirection: "row",
          alignItems: "center",
        }}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 12,
            backgroundColor: "#fff",
            alignItems: "center",
            justifyContent: "center",
            marginRight: 12,
          }}
        >
          <Icon size={24} color={fg} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 16, fontWeight: "700", color: "#111827" }}>
            {title}
          </Text>
          {subtitle ? (
            <Text style={{ color: "#6B7280", marginTop: 2 }}>{subtitle}</Text>
          ) : null}
        </View>
      </TouchableOpacity>
    </Link>
  );

  const makeHref = (base) => (demo ? `${base}?demo=1` : base);

  const requestInvite = async () => {
    setErr(null);
    setMsg(null);
    setLoading(true);
    try {
      if (!phone && !email) {
        setErr("Enter your mobile number or email");
        return;
      }
      const res = await fetch("/api/customer/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, email }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(j?.error || "Could not send invite. Try again.");
        return;
      }
      const via = Array.isArray(j.sentVia) ? j.sentVia.join(" or ") : "SMS";
      setMsg(`We sent you a code via ${via}. Enter it below.`);
      setStep("verify");
    } catch (e) {
      console.error(e);
      setErr("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const verifyCode = async () => {
    setErr(null);
    setMsg(null);
    setLoading(true);
    try {
      if (!code || code.length < 6) {
        setErr("Enter the 6-digit code");
        return;
      }
      const res = await fetch("/api/customer/invitations/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, code }),
      });
      const j = await res.json();
      if (!res.ok) {
        setErr(j?.error || "Incorrect or expired code");
        return;
      }
      // Copy temp password for convenience and open sign-in modal
      if (j?.tempPassword) {
        await Clipboard.setStringAsync(j.tempPassword);
        setMsg(
          "Code verified. We copied a one-time password to your clipboard. Tap 'Sign In' to finish.",
        );
      }
      // Open standard sign in to create the session
      signIn();
    } catch (e) {
      console.error(e);
      setErr("Could not verify the code. Try again.");
    } finally {
      setLoading(false);
    }
  };

  const showAuthGate = !demo && !auth;

  return (
    <View style={{ flex: 1, backgroundColor: "#fff", paddingTop: insets.top }}>
      <StatusBar style="dark" />
      <View
        style={{ padding: 16, borderBottomWidth: 1, borderColor: "#E5E7EB" }}
      >
        <Text style={{ fontSize: 22, fontWeight: "800", color: "#111827" }}>
          Customer Portal{demo ? " • Demo" : ""}
        </Text>
        <Text style={{ color: "#6B7280", marginTop: 4 }}>
          Fast and simple — no tech skills needed
        </Text>
      </View>

      {showAuthGate ? (
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
            width: "100%",
          }}
        >
          <Text style={{ fontSize: 16, color: "#4B5563", marginBottom: 12 }}>
            Sign in with a code sent to your phone or email
          </Text>
          <View style={{ width: "100%", maxWidth: 420 }}>
            <Text style={{ color: "#6B7280", marginBottom: 6 }}>
              Mobile number
            </Text>
            <TextInput
              value={phone}
              onChangeText={setPhone}
              keyboardType="phone-pad"
              placeholder="(555) 555-5555"
              style={{
                borderWidth: 1,
                borderColor: "#E5E7EB",
                borderRadius: 10,
                paddingHorizontal: 12,
                paddingVertical: 10,
                marginBottom: 10,
              }}
            />
            <Text style={{ color: "#6B7280", marginBottom: 6 }}>
              Or email (fallback)
            </Text>
            <TextInput
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              placeholder="name@example.com"
              autoCapitalize="none"
              style={{
                borderWidth: 1,
                borderColor: "#E5E7EB",
                borderRadius: 10,
                paddingHorizontal: 12,
                paddingVertical: 10,
                marginBottom: 12,
              }}
            />
            {step === "request" ? (
              <TouchableOpacity
                onPress={requestInvite}
                disabled={loading}
                style={{
                  backgroundColor: loading ? "#FCA5A5" : accent,
                  paddingHorizontal: 24,
                  paddingVertical: 12,
                  borderRadius: 10,
                  alignItems: "center",
                }}
              >
                {loading ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={{ color: "#fff", fontWeight: "600" }}>
                    Text me a code
                  </Text>
                )}
              </TouchableOpacity>
            ) : (
              <>
                <Text
                  style={{ color: "#6B7280", marginTop: 12, marginBottom: 6 }}
                >
                  Enter 6-digit code
                </Text>
                <TextInput
                  value={code}
                  onChangeText={setCode}
                  keyboardType="number-pad"
                  placeholder="••••••"
                  maxLength={6}
                  style={{
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    marginBottom: 6,
                    letterSpacing: 6,
                    textAlign: "center",
                    fontWeight: "700",
                  }}
                />
                {/* Help line under code box */}
                <Text
                  style={{ color: "#6B7280", fontSize: 12, marginBottom: 10 }}
                >
                  How it works: 1) Tap Verify code. 2) We copy a one-time
                  password for you. 3) Tap Sign In. 4) Paste the password. 5)
                  You're in.
                </Text>
                <TouchableOpacity
                  onPress={verifyCode}
                  disabled={loading}
                  style={{
                    backgroundColor: loading ? "#FCA5A5" : accent,
                    paddingHorizontal: 24,
                    paddingVertical: 12,
                    borderRadius: 10,
                    alignItems: "center",
                  }}
                >
                  {loading ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={{ color: "#fff", fontWeight: "600" }}>
                      Verify code
                    </Text>
                  )}
                </TouchableOpacity>
              </>
            )}
            {err ? (
              <Text style={{ color: "#B91C1C", marginTop: 8 }}>{err}</Text>
            ) : null}
            {msg ? (
              <Text style={{ color: "#065F46", marginTop: 8 }}>{msg}</Text>
            ) : null}

            {/* Divider */}
            <View
              style={{
                marginVertical: 16,
                height: 1,
                backgroundColor: "#E5E7EB",
              }}
            />

            <Text style={{ fontSize: 14, color: "#4B5563", marginBottom: 8 }}>
              Already have a password?
            </Text>
            <TouchableOpacity
              onPress={() => signIn()}
              style={{
                backgroundColor: "#111827",
                paddingHorizontal: 24,
                paddingVertical: 12,
                borderRadius: 10,
                alignItems: "center",
              }}
            >
              <Text style={{ color: "#fff", fontWeight: "600" }}>Sign In</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          {/* Demo banner */}
          {demo ? (
            <View
              style={{
                backgroundColor: "#EFF6FF",
                borderColor: "#BFDBFE",
                borderWidth: 1,
                padding: 10,
                borderRadius: 10,
                marginBottom: 12,
              }}
            >
              <Text style={{ color: "#1D4ED8", fontWeight: "600" }}>
                Demo Mode: sample data shown for Service Location “Acme HQ”.
              </Text>
            </View>
          ) : null}

          {isLoading && !demo ? (
            <ActivityIndicator />
          ) : error && !demo ? (
            <Text style={{ color: "#B91C1C" }}>
              Failed to load your locations
            </Text>
          ) : null}

          <Tile
            href={makeHref("/customer/invoices")}
            title="Pay Bills"
            subtitle="View and pay invoices"
            Icon={CreditCard}
            bg="#ECFDF5"
            fg="#065F46"
          />
          <Tile
            href={makeHref("/customer/requests")}
            title="Request Service"
            subtitle="Start a new request"
            Icon={ClipboardList}
            bg="#EFF6FF"
            fg="#1D4ED8"
          />
          <Tile
            href={makeHref("/customer/upload")}
            title="Upload Photos"
            subtitle="Share pictures with us"
            Icon={ImageIcon}
            bg="#F5F3FF"
            fg="#6D28D9"
          />
          <Tile
            href={makeHref("/customer/chat")}
            title="Messages"
            subtitle="Chat with our team"
            Icon={MessageCircle}
            bg="#FFF7ED"
            fg="#9A3412"
          />
          <Tile
            href={makeHref("/customer/profile")}
            title="My Info & Services"
            subtitle="Update contact, billing, and services"
            Icon={UserCog}
            bg="#FDF2F8"
            fg="#9D174D"
          />

          {!demo ? (
            <TouchableOpacity
              onPress={() => signOut()}
              style={{
                marginTop: 16,
                alignSelf: "flex-start",
                borderWidth: 1,
                borderColor: "#E5E7EB",
                paddingHorizontal: 16,
                paddingVertical: 10,
                borderRadius: 10,
              }}
            >
              <Text style={{ color: "#111827" }}>Sign Out</Text>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}
