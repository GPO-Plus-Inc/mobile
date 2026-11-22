import { View, Text } from "react-native";
import { ImageOff } from "lucide-react-native";

// Contract v1.2.6: Attachment.file_url and Signature.signature_url can be null
// when one stored file is unreadable. Show this instead of an Image.
export function hasImageUrl(url) {
  return typeof url === "string" && url.trim().length > 0;
}

export default function MissingImage({
  width = 80,
  height = 80,
  label = "Image unavailable",
  style,
  testID,
}) {
  return (
    <View
      testID={testID}
      accessibilityLabel={label}
      style={[
        {
          width,
          height,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: "#E5E7EB",
          backgroundColor: "#F9FAFB",
          alignItems: "center",
          justifyContent: "center",
          marginRight: 8,
        },
        style,
      ]}
    >
      <ImageOff size={20} color="#9CA3AF" />
      <Text style={{ fontSize: 10, color: "#9CA3AF", marginTop: 4 }}>
        {label}
      </Text>
    </View>
  );
}
