// Full readable LD-001 Rev. 2 Driver Daily Vehicle Checklist SOP guidance modal.
import React from "react";
import { View, Text, TouchableOpacity, ScrollView, Modal } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X, BookOpen, AlertTriangle } from "lucide-react-native";
import { BLEND, RADIUS } from "@/constants/brand";
import {
  DO_NOT_DRIVE_HEADLINE,
  VEHICLE_CHECKLIST_GUIDANCE_SECTIONS,
} from "@/constants/vehicleChecklist";

export function VehicleGuidanceModal({ visible, onClose }) {
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View testID="vehicle-guidance-modal" style={{ flex: 1, backgroundColor: BLEND.screen }}>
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
          <BookOpen size={20} color={BLEND.teal} />
          <View style={{ flex: 1, marginLeft: 10 }}>
            <Text style={{ fontSize: 16, fontWeight: "700", color: BLEND.onHeader }}>
              Daily Vehicle Checklist Guide
            </Text>
            <Text style={{ fontSize: 12, color: BLEND.onHeaderMuted, marginTop: 1 }}>
              SOP LD-001 (Rev. 2 – DRAFT)
            </Text>
          </View>
          <TouchableOpacity
            testID="vehicle-guidance-close"
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close guide"
            style={{ padding: 6 }}
          >
            <X size={22} color={BLEND.onHeader} />
          </TouchableOpacity>
        </View>

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24 }}
        >
          <View
            style={{
              backgroundColor: "#FEF2F2",
              borderRadius: RADIUS.card,
              borderWidth: 1,
              borderColor: "#FECACA",
              padding: 12,
              marginBottom: 14,
              flexDirection: "row",
              gap: 10,
            }}
          >
            <AlertTriangle size={18} color={BLEND.alert} style={{ marginTop: 2 }} />
            <Text style={{ flex: 1, fontSize: 12, fontWeight: "700", color: BLEND.alert, lineHeight: 18 }}>
              {DO_NOT_DRIVE_HEADLINE}
            </Text>
          </View>

          {VEHICLE_CHECKLIST_GUIDANCE_SECTIONS.map((section) => (
            <View
              key={section.id}
              testID={`guidance-section-${section.id}`}
              style={{
                backgroundColor: BLEND.card,
                borderRadius: RADIUS.card,
                borderWidth: 1,
                borderColor: section.id === "safety" ? "#FECACA" : BLEND.border,
                padding: 14,
                marginBottom: 12,
              }}
            >
              <Text
                style={{
                  fontSize: 14,
                  fontWeight: "700",
                  color: section.id === "safety" ? BLEND.alert : BLEND.text,
                  marginBottom: 8,
                }}
              >
                {section.title}
              </Text>
              {section.items.map((line, index) => (
                <View key={index} style={{ flexDirection: "row", marginBottom: 6 }}>
                  <Text
                    style={{
                      fontSize: 12,
                      color: section.id === "safety" ? BLEND.alert : BLEND.primary,
                      marginRight: 6,
                      fontWeight: "700",
                    }}
                  >
                    •
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 12,
                      color: BLEND.textSecondary,
                      lineHeight: 18,
                    }}
                  >
                    {line}
                  </Text>
                </View>
              ))}
            </View>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

export default VehicleGuidanceModal;
