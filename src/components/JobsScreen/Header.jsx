import { View, Text } from "react-native";
import useBranding from "@/utils/useBranding";

export function Header({ userName, insets }) {
  const { accent } = useBranding();
  return (
    <View
      style={{
        backgroundColor: accent,
        paddingTop: insets.top,
        paddingBottom: 16,
        paddingHorizontal: 20,
      }}
    >
      <View style={{ marginTop: 16 }}>
        <Text style={{ fontSize: 12, color: "#FEE2E2" }}>Welcome back</Text>
        <Text
          style={{
            fontSize: 24,
            fontWeight: "bold",
            color: "#fff",
            marginTop: 4,
          }}
        >
          {userName}
        </Text>
      </View>
    </View>
  );
}
