import { View, Text, TouchableOpacity } from "react-native";
import { CheckSquare, Square } from "lucide-react-native";
import { BLEND } from "@/constants/brand";

// "No inventory required" (PM-41). Same checkbox look as the Checklist rows (CheckSquare / Square).
// disabled: read-only, e.g. a closed job showing the saved value.
export function NoInventoryRequiredCheckbox({ checked, onChange, disabled = false }) {
  const on = checked === true;
  return (
    <View
      testID="no-inventory-required-card"
      style={{ backgroundColor: "#fff", borderRadius: 12, padding: 16, marginBottom: 16 }}
    >
      <TouchableOpacity
        testID="no-inventory-required"
        onPress={() => !disabled && typeof onChange === "function" && onChange(!on)}
        disabled={disabled}
        activeOpacity={disabled ? 1 : 0.2}
        accessibilityRole="checkbox"
        accessibilityLabel="No inventory required"
        accessibilityHint="Check this if nothing was sold or delivered on this job."
        accessibilityState={{ checked: on, disabled }}
        style={{ flexDirection: "row", alignItems: "center", paddingVertical: 4 }}
      >
        {on ? <CheckSquare size={20} color={BLEND.primary} /> : <Square size={20} color="#9CA3AF" />}
        <Text style={{ flex: 1, marginLeft: 12, fontSize: 14, fontWeight: "600", color: "#374151" }}>
          No inventory required
        </Text>
      </TouchableOpacity>
      <Text style={{ fontSize: 12, color: "#6B7280", marginTop: 6, marginLeft: 32 }}>
        Check this if nothing was sold or delivered. The job can then be completed without inventory items.
      </Text>
    </View>
  );
}
