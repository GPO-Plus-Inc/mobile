import {
  assertUrlAllowedForEnvironment,
  getApiEnvironment,
  isAbsoluteHttpUrl,
  normalizeUrlForClassification,
  originForEnvironment,
} from "./environments";

const LOOPBACK_HTTP =
  /^http:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?$/i;

/**
 * Paths in this app already start with /v1 (for example /v1/me), so a base URL
 * that ends in /v1 would produce /v1/v1/me. resolveApiUrl drops trailing slashes
 * and any trailing /v1 segment so a misconfigured base can never double it.
 * A prefix before it (https://host/api/v1) is kept. Not exported (client change
 * kept minimal; the API base mapping lives elsewhere).
 */
function stripTrailingV1(url) {
  const trimmed = String(url).replace(/\/+$/, "");
  // Only strip a /v1 path segment, never part of the host (https://v1).
  const m = trimmed.match(/^(https?:\/\/[^/]+(?:\/.*)?)\/v1$/i);
  return m ? m[1].replace(/\/+$/, "") : trimmed;
}

/**
 * API origin from EXPO_PUBLIC_API_BASE_URL (public, not a secret).
 * Production traffic must be HTTPS. Loopback HTTP is allowed only when
 * allowLoopbackHttp is true, so the local OpenAPI mock can run in __DEV__.
 */
export function normalizeApiBaseUrl(url, { allowLoopbackHttp = false } = {}) {
  if (!url || typeof url !== "string" || !url.trim()) {
    throw new Error("EXPO_PUBLIC_API_BASE_URL is not set");
  }
  const trimmed = url.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("https://")) {
    return trimmed;
  }
  if (allowLoopbackHttp && LOOPBACK_HTTP.test(trimmed)) {
    return trimmed;
  }
  throw new Error("API base URL must use HTTPS");
}

/**
 * Resolve the API origin. Named environments (stage, production) always
 * come from the API_ENVIRONMENTS map in ./environments — stage never
 * falls back to production or to EXPO_PUBLIC_API_BASE_URL, even if that
 * var points at api.prismplus.ai. Custom / local origins still use the
 * env var (and still throw when it is unset).
 */
export function getApiBaseUrl() {
  const env = getApiEnvironment();
  if (env === "stage" || env === "production") {
    return originForEnvironment(env);
  }
  const allowLoopbackHttp =
    typeof __DEV__ !== "undefined" ? Boolean(__DEV__) : false;
  return normalizeApiBaseUrl(process.env.EXPO_PUBLIC_API_BASE_URL, {
    allowLoopbackHttp,
  });
}

export function resolveApiUrl(path, baseUrl) {
  if (typeof path === "string") {
    // Classify with F1 normalization so backslash and embedded tab/CR/LF
    // shapes of absolute URLs are not joined onto the API origin.
    const classified = normalizeUrlForClassification(path);
    if (isAbsoluteHttpUrl(classified)) {
      const absolute = classified.startsWith("//")
        ? `https:${classified}`
        : classified;
      assertUrlAllowedForEnvironment(absolute);
      return absolute;
    }
    // Protocol-relative (`//host/...`) is absolute, never joined to the
    // API origin. Trim first so a leading space or tab cannot disguise
    // an absolute URL as a relative path (Security #22 N3).
    path = path.trim();
  }
  const base = stripTrailingV1(baseUrl || getApiBaseUrl());
  // When the caller did not pass a base, the origin is the current
  // environment's. When they did, still reject a production host if we
  // are in stage mode so no code path can "helpfully" retarget prod.
  assertUrlAllowedForEnvironment(base);
  if (typeof path !== "string" || !path) {
    return base;
  }
  const suffix = path.startsWith("/") ? path : `/${path}`;
  const url = `${base}${suffix}`;
  assertUrlAllowedForEnvironment(url);
  return url;
}

// Unauthenticated auth routes only. POST /v1/auth/logout requires a Bearer token.
export function isAuthPath(url) {
  return /\/v1\/auth\/(token|refresh)(\/|\?|$)/.test(url);
}
