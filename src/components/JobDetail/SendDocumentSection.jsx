import { View, Text, TouchableOpacity, ActivityIndicator } from "react-native";
import { Download, Mail, Printer } from "lucide-react-native";
import { canOfferSendDocument } from "@/utils/sendDocument";
import { BLEND } from "@/constants/brand";

// Card on a COMPLETED job with "Email report", "Download PDF", and "Print" actions.
// Renders nothing unless the role may send (caps.sendDocument) and the job is completed.
export function SendDocumentSection({
  caps,
  job,
  onPress,
  onDownloadPdf,
  onPrintPdf,
  pdfBusy = null,
  pdfStatus = null,
}) {
  if (!canOfferSendDocument(caps, job)) return null;
  const busy = pdfBusy === "download" || pdfBusy === "print";

  return (
    <View style={{ backgroundColor: "#fff", borderRadius: 12, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: "#E5E7EB" }}>
      <Text style={{ fontSize: 16, fontWeight: "600", color: "#374151", marginBottom: 4 }}>Service report</Text>
      <Text style={{ fontSize: 13, color: "#6B7280", marginBottom: 12 }}>
        Email, download, or print the PDF service report for this job.
      </Text>

      <TouchableOpacity
        testID="send-document-open"
        onPress={onPress}
        disabled={busy}
        accessibilityRole="button"
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: BLEND.primary,
          paddingVertical: 12,
          borderRadius: 8,
          gap: 8,
        }}
      >
        <Mail size={16} color="#fff" />
        <Text style={{ color: "#fff", fontSize: 15, fontWeight: "600" }}>Email report</Text>
      </TouchableOpacity>

      {(onDownloadPdf || onPrintPdf) && (
        <View style={{ flexDirection: "row", gap: 10, marginTop: 10 }}>
          {onDownloadPdf && (
            <TouchableOpacity
              testID="service-report-download-pdf"
              onPress={onDownloadPdf}
              disabled={busy}
              accessibilityRole="button"
              accessibilityState={{ disabled: busy, busy: pdfBusy === "download" }}
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: busy ? "#E5E7EB" : "#F3F4F6",
                borderWidth: 1,
                borderColor: "#D1D5DB",
                paddingVertical: 11,
                borderRadius: 8,
                gap: 6,
              }}
            >
              {pdfBusy === "download" ? (
                <ActivityIndicator size="small" color="#374151" />
              ) : (
                <>
                  <Download size={16} color="#1F2937" />
                  <Text style={{ color: "#1F2937", fontSize: 14, fontWeight: "600" }}>
                    Download PDF
                  </Text>
                </>
              )}
            </TouchableOpacity>
          )}

          {onPrintPdf && (
            <TouchableOpacity
              testID="service-report-print-pdf"
              onPress={onPrintPdf}
              disabled={busy}
              accessibilityRole="button"
              accessibilityState={{ disabled: busy, busy: pdfBusy === "print" }}
              style={{
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: busy ? "#E5E7EB" : "#F3F4F6",
                borderWidth: 1,
                borderColor: "#D1D5DB",
                paddingVertical: 11,
                borderRadius: 8,
                gap: 6,
              }}
            >
              {pdfBusy === "print" ? (
                <ActivityIndicator size="small" color="#374151" />
              ) : (
                <>
                  <Printer size={16} color="#1F2937" />
                  <Text style={{ color: "#1F2937", fontSize: 14, fontWeight: "600" }}>
                    Print
                  </Text>
                </>
              )}
            </TouchableOpacity>
          )}
        </View>
      )}

      {pdfStatus && pdfStatus.message ? (
        <Text
          testID="service-report-pdf-status"
          accessibilityRole="alert"
          style={{
            fontSize: 13,
            marginTop: 10,
            color: pdfStatus.kind === "error" ? "#B91C1C" : BLEND.primary,
          }}
        >
          {pdfStatus.message}
        </Text>
      ) : null}
    </View>
  );
}
