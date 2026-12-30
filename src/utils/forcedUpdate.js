// Android forced-update gate. Reads GET {API origin}/v1/health -> androidApp.minVersionCode
// and compares it with the installed versionCode (expo-application nativeBuildVersion).
// Fail open: a network error, timeout, non-JSON body, or a missing / non-numeric
// minVersionCode never blocks the app. Nothing is persisted, so a previous block
// is never reused on the next launch without a fresh check.
import { resolveApiUrl } from "@/api/config";
import {
  HEALTH_PATH,
  getInstalledVersionCode,
  isAndroid,
  openPlayStoreUpdate,
  parseVersionCode,
} from "@/utils/appUpdate";

export const FORCED_UPDATE_TIMEOUT_MS = 5000;

/**
 * minVersionCode from a /v1/health body. null when androidApp or minVersionCode
 * is missing, or the value is not a positive integer (number or digit string).
 */
export function parseMinVersionCode(body) {
  if (!body || typeof body !== "object") return null;
  const app = body.androidApp;
  if (!app || typeof app !== "object" || Array.isArray(app)) return null;
  return parseVersionCode(app.minVersionCode);
}

/** True only when both codes are known and the installed code is strictly below the minimum. */
export function isBelowMinVersion(installedVersionCode, minVersionCode) {
  const installed = parseVersionCode(installedVersionCode);
  const min = parseVersionCode(minVersionCode);
  return installed != null && min != null && installed < min;
}

/**
 * Decide whether this launch / resume must block.
 * `health` is the result of fetchMinVersionCode.
 * Fail open unless the check succeeded with a numeric min and a known installed code below it.
 */
export function shouldBlockForForcedUpdate({ platformOs, installedVersionCode, health } = {}) {
  if (platformOs !== "android") return false;
  if (!health || health.ok !== true) return false;
  return isBelowMinVersion(installedVersionCode, health.minVersionCode);
}

export function forcedUpdateHealthUrl() {
  return resolveApiUrl(HEALTH_PATH);
}

/**
 * Fetch minVersionCode. Resolves { ok: true, minVersionCode } or { ok: false, reason }.
 * Never rejects. Timeout defaults to about 5 seconds.
 */
export async function fetchMinVersionCode({ fetchImpl, timeoutMs = FORCED_UPDATE_TIMEOUT_MS } = {}) {
  let timer = null;
  let controller = null;
  try {
    const url = forcedUpdateHealthUrl();
    const f = fetchImpl || (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
    if (!f) return { ok: false, minVersionCode: null, reason: "no_fetch" };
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
      timer?.unref?.();
    });
    const init = { method: "GET", headers: { Accept: "application/json" } };
    if (controller) init.signal = controller.signal;
    const res = await Promise.race([Promise.resolve().then(() => f(url, init)), timeout]);
    if (!res || res.timedOut) return { ok: false, minVersionCode: null, reason: "timeout" };
    if (!res.ok) return { ok: false, minVersionCode: null, reason: "http" };
    let body;
    try {
      body = typeof res.json === "function" ? await res.json() : JSON.parse(await res.text());
    } catch {
      return { ok: false, minVersionCode: null, reason: "malformed" };
    }
    const minVersionCode = parseMinVersionCode(body);
    if (minVersionCode == null) return { ok: false, minVersionCode: null, reason: "malformed" };
    return { ok: true, minVersionCode };
  } catch {
    return { ok: false, minVersionCode: null, reason: "network" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * One fresh check. Never reads or writes storage. Android only; other platforms
 * resolve { block: false } without contacting the network.
 */
export async function evaluateForcedUpdate({
  platform,
  fetchImpl,
  timeoutMs,
  application,
  installedVersionCode,
} = {}) {
  try {
    if (!isAndroid(platform)) {
      return { block: false, reason: "not_android" };
    }
    const installed =
      installedVersionCode !== undefined ? installedVersionCode : getInstalledVersionCode({ application });
    if (parseVersionCode(installed) == null) {
      return { block: false, reason: "unknown_installed" };
    }
    const health = await fetchMinVersionCode({ fetchImpl, timeoutMs });
    const block = shouldBlockForForcedUpdate({
      platformOs: "android",
      installedVersionCode: installed,
      health,
    });
    return { block, reason: block ? "below_min" : health.ok ? "allowed" : health.reason, minVersionCode: health.minVersionCode ?? null };
  } catch {
    return { block: false, reason: "error" };
  }
}

export { openPlayStoreUpdate };
