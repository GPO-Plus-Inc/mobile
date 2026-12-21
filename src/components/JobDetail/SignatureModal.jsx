import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  TextInput,
  ActivityIndicator,
  Modal,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { X } from "lucide-react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import SignaturePad from "@/components/SignaturePad";
import {
  CUSTOMER_RATING_VALUES,
  CUSTOMER_FEEDBACK_MAX_LENGTH,
} from "@/utils/customerReview";
import { BLEND } from "@/constants/brand";

export function SignatureModal({
  visible,
  customerName,
  savingSignature,
  onCustomerNameChange,
  onSignatureComplete,
  onClose,
  // Optional Customer Review (SPEC.md). Both optional: saving with the signature alone works.
  customerRating = null,
  customerFeedback = "",
  onCustomerRatingChange,
  onCustomerFeedbackChange,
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
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
      <View style={{ flex: 1, backgroundColor: "#F9FAFB" }}>
        <View
          style={{
            backgroundColor: BLEND.alert,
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
              <Text style={{ fontSize: 14, color: "#FECACA", marginTop: 2 }}>
                Get customer approval and sign-off
              </Text>
            </View>
          </View>
        </View>

        <ScrollView
          style={{ flex: 1 }}
          keyboardShouldPersistTaps="handled"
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

          {/* Optional Customer Review: 1-5 stars + written feedback, shown on the Service Report. */}
          <View
            testID="customer-review"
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
                marginBottom: 4,
              }}
            >
              Customer Review (optional)
            </Text>
            <Text style={{ fontSize: 13, color: "#6B7280", marginBottom: 12 }}>
              The customer can rate the service and leave feedback. Both are optional.
            </Text>
            <Text style={{ fontSize: 14, color: "#6B7280", marginBottom: 8 }}>
              Customer Rating
            </Text>
            <View
              accessibilityRole="radiogroup"
              style={{ flexDirection: "row", alignItems: "center", marginBottom: 6 }}
            >
              {CUSTOMER_RATING_VALUES.map((star) => {
                const selected = typeof customerRating === "number" && star <= customerRating;
                return (
                  <TouchableOpacity
                    key={star}
                    testID={`customer-rating-star-${star}`}
                    onPress={() => onCustomerRatingChange?.(star)}
                    disabled={savingSignature || !onCustomerRatingChange}
                    accessibilityRole="button"
                    accessibilityLabel={`${star} star${star === 1 ? "" : "s"}`}
                    accessibilityHint={
                      customerRating === star
                        ? "Selected. Tap again to clear the rating."
                        : "Tap to rate"
                    }
                    accessibilityState={{
                      selected: customerRating === star,
                      disabled: savingSignature || !onCustomerRatingChange,
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                    style={{ paddingHorizontal: 6, paddingVertical: 4 }}
                  >
                    <Text
                      style={{
                        fontSize: 34,
                        lineHeight: 40,
                        color: selected ? "#F59E0B" : "#D1D5DB",
                      }}
                    >
                      {selected ? "\u2605" : "\u2606"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text
              testID="customer-rating-summary"
              style={{ fontSize: 12, color: "#6B7280", marginBottom: 14 }}
            >
              {typeof customerRating === "number"
                ? `${customerRating} of 5 stars (tap again to clear)`
                : "No rating selected"}
            </Text>
            <Text style={{ fontSize: 14, color: "#6B7280", marginBottom: 8 }}>
              Feedback
            </Text>
            <TextInput
              testID="customer-feedback-input"
              value={customerFeedback}
              onChangeText={onCustomerFeedbackChange}
              placeholder="Optional: customer's comments about the service"
              accessibilityLabel="Customer feedback (optional)"
              multiline
              maxLength={CUSTOMER_FEEDBACK_MAX_LENGTH}
              textAlignVertical="top"
              style={{
                borderWidth: 1,
                borderColor: "#D1D5DB",
                borderRadius: 8,
                paddingHorizontal: 12,
                paddingVertical: 10,
                minHeight: 80,
                fontSize: 16,
                backgroundColor: "#F9FAFB",
              }}
              editable={!savingSignature && Boolean(onCustomerFeedbackChange)}
            />
            <Text
              style={{
                fontSize: 11,
                color: "#9CA3AF",
                marginTop: 4,
                textAlign: "right",
              }}
            >
              {(customerFeedback || "").length}/{CUSTOMER_FEEDBACK_MAX_LENGTH}
            </Text>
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
                <ActivityIndicator size="small" color={BLEND.alert} />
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
      </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}
