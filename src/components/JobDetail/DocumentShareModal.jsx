import {
  View,
  Text,
  Modal,
  TouchableOpacity,
  TextInput,
  Alert,
  ActivityIndicator,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import {
  X,
  Mail,
  MessageSquare,
  FileText,
  Receipt,
  Printer,
  Share2,
  Download,
} from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRef, useState } from "react";
import { v1 } from "@/api/v1";
import { getRoleCapabilities } from "@/utils/roleCapabilities";
import { describeSendDocumentFailure, SEND_DOCUMENT_MESSAGES } from "@/utils/sendDocument";
import { newIdempotencyKey } from "@/api/client";
import { openDocumentPdf, linkingOpen } from "@/utils/openPdf";
import {
  PDF_DOWNLOAD_ENABLED,
  SMS_DOCUMENT_SHARE_ENABLED,
  mockOnlyRoutesEnabled,
} from "@/utils/featureLocks";
import { BLEND } from "@/constants/brand";
import { showToast } from "@/utils/toast";
import { ToastHost } from "@/components/Toast";

export function DocumentShareModal({
  visible,
  onClose,
  documentType, // 'service-report' or 'invoice'
  document, // the service report or invoice object
  clientPhone = "",
  clientEmail = "",
  clientName = "",
  jobId,
  onDocumentShared, // callback for activity logging (never given the recipient)
  role, // signed-in user's role
}) {
  // Security L-2 (#48 r3): this legacy dev-only path sends `to`, so it is limited to roles that may choose the
  // recipient (Admin, Dispatch Manager). Every other role, and an unknown role, gets nothing.
  const canChooseRecipient = getRoleCapabilities(role).sendDocumentCustomAddress === true;
  const insets = useSafeAreaInsets();
  const [sendingMethod, setSendingMethod] = useState(null);
  const [recipient, setRecipient] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const idemKey = useRef(newIdempotencyKey());

  const documentInfo = {
    "service-report": {
      name: "Service Report",
      number: document?.report_number,
      icon: FileText,
      color: BLEND.primary,
    },
    invoice: {
      name: "Invoice",
      number: document?.invoice_number,
      icon: Receipt,
      color: "#8B5CF6",
    },
  };

  const info = documentInfo[documentType];
  const IconComponent = info?.icon || FileText;

  const handleMethodSelect = (method) => {
    setSendingMethod(method);

    // Pre-populate recipient based on method
    if (method === "email" && clientEmail) {
      setRecipient(clientEmail);
    } else if (method === "sms" && clientPhone) {
      setRecipient(clientPhone);
    }

    // Pre-populate message
    const defaultMessage =
      method === "email"
        ? `Hi${clientName ? ` ${clientName}` : ""},\n\nPlease find attached your ${info?.name.toLowerCase()} (${info?.number}).\n\nThank you for your business!`
        : `Hi${clientName ? ` ${clientName}` : ""}! Your ${info?.name.toLowerCase()} (${info?.number}) is ready. You'll receive a link to view it shortly.`;

    setMessage(defaultMessage);
  };

  const handleSend = async () => {
    if (!canChooseRecipient) return;
    if (!recipient.trim()) {
      Alert.alert(
        "Error",
        `Please enter a ${sendingMethod === "email" ? "valid email address" : "phone number"}.`,
      );
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.trim())) {
      Alert.alert("Error", "Please enter a valid email address.");
      return;
    }

    setSending(true);
    try {
      // Strict /v1 body: { documentId, channel: "email", to }. One key per open
      // dialog, so a retry after a 502 reuses it.
      const result = await v1.sendDocument(
        { documentId: document?.id, to: recipient.trim() },
        { idempotencyKey: idemKey.current },
      );

      if (result.ok && result.data?.success !== false) {
        idemKey.current = newIdempotencyKey();
        // Call activity logging callback if provided
        // Security L-2: the recipient is never passed on, logged or written to the activity log.
        onDocumentShared?.(documentType, sendingMethod, info?.number);

        showToast(`${info?.name} sent successfully via ${sendingMethod === "email" ? "email" : "SMS"}.`);
        onClose?.();
      } else {
        // Fixed string keyed on status / error code; the server's message is never shown (Security L-2).
        Alert.alert("Error", describeSendDocumentFailure(result).message);
      }
    } catch {
      // No logging here: the error could carry the address (Security L-2).
      Alert.alert("Error", SEND_DOCUMENT_MESSAGES.server);
    } finally {
      setSending(false);
    }
  };

  // Open the signed pdf_url (no Bearer). The list is read fresh right before. No pre-open request is made.
  const handleDownload = async () => {
    try {
      setSending(true);
      const result = await openDocumentPdf({
        kind: "service-report", // invoices have no served route (PM-7 item 9)
        id: document?.id,
        list: () => v1.listServiceReports(jobId),
        open: linkingOpen,
      });
      if (!result.ok) Alert.alert("PDF", result.error);
    } catch {
      Alert.alert("Error", "Failed to open the PDF.");
    } finally {
      setSending(false);
    }
  };

  const resetModal = () => {
    setSendingMethod(null);
    setRecipient("");
    setMessage("");
    setSending(false);
  };

  const handleClose = () => {
    resetModal();
    onClose();
  };

  if (!visible || !mockOnlyRoutesEnabled() || !canChooseRecipient) return null;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "#F9FAFB",
            paddingTop: insets.top,
          }}
        >
          {/* Header */}
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              padding: 16,
              backgroundColor: "white",
              borderBottomWidth: 1,
              borderBottomColor: "#E5E7EB",
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <IconComponent size={24} color={info?.color} />
              <Text
                style={{
                  fontSize: 18,
                  fontWeight: "600",
                  color: "#111827",
                  marginLeft: 12,
                }}
              >
                Share {info?.name}
              </Text>
            </View>

            <TouchableOpacity
              onPress={handleClose}
              style={{
                width: 32,
                height: 32,
                borderRadius: 16,
                backgroundColor: "#F3F4F6",
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <X size={16} color="#6B7280" />
            </TouchableOpacity>
          </View>

          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: 16 }}
          >
            {/* Document Info */}
            <View
              style={{
                backgroundColor: "white",
                padding: 16,
                borderRadius: 12,
                marginBottom: 24,
                borderWidth: 1,
                borderColor: "#E5E7EB",
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  marginBottom: 12,
                }}
              >
                <IconComponent size={20} color={info?.color} />
                <Text
                  style={{
                    fontSize: 16,
                    fontWeight: "600",
                    color: "#111827",
                    marginLeft: 8,
                  }}
                >
                  {info?.name} #{info?.number}
                </Text>
              </View>

              {clientName && (
                <Text
                  style={{ fontSize: 14, color: "#6B7280", marginBottom: 4 }}
                >
                  For: {clientName}
                </Text>
              )}

              <Text style={{ fontSize: 14, color: "#6B7280" }}>
                Created: {new Date(document?.created_at).toLocaleDateString()}
              </Text>
            </View>

            {!sendingMethod ? (
              /* Method Selection */
              <View style={{ gap: 12 }}>
                <Text
                  style={{
                    fontSize: 16,
                    fontWeight: "600",
                    color: "#374151",
                    marginBottom: 8,
                  }}
                >
                  How would you like to share this document?
                </Text>

                {/* Email Option */}
                <TouchableOpacity
                  onPress={() => handleMethodSelect("email")}
                  style={{
                    backgroundColor: "white",
                    padding: 16,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    flexDirection: "row",
                    alignItems: "center",
                  }}
                >
                  <View
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 20,
                      backgroundColor: BLEND.primaryTint,
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                  >
                    <Mail size={20} color={BLEND.primaryPressed} />
                  </View>
                  <View style={{ marginLeft: 12, flex: 1 }}>
                    <Text
                      style={{
                        fontSize: 16,
                        fontWeight: "600",
                        color: "#111827",
                      }}
                    >
                      Send via Email
                    </Text>
                    <Text style={{ fontSize: 14, color: "#6B7280" }}>
                      PDF attachment with professional formatting
                    </Text>
                  </View>
                </TouchableOpacity>

                {SMS_DOCUMENT_SHARE_ENABLED && (
                
                <TouchableOpacity
                  onPress={() => handleMethodSelect("sms")}
                  style={{
                    backgroundColor: "white",
                    padding: 16,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    flexDirection: "row",
                    alignItems: "center",
                  }}
                >
                  <View
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 20,
                      backgroundColor: BLEND.primaryTint,
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                  >
                    <MessageSquare size={20} color={BLEND.primary} />
                  </View>
                  <View style={{ marginLeft: 12, flex: 1 }}>
                    <Text
                      style={{
                        fontSize: 16,
                        fontWeight: "600",
                        color: "#111827",
                      }}
                    >
                      Send via SMS
                    </Text>
                    <Text style={{ fontSize: 14, color: "#6B7280" }}>
                      Text message with PDF link
                    </Text>
                  </View>
                </TouchableOpacity>
                )}

                {PDF_DOWNLOAD_ENABLED && (
                
                <TouchableOpacity
                  onPress={handleDownload}
                  disabled={sending}
                  style={{
                    backgroundColor: "white",
                    padding: 16,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    flexDirection: "row",
                    alignItems: "center",
                    opacity: sending ? 0.6 : 1,
                  }}
                >
                  <View
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 20,
                      backgroundColor: "#FEF3C7",
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                  >
                    {sending ? (
                      <ActivityIndicator size="small" color="#92400E" />
                    ) : (
                      <Download size={20} color="#92400E" />
                    )}
                  </View>
                  <View style={{ marginLeft: 12, flex: 1 }}>
                    <Text
                      style={{
                        fontSize: 16,
                        fontWeight: "600",
                        color: "#111827",
                      }}
                    >
                      Download PDF
                    </Text>
                    <Text style={{ fontSize: 14, color: "#6B7280" }}>
                      Save to device or share manually
                    </Text>
                  </View>
                </TouchableOpacity>
                )}
              </View>
            ) : (
              /* Send Form */
              <View style={{ gap: 16 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    marginBottom: 8,
                  }}
                >
                  <TouchableOpacity
                    onPress={() => setSendingMethod(null)}
                    style={{
                      padding: 8,
                      marginRight: 12,
                      borderRadius: 8,
                      backgroundColor: "#F3F4F6",
                    }}
                  >
                    <Text style={{ fontSize: 14, color: "#6B7280" }}>
                      ← Back
                    </Text>
                  </TouchableOpacity>
                  <Text
                    style={{
                      fontSize: 16,
                      fontWeight: "600",
                      color: "#374151",
                    }}
                  >
                    Send via {sendingMethod === "email" ? "Email" : "SMS"}
                  </Text>
                </View>

                {/* Recipient Input */}
                <View>
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "600",
                      color: "#374151",
                      marginBottom: 8,
                    }}
                  >
                    {sendingMethod === "email"
                      ? "Email Address"
                      : "Phone Number"}
                  </Text>
                  <TextInput
                    value={recipient}
                    onChangeText={setRecipient}
                    placeholder={
                      sendingMethod === "email"
                        ? "customer@email.com"
                        : "+1 (555) 123-4567"
                    }
                    keyboardType={
                      sendingMethod === "email" ? "email-address" : "phone-pad"
                    }
                    style={{
                      backgroundColor: "white",
                      padding: 12,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: "#D1D5DB",
                      fontSize: 16,
                    }}
                  />
                </View>

                {/* Message Input */}
                <View>
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "600",
                      color: "#374151",
                      marginBottom: 8,
                    }}
                  >
                    Message
                  </Text>
                  <TextInput
                    value={message}
                    onChangeText={setMessage}
                    placeholder="Add a personal message..."
                    multiline
                    numberOfLines={4}
                    style={{
                      backgroundColor: "white",
                      padding: 12,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: "#D1D5DB",
                      fontSize: 16,
                      textAlignVertical: "top",
                    }}
                  />
                </View>

                {/* Send Button */}
                <TouchableOpacity
                  onPress={handleSend}
                  disabled={sending || !recipient.trim()}
                  style={{
                    backgroundColor:
                      sending || !recipient.trim() ? "#9CA3AF" : info?.color,
                    padding: 16,
                    borderRadius: 12,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    marginTop: 16,
                  }}
                >
                  {sending ? (
                    <ActivityIndicator size="small" color="white" />
                  ) : (
                    <>
                      <Share2 size={20} color="white" />
                      <Text
                        style={{
                          color: "white",
                          fontSize: 16,
                          fontWeight: "600",
                          marginLeft: 8,
                        }}
                      >
                        Send {info?.name}
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      <ToastHost bottomOffset={32} />
    </Modal>
  );
}
