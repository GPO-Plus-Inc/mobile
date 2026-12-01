// PRISM+ app brand defaults. APPROVED FINAL BRANDING (Bryan, Nov 30, 2026): the text "PRISM+"
// mark (white "PRISM" with a red "+") on #1F2937 with a #DC2626 accent. Assets:
// assets/images/icon.png, adaptive-icon.png, splash-icon.png and favicon.png.
// Per-organization branding from GET /v1/organization (header_color / accent_color) still
// overrides these colors at runtime. The same hex values are used in app.json (splash and
// adaptive-icon background).
export const BRAND = Object.freeze({
  name: "PRISM+",
  appName: "PRISM+ Technician",
  header: "#1F2937",
  accent: "#DC2626",
  background: "#1F2937",
  onBackground: "#FFFFFF",
});

export default BRAND;
