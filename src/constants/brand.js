// PRISM+ app brand defaults. PLACEHOLDER palette: no official PRISM+ brand guide or logo
// exists in the repo or project notes yet. These are the colors the app already used as
// fallbacks in useBranding.js (header #1F2937, accent #DC2626). Per-organization branding from
// GET /v1/organization (header_color / accent_color) still overrides them at runtime.
// The same hex values are used in app.json (splash and adaptive-icon background).
export const BRAND = Object.freeze({
  name: "PRISM+",
  appName: "PRISM+ Technician",
  header: "#1F2937",
  accent: "#DC2626",
  background: "#1F2937",
  onBackground: "#FFFFFF",
});

export default BRAND;
