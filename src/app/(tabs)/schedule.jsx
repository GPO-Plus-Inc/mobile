import { View, Text } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { Calendar } from "lucide-react-native";

export default function ScheduleScreen() {
  const insets = useSafeAreaInsets();

  return (
    <View
      style={{ flex: 1, backgroundColor: "#F9FAFB", paddingTop: insets.top }}
    >
      <StatusBar style="dark" />
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
        <Calendar size={48} color="#9CA3AF" />
        <Text style={{ fontSize: 16, color: "#6B7280", marginTop: 16 }}>
          Schedule View
        </Text>
        <Text style={{ fontSize: 14, color: "#9CA3AF", marginTop: 8 }}>
          Coming soon
        </Text>
      </View>
    </View>
  );
}
