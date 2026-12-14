import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  TextInput,
  ActivityIndicator,
  Modal,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import SignaturePad from "@/components/SignaturePad";

export function SignatureModal({
  visible,
  customerName,
  savingSignature,
  onCustomerNameChange,
  onSignatureComplete,
  onClose,
}) {
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
    >
      {/* Device Farm vc7 fix: on Android a React Native Modal is its own window, outside the app's
          GestureHandlerRootView, so the pad's PanGestureHandler never received touches there. A root view
          inside the modal gives the pad its gestures (react-native-gesture-handler already in the app). */}
      <GestureHandlerRootView style={{ flex: 1 }}>
      <View style={{ flex: 1, backgroundColor: "#F9FAFB" }}>
        <View
          style={{
            backgroundColor: "#7C3AED",
            paddingTop: insets.top,
            paddingBottom: 16,
            paddingHorizontal: 20,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              marginTop: 16,
            }}
          >
            <TouchableOpacity onPress={onClose} style={{ marginRight: 16 }}>
              <X size={24} color="#fff" />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 18, fontWeight: "bold", color: "#fff" }}>
                Customer Signature
              </Text>
              <Text style={{ fontSize: 14, color: "#DDD6FE", marginTop: 2 }}>
                Get customer approval and sign-off
              </Text>
            </View>
          </View>
        </View>

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            padding: 20,
            paddingBottom: insets.bottom + 20,
          }}
        >
          <View
            style={{
              backgroundColor: "#fff",
              borderRadius: 12,
              padding: 20,
              marginBottom: 20,
            }}
          >
            <Text
              style={{
                fontSize: 16,
                fontWeight: "600",
                color: "#374151",
                marginBottom: 12,
              }}
            >
              Customer Information
            </Text>
            <Text
              style={{
                fontSize: 14,
                color: "#6B7280",
                marginBottom: 8,
              }}
            >
              Customer Name
            </Text>
            <TextInput
              value={customerName}
              onChangeText={onCustomerNameChange}
              placeholder="Enter customer's full name"
              style={{
                borderWidth: 1,
                borderColor: "#D1D5DB",
                borderRadius: 8,
                paddingHorizontal: 12,
                paddingVertical: 10,
                fontSize: 16,
                backgroundColor: "#F9FAFB",
              }}
              autoCapitalize="words"
              editable={!savingSignature}
            />
          </View>

          <View
            style={{
              backgroundColor: "#fff",
              borderRadius: 12,
              padding: 20,
            }}
          >
            <Text
              style={{
                fontSize: 16,
                fontWeight: "600",
                color: "#374151",
                marginBottom: 12,
              }}
            >
              Digital Signature
            </Text>
            <Text
              style={{
                fontSize: 14,
                color: "#6B7280",
                marginBottom: 16,
              }}
            >
              Please have the customer sign below to confirm job completion and
              satisfaction.
            </Text>

            <SignaturePad
              onSignatureComplete={onSignatureComplete}
              onClear={() => {
                // Optional: Handle clear action
              }}
            />

            {savingSignature && (
              <View
                style={{
                  marginTop: 16,
                  alignItems: "center",
                }}
              >
                <ActivityIndicator size="small" color="#7C3AED" />
                <Text
                  style={{
                    fontSize: 14,
                    color: "#6B7280",
                    marginTop: 8,
                  }}
                >
                  Saving signature...
                </Text>
              </View>
            )}
          </View>
        </ScrollView>
      </View>
      </GestureHandlerRootView>
    </Modal>
  );
}
