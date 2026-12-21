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
  Eye,
  Share2,
} from "lucide-react-native";
import { useMemo, useState } from "react";
import { HIDDEN_LINE_LOCKED_MESSAGE } from "@/utils/serviceVisibility";
import { BLEND } from "@/constants/brand";

export function InventorySection({
  lineItems = [],
  onAddInventory,
  onAddService, // NEW
  onUpdateQuantity,
  onRemoveItem,
  scanningInventory = false,
  showPricing = true,
  readOnly = false, // view-only roles (Sales Manager): rows and prices only, no quantity / remove / add controls
  inventorySelectionLocked = false, // vc14 Planogram Enforcement: no freeform inventory add / quantity / remove on an enforced job
  isLineLocked, // #106 Low-2: (line) => true when a field role may not change this hidden-service line
  serviceReports = [],
  onViewServiceReport,
  onShareServiceReport,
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
    // #106 Low-2: hidden-service line for a Technician / DSD Driver: greyed out, edits disabled.
    const locked = !readOnly && typeof isLineLocked === "function" && isLineLocked(item) === true;
    // vc14 Planogram Enforcement: inventory (non-service) lines are fixed by the planogram counts.
    const planogramLocked =
      inventorySelectionLocked &&
      String(item.item_type ?? item.itemType ?? "").toLowerCase() !== "service";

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
        testID={`line-item-${item.id}`}
        accessibilityState={locked ? { disabled: true } : undefined}
        style={{
          backgroundColor: locked ? "#F3F4F6" : "white",
          opacity: locked ? 0.6 : 1,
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
              {readOnly || locked || planogramLocked ? (
                <Text
                  testID={`line-item-qty-${item.id}`}
                  style={{ fontSize: 16, fontWeight: "600", color: "#111827" }}
                >
                  Qty {parseFloat(item.quantity).toFixed(0)}
                </Text>
              ) : (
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
                    backgroundColor: BLEND.primary,
                    justifyContent: "center",
                    alignItems: "center",
                  }}
                >
                  <Plus size={16} color="white" />
                </TouchableOpacity>
              </View>
              )}

              {!readOnly && !locked && !planogramLocked && (
              <TouchableOpacity
                onPress={() => onRemoveItem(item.id)}
                style={{
                  padding: 8,
                  borderRadius: 8,
                }}
              >
                <Trash2 size={16} color="#EF4444" />
              </TouchableOpacity>
              )}
            </View>

            {locked && (
              <Text
                testID={`line-item-locked-${item.id}`}
                style={{ fontSize: 13, color: "#6B7280", marginTop: 8 }}
              >
                {HIDDEN_LINE_LOCKED_MESSAGE}
              </Text>
            )}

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
            {readOnly || inventorySelectionLocked
              ? "Nothing has been added to this job"
              : "Tap the button below to scan or search for inventory"}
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

      {!readOnly && !inventorySelectionLocked && (
      <TouchableOpacity
        onPress={onAddInventory}
        disabled={scanningInventory}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: scanningInventory ? "#9CA3AF" : BLEND.primary,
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
      )}

      {/* NEW Add Services button */}
      {!readOnly && typeof onAddService === "function" && (
        <TouchableOpacity
          onPress={onAddService}
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: BLEND.alert,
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

      {/* Service reports (PM-7 item 9). POST /v1/jobs/:id/service-report and the invoice routes are not
          served, so there are no create buttons and no invoice section. A completed job's report comes
          from GET /v1/jobs/:id/service-reports; tapping a row opens its signed pdf_url (job screen). */}
      {serviceReports.length > 0 && (
        <View testID="service-report-list" style={{ marginTop: 16 }}>
          <Text
            style={{
              fontSize: 16,
              fontWeight: "600",
              color: "#374151",
              marginBottom: 12,
            }}
          >
            Service Reports
          </Text>
          {serviceReports.map((report, index) => (
            <TouchableOpacity
              key={`report-${report.id ?? index}`}
              testID={`service-report-${report.id ?? index}`}
              onPress={() => onViewServiceReport?.(report)}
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
                <FileText size={20} color={BLEND.primary} />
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
              {onShareServiceReport ? (
                <TouchableOpacity
                  onPress={(e) => {
                    e.stopPropagation();
                    onShareServiceReport(report);
                  }}
                  style={{ padding: 4, marginRight: 8 }}
                >
                  <Share2 size={18} color={BLEND.primary} />
                </TouchableOpacity>
              ) : null}
              <Eye size={20} color="#6B7280" />
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
}
