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
  const base = (baseUrl || getApiBaseUrl()).replace(/\/+$/, "");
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
