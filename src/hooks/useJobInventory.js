import { useState, useEffect, useCallback, useRef } from "react";
import { Alert } from "react-native";
import { v1 } from "@/api/v1";
import { errorCodeOf } from "@/api/errorCode";
import { useAuthStore } from "@/utils/auth/store";
import {
  HIDDEN_LINE_LOCKED_MESSAGE,
  isHiddenLineLocked,
  isServiceUnavailableResponse,
  roleHidesFlaggedServices,
  serviceAdd404Alert,
} from "@/utils/serviceVisibility";

// QA L-2 / Security P1 and N-3: never log or show raw server error text. A failure is logged as one fixed
// string for the action plus one fixed string picked by the API error code (errorCodeOf). The code itself
// and the server message are never logged, because both come from the response.
const LOG_BY_CODE = Object.freeze({
  SERVICE_UNAVAILABLE: "service unavailable (hidden for this role)",
  NOT_FOUND: "not found",
  VALIDATION_ERROR: "validation error",
  FORBIDDEN: "forbidden",
  UNAUTHORIZED: "unauthorized",
  JOB_CLOSED: "job closed",
  RATE_LIMITED: "rate limited",
});
const LOG_OTHER = "request failed";

export function inventoryLogReason(source) {
  const code = errorCodeOf(source);
  return (code && Object.prototype.hasOwnProperty.call(LOG_BY_CODE, code) && LOG_BY_CODE[code]) || LOG_OTHER;
}

function logFailure(action, source) {
  console.error(action, inventoryLogReason(source));
}
import { isNetworkError } from "@/utils/offlineCapture";
import { showToast } from "@/utils/toast";

// Offline-first (item 64): quantity edits and removals of EXISTING lines may be queued (the API takes an
// Idempotency-Key on PUT/DELETE line-items; PUT sets an absolute quantity). Adding lines stays online:
// it needs the catalog lookup and a server line id.
// offline: { isOnline, queueLineItemUpdate, queueLineItemRemove } from useOfflineSync (optional).
export function useJobInventory(jobId, offline = {}) {
  const [lineItems, setLineItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [scanningInventory, setScanningInventory] = useState(false);
  // #106 Low-2: ids of lines the server refused with 404 SERVICE_UNAVAILABLE on a change or removal.
  const [serverLockedIds, setServerLockedIds] = useState(() => new Set());
  const role = useAuthStore((s) => s.user?.role);
  // Same ids as serverLockedIds, readable synchronously: a request that started before the line was
  // locked still sees the lock when its network-error fallback runs (Security #62 N-1 follow-up).
  const serverLockedRef = useRef(new Set());

  const isLineLocked = useCallback(
    (line) => isHiddenLineLocked(line, role, serverLockedRef.current),
    [role, serverLockedIds],
  );

  const lockLine = (lineItemId) => {
    serverLockedRef.current.add(String(lineItemId));
    setServerLockedIds((prev) => {
      const next = new Set(prev);
      next.add(String(lineItemId));
      return next;
    });
  };

  // GET /v1/jobs/{jobId}/line-items
  const fetchLineItems = async () => {
    if (!jobId) return;
    try {
      setLoading(true);
      const response = await v1.listLineItems(jobId);
      if (!response.ok) {
        logFailure("Error fetching line items:", response);
        Alert.alert("Error", "Failed to load inventory items");
        return;
      }
      setLineItems(response.data.lineItems || []);
    } catch (error) {
      logFailure("Error fetching line items:", error);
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
        // Never show the server's message: log only a fixed string keyed on the error code (Security P1).
        logFailure("Error adding multiple inventory items:", response);
        Alert.alert("Error", "Failed to add inventory items");
        return false;
      }
      await fetchLineItems();
      return true;
    } catch (error) {
      logFailure("Error adding multiple inventory items:", error);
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
        // 404 is not found, not an error. SERVICE_UNAVAILABLE is used ONLY when the service is hidden
        // from the caller's role ("no longer available"). Any other 404 (NOT_FOUND, e.g. the job is
        // missing): generic copy. An archived or unknown service is a 422 (unknown_service) and gets
        // the generic "Failed to add service" error.
        if (response.status === 404) {
          Alert.alert(...serviceAdd404Alert(errorCodeOf(response)));
          return false;
        }
        throw response;
      }
      await fetchLineItems();
      return true;
    } catch (e) {
      logFailure("Error adding service line:", e);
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
          logFailure("Error adding inventory by barcode:", response);
          Alert.alert("Error", "Failed to add inventory item");
        }
        return false;
      }
      await fetchLineItems();
      showToast("Item added to job inventory");
      return true;
    } catch (error) {
      logFailure("Error adding inventory by barcode:", error);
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
        logFailure("Error adding inventory item:", response);
        Alert.alert("Error", "Failed to add inventory item");
        return false;
      }
      await fetchLineItems();
      return true;
    } catch (error) {
      logFailure("Error adding inventory item:", error);
      Alert.alert("Error", "Failed to add inventory item");
      return false;
    }
  };

  // A locked hidden-service line is never sent to the server; the user gets the fixed message.
  const refuseLocked = (lineItemId) => {
    const line = lineItems.find((item) => String(item.id) === String(lineItemId));
    if (line && isLineLocked(line)) {
      Alert.alert("Service Locked", HIDDEN_LINE_LOCKED_MESSAGE);
      return true;
    }
    if (!line && roleHidesFlaggedServices(role) && serverLockedRef.current.has(String(lineItemId))) {
      Alert.alert("Service Locked", HIDDEN_LINE_LOCKED_MESSAGE);
      return true;
    }
    return false;
  };

  // #106 Low-2: 404 SERVICE_UNAVAILABLE on a change/removal means the line's service is hidden from this
  // field role. Lock the line and show the fixed message, never the server's.
  const handleUnavailable = (response, lineItemId) => {
    if (!roleHidesFlaggedServices(role) || !isServiceUnavailableResponse(response)) return false;
    lockLine(lineItemId);
    Alert.alert("Service Locked", HIDDEN_LINE_LOCKED_MESSAGE);
    return true;
  };

  // PUT /v1/jobs/{jobId}/line-items with { lineItemId, quantity }
  const updateQuantity = async (lineItemId, newQuantity) => {
    if (!jobId || !lineItemId) return false;
    try {
      const lineItem = lineItems.find((item) => item.id === lineItemId);
      if (!lineItem) return false;
      if (refuseLocked(lineItemId)) return false;
      if (offline.isOnline === false && offline.queueLineItemUpdate) {
        return await queueQuantity(lineItem, newQuantity);
      }
      const response = await v1.updateLineItem(jobId, {
        lineItemId,
        quantity: newQuantity,
        description: lineItem.description,
      });
      if (!response.ok) {
        if (handleUnavailable(response, lineItemId)) return false;
        logFailure("Error updating quantity:", response);
        Alert.alert("Error", "Failed to update quantity");
        return false;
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
      if (isNetworkError(error) && offline.queueLineItemUpdate && lineItem && !isLineLocked(lineItem)) {
        return await queueQuantity(lineItem, newQuantity);
      }
      logFailure("Error updating quantity:", error);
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
    // A locked hidden-service line is never queued offline either.
    if (offline.isOnline === false && offline.queueLineItemRemove) {
      if (refuseLocked(lineItemId)) return false;
      return queueRemove(lineItemId);
    }
    try {
      if (refuseLocked(lineItemId)) return false;
      const response = await v1.deleteLineItem(jobId, lineItemId);
      if (!response.ok) {
        if (handleUnavailable(response, lineItemId)) return false;
        logFailure("Error removing item:", response);
        Alert.alert("Error", "Failed to remove item");
        return false;
      }
      setLineItems((prev) => prev.filter((item) => item.id !== lineItemId));
      return true;
    } catch (error) {
      if (isNetworkError(error) && offline.queueLineItemRemove) {
        if (refuseLocked(lineItemId)) return false; // locked hidden-service line: never queued
        return queueRemove(lineItemId);
      }
      logFailure("Error removing item:", error);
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
    serverLockedRef.current = new Set();
    setServerLockedIds(new Set());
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
    isLineLocked,
  };
}
