// PRISM+ app brand defaults. APPROVED FINAL BRANDING (Bryan, Nov 30, 2026): the text "PRISM+"
// mark (white "PRISM" with a red "+") on #1F2937 with a #DC2626 accent. Assets:
// assets/images/icon.png, adaptive-icon.png, splash-icon.png and favicon.png.
// Per-organization branding from GET /v1/organization (header_color / accent_color) still
// overrides these colors at runtime. The same hex values are used in app.json (splash and
// adaptive-icon background).
//
// GRO-58 Part 2 (Blend re-skin, Bryan's confirmed direction): keep the dark #1F2937 top bar and the
// PRISM+ mark, use Distro+ teal for buttons, links and active states, and keep GPO red for the "+"
// mark, destructive actions and alerts. See src/theme/brand.js for how the tokens are applied.
export const BRAND = Object.freeze({
  name: "PRISM+",
  appName: "PRISM+ Technician",
  header: "#1F2937",
  accent: "#DC2626",
  background: "#1F2937",
  onBackground: "#FFFFFF",
});

// Blend palette (BRAND_SPEC.md section 5/6, option 3 "Blend").
export const BLEND = Object.freeze({
  // Dark header / charcoal: top bars and the login header, with the PRISM+ mark.
  header: "#1F2937",
  headerRaised: "#374151", // panels on the dark header (e.g. the job timer card)
  headerBorder: "#4B5563", // hairline on the dark header
  onHeader: "#FFFFFF",
  onHeaderMuted: "#E5E7EB",
  // PRISM+ mark: white "PRISM" + GPO red "+".
  markText: "#FFFFFF",
  markPlus: "#DC2626",
  // Distro+ teal.
  teal: "#38A69A", // brand teal: highlights, icons, accents
  tealHighlight: "#35A79B", // secondary highlight teal
  primary: "#287A71", // accessible dark teal: solid buttons, active tabs, badges with white text
  primaryPressed: "#1F635B",
  primaryTint: "#E3F3F1", // light teal surface (selected rows, info boxes)
  primaryTintBorder: "#BFE0DB",
  onPrimary: "#FFFFFF",
  // GPO red: "+" mark, destructive buttons, error alerts.
  alert: "#DC2626",
  alertAlt: "#D32027",
  // Surfaces and text.
  card: "#FFFFFF",
  screen: "#F8FAFC",
  text: "#111827",
  textSecondary: "#374151",
  textMuted: "#6B7280",
  border: "#E5E7EB",
  disabled: "#D1D5DB",
});

export const RADIUS = Object.freeze({ pill: 9999, chip: 20, card: 12, control: 10 });

// Bundled font family names (assets/fonts/*.ttf, registered by src/theme/fonts.js).
export const FONT_FAMILY = Object.freeze({
  heading: "Poppins-SemiBold",
  headingBold: "Poppins-Bold",
  headingMedium: "Poppins-Medium",
  headingRegular: "Poppins-Regular",
  tab: "Poppins-Medium",
  body: "OpenSans-Regular",
  bodySemiBold: "OpenSans-SemiBold",
  bodyBold: "OpenSans-Bold",
  button: "OpenSans-SemiBold",
  input: "OpenSans-Regular",
});

export default BRAND;
