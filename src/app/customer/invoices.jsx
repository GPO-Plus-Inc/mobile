import {
  View,
  Text,
  ActivityIndicator,
  ScrollView,
  TouchableOpacity,
  Modal,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useAuth } from "@/utils/auth/useAuth";
import { useQuery } from "@tanstack/react-query";
import { useState, useCallback, useMemo } from "react";
import { WebView } from "react-native-webview";
import * as Linking from "expo-linking";
import { useLocalSearchParams } from "expo-router";
import useBranding from "@/utils/useBranding";

export default function CustomerInvoices() {
  const insets = useSafeAreaInsets();
  const { auth, isReady, signIn } = useAuth();
  const { demo: demoParam } = useLocalSearchParams();
  const demo = useMemo(
    () =>
      String(demoParam || "") === "1" ||
      String(demoParam || "").toLowerCase() === "true",
    [demoParam],
  );
  const { accent } = useBranding();
  const [checkoutUrl, setCheckoutUrl] = useState(null);
  const [pdfUrl, setPdfUrl] = useState(null); // new: view pdf modal
  const [isDemoCheckout, setIsDemoCheckout] = useState(false);
  const [demoInvoice, setDemoInvoice] = useState(null);
  const [showDemoSuccess, setShowDemoSuccess] = useState(false);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["customer-invoices"],
    queryFn: async () => {
      const res = await fetch("/api/customer/invoices");
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to load invoices");
      return j;
    },
    enabled: !!auth && !demo,
  });

  const startCheckout = useCallback(async (invoiceId, invoicesList, isDemo) => {
    if (isDemo) {
      const inv = (invoicesList || []).find(
        (x) => String(x.id) === String(invoiceId),
      );
      setDemoInvoice(inv || null);
      setIsDemoCheckout(true);
      setShowDemoSuccess(false);
      return;
    }
    try {
      const res = await fetch(`/api/customer/invoices/${invoiceId}/pay`, {
        method: "POST",
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to start checkout");
      setCheckoutUrl(j.checkout_url);
    } catch (e) {
      console.error(e);
    }
  }, []);

  const openPdf = useCallback(
    (invoiceId) => {
      if (demo) return; // disabled in demo
      setPdfUrl(`/api/invoices/${invoiceId}/pdf`);
    },
    [demo],
  );

  const downloadPdf = useCallback(
    (invoiceId) => {
      if (demo) return; // disabled in demo
      const baseUrl =
        process.env.EXPO_PUBLIC_BASE_URL ||
        process.env.EXPO_PUBLIC_PROXY_BASE_URL ||
        "";
      const url = `${baseUrl}/api/invoices/${invoiceId}/pdf?download=1`;
      if (url)
        Linking.openURL(url).catch((e) => console.error("OpenURL error", e));
    },
    [demo],
  );

  const handleNavChange = (navState) => {
    const url = navState?.url || "";
    if (
      url.includes("/customer/checkout-success") ||
      url.includes("/customer/checkout-cancel")
    ) {
      setCheckoutUrl(null);
      refetch();
    }
  };

  const demoCheckoutHtml = useMemo(() => {
    const num = demoInvoice?.invoice_number || "INV-XXXX";
    const total = Number(demoInvoice?.total || 0).toFixed(2);
    const client = demoInvoice?.client_name || "Acme HQ";
    return `<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"/><title>Sample Checkout</title><style>body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;margin:0;background:#f9fafb}.bar{padding:16px;background:#111827;color:#fff;font-weight:700}.wrap{padding:16px}.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:16px}.row{display:flex;justify-content:space-between;margin-bottom:8px}.label{color:#6b7280}.val{color:#111827;font-weight:600}.pill{display:inline-block;padding:8px 12px;border-radius:999px;border:1px solid #e5e7eb;color:#6b7280}.disabled{opacity:.6}.mt{margin-top:14px}</style></head><body><div class=\"bar\">Demo • Read‑only Checkout</div><div class=\"wrap\"><div class=\"card\"><div class=\"row\"><div class=\"label\">Invoice</div><div class=\"val\">${num}</div></div><div class=\"row\"><div class=\"label\">Service Location</div><div class=\"val\">${client}</div></div><div class=\"row\"><div class=\"label\">Amount Due</div><div class=\"val\">$${total}</div></div><div class=\"mt\"><div class=\"label\">Payment Method</div><div class=\"pill disabled\">•••• •••• •••• 4242 (disabled in demo)</div></div><div class=\"mt\"><div class=\"pill disabled\">Pay Now (disabled in demo)</div></div></div></div></body></html>`;
  }, [demoInvoice]);

  const demoSuccessHtml = useMemo(() => {
    const num = demoInvoice?.invoice_number || "INV-XXXX";
    const total = Number(demoInvoice?.total || 0).toFixed(2);
    const client = demoInvoice?.client_name || "Acme HQ";
    return `<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"/><title>Paid Receipt</title><style>body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;margin:0;background:#f9fafb}.bar{padding:16px;background:#065F46;color:#fff;font-weight:700}.wrap{padding:16px}.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:16px}.row{display:flex;justify-content:space-between;margin-bottom:8px}.label{color:#6b7280}.val{color:#111827;font-weight:600}.pill{display:inline-block;padding:8px 12px;border-radius:999px;border:1px solid #10B981;color:#065F46;background:#ECFDF5}.mt{margin-top:14px}</style></head><body><div class=\"bar\">Payment Successful</div><div class=\"wrap\"><div class=\"card\"><div class=\"row\"><div class=\"label\">Invoice</div><div class=\"val\">${num}</div></div><div class=\"row\"><div class=\"label\">Service Location</div><div class=\"val\">${client}</div></div><div class=\"row\"><div class=\"label\">Paid</div><div class=\"val\">$${total}</div></div><div class=\"mt\"><div class=\"pill\">Paid • Demo</div></div></div></div></body></html>`;
  }, [demoInvoice]);

  if (!isReady) return null;
  if (!auth && !demo) {
    return (
      <View
        style={{
          flex: 1,
          paddingTop: insets.top,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <StatusBar style="dark" />
        <TouchableOpacity
          onPress={() => signIn()}
          style={{
            backgroundColor: accent,
            paddingHorizontal: 24,
            paddingVertical: 12,
            borderRadius: 10,
          }}
        >
          <Text style={{ color: "#fff", fontWeight: "600" }}>Sign In</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const invoices = demo
    ? [
        {
          id: 1001,
          invoice_number: "INV-1001",
          total: 249.5,
          status: "unpaid",
          client_name: "Acme HQ",
        },
        {
          id: 1002,
          invoice_number: "INV-1002",
          total: 89.0,
          status: "unpaid",
          client_name: "Acme HQ",
        },
        {
          id: 1003,
          invoice_number: "INV-1003",
          total: 0,
          status: "paid",
          client_name: "Acme HQ",
        },
      ]
    : data?.invoices || [];

  const authHeader =
    auth?.token || auth?.jwt
      ? { Authorization: `Bearer ${auth.token || auth.jwt}` }
      : undefined;

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top, padding: 16 }}
      >
        <StatusBar style="dark" />
        <Text style={{ fontSize: 20, fontWeight: "700", marginBottom: 12 }}>
          Invoices{demo ? " • Demo" : ""}
        </Text>
        {isLoading && !demo ? (
          <ActivityIndicator />
        ) : error && !demo ? (
          <Text style={{ color: "#B91C1C" }}>Failed to load</Text>
        ) : invoices.length === 0 ? (
          <Text style={{ color: "#6B7280" }}>No invoices yet.</Text>
        ) : (
          invoices.map((inv) => (
            <View
              key={inv.id}
              style={{
                borderWidth: 1,
                borderColor: "#E5E7EB",
                borderRadius: 10,
                padding: 12,
                marginBottom: 10,
              }}
            >
              <Text style={{ fontWeight: "600", marginBottom: 4 }}>
                {inv.invoice_number}
              </Text>
              <Text style={{ color: "#6B7280", marginBottom: 8 }}>
                Total ${Number(inv.total || 0).toFixed(2)}
                {inv.client_name ? ` · ${inv.client_name}` : ""}
              </Text>
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <TouchableOpacity
                  onPress={() => startCheckout(inv.id, invoices, demo)}
                  style={{
                    backgroundColor: accent,
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderRadius: 10,
                    marginRight: 8,
                  }}
                >
                  <Text style={{ color: "#fff", fontWeight: "600" }}>
                    Pay Now{demo ? " (demo)" : ""}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  disabled={demo}
                  onPress={() => openPdf(inv.id)}
                  style={{
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderRadius: 10,
                    marginRight: 8,
                    opacity: demo ? 0.6 : 1,
                  }}
                >
                  <Text style={{ color: "#111827", fontWeight: "600" }}>
                    View PDF
                  </Text>
                </TouchableOpacity>
                {/* NEW: Download button */}
                <TouchableOpacity
                  disabled={demo}
                  onPress={() => downloadPdf(inv.id)}
                  style={{
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderRadius: 10,
                    opacity: demo ? 0.6 : 1,
                  }}
                >
                  <Text style={{ color: "#111827", fontWeight: "600" }}>
                    Download PDF
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          ))
        )}
      </ScrollView>

      {/* Checkout modal */}
      <Modal
        visible={!!checkoutUrl || isDemoCheckout}
        animationType="slide"
        onRequestClose={() => {
          setCheckoutUrl(null);
          setIsDemoCheckout(false);
          setDemoInvoice(null);
          setShowDemoSuccess(false);
        }}
      >
        <View
          style={{ flex: 1, paddingTop: insets.top, backgroundColor: "#fff" }}
        >
          <View
            style={{
              padding: 12,
              borderBottomWidth: 1,
              borderColor: "#E5E7EB",
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <Text style={{ fontSize: 16, fontWeight: "700" }}>Checkout</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {isDemoCheckout ? (
                <TouchableOpacity
                  onPress={() => setShowDemoSuccess((v) => !v)}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderWidth: 1,
                    borderColor: "#E5E7EB",
                    borderRadius: 8,
                    marginRight: 8,
                  }}
                >
                  <Text>
                    {showDemoSuccess ? "Show Checkout" : "Success Preview"}
                  </Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                onPress={() => {
                  setCheckoutUrl(null);
                  setIsDemoCheckout(false);
                  setDemoInvoice(null);
                  setShowDemoSuccess(false);
                }}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  borderWidth: 1,
                  borderColor: "#E5E7EB",
                  borderRadius: 8,
                }}
              >
                <Text>Close</Text>
              </TouchableOpacity>
            </View>
          </View>
          {isDemoCheckout ? (
            <WebView
              originWhitelist={["*"]}
              source={{
                html: showDemoSuccess ? demoSuccessHtml : demoCheckoutHtml,
              }}
            />
          ) : checkoutUrl ? (
            <WebView
              source={{ uri: checkoutUrl }}
              onNavigationStateChange={handleNavChange}
            />
          ) : null}
        </View>
      </Modal>

      {/* PDF modal */}
      <Modal
        visible={!!pdfUrl}
        animationType="slide"
        onRequestClose={() => setPdfUrl(null)}
      >
        <View
          style={{ flex: 1, paddingTop: insets.top, backgroundColor: "#fff" }}
        >
          <View
            style={{
              padding: 12,
              borderBottomWidth: 1,
              borderColor: "#E5E7EB",
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <Text style={{ fontSize: 16, fontWeight: "700" }}>Invoice PDF</Text>
            <TouchableOpacity
              onPress={() => setPdfUrl(null)}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderWidth: 1,
                borderColor: "#E5E7EB",
                borderRadius: 8,
              }}
            >
              <Text>Close</Text>
            </TouchableOpacity>
          </View>
          {pdfUrl ? (
            <WebView
              sharedCookiesEnabled
              source={{ uri: pdfUrl, headers: authHeader }}
              style={{ flex: 1 }}
            />
          ) : null}
        </View>
      </Modal>
    </View>
  );
}
