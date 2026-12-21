import { View, Text } from "react-native";
import useBranding from "@/utils/useBranding";
import { BLEND, FONT_FAMILY } from "@/constants/brand";
import { headerColor } from "@/theme/brand";
import { useBrandFont } from "@/theme/fonts";
import { BrandMark } from "@/components/BrandMark";

export function Header({ userName, insets }) {
  // GRO-58 Blend: dark #1F2937 header (org header_color still wins) with the PRISM+ mark.
  const { header } = useBranding();
  const heading = useBrandFont(FONT_FAMILY.headingBold);
  const body = useBrandFont(FONT_FAMILY.body);
  return (
    <View
      style={{
        backgroundColor: headerColor(header),
        paddingTop: insets.top,
        paddingBottom: 16,
        paddingHorizontal: 20,
      }}
    >
      <View style={{ marginTop: 16 }}>
        <BrandMark size={18} />
        <Text style={[{ fontSize: 12, color: BLEND.onHeaderMuted, marginTop: 10 }, body]}>Welcome back</Text>
        <Text
          style={[{
            fontSize: 24,
            fontWeight: "bold",
            color: BLEND.onHeader,
            marginTop: 4,
          }, heading]}
        >
          {userName}
        </Text>
      </View>
    </View>
  );
}
