// GRO-58 Part 2: Poppins (headings, screen titles, tab labels) and Open Sans (body, inputs, buttons).
// The .ttf files are bundled in assets/fonts (SIL Open Font License 1.1) and registered with the
// already-installed expo-font. Loading is non-blocking and fail-safe: until the fonts are loaded, or if
// loading fails (offline first launch on web, missing asset, test environment), every text style keeps
// the system font. The splash screen never waits for fonts.
import { useEffect, useSyncExternalStore } from "react";
import { FONT_FAMILY } from "@/constants/brand";

export const BRAND_FONT_ASSETS = Object.freeze({
  [FONT_FAMILY.headingRegular]: require("../../assets/fonts/Poppins-Regular.ttf"),
  [FONT_FAMILY.headingMedium]: require("../../assets/fonts/Poppins-Medium.ttf"),
  [FONT_FAMILY.heading]: require("../../assets/fonts/Poppins-SemiBold.ttf"),
  [FONT_FAMILY.headingBold]: require("../../assets/fonts/Poppins-Bold.ttf"),
  [FONT_FAMILY.body]: require("../../assets/fonts/OpenSans-Regular.ttf"),
  [FONT_FAMILY.bodySemiBold]: require("../../assets/fonts/OpenSans-SemiBold.ttf"),
  [FONT_FAMILY.bodyBold]: require("../../assets/fonts/OpenSans-Bold.ttf"),
});

let status = "idle"; // idle | loading | loaded | failed
let pending = null;
const listeners = new Set();

function setStatus(next) {
  status = next;
  listeners.forEach((l) => {
    try {
      l();
    } catch {
      // a listener error must never break font loading
    }
  });
}

export function getBrandFontStatus() {
  return status;
}

export function areBrandFontsLoaded() {
  return status === "loaded";
}

// Never rejects. Resolves true when the fonts are registered, false when they could not be loaded.
export function loadBrandFonts() {
  if (status === "loaded") return Promise.resolve(true);
  if (pending) return pending;
  setStatus("loading");
  pending = (async () => {
    try {
      const Font = require("expo-font");
      if (!Font || typeof Font.loadAsync !== "function") throw new Error("expo-font unavailable");
      await Font.loadAsync(BRAND_FONT_ASSETS);
      setStatus("loaded");
      return true;
    } catch {
      setStatus("failed");
      return false;
    } finally {
      pending = null;
    }
  })();
  return pending;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBrandFontsLoaded() {
  const loaded = useSyncExternalStore(subscribe, areBrandFontsLoaded, areBrandFontsLoaded);
  useEffect(() => {
    if (status === "idle") loadBrandFonts();
  }, []);
  return loaded;
}

// Returns { fontFamily } once the brand fonts are loaded, otherwise {} (system font).
export function useBrandFont(family) {
  const loaded = useBrandFontsLoaded();
  return loaded && family ? { fontFamily: family } : {};
}

export function __resetBrandFontsForTests() {
  status = "idle";
  pending = null;
}
