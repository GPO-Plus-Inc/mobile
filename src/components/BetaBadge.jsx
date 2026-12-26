// vc21 (Bryan): understated "BETA" pill shown beside the PRISM+ mark on the Login screen and the
// Home top bar while PRISM+ is in beta. Blend tokens only; sized to fit the existing header rows.
import { Text, View } from "react-native";
import PropTypes from "prop-types";
import { BLEND, FONT_FAMILY, RADIUS } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";

export const BETA_BADGE_TEST_ID = "beta-badge";
export const BETA_LABEL = "BETA";

export function BetaBadge({ style, testID = BETA_BADGE_TEST_ID }) {
  const label = useBrandFont(FONT_FAMILY.tab);
  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="text"
      accessibilityLabel="Beta version"
      style={[
        {
          marginLeft: 8,
          paddingHorizontal: 7,
          paddingVertical: 2,
          borderRadius: RADIUS.pill,
          borderWidth: 1,
          borderColor: BLEND.headerBorder,
          backgroundColor: BLEND.headerRaised,
          alignItems: "center",
          justifyContent: "center",
        },
        style,
      ]}
    >
      <Text
        allowFontScaling={false}
        style={[
          { color: BLEND.onHeaderMuted, fontSize: 10, lineHeight: 13, fontWeight: "600", letterSpacing: 1 },
          label,
        ]}
      >
        {BETA_LABEL}
      </Text>
    </View>
  );
}

BetaBadge.propTypes = {
  style: PropTypes.any,
  testID: PropTypes.string,
};

export default BetaBadge;
