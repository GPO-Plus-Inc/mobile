import React from "react";
import { View, Text, ScrollView, TouchableOpacity, Modal } from "react-native";
import {
  X,
  FileText,
  Calendar,
  User,
  PenTool,
  Check,
} from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "expo-image";
import MissingImage, { hasImageUrl } from "@/components/MissingImage";
import { BLEND } from "@/constants/brand";

export function ServiceReportViewer({
  visible,
  onClose,
  serviceReport,
  companyInfo,
}) {
  const insets = useSafeAreaInsets();

  if (!serviceReport) return null;

  const formatDate = (dateString) => {
    return new Date(dateString).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  };

  const formatDateTime = (dateString) => {
    return new Date(dateString).toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  // Get the most recent signature
  const signature =
    serviceReport.signatures && serviceReport.signatures.length > 0
      ? serviceReport.signatures[0]
      : null;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={{ flex: 1, backgroundColor: "#F9FAFB" }}>
        {/* Header */}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            paddingHorizontal: 16,
            paddingTop: insets.top + 16,
            paddingBottom: 16,
            backgroundColor: "white",
            borderBottomWidth: 1,
            borderBottomColor: "#E5E7EB",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <FileText size={24} color={BLEND.primary} />
            <Text
              style={{
                fontSize: 18,
                fontWeight: "600",
                color: "#111827",
                marginLeft: 8,
              }}
            >
              Service Report
            </Text>
          </View>
          <TouchableOpacity
            onPress={onClose}
            style={{
              width: 32,
              height: 32,
              borderRadius: 16,
              backgroundColor: "#F3F4F6",
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <X size={18} color="#6B7280" />
          </TouchableOpacity>
        </View>

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            padding: 16,
            paddingBottom: insets.bottom + 32,
          }}
        >
          {/* Report Header */}
          <View
            style={{
              backgroundColor: "white",
              borderRadius: 12,
              padding: 20,
              marginBottom: 16,
            }}
          >
            <Text
              style={{
                fontSize: 24,
                fontWeight: "bold",
                color: "#111827",
                textAlign: "center",
                marginBottom: 8,
              }}
            >
              SERVICE REPORT
            </Text>
            <Text
              style={{
                fontSize: 16,
                color: BLEND.primary,
                textAlign: "center",
                fontWeight: "600",
              }}
            >
              {serviceReport.report_number}
            </Text>
          </View>

          {/* Report Info */}
          <View
            style={{
              backgroundColor: "white",
              borderRadius: 12,
              padding: 20,
              marginBottom: 16,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                marginBottom: 16,
              }}
            >
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 12,
                    color: "#6B7280",
                    textTransform: "uppercase",
                    marginBottom: 4,
                  }}
                >
                  Report Date
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center" }}>
                  <Calendar size={16} color="#6B7280" />
                  <Text
                    style={{
                      fontSize: 14,
                      color: "#111827",
                      fontWeight: "500",
                      marginLeft: 6,
                    }}
                  >
                    {formatDate(serviceReport.created_at)}
                  </Text>
                </View>
              </View>
              <View style={{ flex: 1 }}>
                <Text
                  style={{
                    fontSize: 12,
                    color: "#6B7280",
                    textTransform: "uppercase",
                    marginBottom: 4,
                  }}
                >
                  Job Title
                </Text>
                <Text
                  style={{
                    fontSize: 14,
                    color: "#111827",
                    fontWeight: "500",
                  }}
                >
                  {serviceReport.job_title}
                </Text>
              </View>
            </View>

            <View>
              <Text
                style={{
                  fontSize: 12,
                  color: "#6B7280",
                  textTransform: "uppercase",
                  marginBottom: 4,
                }}
              >
                Client
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <User size={16} color="#6B7280" />
                <Text
                  style={{
                    fontSize: 14,
                    color: "#111827",
                    fontWeight: "500",
                    marginLeft: 6,
                  }}
                >
                  {serviceReport.client_name}
                </Text>
              </View>
            </View>

            {serviceReport.job_address && (
              <View style={{ marginTop: 16 }}>
                <Text
                  style={{
                    fontSize: 12,
                    color: "#6B7280",
                    textTransform: "uppercase",
                    marginBottom: 4,
                  }}
                >
                  Service Address
                </Text>
                <Text
                  style={{
                    fontSize: 14,
                    color: "#111827",
                    fontWeight: "500",
                  }}
                >
                  {serviceReport.job_address}
                </Text>
              </View>
            )}
          </View>

          {/* Line Items */}
          <View
            style={{
              backgroundColor: "white",
              borderRadius: 12,
              padding: 20,
              marginBottom: 16,
            }}
          >
            <Text
              style={{
                fontSize: 18,
                fontWeight: "600",
                color: "#111827",
                marginBottom: 16,
              }}
            >
              Items and Services
            </Text>

            {serviceReport.line_items?.map((item, index) => (
              <View
                key={index}
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  paddingVertical: 12,
                  borderBottomWidth:
                    index < serviceReport.line_items.length - 1 ? 1 : 0,
                  borderBottomColor: "#F3F4F6",
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text
                    style={{
                      fontSize: 16,
                      fontWeight: "500",
                      color: "#111827",
                    }}
                  >
                    {item.item_name || item.description}
                  </Text>
                  {item.sku && (
                    <Text
                      style={{
                        fontSize: 14,
                        color: "#6B7280",
                        marginTop: 2,
                      }}
                    >
                      SKU: {item.sku}
                    </Text>
                  )}
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text
                    style={{
                      fontSize: 16,
                      fontWeight: "600",
                      color: "#111827",
                    }}
                  >
                    Qty: {parseFloat(item.quantity).toFixed(0)}
                  </Text>
                </View>
              </View>
            ))}
          </View>

          {/* Notes */}
          {serviceReport.notes && (
            <View
              style={{
                backgroundColor: "white",
                borderRadius: 12,
                padding: 20,
                marginBottom: 16,
              }}
            >
              <Text
                style={{
                  fontSize: 18,
                  fontWeight: "600",
                  color: "#111827",
                  marginBottom: 12,
                }}
              >
                Notes
              </Text>
              <Text
                style={{
                  fontSize: 14,
                  color: "#374151",
                  lineHeight: 20,
                }}
              >
                {serviceReport.notes}
              </Text>
            </View>
          )}

          {/* Customer Signature Section */}
          <View
            style={{
              backgroundColor: "white",
              borderRadius: 12,
              padding: 20,
            }}
          >
            <Text
              style={{
                fontSize: 18,
                fontWeight: "600",
                color: "#111827",
                marginBottom: 16,
              }}
            >
              Customer Acknowledgment
            </Text>

            {signature ? (
              <View>
                {/* Signature Image */}
                <View
                  style={{
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    borderRadius: 8,
                    padding: 16,
                    marginBottom: 16,
                    backgroundColor: "#FEFEFE",
                  }}
                >
                  {hasImageUrl(signature.signature_url) ? (
                    <Image
                      source={{ uri: signature.signature_url }}
                      style={{
                        width: "100%",
                        height: 120,
                        borderRadius: 4,
                      }}
                      contentFit="contain"
                      transition={200}
                    />
                  ) : (
                    <MissingImage
                      width="100%"
                      height={120}
                      label="Signature image unavailable"
                      style={{ marginRight: 0 }}
                    />
                  )}
                </View>

                {/* Signature Details */}
                <View
                  style={{
                    backgroundColor: BLEND.primaryTint,
                    borderRadius: 8,
                    padding: 16,
                    borderWidth: 1,
                    borderColor: BLEND.primaryTintBorder,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      marginBottom: 8,
                    }}
                  >
                    <Check size={16} color={BLEND.primary} />
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: "600",
                        color: BLEND.primary,
                        marginLeft: 6,
                      }}
                    >
                      Digitally Signed
                    </Text>
                  </View>

                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      marginBottom: 4,
                    }}
                  >
                    <User size={14} color="#6B7280" />
                    <Text
                      style={{
                        fontSize: 14,
                        color: "#374151",
                        marginLeft: 6,
                        fontWeight: "500",
                      }}
                    >
                      {signature.signer_name}
                    </Text>
                  </View>

                  <View style={{ flexDirection: "row", alignItems: "center" }}>
                    <Calendar size={14} color="#6B7280" />
                    <Text
                      style={{
                        fontSize: 13,
                        color: "#6B7280",
                        marginLeft: 6,
                      }}
                    >
                      Signed on {formatDateTime(signature.signed_at)}
                    </Text>
                  </View>
                </View>
              </View>
            ) : (
              <View
                style={{
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderStyle: "dashed",
                  borderRadius: 8,
                  padding: 24,
                  alignItems: "center",
                }}
              >
                <PenTool size={24} color="#9CA3AF" />
                <Text
                  style={{
                    fontSize: 14,
                    color: "#6B7280",
                    textAlign: "center",
                    lineHeight: 20,
                    marginTop: 8,
                  }}
                >
                  Customer signature not available for this report.
                </Text>
              </View>
            )}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}
