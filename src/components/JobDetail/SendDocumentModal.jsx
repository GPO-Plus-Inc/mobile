import { View, Text, Modal, TouchableOpacity, TextInput, ActivityIndicator, ScrollView, KeyboardAvoidingView, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSendDocument } from "@/hooks/useSendDocument";
import { RECIPIENT_CUSTOMER, RECIPIENT_CUSTOM, MAX_EMAIL_LENGTH, customerEmailForDisplay, CUSTOMER_EMAIL_SOURCE_LOCATION } from "@/utils/sendDocument";
import { BLEND } from "@/constants/brand";

// "Email service report" dialog. Technicians and DSD drivers see only "Customer on file" (the server picks the
// address; the app never sends "to" for them). Admin and Dispatch Manager can also type another address.
// Every message on screen is a fixed string (utils/sendDocument.js); server text is never shown.
// The address next to "Customer on file" comes from customerEmailOnFile(job) (server order: service location email,
// then account contact). It is display only: nobody can edit it, and it is never sent as "to" (the server resolves
// the recipient itself). GET /v1/jobs/:id does not carry either field today, so normally no address is shown.
// QA I-1: Technician / DSD Driver (and unknown roles) see the address masked (j***@domain.com); Admin, Dispatch,
// Sales and Billing see it in full. QA L-1: Send stays disabled after a non-retryable answer (s.blocked).
export function SendDocumentModal({ visible, onClose, jobId, job = null, caps, role, isOnline = true, customerName = "" }) {
  const insets = useSafeAreaInsets();
  const s = useSendDocument({ jobId, caps, isOnline });
  const custom = s.mode === RECIPIENT_CUSTOM;
  const canPickAddress = s.choices.includes(RECIPIENT_CUSTOM);
  const onFile = customerEmailForDisplay(job, role);
  const disabled = s.sending || s.sent || !isOnline || s.blocked || (custom && !s.address.trim()) || (!custom && s.noRecipientOnFile);
  const customerSubtitle = onFile
    ? `${onFile.email} (${onFile.source === CUSTOMER_EMAIL_SOURCE_LOCATION ? "service location email" : "account contact email"})`
    : s.noRecipientOnFile
      ? "No email address is on file for this customer."
      : "Sent to the service location's email, or the account contact's if the location has none.";

  const close = () => {
    if (s.sending) return; // keep the dialog while the request is out
    s.reset();
    onClose();
  };

  if (!visible) return null;

  const option = (key, testID, title, subtitle, subtitleTestID) => {
    const selected = s.mode === key;
    return (
      <TouchableOpacity
        key={key}
        testID={testID}
        accessibilityRole="radio"
        accessibilityState={{ selected, disabled: s.sending || s.sent }}
        disabled={s.sending || s.sent}
        onPress={() => s.setMode(key)}
        style={{ backgroundColor: "white", padding: 14, borderRadius: 12, borderWidth: 2, borderColor: selected ? BLEND.primary : "#E5E7EB" }}
      >
        <Text style={{ fontSize: 16, fontWeight: "600", color: "#111827" }}>{title}</Text>
        <Text testID={subtitleTestID} style={{ fontSize: 13, color: "#6B7280", marginTop: 2 }}>{subtitle}</Text>
      </TouchableOpacity>
    );
  };

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <View style={{ flex: 1, backgroundColor: "#F9FAFB", paddingTop: insets.top }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", padding: 16, backgroundColor: "white", borderBottomWidth: 1, borderBottomColor: "#E5E7EB" }}>
            <Text style={{ fontSize: 18, fontWeight: "600", color: "#111827" }}>Email service report</Text>
            <TouchableOpacity testID="send-document-close" onPress={close} disabled={s.sending} accessibilityRole="button" accessibilityLabel="Close">
              <Text style={{ fontSize: 16, color: s.sending ? "#9CA3AF" : BLEND.primary }}>{s.sent ? "Done" : "Cancel"}</Text>
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
            <Text style={{ fontSize: 14, color: "#374151" }}>
              {customerName ? `The PDF service report for ${customerName} is attached to the email.` : "The PDF service report is attached to the email."}
            </Text>

            {option(RECIPIENT_CUSTOMER, "send-document-recipient-customer", "Customer on file", customerSubtitle, onFile ? "send-document-customer-email" : "send-document-customer-email-unknown")}
            {canPickAddress && option(RECIPIENT_CUSTOM, "send-document-recipient-custom", "Another address", "Type the email address to send to.")}

            {canPickAddress && custom && (
              <View>
                <Text style={{ fontSize: 14, fontWeight: "600", color: "#374151", marginBottom: 6 }}>Email address</Text>
                <TextInput
                  testID="send-document-address"
                  value={s.address}
                  onChangeText={s.setAddress}
                  editable={!s.sending && !s.sent}
                  placeholder="name@example.com"
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="email"
                  keyboardType="email-address"
                  maxLength={MAX_EMAIL_LENGTH}
                  style={{ backgroundColor: "white", padding: 12, borderRadius: 8, borderWidth: 1, borderColor: "#D1D5DB", fontSize: 16 }}
                />
              </View>
            )}

            {!isOnline && (
              <Text testID="send-document-offline" style={{ fontSize: 14, color: "#B45309" }}>
                You're offline. Connect to the internet to email the report.
              </Text>
            )}
            {s.status === "error" && !!s.message && (
              <Text testID="send-document-error" accessibilityRole="alert" style={{ fontSize: 14, color: "#B91C1C" }}>{s.message}</Text>
            )}
            {s.sent && (
              <Text testID="send-document-success" accessibilityRole="alert" style={{ fontSize: 14, color: BLEND.primary }}>{s.message}</Text>
            )}

            <TouchableOpacity
              testID="send-document-submit"
              onPress={s.send}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityState={{ disabled, busy: s.sending }}
              style={{ backgroundColor: disabled ? "#9CA3AF" : BLEND.primary, padding: 16, borderRadius: 12, alignItems: "center", marginTop: 8 }}
            >
              {s.sending ? <ActivityIndicator size="small" color="white" /> : (
                <Text style={{ color: "white", fontSize: 16, fontWeight: "600" }}>{s.sent ? "Sent" : s.status === "error" && !s.blocked ? "Try again" : "Send email"}</Text>
              )}
            </TouchableOpacity>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
