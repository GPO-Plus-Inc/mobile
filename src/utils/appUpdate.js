// vc15: in-app Android update notification. Reads GET {API base}/v1/health -> androidApp and compares it with the
// installed Android versionCode. Every step fails safe: a missing / malformed payload, a network or HTTP
// error, or an unreadable installed version never throws and never reports "update available".
import { Platform, Linking } from "react-native";
import { resolveApiUrl } from "@/api/config";

export const PLAY_PACKAGE_ID = "ai.prismplus.technician";
export const PLAY_MARKET_URL = "market://details?id=" + PLAY_PACKAGE_ID;
export const DEFAULT_PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=" + PLAY_PACKAGE_ID;
export const HEALTH_PATH = "/v1/health";
export const HEALTH_TIMEOUT_MS = 10000;

export const UPDATE_STATUS = Object.freeze({
  IDLE: "idle",
  CHECKING: "checking",
  AVAILABLE: "available",
  UP_TO_DATE: "up_to_date",
  UNKNOWN: "unknown",
});

/** Positive integer from a number or digit string; null for anything else (0, negatives, floats, NaN). */
export function parseVersionCode(value) {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === "string" && /^\s*\d{1,15}\s*$/.test(value)) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

function loadConstants() {
  try {
    // eslint-disable-next-line global-require
    const mod = require("expo-constants");
    return (mod && (mod.default || mod)) || null;
  } catch {
    return null;
  }
}

function loadExpoApplication() {
  try {
    // eslint-disable-next-line global-require
    const mod = require("expo-application");
    return mod || null;
  } catch {
    // Native module missing (e.g. web / Expo Go mismatch): unknown, never a fallback.
    return null;
  }
}

/**
 * Installed Android versionCode (QA H-1): ONLY expo-application's Application.nativeBuildVersion, which is
 * the versionCode baked into the native binary by EAS (remote appVersionSource + autoIncrement).
 * expo-constants is NOT used: on expo-constants 18 Constants.nativeBuildVersion is gone,
 * Constants.platform.android is {}, and expoConfig.android.versionCode is app.json's static 1, which would
 * make every install look outdated. Unavailable / invalid -> null (unknown), so no update banner.
 */
export function getInstalledVersionCode({ application } = {}) {
  try {
    const app = application !== undefined ? application : loadExpoApplication();
    if (!app) return null;
    return parseVersionCode(app.nativeBuildVersion);
  } catch {
    return null;
  }
}

/** Installed version name ("1.0.0"): Application.nativeApplicationVersion, else Constants.expoConfig.version. */
export function getInstalledVersionName({ constants, application } = {}) {
  try {
    const app = application !== undefined ? application : loadExpoApplication();
    const v = app && app.nativeApplicationVersion;
    if (typeof v === "string" && v.trim()) return v.trim();
  } catch {
    // ignore
  }
  try {
    const C = constants !== undefined ? constants : loadConstants();
    const v = C && C.expoConfig && C.expoConfig.version;
    if (typeof v === "string" && v.trim()) return v.trim();
  } catch {
    // ignore
  }
  return null;
}

/** "1.0.0 (Build 15)" / "Build 15" / "1.0.0" / "Unknown". */
export function formatInstalledLabel(versionName, versionCode) {
  const name = typeof versionName === "string" && versionName.trim() ? versionName.trim() : null;
  const code = parseVersionCode(versionCode);
  if (name && code != null) return name + " (Build " + code + ")";
  if (code != null) return "Build " + code;
  if (name) return name;
  return "Unknown";
}

// ASCII control characters (incl. \0, \t, \n, \r, DEL).
const ASCII_CONTROL = /[\u0000-\u001F\u007F]/;

/**
 * Security: only this app's own Google Play listing is trusted, otherwise the hardcoded default.
 * https, host exactly play.google.com, no credentials, default port (L-1) path exactly
 * /store/apps/details and query id exactly ai.prismplus.technician; (L-2) no ASCII control characters,
 * and the normalized parsed URL (u.href) is returned instead of the raw input.
 */
export function validateStoreUrl(url) {
  if (typeof url !== "string" || !url) return DEFAULT_PLAY_STORE_URL;
  if (ASCII_CONTROL.test(url)) return DEFAULT_PLAY_STORE_URL;
  const raw = url.trim();
  if (!raw) return DEFAULT_PLAY_STORE_URL;
  try {
    const u = new URL(raw);
    if (
      u.protocol === "https:" &&
      u.hostname.toLowerCase() === "play.google.com" &&
      !u.username &&
      !u.password &&
      !u.port &&
      /^https:\/\/play\.google\.com\//i.test(raw) &&
      u.pathname === "/store/apps/details" &&
      u.searchParams.get("id") === PLAY_PACKAGE_ID
    ) {
      return u.href;
    }
  } catch {
    // fall through
  }
  return DEFAULT_PLAY_STORE_URL;
}

/** Pull androidApp out of a /v1/health body. null when missing or latestVersionCode is not a positive integer. */
export function parseAndroidApp(body) {
  if (!body || typeof body !== "object") return null;
  const app = body.androidApp;
  if (!app || typeof app !== "object" || Array.isArray(app)) return null;
  const latestVersionCode = parseVersionCode(app.latestVersionCode);
  if (latestVersionCode == null) return null;
  const latestVersionName =
    typeof app.latestVersionName === "string" && app.latestVersionName.trim()
      ? app.latestVersionName.trim().slice(0, 32)
      : null;
  return { latestVersionCode, latestVersionName, storeUrl: validateStoreUrl(app.storeUrl) };
}

/** The /v1/health URL on the app's active API origin (stage / production / custom), same resolver as /v1 calls. */
export function healthUrl() {
  return resolveApiUrl(HEALTH_PATH);
}

/**
 * Fetch and parse /v1/health. Resolves { ok: true, info } or { ok: false, info: null, reason }. Never rejects.
 */
export async function fetchAndroidAppInfo({ fetchImpl, timeoutMs = HEALTH_TIMEOUT_MS } = {}) {
  let timer = null;
  let controller = null;
  try {
    const url = healthUrl();
    const f = fetchImpl || (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
    if (!f) return { ok: false, info: null, reason: "no_fetch" };
    try {
      controller = typeof AbortController === "function" ? new AbortController() : null;
    } catch {
      controller = null;
    }
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        try {
          if (controller) controller.abort();
        } catch {
          // ignore
        }
        resolve({ timedOut: true });
      }, timeoutMs);
    });
    const init = { method: "GET", headers: { Accept: "application/json" } };
    if (controller) init.signal = controller.signal;
    const res = await Promise.race([Promise.resolve().then(() => f(url, init)), timeout]);
    if (!res || res.timedOut) return { ok: false, info: null, reason: "timeout" };
    if (!res.ok) return { ok: false, info: null, reason: "http" };
    let body;
    try {
      body = typeof res.json === "function" ? await res.json() : JSON.parse(await res.text());
    } catch {
      return { ok: false, info: null, reason: "malformed" };
    }
    const info = parseAndroidApp(body);
    if (!info) return { ok: false, info: null, reason: "malformed" };
    return { ok: true, info };
  } catch {
    return { ok: false, info: null, reason: "network" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** True only when both codes are known and the server's is strictly greater. */
export function isUpdateAvailable(latestVersionCode, currentVersionCode) {
  const latest = parseVersionCode(latestVersionCode);
  const current = parseVersionCode(currentVersionCode);
  return latest != null && current != null && latest > current;
}

/**
 * Open Google Play: market:// deep link first; if it rejects (or Linking is unavailable) fall back to the
 * validated https Play URL. Resolves { opened: "market" | "https" | null }. Never rejects.
 */
export async function openPlayStoreUpdate(storeUrl, linking = Linking) {
  const https = validateStoreUrl(storeUrl);
  try {
    if (linking && typeof linking.openURL === "function") {
      await linking.openURL(PLAY_MARKET_URL);
      return { opened: "market" };
    }
  } catch {
    // fall back to https
  }
  try {
    if (linking && typeof linking.openURL === "function") {
      await linking.openURL(https);
      return { opened: "https" };
    }
  } catch {
    // give up quietly; no raw error text shown
  }
  return { opened: null };
}

export function isAndroid(platform = Platform) {
  try {
    return Boolean(platform && platform.OS === "android");
  } catch {
    return false;
  }
}
