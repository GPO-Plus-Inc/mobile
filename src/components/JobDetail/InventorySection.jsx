import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  FlatList,
  Alert,
} from "react-native";
import {
  Package,
  Scan,
  Plus,
  Minus,
  Trash2,
  FileText,
  Receipt,
  Eye,
  Share2,
} from "lucide-react-native";
import { useMemo, useState } from "react";

export function InventorySection({
  lineItems = [],
  onAddInventory,
  onAddService, // NEW
  onUpdateQuantity,
  onRemoveItem,
  scanningInventory = false,
  showPricing = true,
  onCreateServiceReport,
  onCreateInvoice,
  creatingReport = false,
  creatingInvoice = false,
  serviceReports = [],
  invoices = [],
  onViewServiceReport,
  onViewInvoice,
  onShareServiceReport,
  onShareInvoice,
}) {
  const [editingItem, setEditingItem] = useState(null);

  // Calculate totals
  const totals = useMemo(() => {
    const subtotal = lineItems.reduce(
      (sum, item) => sum + (parseFloat(item.total) || 0),
      0,
    );
    return {
      subtotal,
      count: lineItems.length,
    };
  }, [lineItems]);

  const renderLineItem = ({ item, index }) => {
    const isEditing = editingItem === item.id;

    const handleQuantityChange = (newQuantity) => {
      if (newQuantity <= 0) {
        Alert.alert(
          "Remove Item",
          "Are you sure you want to remove this item?",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Remove",
              style: "destructive",
              onPress: () => onRemoveItem(item.id),
            },
          ],
        );
        return;
      }
      onUpdateQuantity(item.id, newQuantity);
    };

    return (
      <View
        style={{
          backgroundColor: "white",
          padding: 16,
          marginBottom: 8,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: "#E5E7EB",
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "flex-start",
          }}
        >
          <View style={{ flex: 1 }}>
            <Text
              style={{
                fontSize: 16,
                fontWeight: "600",
                color: "#111827",
                marginBottom: 4,
              }}
            >
              {item.item_name || item.description}
            </Text>

            {item.sku && (
              <Text
                style={{
                  fontSize: 14,
                  color: "#6B7280",
                  marginBottom: 8,
                }}
              >
                SKU: {item.sku}
              </Text>
            )}

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <TouchableOpacity
                  onPress={() =>
                    handleQuantityChange(parseFloat(item.quantity) - 1)
                  }
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 16,
                    backgroundColor: "#F3F4F6",
                    justifyContent: "center",
                    alignItems: "center",
                  }}
                >
                  <Minus size={16} color="#6B7280" />
                </TouchableOpacity>

                <Text
                  style={{
                    marginHorizontal: 16,
                    fontSize: 16,
                    fontWeight: "600",
                    color: "#111827",
                    minWidth: 40,
                    textAlign: "center",
                  }}
                >
                  {parseFloat(item.quantity).toFixed(0)}
                </Text>

                <TouchableOpacity
                  onPress={() =>
                    handleQuantityChange(parseFloat(item.quantity) + 1)
                  }
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 16,
                    backgroundColor: "#3B82F6",
                    justifyContent: "center",
                    alignItems: "center",
                  }}
                >
                  <Plus size={16} color="white" />
                </TouchableOpacity>
              </View>

              <TouchableOpacity
                onPress={() => onRemoveItem(item.id)}
                style={{
                  padding: 8,
                  borderRadius: 8,
                }}
              >
                <Trash2 size={16} color="#EF4444" />
              </TouchableOpacity>
            </View>

            {showPricing && item.unit_price && (
              <View
                style={{
                  marginTop: 8,
                  flexDirection: "row",
                  justifyContent: "space-between",
                }}
              >
                <Text style={{ fontSize: 14, color: "#6B7280" }}>
                  ${parseFloat(item.unit_price).toFixed(2)} each
                </Text>
                <Text
                  style={{ fontSize: 14, fontWeight: "600", color: "#111827" }}
                >
                  ${parseFloat(item.total || 0).toFixed(2)}
                </Text>
              </View>
            )}
          </View>
        </View>
      </View>
    );
  };

  return (
    <View style={{ marginTop: 32, marginBottom: 24 }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 16,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Package size={20} color="#374151" />
          <Text
            style={{
              fontSize: 18,
              fontWeight: "600",
              color: "#374151",
              marginLeft: 8,
            }}
          >
            Inventory Used
          </Text>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text
            style={{
              fontSize: 14,
              color: "#6B7280",
              marginRight: 8,
            }}
          >
            {totals.count} items
          </Text>
        </View>
      </View>

      {lineItems.length === 0 ? (
        <View
          style={{
            backgroundColor: "white",
            padding: 24,
            borderRadius: 12,
            alignItems: "center",
            borderWidth: 1,
            borderColor: "#E5E7EB",
            borderStyle: "dashed",
          }}
        >
          <Package size={32} color="#9CA3AF" />
          <Text
            style={{
              fontSize: 16,
              color: "#6B7280",
              marginTop: 8,
              textAlign: "center",
            }}
          >
            No inventory added yet
          </Text>
          <Text
            style={{
              fontSize: 14,
              color: "#9CA3AF",
              marginTop: 4,
              textAlign: "center",
            }}
          >
            Tap the button below to scan or search for inventory
          </Text>
        </View>
      ) : (
        <FlatList
          data={lineItems}
          renderItem={renderLineItem}
          keyExtractor={(item) => item.id.toString()}
          scrollEnabled={false}
          showsVerticalScrollIndicator={false}
        />
      )}

      {showPricing && lineItems.length > 0 && (
        <View
          style={{
            backgroundColor: "#F9FAFB",
            padding: 16,
            borderRadius: 12,
            marginTop: 16,
            borderWidth: 1,
            borderColor: "#E5E7EB",
          }}
        >
          <View
            style={{ flexDirection: "row", justifyContent: "space-between" }}
          >
            <Text style={{ fontSize: 16, fontWeight: "600", color: "#111827" }}>
              Subtotal
            </Text>
            <Text style={{ fontSize: 16, fontWeight: "600", color: "#111827" }}>
              ${totals.subtotal.toFixed(2)}
            </Text>
          </View>
        </View>
      )}

      <TouchableOpacity
        onPress={onAddInventory}
        disabled={scanningInventory}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: scanningInventory ? "#9CA3AF" : "#3B82F6",
          paddingVertical: 12,
          paddingHorizontal: 24,
          borderRadius: 12,
          marginTop: 16,
        }}
      >
        {scanningInventory ? (
          <ActivityIndicator size="small" color="white" />
        ) : (
          <Plus size={20} color="white" />
        )}
        <Text
          style={{
            color: "white",
            fontSize: 16,
            fontWeight: "600",
            marginLeft: 8,
          }}
        >
          {scanningInventory ? "Adding..." : "Add Inventory"}
        </Text>
      </TouchableOpacity>

      {/* NEW Add Services button */}
      {typeof onAddService === "function" && (
        <TouchableOpacity
          onPress={onAddService}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: "#8B5CF6",
            paddingVertical: 12,
            paddingHorizontal: 24,
            borderRadius: 12,
            marginTop: 10,
          }}
        >
          <Plus size={20} color="white" />
          <Text
            style={{
              color: "white",
              fontSize: 16,
              fontWeight: "600",
              marginLeft: 8,
            }}
          >
            Add Services
          </Text>
        </TouchableOpacity>
      )}

      {/* Service Report and Invoice Buttons */}
      <View style={{ flexDirection: "row", marginTop: 12, gap: 8 }}>
        <View style={{ flex: 1 }}>
          <TouchableOpacity
            onPress={onCreateServiceReport}
            disabled={creatingReport || lineItems.length === 0}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor:
                creatingReport || lineItems.length === 0
                  ? "#F3F4F6"
                  : "#10B981",
              paddingVertical: 12,
              paddingHorizontal: 16,
              borderRadius: 12,
            }}
          >
            {creatingReport ? (
              <ActivityIndicator size="small" color="#6B7280" />
            ) : (
              <FileText
                size={18}
                color={lineItems.length === 0 ? "#9CA3AF" : "white"}
              />
            )}
            <Text
              style={{
                color:
                  creatingReport || lineItems.length === 0
                    ? "#9CA3AF"
                    : "white",
                fontSize: 14,
                fontWeight: "600",
                marginLeft: 6,
              }}
            >
              {creatingReport ? "Creating..." : "Service Report"}
            </Text>
          </TouchableOpacity>

          {/* Service Report Links */}
          {serviceReports.length > 0 && (
            <View style={{ marginTop: 8 }}>
              {serviceReports.slice(0, 2).map((report, index) => (
                <TouchableOpacity
                  key={`service-${index}`}
                  onPress={() => onViewServiceReport(report)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingVertical: 8,
                    paddingHorizontal: 12,
                    borderRadius: 8,
                    backgroundColor: "#F0FDF4",
                    borderWidth: 1,
                    borderColor: "#10B981",
                    marginBottom: 4,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flex: 1,
                    }}
                  >
                    <Eye size={14} color="#10B981" />
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "600",
                        color: "#10B981",
                        marginLeft: 6,
                      }}
                    >
                      {report.report_number}
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={(e) => {
                      e.stopPropagation();
                      onShareServiceReport?.(report);
                    }}
                    style={{ padding: 4 }}
                  >
                    <Share2 size={14} color="#10B981" />
                  </TouchableOpacity>
                </TouchableOpacity>
              ))}
              {serviceReports.length > 2 && (
                <Text
                  style={{
                    fontSize: 11,
                    color: "#6B7280",
                    textAlign: "center",
                    marginTop: 2,
                  }}
                >
                  +{serviceReports.length - 2} more
                </Text>
              )}
            </View>
          )}
        </View>

        <View style={{ flex: 1 }}>
          <TouchableOpacity
            onPress={onCreateInvoice}
            disabled={creatingInvoice || lineItems.length === 0}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor:
                creatingInvoice || lineItems.length === 0
                  ? "#F3F4F6"
                  : "#8B5CF6",
              paddingVertical: 12,
              paddingHorizontal: 16,
              borderRadius: 12,
            }}
          >
            {creatingInvoice ? (
              <ActivityIndicator size="small" color="#6B7280" />
            ) : (
              <Receipt
                size={18}
                color={lineItems.length === 0 ? "#9CA3AF" : "white"}
              />
            )}
            <Text
              style={{
                color:
                  creatingInvoice || lineItems.length === 0
                    ? "#9CA3AF"
                    : "white",
                fontSize: 14,
                fontWeight: "600",
                marginLeft: 6,
              }}
            >
              {creatingInvoice ? "Creating..." : "Create Invoice"}
            </Text>
          </TouchableOpacity>

          {/* Invoice Links */}
          {invoices.length > 0 && (
            <View style={{ marginTop: 8 }}>
              {invoices.slice(0, 2).map((invoice, index) => (
                <TouchableOpacity
                  key={`invoice-${index}`}
                  onPress={() => onViewInvoice(invoice)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingVertical: 8,
                    paddingHorizontal: 12,
                    borderRadius: 8,
                    backgroundColor: "#FAF5FF",
                    borderWidth: 1,
                    borderColor: "#8B5CF6",
                    marginBottom: 4,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flex: 1,
                    }}
                  >
                    <Eye size={14} color="#8B5CF6" />
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: "600",
                        color: "#8B5CF6",
                        marginLeft: 6,
                      }}
                    >
                      {invoice.invoice_number}
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={(e) => {
                      e.stopPropagation();
                      onShareInvoice?.(invoice);
                    }}
                    style={{ padding: 4 }}
                  >
                    <Share2 size={14} color="#8B5CF6" />
                  </TouchableOpacity>
                </TouchableOpacity>
              ))}
              {invoices.length > 2 && (
                <Text
                  style={{
                    fontSize: 11,
                    color: "#6B7280",
                    textAlign: "center",
                    marginTop: 2,
                  }}
                >
                  +{invoices.length - 2} more
                </Text>
              )}
            </View>
          )}
        </View>
      </View>

      {/* Existing Generated Reports Section - Keep for additional reports beyond first 2 */}
      {(serviceReports.length > 2 || invoices.length > 2) && (
        <View style={{ marginTop: 24 }}>
          <Text
            style={{
              fontSize: 16,
              fontWeight: "600",
              color: "#374151",
              marginBottom: 12,
            }}
          >
            All Generated Reports
          </Text>

          {serviceReports.slice(2).map((report, index) => (
            <TouchableOpacity
              key={`report-${index + 2}`}
              onPress={() => onViewServiceReport(report)}
              style={{
                backgroundColor: "white",
                padding: 16,
                marginBottom: 8,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: "#E5E7EB",
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <View
                style={{ flexDirection: "row", alignItems: "center", flex: 1 }}
              >
                <FileText size={20} color="#059669" />
                <View style={{ marginLeft: 12, flex: 1 }}>
                  <Text
                    style={{
                      fontSize: 16,
                      fontWeight: "600",
                      color: "#111827",
                    }}
                  >
                    {report.report_number}
                  </Text>
                  <Text
                    style={{
                      fontSize: 14,
                      color: "#6B7280",
                      marginTop: 2,
                    }}
                  >
                    Service Report •{" "}
                    {report.created_at ? new Date(report.created_at).toLocaleDateString() : ""}
                  </Text>
                </View>
              </View>
              <Eye size={20} color="#6B7280" />
            </TouchableOpacity>
          ))}

          {invoices.slice(2).map((invoice, index) => (
            <TouchableOpacity
              key={`invoice-${index + 2}`}
              onPress={() => onViewInvoice(invoice)}
              style={{
                backgroundColor: "white",
                padding: 16,
                marginBottom: 8,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: "#E5E7EB",
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <View
                style={{ flexDirection: "row", alignItems: "center", flex: 1 }}
              >
                <Receipt size={20} color="#8B5CF6" />
                <View style={{ marginLeft: 12, flex: 1 }}>
                  <Text
                    style={{
                      fontSize: 16,
                      fontWeight: "600",
                      color: "#111827",
                    }}
                  >
                    {invoice.invoice_number}
                  </Text>
                  <Text
                    style={{
                      fontSize: 14,
                      color: "#6B7280",
                      marginTop: 2,
                    }}
                  >
                    Invoice • ${parseFloat(invoice.total || 0).toFixed(2)} •{" "}
                    {invoice.created_at ? new Date(invoice.created_at).toLocaleDateString() : ""}
                  </Text>
                </View>
              </View>
              <Eye size={20} color="#6B7280" />
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
}
