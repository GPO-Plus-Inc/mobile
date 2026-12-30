// Full-screen Android block when the installed versionCode is below
// /v1/health androidApp.minVersionCode. The rest of the app is not mounted.
import { Pressable, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { BLEND, FONT_FAMILY, RADIUS } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";
import { BrandMark } from "@/components/BrandMark";

export default function ForcedUpdateScreen({ onUpdate }) {
  const heading = useBrandFont(FONT_FAMILY.headingBold);
  const body = useBrandFont(FONT_FAMILY.body);
  const buttonFont = useBrandFont(FONT_FAMILY.button);

  return (
    <View style={styles.root} testID="forced-update-screen" accessibilityRole="alert">
      <StatusBar style="light" />
      <View style={styles.header}>
        <BrandMark size={32} />
      </View>
      <View style={styles.content}>
        <Text style={[styles.title, heading]}>Update required</Text>
        <Text style={[styles.copy, body]}>
          This version of PRISM+ is no longer supported. Update from Google Play to continue.
        </Text>
        <Pressable
          testID="forced-update-button"
          accessibilityRole="button"
          accessibilityLabel="Update from Google Play"
          onPress={onUpdate}
          style={({ pressed }) => [styles.button, pressed && styles.buttonPressed]}
        >
          <Text style={[styles.buttonText, buttonFont]}>Update</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BLEND.screen },
  header: {
    backgroundColor: BLEND.header,
    paddingHorizontal: 24,
    paddingTop: 48,
    paddingBottom: 24,
  },
  content: { flex: 1, paddingHorizontal: 24, paddingTop: 32 },
  title: { fontSize: 26, fontWeight: "700", color: BLEND.text, marginBottom: 12 },
  copy: { fontSize: 16, color: BLEND.textSecondary, marginBottom: 24 },
  button: {
    backgroundColor: BLEND.primary,
    borderRadius: RADIUS.pill,
    paddingVertical: 14,
    alignItems: "center",
  },
  buttonPressed: { backgroundColor: BLEND.primaryPressed },
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
});
