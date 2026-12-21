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
import { X, Navigation, MessageSquare, Clock } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRef, useState } from "react";
import { v1 } from "@/api/v1";
import { newIdempotencyKey } from "@/api/client";
import { errorCodeOf } from "@/api/errorCode";
import { notifyOnWayEnabled } from "@/utils/featureLocks";
import { useQuery } from "@tanstack/react-query";
import { BLEND } from "@/constants/brand";
import { showToast } from "@/utils/toast";
import { ToastHost } from "@/components/Toast";

export const TEMPLATES = [
  {
    key: "on_my_way",
    name: "On the Way",
    content:
      "Hi {customer_name}, your technician is on the way to {address}.{eta_line}",
  },
  {
    key: "running_late",
    name: "Running Late",
    content:
      "Hi {customer_name}, we're running a bit behind. New ETA: {eta}. Thanks for your patience.",
  },
];

// Strict snake_case body. estimated_arrival is ISO 8601 with a zone, in the future.
export function buildNotifyBody(templateKey, minutesText, now = Date.now()) {
  const body = {};
  if (templateKey === "on_my_way" || templateKey === "running_late") {
    body.template_key = templateKey;
  }
  const minutes = parseInt(minutesText, 10);
  if (minutes >= 1 && minutes <= 1439) {
    body.estimated_arrival = new Date(now + minutes * 60_000).toISOString();
  }
  return body;
}

// One Idempotency-Key per logical notification: the same template and minutes keep the same
// body (same estimated_arrival) and key, so a retry after a 502 or a timeout replays the
// first answer instead of sending twice. A different choice, or an ETA that is about to be in
// the past, gets a new body and a new key (a key is never reused for a different body).
const ETA_MIN_LEAD_MS = 30_000;
export function nextNotifyAttempt(prev, templateKey, minutesText, now = Date.now(), makeKey = newIdempotencyKey) {
  const sig = `${templateKey}|${String(minutesText || "").trim()}`;
  const eta = prev?.body?.estimated_arrival ? Date.parse(prev.body.estimated_arrival) : null;
  const reusable =
    prev && prev.sig === sig && (eta === null || eta - now > ETA_MIN_LEAD_MS);
  if (reusable) return prev;
  return { sig, body: buildNotifyBody(templateKey, minutesText, now), key: makeKey() };
}

// Failure of POST /v1/jobs/{jobId}/notify-on-way (openapi.yaml:3201). Nothing here retries or
// queues: the customer is told only by an answer of 202. -> { title, message, retryable,
// closeDialog, newKey }.
export function describeNotifyFailure(result) {
  const status = result?.status;
  const code = String(errorCodeOf(result) || ""); // errorCode, code or error.code
  if (status === 409 && code === "INTEGRATION_NOT_CONFIGURED") {
    return {
      title: "Customer not notified",
      message:
        "Customer messaging isn't set up for your company, so the customer wasn't notified. You can keep working on the job.",
      retryable: false,
      closeDialog: true,
      newKey: false,
    };
  }
  if (status === 409 && code === "INTEGRATION_NOT_CONNECTED") {
    return {
      title: "Customer not notified",
      message:
        "Customer messaging isn't connected for your company, so the customer wasn't notified. Ask an administrator to reconnect it. You can keep working on the job.",
      retryable: false,
      closeDialog: true,
      newKey: false,
    };
  }
  if (status === 409 && code === "IDEMPOTENCY_CONFLICT") {
    return {
      title: "Customer not notified",
      message: "That request changed. Tap Send again.",
      retryable: true,
      closeDialog: false,
      newKey: true,
    };
  }
  if (status === 409 && code === "IDEMPOTENCY_IN_PROGRESS") {
    return {
      title: "Still sending",
      message: "The notification is still being sent. Wait a moment before trying again.",
      retryable: true,
      closeDialog: false,
      newKey: false,
    };
  }
  if (status === 502 || code === "INTEGRATION_UPSTREAM_ERROR") {
    return {
      title: "Customer not notified",
      message: "We couldn't reach the messaging service right now. Please try again in a moment.",
      retryable: true,
      closeDialog: false,
      newKey: false,
    };
  }
  if (status === 429 || status >= 500) {
    return {
      title: "Customer not notified",
      message: "Something went wrong on our side. Please try again in a moment.",
      retryable: true,
      closeDialog: false,
      newKey: false,
    };
  }
  if (status === 403) {
    return {
      title: "Customer not notified",
      message: "You don't have permission to notify the customer about this job.",
      retryable: false,
      closeDialog: false,
      newKey: false,
    };
  }
  if (status === 404) {
    return {
      title: "Customer not notified",
      message: "This job wasn't found. Go back and refresh your jobs.",
      retryable: false,
      closeDialog: true,
      newKey: false,
    };
  }
  if (status === 400 || status === 422) {
    return {
      title: "Customer not notified",
      message: "The estimated arrival isn't valid. Enter minutes from now (1 to 1439) and try again.",
      retryable: false,
      closeDialog: false,
      newKey: true,
    };
  }
  return {
    title: "Customer not notified",
    message: "We couldn't send the notification. Please try again.",
    retryable: status === 0 || status == null,
    closeDialog: false,
    newKey: false,
  };
}

export function OnTheWayModal({
  visible,
  onClose,
  job,
  clientPhone = "",
  clientName = "",
  onNotificationSent, // callback for activity logging
}) {
  const insets = useSafeAreaInsets();
  const [estimatedArrival, setEstimatedArrival] = useState("");
  const [sending, setSending] = useState(false);
  const attempt = useRef(null);
  const [selectedKey, setSelectedKey] = useState("on_my_way");

  // Load notification templates (optional). Falls back to defaults
  const { data: notifData } = useQuery({
    queryKey: ["notification-templates"],
    // /v1/admin/notifications is { onTheWayEnabled } only: no templates.
    queryFn: async () => {
      const res = await v1.getNotificationSettings();
      if (!res.ok) throw new Error(res.data?.error || "Failed to load settings");
      return res.data;
    },
    enabled: visible === true && notifyOnWayEnabled(),
  });

  // v1.2.7: the server accepts two template keys. Preview text is local only.
  const templates = TEMPLATES;

  // Construct an ETA line only when provided
  const etaLine = estimatedArrival
    ? ` Estimated arrival in about ${estimatedArrival} minutes.`
    : "";

  // Helper: replace placeholders
  const formatContent = (raw) => {
    const address = job?.job_address
      ? `${job.job_address}${job?.job_city && job?.job_state ? `, ${job.job_city}, ${job.job_state}` : ""}`
      : "your location";
    return raw
      .replaceAll("{customer_name}", clientName || "customer")
      .replaceAll("{address}", address)
      .replaceAll("{eta}", estimatedArrival ? `${estimatedArrival} minutes` : "soon")
      .replaceAll("{eta_line}", etaLine);
  };

  // Selected template content
  const selectedTemplate =
    templates.find((t) => t.key === selectedKey) || templates[0];

  // Generate default message when no custom override
  const previewMessage = formatContent(selectedTemplate?.content || "");

  const handleSend = async () => {
    if (!notifyOnWayEnabled()) return;
    if (!clientPhone) {
      Alert.alert("Error", "Customer phone number is not available.");
      return;
    }

    setSending(true);
    try {
      const minutes = parseInt(estimatedArrival, 10);
      if (estimatedArrival.trim() && !(minutes >= 1 && minutes <= 1439)) {
        Alert.alert("Estimated arrival", "Enter minutes from 1 to 1439.");
        setSending(false);
        return;
      }
      attempt.current = nextNotifyAttempt(attempt.current, selectedKey, estimatedArrival);
      const result = await v1.notifyOnWay(job?.id, attempt.current.body, {
        idempotencyKey: attempt.current.key,
      });

      if (result.ok && result.data?.success !== false) {
        attempt.current = null;
        onNotificationSent?.(
          selectedTemplate?.name || "Notification",
          clientPhone,
        );

        showToast("Notification sent. " + `${clientName || "The customer"} will be notified.`);
        onClose?.();
      } else {
        // Never queued for offline replay and never auto-retried: the technician decides.
        const f = describeNotifyFailure(result);
        if (f.newKey) attempt.current = null;
        Alert.alert(
          f.title,
          f.message,
          f.closeDialog ? [{ text: "OK", onPress: handleClose }] : [{ text: "OK" }],
        );
      }
    } catch (error) {
      console.error("Error sending notification:", error?.name);
      // A network error or timeout: the outcome is unknown, so the next tap keeps the same key.
      Alert.alert(
        "Customer not notified",
        "We couldn't reach the server. Check your connection and try again.",
      );
    } finally {
      setSending(false);
    }
  };

  const resetModal = () => {
    attempt.current = null;
    setEstimatedArrival("");
    setSending(false);
    setSelectedKey("on_my_way");
  };

  const handleClose = () => {
    resetModal();
    onClose();
  };

  if (!visible || !notifyOnWayEnabled()) return null;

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
              <Navigation size={24} color={BLEND.primary} />
              <Text
                style={{
                  fontSize: 18,
                  fontWeight: "600",
                  color: "#111827",
                  marginLeft: 12,
                }}
              >
                Notify Customer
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
            {/* Job Info */}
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
                <Navigation size={20} color={BLEND.primary} />
                <Text
                  style={{
                    fontSize: 16,
                    fontWeight: "600",
                    color: "#111827",
                    marginLeft: 8,
                  }}
                >
                  {job?.title}
                </Text>
              </View>

              {clientName && (
                <Text
                  style={{ fontSize: 14, color: "#6B7280", marginBottom: 4 }}
                >
                  Customer: {clientName}
                </Text>
              )}

              {clientPhone && (
                <Text
                  style={{ fontSize: 14, color: "#6B7280", marginBottom: 4 }}
                >
                  Phone: {clientPhone}
                </Text>
              )}

              {job?.job_address && (
                <Text style={{ fontSize: 14, color: "#6B7280" }}>
                  Address: {job.job_address}
                  {job?.job_city &&
                    job?.job_state &&
                    `, ${job.job_city}, ${job.job_state}`}
                </Text>
              )}
            </View>

            {!clientPhone ? (
              /* No Phone Warning */
              <View
                style={{
                  backgroundColor: "#FEF2F2",
                  padding: 16,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: "#FECACA",
                  alignItems: "center",
                }}
              >
                <MessageSquare size={32} color="#DC2626" />
                <Text
                  style={{
                    fontSize: 16,
                    fontWeight: "600",
                    color: "#DC2626",
                    marginTop: 8,
                    textAlign: "center",
                  }}
                >
                  No Phone Number Available
                </Text>
                <Text
                  style={{
                    fontSize: 14,
                    color: "#991B1B",
                    marginTop: 4,
                    textAlign: "center",
                  }}
                >
                  Customer phone number is required to send SMS notifications.
                </Text>
              </View>
            ) : (
              /* Notification Form */
              <View style={{ gap: 16 }}>
                {/* Template Picker */}
                <View>
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "600",
                      color: "#374151",
                      marginBottom: 8,
                    }}
                  >
                    Message Type
                  </Text>
                  <View
                    style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}
                  >
                    {templates.map((t) => (
                      <TouchableOpacity
                        key={t.key}
                        onPress={() => setSelectedKey(t.key)}
                        style={{
                          backgroundColor:
                            selectedKey === t.key ? BLEND.primary : "white",
                          borderWidth: 1,
                          borderColor:
                            selectedKey === t.key ? BLEND.primary : "#D1D5DB",
                          paddingVertical: 8,
                          paddingHorizontal: 12,
                          borderRadius: 9999,
                        }}
                      >
                        <Text
                          style={{
                            color: selectedKey === t.key ? "white" : "#374151",
                            fontWeight: "600",
                            fontSize: 12,
                          }}
                        >
                          {t.name}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>

                {/* Estimated Arrival Input */}
                <View>
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "600",
                      color: "#374151",
                      marginBottom: 8,
                    }}
                  >
                    Minutes until arrival (Optional)
                  </Text>
                  <TextInput
                    value={estimatedArrival}
                    onChangeText={setEstimatedArrival}
                    placeholder="e.g., 15"
                    keyboardType="number-pad"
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

                {/* Preview Message */}
                <View>
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "600",
                      color: "#374151",
                      marginBottom: 8,
                    }}
                  >
                    Message Preview
                  </Text>
                  <View
                    style={{
                      backgroundColor: BLEND.primaryTint,
                      padding: 12,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: BLEND.primaryTintBorder,
                    }}
                  >
                    <Text
                      style={{ fontSize: 14, color: BLEND.primaryPressed, lineHeight: 20 }}
                    >
                      {previewMessage}
                    </Text>
                  </View>
                  <Text
                    testID="on-the-way-note"
                    style={{ fontSize: 12, color: "#6B7280", marginTop: 6 }}
                  >
                    Messages use the standard templates. Custom text isn't
                    supported yet.
                  </Text>
                </View>

                {/* Send Button */}
                <TouchableOpacity
                  testID="on-the-way-send"
                onPress={handleSend}
                  disabled={sending}
                  style={{
                    backgroundColor: sending ? "#9CA3AF" : BLEND.primary,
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
                      <MessageSquare size={20} color="white" />
                      <Text
                        style={{
                          color: "white",
                          fontSize: 16,
                          fontWeight: "600",
                          marginLeft: 8,
                        }}
                      >
                        Send Notification
                      </Text>
                    </>
                  )}
                </TouchableOpacity>

                {/* Info Note */}
                <View
                  style={{
                    backgroundColor: BLEND.primaryTint,
                    padding: 12,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: BLEND.primaryTintBorder,
                    marginTop: 8,
                  }}
                >
                  <View style={{ flexDirection: "row", alignItems: "center" }}>
                    <MessageSquare size={16} color={BLEND.primaryPressed} />
                    <Text
                      style={{
                        fontSize: 12,
                        color: BLEND.primaryPressed,
                        marginLeft: 6,
                        flex: 1,
                      }}
                    >
                      This notification will be sent via SMS to {clientPhone}
                    </Text>
                  </View>
                </View>
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      <ToastHost bottomOffset={32} />
    </Modal>
  );
}
