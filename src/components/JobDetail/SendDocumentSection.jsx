import { View, Text, TouchableOpacity } from "react-native";
import { canOfferSendDocument } from "@/utils/sendDocument";

// Card on a COMPLETED job with the "Email report" action. Renders nothing unless the role may send
// (caps.sendDocument) and the job is completed (the API answers 404 for any other job).
export function SendDocumentSection({ caps, job, onPress }) {
  if (!canOfferSendDocument(caps, job)) return null;
  return (
    <View style={{ backgroundColor: "#fff", borderRadius: 12, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: "#E5E7EB" }}>
      <Text style={{ fontSize: 16, fontWeight: "600", color: "#374151", marginBottom: 4 }}>Service report</Text>
      <Text style={{ fontSize: 13, color: "#6B7280", marginBottom: 12 }}>Email the PDF service report for this job.</Text>
      <TouchableOpacity
        testID="send-document-open"
        onPress={onPress}
        accessibilityRole="button"
        style={{ backgroundColor: "#2563EB", paddingVertical: 12, borderRadius: 8, alignItems: "center" }}
      >
        <Text style={{ color: "#fff", fontSize: 15, fontWeight: "600" }}>Email report</Text>
      </TouchableOpacity>
    </View>
  );
}
