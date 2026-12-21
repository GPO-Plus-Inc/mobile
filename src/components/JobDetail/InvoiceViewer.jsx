import React from "react";
import { View, Text, ScrollView, TouchableOpacity, Modal } from "react-native";
import {
  X,
  Receipt,
  Calendar,
  User,
  DollarSign,
  PenTool,
  Check,
} from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Image } from "expo-image";
import MissingImage, { hasImageUrl } from "@/components/MissingImage";
import { BLEND } from "@/constants/brand";

export function InvoiceViewer({ visible, onClose, invoice, companyInfo }) {
  const insets = useSafeAreaInsets();

  if (!invoice) return null;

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

  const formatCurrency = (amount) => {
    return `$${parseFloat(amount || 0).toFixed(2)}`;
  };

  // Get the most recent signature
  const signature =
    invoice.signatures && invoice.signatures.length > 0
      ? invoice.signatures[0]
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
            <Receipt size={24} color="#8B5CF6" />
            <Text
              style={{
                fontSize: 18,
                fontWeight: "600",
                color: "#111827",
                marginLeft: 8,
              }}
            >
              Invoice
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
          {/* Invoice Header */}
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
              INVOICE
            </Text>
            <Text
              style={{
                fontSize: 16,
                color: "#8B5CF6",
                textAlign: "center",
                fontWeight: "600",
              }}
            >
              {invoice.invoice_number}
            </Text>
          </View>

          {/* Invoice Info */}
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
                  Invoice Date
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
                    {formatDate(invoice.created_at)}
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
                  Due Date
                </Text>
                <Text
                  style={{
                    fontSize: 14,
                    color:
                      invoice.due_date &&
                      new Date(invoice.due_date) < new Date()
                        ? "#EF4444"
                        : "#111827",
                    fontWeight: "500",
                  }}
                >
                  {invoice.due_date
                    ? formatDate(invoice.due_date)
                    : "Upon Receipt"}
                </Text>
              </View>
            </View>

            <View style={{ marginBottom: 16 }}>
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
                  {invoice.client_name}
                </Text>
              </View>
              {invoice.client_address && (
                <Text
                  style={{
                    fontSize: 14,
                    color: "#6B7280",
                    marginTop: 4,
                  }}
                >
                  {invoice.client_address}
                  {invoice.client_city && `, ${invoice.client_city}`}
                  {invoice.client_state && `, ${invoice.client_state}`}
                  {invoice.client_zip && ` ${invoice.client_zip}`}
                </Text>
              )}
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
                Job
              </Text>
              <Text
                style={{
                  fontSize: 14,
                  color: "#111827",
                  fontWeight: "500",
                }}
              >
                {invoice.job_title}
              </Text>
              {invoice.job_address && (
                <Text
                  style={{
                    fontSize: 14,
                    color: "#6B7280",
                    marginTop: 2,
                  }}
                >
                  {invoice.job_address}
                </Text>
              )}
            </View>

            {/* Status Badge */}
            <View
              style={{
                alignSelf: "flex-start",
                backgroundColor:
                  invoice.status === "paid"
                    ? "#DEF7EC"
                    : invoice.status === "sent"
                      ? "#FEF3C7"
                      : "#F3F4F6",
                paddingHorizontal: 12,
                paddingVertical: 4,
                borderRadius: 12,
                marginTop: 12,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "600",
                  color:
                    invoice.status === "paid"
                      ? BLEND.primary
                      : invoice.status === "sent"
                        ? "#92400E"
                        : "#6B7280",
                  textTransform: "uppercase",
                }}
              >
                {invoice.status || "Draft"}
              </Text>
            </View>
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
              Items & Services
            </Text>

            {/* Table Header */}
            <View
              style={{
                flexDirection: "row",
                paddingBottom: 12,
                borderBottomWidth: 1,
                borderBottomColor: "#E5E7EB",
                marginBottom: 12,
              }}
            >
              <Text
                style={{
                  flex: 3,
                  fontSize: 12,
                  fontWeight: "600",
                  color: "#6B7280",
                  textTransform: "uppercase",
                }}
              >
                Description
              </Text>
              <Text
                style={{
                  flex: 1,
                  fontSize: 12,
                  fontWeight: "600",
                  color: "#6B7280",
                  textAlign: "center",
                  textTransform: "uppercase",
                }}
              >
                Qty
              </Text>
              <Text
                style={{
                  flex: 1.2,
                  fontSize: 12,
                  fontWeight: "600",
                  color: "#6B7280",
                  textAlign: "right",
                  textTransform: "uppercase",
                }}
              >
                Rate
              </Text>
              <Text
                style={{
                  flex: 1.2,
                  fontSize: 12,
                  fontWeight: "600",
                  color: "#6B7280",
                  textAlign: "right",
                  textTransform: "uppercase",
                }}
              >
                Total
              </Text>
            </View>

            {invoice.line_items?.map((item, index) => (
              <View
                key={index}
                style={{
                  flexDirection: "row",
                  paddingVertical: 12,
                  borderBottomWidth:
                    index < invoice.line_items.length - 1 ? 1 : 0,
                  borderBottomColor: "#F3F4F6",
                }}
              >
                <View style={{ flex: 3 }}>
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "500",
                      color: "#111827",
                    }}
                  >
                    {item.item_name || item.description}
                  </Text>
                  {item.sku && (
                    <Text
                      style={{
                        fontSize: 12,
                        color: "#6B7280",
                        marginTop: 2,
                      }}
                    >
                      SKU: {item.sku}
                    </Text>
                  )}
                </View>
                <Text
                  style={{
                    flex: 1,
                    fontSize: 14,
                    color: "#111827",
                    textAlign: "center",
                  }}
                >
                  {parseFloat(item.quantity).toFixed(0)}
                </Text>
                <Text
                  style={{
                    flex: 1.2,
                    fontSize: 14,
                    color: "#111827",
                    textAlign: "right",
                  }}
                >
                  {formatCurrency(item.unit_price)}
                </Text>
                <Text
                  style={{
                    flex: 1.2,
                    fontSize: 14,
                    fontWeight: "500",
                    color: "#111827",
                    textAlign: "right",
                  }}
                >
                  {formatCurrency(item.total)}
                </Text>
              </View>
            ))}
          </View>

          {/* Totals */}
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
                paddingVertical: 8,
              }}
            >
              <Text style={{ fontSize: 16, color: "#6B7280" }}>Subtotal:</Text>
              <Text style={{ fontSize: 16, color: "#111827" }}>
                {formatCurrency(invoice.subtotal)}
              </Text>
            </View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 8,
              }}
            >
              <Text style={{ fontSize: 16, color: "#6B7280" }}>Tax:</Text>
              <Text style={{ fontSize: 16, color: "#111827" }}>
                {formatCurrency(invoice.tax)}
              </Text>
            </View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingVertical: 12,
                borderTopWidth: 2,
                borderTopColor: "#E5E7EB",
                marginTop: 8,
              }}
            >
              <Text
                style={{ fontSize: 18, fontWeight: "700", color: "#111827" }}
              >
                Total:
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <DollarSign size={18} color={BLEND.primary} />
                <Text
                  style={{ fontSize: 18, fontWeight: "700", color: BLEND.primary }}
                >
                  {formatCurrency(invoice.total)}
                </Text>
              </View>
            </View>
          </View>

          {/* Payment Terms */}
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
              Payment Terms
            </Text>
            <Text
              style={{
                fontSize: 14,
                color: "#374151",
                lineHeight: 20,
              }}
            >
              Net 30 - Payment is due within 30 days of invoice date.
            </Text>
          </View>

          {/* Notes */}
          {invoice.notes && (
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
                {invoice.notes}
              </Text>
            </View>
          )}

          {/* Customer Signature */}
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
              Customer Approval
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
                    backgroundColor: "#FAF5FF",
                    borderRadius: 8,
                    padding: 16,
                    borderWidth: 1,
                    borderColor: "#E9D5FF",
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      marginBottom: 8,
                    }}
                  >
                    <Check size={16} color="#8B5CF6" />
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: "600",
                        color: "#8B5CF6",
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
                  Customer signature not available for this invoice.
                </Text>
              </View>
            )}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}
