import { useState, useEffect } from "react";
import { Alert } from "react-native";
import { v1 } from "@/api/v1";
import { errorCodeOf } from "@/api/errorCode";
import { serviceAdd404Alert } from "@/utils/serviceVisibility";
import { isNetworkError } from "@/utils/offlineCapture";

// Offline-first (item 64): quantity edits and removals of EXISTING lines may be queued (the API takes an
// Idempotency-Key on PUT/DELETE line-items; PUT sets an absolute quantity). Adding lines stays online:
// it needs the catalog lookup and a server line id.
// offline: { isOnline, queueLineItemUpdate, queueLineItemRemove } from useOfflineSync (optional).
export function useJobInventory(jobId, offline = {}) {
  const [lineItems, setLineItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [scanningInventory, setScanningInventory] = useState(false);

  // GET /v1/jobs/{jobId}/line-items
  const fetchLineItems = async () => {
    if (!jobId) return;
    try {
      setLoading(true);
      const response = await v1.listLineItems(jobId);
      if (!response.ok) {
        throw new Error("Failed to fetch line items");
      }
      setLineItems(response.data.lineItems || []);
    } catch (error) {
      console.error("Error fetching line items:", error);
      Alert.alert("Error", "Failed to load inventory items");
    } finally {
      setLoading(false);
    }
  };

  // POST /v1/jobs/{jobId}/line-items/bulk with { items }
  const addMultipleInventoryItems = async (cartItems) => {
    if (!jobId || !Array.isArray(cartItems) || cartItems.length === 0) {
      return false;
    }
    try {
      setScanningInventory(true);
      const itemsToAdd = cartItems.map((cartItem) => ({
        inventoryItemId: cartItem.item.id,
        quantity: cartItem.quantity,
        description: cartItem.item.name,
      }));
      const response = await v1.createLineItemsBulk(jobId, itemsToAdd);
      if (!response.ok) {
        // Never show the server's message: log only the error code, show fixed copy (Security P1).
        throw new Error(errorCodeOf(response) || `HTTP ${response.status}`);
      }
      await fetchLineItems();
      return true;
    } catch (error) {
      console.error("Error adding multiple inventory items:", error.message);
      Alert.alert("Error", "Failed to add inventory items");
      return false;
    } finally {
      setScanningInventory(false);
    }
  };

  // Add a service line
  const addService = async (serviceId, quantity = 1, description) => {
    if (!jobId || !serviceId) return false;
    try {
      const response = await v1.createLineItem(jobId, {
        serviceId,
        quantity,
        description,
        itemType: "service",
      });
      if (!response.ok) {
        // 404 is not found, not an error. SERVICE_UNAVAILABLE: the service is hidden from the caller's role
        // ("no longer available"). Any other 404 (NOT_FOUND, e.g. the job is missing): generic copy. An
        // archived or unknown service is a 422 and gets the generic "Failed to add service" error.
        if (response.status === 404) {
          Alert.alert(...serviceAdd404Alert(errorCodeOf(response)));
          return false;
        }
        throw new Error(response.data?.error || "Failed to add service");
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
      const response = await v1.createLineItem(jobId, { barcode, quantity: 1 });
      if (!response.ok) {
        if (response.status === 404) {
          Alert.alert(
            "Item Not Found",
            "No inventory item found for this barcode",
          );
        } else {
          throw new Error(response.data?.error || "Failed to add item");
        }
        return false;
      }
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
      const response = await v1.createLineItem(jobId, {
        inventoryItemId,
        quantity,
        description,
      });
      if (!response.ok) {
        throw new Error(response.data?.error || "Failed to add item");
      }
      await fetchLineItems();
      return true;
    } catch (error) {
      console.error("Error adding inventory item:", error);
      Alert.alert("Error", "Failed to add inventory item");
      return false;
    }
  };

  // PUT /v1/jobs/{jobId}/line-items with { lineItemId, quantity }
  const updateQuantity = async (lineItemId, newQuantity) => {
    if (!jobId || !lineItemId) return false;
    try {
      const lineItem = lineItems.find((item) => item.id === lineItemId);
      if (!lineItem) return false;
      if (offline.isOnline === false && offline.queueLineItemUpdate) {
        return await queueQuantity(lineItem, newQuantity);
      }
      const response = await v1.updateLineItem(jobId, {
        lineItemId,
        quantity: newQuantity,
        description: lineItem.description,
      });
      if (!response.ok) {
        throw new Error(response.data?.error || "Failed to update quantity");
      }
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
      const lineItem = lineItems.find((item) => item.id === lineItemId);
      if (isNetworkError(error) && offline.queueLineItemUpdate && lineItem) {
        return await queueQuantity(lineItem, newQuantity);
      }
      console.error("Error updating quantity:", error);
      Alert.alert("Error", "Failed to update quantity");
      return false;
    }
  };

  const applyQuantity = (lineItemId, newQuantity) =>
    setLineItems((prev) =>
      prev.map((item) =>
        item.id === lineItemId ? { ...item, quantity: newQuantity, total: newQuantity * (item.unit_price || 0) } : item,
      ),
    );
  const queueQuantity = async (lineItem, newQuantity) => {
    try {
      await offline.queueLineItemUpdate({ jobId, lineItemId: lineItem.id, quantity: newQuantity, description: lineItem.description });
      applyQuantity(lineItem.id, newQuantity);
      return true;
    } catch {
      Alert.alert("Not saved", "That change couldn't be saved on this phone. Try again when you're back online.");
      return false;
    }
  };
  const queueRemove = async (lineItemId) => {
    try {
      await offline.queueLineItemRemove({ jobId, lineItemId });
      setLineItems((prev) => prev.filter((item) => item.id !== lineItemId));
      return true;
    } catch {
      Alert.alert("Not saved", "That change couldn't be saved on this phone. Try again when you're back online.");
      return false;
    }
  };

  // DELETE /v1/jobs/{jobId}/line-items?lineItemId=
  const removeItem = async (lineItemId) => {
    if (!jobId || !lineItemId) return false;
    if (offline.isOnline === false && offline.queueLineItemRemove) return queueRemove(lineItemId);
    try {
      const response = await v1.deleteLineItem(jobId, lineItemId);
      if (!response.ok) {
        throw new Error(response.data?.error || "Failed to remove item");
      }
      setLineItems((prev) => prev.filter((item) => item.id !== lineItemId));
      return true;
    } catch (error) {
      if (isNetworkError(error) && offline.queueLineItemRemove) return queueRemove(lineItemId);
      console.error("Error removing item:", error);
      Alert.alert("Error", "Failed to remove item");
      return false;
    }
  };

  // Handle barcode scanner input (numbers, typically 8+ digits)
  const handleBarcodeInput = async (text) => {
    const barcodePattern = /^[0-9]{8,}$/;
    if (barcodePattern.test(text.trim())) {
      return addInventoryByBarcode(text.trim());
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
    addMultipleInventoryItems,
    addService,
    updateQuantity,
    removeItem,
    handleBarcodeInput,
  };
}
