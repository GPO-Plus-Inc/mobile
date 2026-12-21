// GRO-58 Part 2: Blend theme helpers for the Technician app. Tokens live in src/constants/brand.js.
import { BRAND, BLEND, FONT_FAMILY, RADIUS } from "@/constants/brand";

export { BRAND, BLEND, FONT_FAMILY, RADIUS };

const same = (a, b) => typeof a === "string" && a.trim().toUpperCase() === b.toUpperCase();

// Legacy default blues/indigos that the Blend re-skin replaces with the accessible dark teal.
export const LEGACY_PRIMARY_BLUES = Object.freeze(["#2563EB", "#3B82F6", "#4F46E5", "#1D4ED8"]);

// True when an org accent_color is set to something other than the app default (#DC2626).
export function hasOrgAccent(accent) {
  return typeof accent === "string" && accent.trim() !== "" && !same(accent, BRAND.accent);
}

// Solid primary actions (buttons, active tabs, selected states). An organization accent_color still
// wins, as before; otherwise the accessible dark teal replaces the old red/blue default.
export function primaryColor(accent) {
  return hasOrgAccent(accent) ? accent : BLEND.primary;
}

// Icons, spinners, links and highlights on light surfaces.
export function accentColor(accent) {
  return hasOrgAccent(accent) ? accent : BLEND.teal;
}

// Top / header bars: the organization header_color when set, otherwise the dark Blend header.
export function headerColor(header) {
  return typeof header === "string" && header.trim() !== "" ? header : BLEND.header;
}

// WCAG 2.x relative luminance and contrast ratio.
export function relativeLuminance(hex) {
  const h = String(hex).replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export default BLEND;
