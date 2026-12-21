// PRISM+ brand mark: white "PRISM" with a GPO red "+" (matches the app icon), for dark headers.
import { Text } from "react-native";
import PropTypes from "prop-types";
import { BLEND, FONT_FAMILY } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";

export const BRAND_MARK_TEST_ID = "prism-brand-mark";

export function BrandMark({ size = 20, color = BLEND.markText, style, testID = BRAND_MARK_TEST_ID }) {
  const heading = useBrandFont(FONT_FAMILY.headingBold);
  return (
    <Text
      testID={testID}
      accessibilityRole="header"
      accessibilityLabel="PRISM+"
      allowFontScaling={false}
      style={[{ fontSize: size, fontWeight: "700", color, letterSpacing: 0.5 }, heading, style]}
    >
      PRISM<Text testID={`${testID}-plus`} style={[{ color: BLEND.markPlus }, heading]}>+</Text>
    </Text>
  );
}

BrandMark.propTypes = {
  size: PropTypes.number,
  color: PropTypes.string,
  style: PropTypes.any,
  testID: PropTypes.string,
};

export default BrandMark;
