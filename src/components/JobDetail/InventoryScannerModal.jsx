import { useState, useRef, useEffect } from "react";
import { v1 } from "@/api/v1";
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  FlatList,
  ScrollView,
} from "react-native";
import {
  Scan,
  X,
  Bluetooth,
  Usb,
  Radio,
  Search,
  Package,
  Plus,
  Minus,
  ShoppingCart,
  Trash2,
  Check,
} from "lucide-react-native";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BLEND } from "@/constants/brand";
import { showToast } from "@/utils/toast";
import { ToastHost } from "@/components/Toast";

export function InventoryScannerModal({
  visible,
  onClose,
  onBarcodeScanned,
  onInventorySelected,
  onMultipleItemsAdded, // New callback for adding multiple items
  scanning = false,
}) {
  // MQA-18: Android draws this modal edge to edge, so a fixed 20dp bottom padding left the
  // "Add N Items to Job" button under the system navigation bar. Use the real bottom inset.
  const insets = useSafeAreaInsets();
  const footerPaddingBottom =
    Platform.OS === "ios" ? 34 : Math.max(insets.bottom, 16) + 12;

  const [barcodeInput, setBarcodeInput] = useState("");
  const [connectionStatus, setConnectionStatus] = useState("ready");
  const [manualEntry, setManualEntry] = useState(false);
  const [activeTab, setActiveTab] = useState("search"); // Default to search for better UX
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(null);

  // Shopping cart state
  const [cart, setCart] = useState([]); // Array of {item, quantity}
  const [showCart, setShowCart] = useState(false);
  const [addingToJob, setAddingToJob] = useState(false);

  const inputRef = useRef(null);
  const searchTimeout = useRef(null);

  // Calculate cart totals
  const cartItemCount = cart.reduce(
    (sum, cartItem) => sum + cartItem.quantity,
    0,
  );
  const cartTotal = cart.reduce(
    (sum, cartItem) =>
      sum + cartItem.quantity * (parseFloat(cartItem.item.unit_price) || 0),
    0,
  );

  useEffect(() => {
    if (visible && inputRef.current && activeTab === "scanner") {
      setTimeout(() => {
        inputRef.current?.focus();
      }, 100);
    }
  }, [visible, activeTab]);

  useEffect(() => {
    if (
      barcodeInput.length >= 8 &&
      /^[0-9]+$/.test(barcodeInput) &&
      activeTab === "scanner"
    ) {
      handleSubmitBarcode();
    }
  }, [barcodeInput, activeTab]);

  // Search inventory
  useEffect(() => {
    if (activeTab === "search" && searchQuery.length >= 2) {
      if (searchTimeout.current) {
        clearTimeout(searchTimeout.current);
      }

      searchTimeout.current = setTimeout(() => {
        searchInventory(searchQuery);
      }, 300);
    } else if (searchQuery.length < 2) {
      setSearchResults([]);
    }

    return () => {
      if (searchTimeout.current) {
        clearTimeout(searchTimeout.current);
      }
    };
  }, [searchQuery, activeTab]);

  const searchInventory = async (query) => {
    if (!query.trim()) {
      setSearchResults([]);
      return;
    }

    setSearchLoading(true);
    setSearchError(null);

    try {
      const response = await v1.searchInventory(query, 20);

      if (!response.ok) {
        if (response.status === 401) {
          throw new Error("Authentication required");
        }
        throw new Error(`Search failed: ${response.status}`);
      }

      setSearchResults(response.data.items || []);
    } catch (error) {
      console.error("Search error:", error);
      setSearchError(error.message || "Failed to search inventory");
      setSearchResults([]);
    } finally {
      setSearchLoading(false);
    }
  };

  const handleSubmitBarcode = async () => {
    if (!barcodeInput.trim()) return;

    try {
      // For barcode scanning, we'll add directly to cart instead of the job
      // First, lookup the item by barcode
      // GET /v1/inventory/barcode-lookup: 200 is the item, 404 is not found.
      const response = await v1.lookupBarcode(barcodeInput.trim());

      if (response.ok && response.data.item) {
        addToCart(response.data.item);
        setBarcodeInput("");
        if (!manualEntry) {
          inputRef.current?.focus();
        }
      } else if (response.status === 404) {
        Alert.alert(
          "Item Not Found",
          "No inventory item found with this barcode.",
        );
      } else {
        Alert.alert("Error", "Failed to lookup barcode. Please try again.");
      }
    } catch (error) {
      console.error("Error processing barcode:", error);
      Alert.alert("Error", "Failed to process barcode");
    }
  };

  // Add item to cart
  const addToCart = (item, quantity = 1) => {
    setCart((prevCart) => {
      const existingIndex = prevCart.findIndex(
        (cartItem) => cartItem.item.id === item.id,
      );

      if (existingIndex >= 0) {
        // Item already in cart, increase quantity
        const updated = [...prevCart];
        updated[existingIndex] = {
          ...updated[existingIndex],
          quantity: updated[existingIndex].quantity + quantity,
        };
        return updated;
      } else {
        // New item, add to cart
        return [...prevCart, { item, quantity }];
      }
    });
  };

  // Update quantity in cart
  const updateCartQuantity = (itemId, newQuantity) => {
    if (newQuantity <= 0) {
      removeFromCart(itemId);
      return;
    }

    setCart((prevCart) =>
      prevCart.map((cartItem) =>
        cartItem.item.id === itemId
          ? { ...cartItem, quantity: newQuantity }
          : cartItem,
      ),
    );
  };

  // Remove item from cart
  const removeFromCart = (itemId) => {
    setCart((prevCart) =>
      prevCart.filter((cartItem) => cartItem.item.id !== itemId),
    );
  };

  // Clear entire cart
  const clearCart = () => {
    setCart([]);
  };

  // Add all cart items to the job
  const handleAddAllToJob = async () => {
    if (cart.length === 0) return;

    setAddingToJob(true);
    try {
      // If we have a callback for multiple items, use it
      if (onMultipleItemsAdded) {
        const success = await onMultipleItemsAdded(cart);
        if (success) {
          clearCart();
          setShowCart(false);
          showToast(`Added ${cartItemCount} items to the job.`);
        }
      } else {
        // Fallback: add items one by one using the existing callback
        let successCount = 0;
        for (const cartItem of cart) {
          try {
            const success = await onInventorySelected(
              cartItem.item,
              cartItem.quantity,
            );
            if (success) successCount++;
          } catch (error) {
            console.error(`Failed to add ${cartItem.item.name}:`, error);
          }
        }

        if (successCount > 0) {
          clearCart();
          setShowCart(false);
          showToast(`Added ${successCount} of ${cart.length} items to the job.`);
        }
      }
    } catch (error) {
      console.error("Error adding items to job:", error);
      Alert.alert("Error", "Failed to add items to job. Please try again.");
    } finally {
      setAddingToJob(false);
    }
  };

  const handleClose = () => {
    if (cart.length > 0) {
      Alert.alert(
        "Unsaved Items",
        "You have items in your cart. Are you sure you want to close without adding them to the job?",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Close",
            style: "destructive",
            onPress: () => {
              clearCart();
              setBarcodeInput("");
              setManualEntry(false);
              setActiveTab("search");
              setSearchQuery("");
              setSearchResults([]);
              setShowCart(false);
              onClose();
            },
          },
        ],
      );
    } else {
      setBarcodeInput("");
      setManualEntry(false);
      setActiveTab("search");
      setSearchQuery("");
      setSearchResults([]);
      setShowCart(false);
      onClose();
    }
  };

  const handleTextChange = (text) => {
    setBarcodeInput(text);

    if (manualEntry) return;

    clearTimeout(inputRef.current?.timeout);
    inputRef.current.timeout = setTimeout(() => {
      if (text.length >= 8 && /^[0-9]+$/.test(text)) {
        handleSubmitBarcode();
      }
    }, 300);
  };

  const renderSearchResult = ({ item }) => {
    const inCart = cart.find((cartItem) => cartItem.item.id === item.id);

    return (
      <TouchableOpacity
        onPress={() => addToCart(item)}
        style={{
          backgroundColor: "white",
          padding: 16,
          marginBottom: 8,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: inCart ? BLEND.primary : "#E5E7EB",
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
              {item.name}
            </Text>

            {item.sku && (
              <Text style={{ fontSize: 14, color: "#6B7280", marginBottom: 4 }}>
                SKU: {item.sku}
              </Text>
            )}

            {item.description && (
              <Text
                style={{ fontSize: 14, color: "#6B7280", marginBottom: 8 }}
                numberOfLines={2}
              >
                {item.description}
              </Text>
            )}

            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text style={{ fontSize: 14, color: "#6B7280" }}>
                Stock: {Number.isInteger(item.quantity_on_hand) ? item.quantity_on_hand : "n/a"}
              </Text>
              {item.unit_price && (
                <Text
                  style={{ fontSize: 14, fontWeight: "600", color: "#111827" }}
                >
                  ${parseFloat(item.unit_price).toFixed(2)}
                </Text>
              )}
            </View>
          </View>

          <View style={{ marginLeft: 12, alignItems: "center" }}>
            {inCart ? (
              <View
                style={{
                  backgroundColor: BLEND.primary,
                  borderRadius: 20,
                  minWidth: 40,
                  height: 40,
                  justifyContent: "center",
                  alignItems: "center",
                  paddingHorizontal: 8,
                }}
              >
                <Text
                  style={{ color: "white", fontWeight: "600", fontSize: 14 }}
                >
                  {inCart.quantity}
                </Text>
              </View>
            ) : (
              <View
                style={{
                  backgroundColor: "#F3F4F6",
                  borderRadius: 20,
                  width: 40,
                  height: 40,
                  justifyContent: "center",
                  alignItems: "center",
                }}
              >
                <Plus size={20} color="#6B7280" />
              </View>
            )}
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  const renderCartItem = ({ item: cartItem }) => (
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
          alignItems: "center",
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
            {cartItem.item.name}
          </Text>
          {cartItem.item.sku && (
            <Text style={{ fontSize: 14, color: "#6B7280", marginBottom: 4 }}>
              SKU: {cartItem.item.sku}
            </Text>
          )}
          {cartItem.item.unit_price && (
            <Text style={{ fontSize: 14, color: "#6B7280" }}>
              ${parseFloat(cartItem.item.unit_price).toFixed(2)} each
            </Text>
          )}
        </View>

        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <TouchableOpacity
            onPress={() =>
              updateCartQuantity(cartItem.item.id, cartItem.quantity - 1)
            }
            style={{
              backgroundColor: "#F3F4F6",
              borderRadius: 16,
              width: 32,
              height: 32,
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <Minus size={16} color="#6B7280" />
          </TouchableOpacity>

          <Text
            style={{
              fontSize: 16,
              fontWeight: "600",
              color: "#111827",
              marginHorizontal: 12,
              minWidth: 24,
              textAlign: "center",
            }}
          >
            {cartItem.quantity}
          </Text>

          <TouchableOpacity
            onPress={() =>
              updateCartQuantity(cartItem.item.id, cartItem.quantity + 1)
            }
            style={{
              backgroundColor: BLEND.primary,
              borderRadius: 16,
              width: 32,
              height: 32,
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <Plus size={16} color="white" />
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => removeFromCart(cartItem.item.id)}
            style={{
              backgroundColor: "#FEE2E2",
              borderRadius: 16,
              width: 32,
              height: 32,
              justifyContent: "center",
              alignItems: "center",
              marginLeft: 8,
            }}
          >
            <Trash2 size={16} color="#DC2626" />
          </TouchableOpacity>
        </View>
      </View>

      {cartItem.item.unit_price && (
        <View
          style={{
            marginTop: 8,
            paddingTop: 8,
            borderTopWidth: 1,
            borderTopColor: "#F3F4F6",
            alignItems: "flex-end",
          }}
        >
          <Text style={{ fontSize: 14, fontWeight: "600", color: "#111827" }}>
            Total: $
            {(cartItem.quantity * parseFloat(cartItem.item.unit_price)).toFixed(
              2,
            )}
          </Text>
        </View>
      )}
    </View>
  );

  // Cart View
  if (showCart) {
    return (
      <Modal
        visible={visible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setShowCart(false)}
      >
        <StatusBar style="dark" />

        <View
          style={{
            flex: 1,
            backgroundColor: "#F9FAFB",
            paddingTop: Platform.OS === "ios" ? 60 : 40,
          }}
        >
          {/* Header */}
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              paddingHorizontal: 20,
              paddingBottom: 20,
              borderBottomWidth: 1,
              borderBottomColor: "#E5E7EB",
              backgroundColor: "white",
            }}
          >
            <TouchableOpacity
              onPress={() => setShowCart(false)}
              style={{
                flexDirection: "row",
                alignItems: "center",
              }}
            >
              <Text
                style={{ fontSize: 16, color: BLEND.primary, fontWeight: "600" }}
              >
                ← Back to Search
              </Text>
            </TouchableOpacity>

            <View style={{ alignItems: "center" }}>
              <Text
                style={{
                  fontSize: 24,
                  fontWeight: "bold",
                  color: "#111827",
                }}
              >
                Cart ({cartItemCount})
              </Text>
              {cartTotal > 0 && (
                <Text
                  style={{
                    fontSize: 14,
                    color: "#6B7280",
                    marginTop: 4,
                  }}
                >
                  Total: ${cartTotal.toFixed(2)}
                </Text>
              )}
            </View>

            <TouchableOpacity
              onPress={clearCart}
              disabled={cart.length === 0}
              style={{ opacity: cart.length === 0 ? 0.5 : 1 }}
            >
              <Text
                style={{ fontSize: 16, color: "#DC2626", fontWeight: "600" }}
              >
                Clear
              </Text>
            </TouchableOpacity>
          </View>

          {cart.length === 0 ? (
            <View
              style={{
                flex: 1,
                justifyContent: "center",
                alignItems: "center",
              }}
            >
              <ShoppingCart size={48} color="#9CA3AF" />
              <Text
                style={{
                  fontSize: 18,
                  color: "#6B7280",
                  marginTop: 16,
                  textAlign: "center",
                }}
              >
                Your cart is empty
              </Text>
              <Text
                style={{
                  fontSize: 14,
                  color: "#9CA3AF",
                  marginTop: 4,
                  textAlign: "center",
                }}
              >
                Add items to your cart to get started
              </Text>
            </View>
          ) : (
            <>
              <FlatList
                data={cart}
                renderItem={renderCartItem}
                keyExtractor={(cartItem) => cartItem.item.id.toString()}
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: 20, paddingBottom: 100 }}
                showsVerticalScrollIndicator={false}
              />

              {/* Add to Job Button */}
              <View
                style={{
                  position: "absolute",
                  bottom: 0,
                  left: 0,
                  right: 0,
                  backgroundColor: "white",
                  paddingHorizontal: 20,
                  paddingTop: 16,
                  paddingBottom: footerPaddingBottom,
                  borderTopWidth: 1,
                  borderTopColor: "#E5E7EB",
                }}
              >
                <TouchableOpacity
                  onPress={handleAddAllToJob}
                  disabled={addingToJob || cart.length === 0}
                  style={{
                    backgroundColor:
                      addingToJob || cart.length === 0 ? "#9CA3AF" : BLEND.primary,
                    paddingVertical: 16,
                    paddingHorizontal: 24,
                    borderRadius: 12,
                    flexDirection: "row",
                    justifyContent: "center",
                    alignItems: "center",
                  }}
                >
                  {addingToJob ? (
                    <ActivityIndicator size="small" color="white" />
                  ) : (
                    <>
                      <Check size={20} color="white" />
                      <Text
                        style={{
                          color: "white",
                          fontSize: 16,
                          fontWeight: "600",
                          marginLeft: 8,
                        }}
                      >
                        Add {cartItemCount} Items to Job
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>
        <ToastHost bottomOffset={32} />
      </Modal>
    );
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={handleClose}
    >
      <StatusBar style="dark" />

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <View
          style={{
            flex: 1,
            backgroundColor: "#F9FAFB",
            paddingTop: Platform.OS === "ios" ? 60 : 40,
          }}
        >
          {/* Header */}
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              paddingHorizontal: 20,
              paddingBottom: 20,
              borderBottomWidth: 1,
              borderBottomColor: "#E5E7EB",
              backgroundColor: "white",
            }}
          >
            <View>
              <Text
                style={{
                  fontSize: 24,
                  fontWeight: "bold",
                  color: "#111827",
                }}
              >
                Add Inventory
              </Text>
              <Text
                style={{
                  fontSize: 14,
                  color: "#6B7280",
                  marginTop: 4,
                }}
              >
                Search and add multiple items to your cart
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
              <X size={18} color="#374151" />
            </TouchableOpacity>
          </View>

          {/* Tab Navigation */}
          <View
            style={{
              flexDirection: "row",
              backgroundColor: "white",
              marginHorizontal: 20,
              marginTop: 20,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: "#E5E7EB",
            }}
          >
            <TouchableOpacity
              onPress={() => setActiveTab("search")}
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                paddingVertical: 12,
                paddingHorizontal: 16,
                borderRadius: 12,
                backgroundColor:
                  activeTab === "search" ? BLEND.primary : "transparent",
              }}
            >
              <Search
                size={18}
                color={activeTab === "search" ? "white" : "#6B7280"}
              />
              <Text
                style={{
                  marginLeft: 8,
                  fontSize: 14,
                  fontWeight: "600",
                  color: activeTab === "search" ? "white" : "#6B7280",
                }}
              >
                Search
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() => setActiveTab("scanner")}
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                paddingVertical: 12,
                paddingHorizontal: 16,
                borderRadius: 12,
                backgroundColor:
                  activeTab === "scanner" ? BLEND.primary : "transparent",
              }}
            >
              <Scan
                size={18}
                color={activeTab === "scanner" ? "white" : "#6B7280"}
              />
              <Text
                style={{
                  marginLeft: 8,
                  fontSize: 14,
                  fontWeight: "600",
                  color: activeTab === "scanner" ? "white" : "#6B7280",
                }}
              >
                Scanner
              </Text>
            </TouchableOpacity>
          </View>

          {/* Search Tab Content */}
          {activeTab === "search" && (
            <View
              style={{
                backgroundColor: "white",
                marginHorizontal: 20,
                marginTop: 16,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: "#E5E7EB",
                flex: 1,
              }}
            >
              {/* Search Input */}
              <View
                style={{
                  padding: 20,
                  borderBottomWidth: 1,
                  borderBottomColor: "#E5E7EB",
                }}
              >
                <Text
                  style={{
                    fontSize: 16,
                    fontWeight: "600",
                    color: "#374151",
                    marginBottom: 12,
                  }}
                >
                  Search Inventory Database
                </Text>

                <View style={{ flexDirection: "row", alignItems: "center" }}>
                  <Search
                    size={20}
                    color="#6B7280"
                    style={{ position: "absolute", left: 12, zIndex: 1 }}
                  />
                  <TextInput
                    style={{
                      flex: 1,
                      borderWidth: 2,
                      borderColor: "#E5E7EB",
                      borderRadius: 12,
                      paddingLeft: 40,
                      paddingRight: 16,
                      paddingVertical: 12,
                      fontSize: 16,
                      backgroundColor: "#FAFBFC",
                    }}
                    placeholder="Search by name, SKU, or description"
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    autoCapitalize="none"
                    autoCorrect={false}
                    clearButtonMode="while-editing"
                  />
                </View>

                {searchError && (
                  <Text
                    style={{ color: "#EF4444", fontSize: 14, marginTop: 8 }}
                  >
                    {searchError}
                  </Text>
                )}
              </View>

              {/* Search Results */}
              <View style={{ flex: 1, padding: 20 }}>
                {searchLoading ? (
                  <View style={{ alignItems: "center", marginTop: 40 }}>
                    <ActivityIndicator size="large" color={BLEND.primary} />
                    <Text style={{ marginTop: 12, color: "#6B7280" }}>
                      Searching...
                    </Text>
                  </View>
                ) : searchQuery.length >= 2 && searchResults.length === 0 ? (
                  <View style={{ alignItems: "center", marginTop: 40 }}>
                    <Package size={32} color="#9CA3AF" />
                    <Text
                      style={{
                        fontSize: 16,
                        color: "#6B7280",
                        marginTop: 12,
                        textAlign: "center",
                      }}
                    >
                      No items found
                    </Text>
                    <Text
                      style={{
                        fontSize: 14,
                        color: "#9CA3AF",
                        marginTop: 4,
                        textAlign: "center",
                      }}
                    >
                      Try a different search term
                    </Text>
                  </View>
                ) : searchQuery.length < 2 ? (
                  <View style={{ alignItems: "center", marginTop: 40 }}>
                    <Search size={32} color="#9CA3AF" />
                    <Text
                      style={{
                        fontSize: 16,
                        color: "#6B7280",
                        marginTop: 12,
                        textAlign: "center",
                      }}
                    >
                      Enter at least 2 characters to search
                    </Text>
                  </View>
                ) : (
                  <FlatList
                    data={searchResults}
                    renderItem={renderSearchResult}
                    keyExtractor={(item) => item.id.toString()}
                    showsVerticalScrollIndicator={false}
                    contentContainerStyle={{
                      paddingBottom: cart.length > 0 ? 100 : 20,
                    }}
                  />
                )}
              </View>
            </View>
          )}

          {/* Scanner Tab Content */}
          {activeTab === "scanner" && (
            <>
              {/* Connection Status */}
              <View
                style={{
                  backgroundColor: "white",
                  marginHorizontal: 20,
                  marginTop: 16,
                  padding: 16,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                }}
              >
                <Text
                  style={{
                    fontSize: 16,
                    fontWeight: "600",
                    color: "#374151",
                    marginBottom: 12,
                  }}
                >
                  Scanner Connection
                </Text>

                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                  }}
                >
                  <View style={{ alignItems: "center", flex: 1 }}>
                    <Bluetooth size={24} color={BLEND.primary} />
                    <Text
                      style={{ fontSize: 12, color: "#6B7280", marginTop: 4 }}
                    >
                      Bluetooth
                    </Text>
                  </View>

                  <View style={{ alignItems: "center", flex: 1 }}>
                    <Radio size={24} color={BLEND.primary} />
                    <Text
                      style={{ fontSize: 12, color: "#6B7280", marginTop: 4 }}
                    >
                      2.4G Wireless
                    </Text>
                  </View>

                  <View style={{ alignItems: "center", flex: 1 }}>
                    <Usb size={24} color={BLEND.primary} />
                    <Text
                      style={{ fontSize: 12, color: "#6B7280", marginTop: 4 }}
                    >
                      USB Wired
                    </Text>
                  </View>
                </View>
              </View>

              {/* Scanner Input */}
              <View
                style={{
                  backgroundColor: "white",
                  marginHorizontal: 20,
                  marginTop: 16,
                  padding: 20,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  flex: 1,
                }}
              >
                <View
                  style={{
                    alignItems: "center",
                    marginBottom: 24,
                  }}
                >
                  <Scan size={48} color={BLEND.primary} />
                  <Text
                    style={{
                      fontSize: 18,
                      fontWeight: "600",
                      color: "#111827",
                      marginTop: 16,
                      textAlign: "center",
                    }}
                  >
                    Ready to Scan
                  </Text>
                  <Text
                    style={{
                      fontSize: 14,
                      color: "#6B7280",
                      marginTop: 8,
                      textAlign: "center",
                    }}
                  >
                    Items will be added to your cart automatically
                  </Text>
                </View>

                {/* Input Field */}
                <View style={{ marginBottom: 20 }}>
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: "600",
                      color: "#374151",
                      marginBottom: 8,
                    }}
                  >
                    Barcode Input
                  </Text>

                  <TextInput
                    ref={inputRef}
                    style={{
                      borderWidth: 2,
                      borderColor: scanning ? BLEND.primary : "#E5E7EB",
                      borderRadius: 12,
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                      fontSize: 16,
                      backgroundColor: "#FAFBFC",
                      fontFamily: "monospace",
                    }}
                    placeholder="Barcode will appear here"
                    value={barcodeInput}
                    onChangeText={handleTextChange}
                    autoCapitalize="none"
                    autoCorrect={false}
                    clearButtonMode="while-editing"
                    selectTextOnFocus={true}
                    editable={!scanning}
                  />
                </View>

                {/* Manual Entry Toggle */}
                <TouchableOpacity
                  onPress={() => setManualEntry(!manualEntry)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    paddingVertical: 12,
                    borderRadius: 8,
                    backgroundColor: "#F3F4F6",
                  }}
                >
                  <Text
                    style={{
                      fontSize: 14,
                      color: "#374151",
                      fontWeight: "500",
                    }}
                  >
                    {manualEntry
                      ? "Switch to Scanner Mode"
                      : "Switch to Manual Entry"}
                  </Text>
                </TouchableOpacity>

                {/* Manual Submit Button */}
                {manualEntry && barcodeInput.trim() && (
                  <TouchableOpacity
                    onPress={handleSubmitBarcode}
                    disabled={scanning}
                    style={{
                      backgroundColor: scanning ? "#9CA3AF" : BLEND.primary,
                      paddingVertical: 14,
                      paddingHorizontal: 24,
                      borderRadius: 12,
                      marginTop: 16,
                      flexDirection: "row",
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                  >
                    {scanning ? (
                      <ActivityIndicator size="small" color="white" />
                    ) : (
                      <Text
                        style={{
                          color: "white",
                          fontSize: 16,
                          fontWeight: "600",
                        }}
                      >
                        Add to Cart
                      </Text>
                    )}
                  </TouchableOpacity>
                )}
              </View>

              {/* Instructions */}
              <View
                style={{
                  backgroundColor: "#FEF3C7",
                  marginHorizontal: 20,
                  marginTop: 16,
                  marginBottom: 20,
                  padding: 16,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: "#FDE68A",
                }}
              >
                <Text
                  style={{
                    fontSize: 14,
                    fontWeight: "600",
                    color: "#92400E",
                    marginBottom: 8,
                  }}
                >
                  HW0010 Scanner Tips:
                </Text>
                <Text
                  style={{
                    fontSize: 12,
                    color: "#92400E",
                    lineHeight: 16,
                  }}
                >
                  • Scanned items are automatically added to your cart{"\n"}•
                  Scanner works with Bluetooth, 2.4G wireless, or USB{"\n"}•
                  Supports 1D/2D barcodes, QR codes, and damaged codes{"\n"}•
                  Storage mode: Can store 50,000 scans for batch upload
                </Text>
              </View>
            </>
          )}

          {/* Cart Summary Bar */}
          {cart.length > 0 && (
            <View
              style={{
                position: "absolute",
                bottom: 0,
                left: 0,
                right: 0,
                backgroundColor: "white",
                paddingHorizontal: 20,
                paddingTop: 16,
                paddingBottom: footerPaddingBottom,
                borderTopWidth: 1,
                borderTopColor: "#E5E7EB",
              }}
            >
              <TouchableOpacity
                onPress={() => setShowCart(true)}
                style={{
                  backgroundColor: BLEND.primary,
                  paddingVertical: 16,
                  paddingHorizontal: 24,
                  borderRadius: 12,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center" }}>
                  <ShoppingCart size={20} color="white" />
                  <Text
                    style={{
                      color: "white",
                      fontSize: 16,
                      fontWeight: "600",
                      marginLeft: 8,
                    }}
                  >
                    View Cart ({cartItemCount})
                  </Text>
                </View>
                {cartTotal > 0 && (
                  <Text
                    style={{
                      color: "white",
                      fontSize: 16,
                      fontWeight: "600",
                    }}
                  >
                    ${cartTotal.toFixed(2)}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          )}
        </View>
      </KeyboardAvoidingView>
      <ToastHost bottomOffset={32} />
    </Modal>
  );
}
