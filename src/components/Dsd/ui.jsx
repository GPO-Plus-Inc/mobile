// Shared look for the DSD screens (Scanner tab, stage only). Plain React Native, no new modules.
import { View, Text, TouchableOpacity } from "react-native";
import { BLEND, FONT_FAMILY } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";

export const C = Object.freeze({
  blue: BLEND.primary,
  border: "#E5E7EB",
  text: "#111827",
  muted: "#6B7280",
  bg: "#F9FAFB",
  danger: "#B91C1C",
  dangerBg: "#FEF2F2",
  ok: "#15803D",
  okBg: "#F0FDF4",
  disabled: "#D1D5DB",
});

export function Card({ children, style, testID }) {
  return (
    <View
      testID={testID}
      style={[
        { backgroundColor: "#FFFFFF", borderRadius: 12, padding: 16, borderWidth: 1, borderColor: C.border, marginBottom: 12 },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function Button({ label, onPress, disabled, testID, kind = "primary", style }) {
  const buttonFont = useBrandFont(FONT_FAMILY.button);
  const bg = disabled ? C.disabled : kind === "primary" ? C.blue : "#FFFFFF";
  const fg = kind === "primary" ? "#FFFFFF" : C.blue;
  return (
    <TouchableOpacity
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      onPress={disabled ? undefined : onPress}
      disabled={Boolean(disabled)}
      style={[
        {
          backgroundColor: bg,
          paddingVertical: 12,
          paddingHorizontal: 16,
          borderRadius: 8,
          alignItems: "center",
          borderWidth: kind === "primary" ? 0 : 1,
          borderColor: C.blue,
        },
        style,
      ]}
    >
      <Text style={[{ color: disabled && kind !== "primary" ? C.muted : fg, fontSize: 16, fontWeight: "600" }, buttonFont]}>{label}</Text>
    </TouchableOpacity>
  );
}

// A fixed message (never a server message).
export function Notice({ message, tone = "error", testID = "dsd-notice" }) {
  if (!message) return null;
  const err = tone === "error";
  return (
    <View
      testID={testID}
      accessibilityLiveRegion="polite"
      style={{
        backgroundColor: err ? C.dangerBg : C.okBg,
        borderColor: err ? "#FECACA" : "#BBF7D0",
        borderWidth: 1,
        borderRadius: 8,
        padding: 12,
        marginBottom: 12,
      }}
    >
      <Text style={{ color: err ? C.danger : C.ok, fontSize: 14 }}>{message}</Text>
    </View>
  );
}

export function Stepper({ value, onChange, min = 1, max, testID }) {
  const atMin = value <= min;
  const atMax = Number.isInteger(max) && value >= max;
  const btn = (label, delta, disabled, id) => (
    <TouchableOpacity
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={delta < 0 ? "Decrease quantity" : "Increase quantity"}
      disabled={disabled}
      onPress={disabled ? undefined : () => onChange(value + delta)}
      style={{
        width: 36,
        height: 36,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: disabled ? C.disabled : C.blue,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ fontSize: 18, color: disabled ? C.disabled : C.blue }}>{label}</Text>
    </TouchableOpacity>
  );
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      {btn("\u2212", -1, atMin, testID + "-dec")}
      <Text testID={testID + "-qty"} style={{ minWidth: 36, textAlign: "center", fontSize: 16, fontWeight: "600", color: C.text }}>
        {String(value)}
      </Text>
      {btn("+", 1, atMax, testID + "-inc")}
    </View>
  );
}
