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
  const base = stripTrailingV1(baseUrl || getApiBaseUrl());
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
