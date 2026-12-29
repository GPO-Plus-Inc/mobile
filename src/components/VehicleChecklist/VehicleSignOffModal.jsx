// Driver signature modal for Daily Vehicle Inspection Sign-Off.
// Reuses the existing SignaturePad wrapped inside GestureHandlerRootView (required on Android Modals).
import React from "react";
import { View, Text, TouchableOpacity, ScrollView, Modal } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { X } from "lucide-react-native";
import SignaturePad from "@/components/SignaturePad";
import { BLEND, RADIUS } from "@/constants/brand";

export function VehicleSignOffModal({
  visible,
  driverName,
  phaseLabel,
  onSignatureCaptured,
  onClose,
}) {
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <View testID="vehicle-sign-off-modal" style={{ flex: 1, backgroundColor: BLEND.screen }}>
          <View
            style={{
              backgroundColor: BLEND.header,
              paddingTop: insets.top + 12,
              paddingBottom: 14,
              paddingHorizontal: 16,
              flexDirection: "row",
              alignItems: "center",
            }}
          >
            <TouchableOpacity
              testID="vehicle-sign-off-close"
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close signature pad"
              style={{ marginRight: 12, padding: 4 }}
            >
              <X size={22} color={BLEND.onHeader} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 16, fontWeight: "700", color: BLEND.onHeader }}>
                Driver Sign-Off
              </Text>
              <Text style={{ fontSize: 12, color: BLEND.onHeaderMuted, marginTop: 2 }}>
                {phaseLabel} · {driverName || "Driver"}
              </Text>
            </View>
          </View>

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 24 }}
          >
            <View
              style={{
                backgroundColor: BLEND.card,
                borderRadius: RADIUS.card,
                borderWidth: 1,
                borderColor: BLEND.border,
                padding: 16,
              }}
            >
              <Text style={{ fontSize: 14, fontWeight: "700", color: BLEND.text, marginBottom: 4 }}>
                Sign below to confirm your inspection
              </Text>
              <Text style={{ fontSize: 12, color: BLEND.textMuted, marginBottom: 14, lineHeight: 17 }}>
                I certify that I completed this {phaseLabel.toLowerCase()} vehicle inspection and
                reported any defects accurately.
              </Text>
              <SignaturePad
                onSignatureComplete={(dataUrl) => {
                  if (dataUrl) {
                    onSignatureCaptured?.(dataUrl);
                  }
                }}
              />
            </View>
          </ScrollView>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

export default VehicleSignOffModal;
