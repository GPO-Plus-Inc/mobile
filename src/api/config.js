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

export function getApiBaseUrl() {
  const allowLoopbackHttp =
    typeof __DEV__ !== "undefined" ? Boolean(__DEV__) : false;
  return normalizeApiBaseUrl(process.env.EXPO_PUBLIC_API_BASE_URL, {
    allowLoopbackHttp,
  });
}

export function resolveApiUrl(path, baseUrl) {
  if (typeof path === "string" && /^https?:\/\//i.test(path)) {
    return path;
  }
  const base = (baseUrl || getApiBaseUrl()).replace(/\/+$/, "");
  if (typeof path !== "string" || !path) {
    return base;
  }
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

// Unauthenticated auth routes only. POST /v1/auth/logout requires a Bearer token.
export function isAuthPath(url) {
  return /\/v1\/auth\/(token|refresh)(\/|\?|$)/.test(url);
}
