// Contract #44 v3: a location point's batteryMode is the string "balanced", "high" or "low"
// (validation/schemas.js, POST /v1/location-batches: z.enum). A boolean is rejected (400).
// The app's only battery setting is the Settings "Low Battery Mode" switch
// (AsyncStorage "locationSettings".lowBatteryMode). It maps to:
//   on  -> "low"
//   off, unset or anything unknown -> "high" (normal mode; Grokbot ruling, PM-7)
// A valid string ("balanced", "high", "low") passes through, so a future three-way setting needs no
// API change. The app itself no longer produces "balanced".
// Pure module: v1.js imports it, so AsyncStorage is required lazily (readBatteryMode only).

export const BATTERY_MODES = Object.freeze(["balanced", "high", "low"]);
export const DEFAULT_BATTERY_MODE = "high";
export const LOCATION_SETTINGS_KEY = "locationSettings";

// -> "balanced" | "high" | "low". Never returns a boolean. Normal mode (switch off or unset) is "high".
export function toBatteryMode(value) {
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    return BATTERY_MODES.includes(v) ? v : DEFAULT_BATTERY_MODE;
  }
  if (value === true) return "low";
  if (value && typeof value === "object") {
    if (value.batteryMode !== undefined) return toBatteryMode(value.batteryMode);
    return value.lowBatteryMode === true ? "low" : DEFAULT_BATTERY_MODE;
  }
  return DEFAULT_BATTERY_MODE;
}

// The background task runs without the hook's state, so it reads the saved setting.
export async function readBatteryMode(storage) {
  try {
    if (!storage) {
      const mod = require("@react-native-async-storage/async-storage");
      storage = mod.default || mod;
    }
    const raw = await storage.getItem(LOCATION_SETTINGS_KEY);
    return toBatteryMode(raw ? JSON.parse(raw) : null);
  } catch {
    return DEFAULT_BATTERY_MODE;
  }
}
