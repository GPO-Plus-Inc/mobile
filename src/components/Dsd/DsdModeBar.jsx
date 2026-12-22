import { View, Text, TouchableOpacity, ScrollView } from "react-native";
import { C } from "./ui";

export const DSD_MODE_LABELS = Object.freeze({
  lookup: "Lookup",
  load: "Load",
  deliver: "Deliver",
  remove: "Remove",
  return: "Return",
  stock: "Truck stock",
});

// Scanner tab mode switch, shown only when the user has at least one DSD capability (useDsdCapabilities).
export default function DsdModeBar({ modes, mode, onChange }) {
  return (
    <View testID="dsd-mode-bar" style={{ backgroundColor: "#FFFFFF", borderBottomWidth: 1, borderBottomColor: C.border }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 8, gap: 8 }}>
        {modes.map((m) => {
          const active = m === mode;
          return (
            <TouchableOpacity
              key={m}
              testID={"dsd-mode-" + m}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => onChange(m)}
              style={{
                paddingVertical: 8,
                paddingHorizontal: 14,
                borderRadius: 18,
                backgroundColor: active ? C.blue : "#F3F4F6",
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: "600", color: active ? "#FFFFFF" : C.text }}>
                {DSD_MODE_LABELS[m] || m}
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
}
