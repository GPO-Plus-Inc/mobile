import { useState, useEffect } from "react";
import { Alert } from "react-native";

export function useJobInventory(jobId) {
  const [lineItems, setLineItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [scanningInventory, setScanningInventory] = useState(false);

  // Fetch job line items
  const fetchLineItems = async () => {
    if (!jobId) return;

    try {
      setLoading(true);
      const response = await fetch(`/api/jobs/${jobId}/line-items`);

      if (!response.ok) {
        throw new Error("Failed to fetch line items");
      }

      const data = await response.json();
      setLineItems(data.lineItems || []);
    } catch (error) {
      console.error("Error fetching line items:", error);
      Alert.alert("Error", "Failed to load inventory items");
    } finally {
      setLoading(false);
    }
  };

  // Add multiple inventory items at once (shopping cart functionality)
  const addMultipleInventoryItems = async (cartItems) => {
    console.log("addMultipleInventoryItems called with:", {
      jobId,
      cartItems: cartItems?.length,
      items: cartItems?.slice(0, 3),
    });

    if (!jobId || !Array.isArray(cartItems) || cartItems.length === 0) {
      console.log("Invalid parameters:", {
        jobId,
        cartItemsLength: cartItems?.length,
      });
      return false;
    }

    try {
      setScanningInventory(true);

      // Prepare items for bulk add
      const itemsToAdd = cartItems.map((cartItem) => ({
        inventoryItemId: cartItem.item.id,
        quantity: cartItem.quantity,
        description: cartItem.item.name,
      }));

      console.log("Prepared items for bulk add:", itemsToAdd);

      const response = await fetch(`/api/jobs/${jobId}/line-items/bulk`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ items: itemsToAdd }),
      });

      console.log("Bulk add response:", {
        status: response.status,
        statusText: response.statusText,
        ok: response.ok,
      });

      const data = await response.json();
      console.log("Bulk add response data:", data);

      if (!response.ok) {
        console.error("Bulk add API error:", { status: response.status, data });
        throw new Error(
          data.error || `HTTP ${response.status}: ${response.statusText}`,
        );
      }

      // Refresh line items to get updated list
      console.log("Bulk add successful, refreshing line items...");
      await fetchLineItems();
      console.log("Line items refreshed successfully");
      return true;
    } catch (error) {
      console.error("Error adding multiple inventory items:", {
        error: error.message,
        stack: error.stack,
        jobId,
        itemCount: cartItems.length,
      });
      Alert.alert("Error", `Failed to add inventory items: ${error.message}`);
      return false;
    } finally {
      setScanningInventory(false);
    }
  };

  // Add a service line
  const addService = async (serviceId, quantity = 1, description) => {
    if (!jobId || !serviceId) return false;
    try {
      const response = await fetch(`/api/jobs/${jobId}/line-items`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceId,
          quantity,
          description,
          itemType: "service",
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Failed to add service");
      }
      await fetchLineItems();
      return true;
    } catch (e) {
      console.error("Error adding service line:", e);
      Alert.alert("Error", "Failed to add service");
      return false;
    }
  };

  // Add inventory item by barcode scan
  const addInventoryByBarcode = async (barcode) => {
    if (!jobId || !barcode) return false;

    try {
      setScanningInventory(true);
      const response = await fetch(`/api/jobs/${jobId}/line-items`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ barcode, quantity: 1 }),
      });

      const data = await response.json();

      if (!response.ok) {
        if (response.status === 404) {
          Alert.alert(
            "Item Not Found",
            "No inventory item found for this barcode",
          );
        } else {
          throw new Error(data.error || "Failed to add item");
        }
        return false;
      }

      // Refresh line items
      await fetchLineItems();

      Alert.alert("Success", "Item added to job inventory");
      return true;
    } catch (error) {
      console.error("Error adding inventory by barcode:", error);
      Alert.alert("Error", "Failed to add inventory item");
      return false;
    } finally {
      setScanningInventory(false);
    }
  };

  // Add inventory item manually
  const addInventoryItem = async (
    inventoryItemId,
    quantity = 1,
    description,
  ) => {
    if (!jobId) return false;

    try {
      const response = await fetch(`/api/jobs/${jobId}/line-items`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ inventoryItemId, quantity, description }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Failed to add item");
      }

      // Refresh line items
      await fetchLineItems();
      return true;
    } catch (error) {
      console.error("Error adding inventory item:", error);
      Alert.alert("Error", "Failed to add inventory item");
      return false;
    }
  };

  // Update quantity
  const updateQuantity = async (lineItemId, newQuantity) => {
    if (!jobId || !lineItemId) return false;

    try {
      const lineItem = lineItems.find((item) => item.id === lineItemId);
      if (!lineItem) return false;

      const response = await fetch(`/api/jobs/${jobId}/line-items`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          lineItemId,
          quantity: newQuantity,
          description: lineItem.description,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Failed to update quantity");
      }

      // Update local state immediately for better UX
      setLineItems((prev) =>
        prev.map((item) =>
          item.id === lineItemId
            ? {
                ...item,
                quantity: newQuantity,
                total: newQuantity * (item.unit_price || 0),
              }
            : item,
        ),
      );

      return true;
    } catch (error) {
      console.error("Error updating quantity:", error);
      Alert.alert("Error", "Failed to update quantity");
      return false;
    }
  };

  // Remove item
  const removeItem = async (lineItemId) => {
    if (!jobId || !lineItemId) return false;

    try {
      const response = await fetch(
        `/api/jobs/${jobId}/line-items?lineItemId=${lineItemId}`,
        {
          method: "DELETE",
        },
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Failed to remove item");
      }

      // Update local state immediately
      setLineItems((prev) => prev.filter((item) => item.id !== lineItemId));

      return true;
    } catch (error) {
      console.error("Error removing item:", error);
      Alert.alert("Error", "Failed to remove item");
      return false;
    }
  };

  // Handle barcode scanner input
  const handleBarcodeInput = async (text) => {
    // Check if input looks like a barcode (numbers, typically 8+ digits)
    const barcodePattern = /^[0-9]{8,}$/;
    if (barcodePattern.test(text.trim())) {
      const success = await addInventoryByBarcode(text.trim());
      return success;
    }
    return false;
  };

  useEffect(() => {
    fetchLineItems();
  }, [jobId]);

  return {
    lineItems,
    loading,
    scanningInventory,
    fetchLineItems,
    addInventoryByBarcode,
    addInventoryItem,
    addMultipleInventoryItems, // New function for shopping cart
    addService,
    updateQuantity,
    removeItem,
    handleBarcodeInput,
  };
}
