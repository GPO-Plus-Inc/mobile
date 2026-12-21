import { View, Text, TouchableOpacity } from "react-native";
import { PenTool } from "lucide-react-native";
import { hasImageUrl } from "@/components/MissingImage";
import { readCustomerReview, CUSTOMER_RATING_MAX } from "@/utils/customerReview";
import { BLEND } from "@/constants/brand";

export function SignatureSection({ signatures, onGetSignature, canCapture = true }) {
  return (
    <View
      style={{
        backgroundColor: "#fff",
        borderRadius: 12,
        padding: 16,
        marginBottom: 16,
        borderWidth: 2,
        borderColor: BLEND.alert,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 16,
        }}
      >
        <Text
          style={{
            fontSize: 16,
            fontWeight: "600",
            color: "#374151",
          }}
        >
          🖊️ Customer Signatures ({signatures.length})
        </Text>
        {canCapture && (
        <TouchableOpacity
          testID="signature-capture"
          onPress={onGetSignature}
          style={{
            flexDirection: "row",
            alignItems: "center",
            backgroundColor: BLEND.alert,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 8,
          }}
        >
          <PenTool size={16} color="#fff" />
          <Text
            style={{
              fontSize: 14,
              color: "#fff",
              marginLeft: 6,
              fontWeight: "600",
            }}
          >
            Get Signature
          </Text>
        </TouchableOpacity>
        )}
      </View>

      {signatures.length > 0 ? (
        signatures.map((signature) => (
          <View
            key={signature.id}
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingVertical: 12,
              borderBottomWidth: 1,
              borderBottomColor: "#F3F4F6",
            }}
          >
            <PenTool size={16} color={BLEND.primary} />
            <View style={{ marginLeft: 12, flex: 1 }}>
              <Text
                style={{
                  fontSize: 14,
                  fontWeight: "500",
                  color: "#374151",
                }}
              >
                {signature.signer_name}
              </Text>
              <Text style={{ fontSize: 12, color: "#6B7280", marginTop: 2 }}>
                {new Date(signature.signed_at).toLocaleDateString()} at{" "}
                {new Date(signature.signed_at).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </Text>
              {/* Optional Customer Review saved with this signature (shown when the API returns it). */}
              {(() => {
                const review = readCustomerReview(signature);
                if (review.rating === null && review.feedback === null) return null;
                return (
                  <View testID="signature-customer-review" style={{ marginTop: 6 }}>
                    {review.rating !== null && (
                      <Text
                        testID="signature-customer-rating"
                        accessibilityLabel={`Customer rating ${review.rating} of ${CUSTOMER_RATING_MAX} stars`}
                        style={{ fontSize: 13, color: "#F59E0B" }}
                      >
                        {"\u2605".repeat(review.rating)}
                        <Text style={{ color: "#D1D5DB" }}>
                          {"\u2606".repeat(CUSTOMER_RATING_MAX - review.rating)}
                        </Text>
                        <Text style={{ color: "#6B7280" }}>{`  ${review.rating}/${CUSTOMER_RATING_MAX}`}</Text>
                      </Text>
                    )}
                    {review.feedback !== null && (
                      <Text
                        testID="signature-customer-feedback"
                        style={{ fontSize: 12, color: "#4B5563", marginTop: 2, fontStyle: "italic" }}
                      >
                        {`“${review.feedback}”`}
                      </Text>
                    )}
                  </View>
                );
              })()}
              {!hasImageUrl(signature.signature_url) && (
                <Text
                  testID="signature-missing"
                  style={{ fontSize: 11, color: "#9CA3AF", marginTop: 2 }}
                >
                  Signature image unavailable
                </Text>
              )}
            </View>
            <View
              style={{
                backgroundColor: BLEND.primary,
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 4,
              }}
            >
              <Text style={{ fontSize: 10, color: "#fff", fontWeight: "500" }}>
                Signed
              </Text>
            </View>
          </View>
        ))
      ) : (
        <View
          style={{
            alignItems: "center",
            paddingVertical: 24,
            backgroundColor: "#F8FAFC",
            borderRadius: 8,
            marginBottom: 8,
          }}
        >
          <PenTool size={32} color={BLEND.alert} />
          <Text
            style={{
              fontSize: 16,
              color: BLEND.alert,
              fontWeight: "600",
              marginTop: 12,
              textAlign: "center",
            }}
          >
            No customer signatures yet
          </Text>
          <Text
            style={{
              fontSize: 14,
              color: "#6B7280",
              marginTop: 4,
              textAlign: "center",
            }}
          >
            {canCapture ? "Tap \"Get Signature\" to collect customer approval" : "No signatures yet"}
          </Text>
        </View>
      )}
    </View>
  );
}
