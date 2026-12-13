import { getApiBaseUrl, isAuthPath, resolveApiUrl } from "./config";
import { getApiEnvironment, isSameApiOrigin } from "./environments";
import { AuthRequiredError } from "./errors";
import { parseFeatureFlags, parseProfile } from "./session";
import { tokenStorage as defaultTokenStorage } from "./tokenStorage";
import { secureRandomBytes } from "../utils/secureRandom";

const AUTH_TOKEN_PATH = "/v1/auth/token";
const AUTH_REFRESH_PATH = "/v1/auth/refresh";
const AUTH_LOGOUT_PATH = "/v1/auth/logout";

function parseTokenPair(payload) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Auth response was not JSON");
  }
  const accessToken = payload.accessToken ?? payload.access_token;
  const refreshToken = payload.refreshToken ?? payload.refresh_token;
  if (!accessToken || !refreshToken) {
    throw new Error("Auth response was missing tokens");
  }
  const user = payload.user ?? null;
  return {
    accessToken: String(accessToken),
    refreshToken: String(refreshToken),
    user,
  };
}

// Spec: Idempotency-Key (8-128 chars) is required on /v1/auth/refresh and /v1/auth/logout.
// Shape QA pins: prism-<base36 time>-<base36 random>. Security #56 I-1: the random part comes from the secure
// source (global crypto, then expo-crypto), never Math.random.
// No secure source (neither exists): refresh and logout must never break, and these keys are only replay
// de-duplication (not secrets), so fall back to a key that is unique on this device but not unpredictable: time +
// a per-process counter + the high-resolution clock. Still never Math.random.
const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
let fallbackCounter = 0;
function secureSuffix() {
  // Rejection sampling (252 = 7 * 36) so every character is uniform.
  let out = "";
  while (out.length < 16) {
    for (const b of secureRandomBytes(24)) {
      if (b < 252 && out.length < 16) out += ALPHABET[b % 36];
    }
  }
  return out;
}
// Security #57 N-2: say once per process that the fallback is in use. Fixed text, no key material.
export const KEY_FALLBACK_WARNING =
  "[api] No secure random source: request keys use the time+counter fallback (unique on this device, not random).";
let fallbackWarned = false;
export function __resetKeyFallbackWarningForTests() {
  fallbackWarned = false;
}
function fallbackSuffix() {
  if (!fallbackWarned) {
    fallbackWarned = true;
    try {
      console.warn(KEY_FALLBACK_WARNING);
    } catch {
      // logging must never break refresh / logout
    }
  }
  fallbackCounter = (fallbackCounter + 1) % 36 ** 4;
  const hr = Math.floor((globalThis.performance?.now?.() ?? 0) * 1000) % 36 ** 8;
  return fallbackCounter.toString(36).padStart(4, "0") + hr.toString(36).padStart(8, "0");
}
export function newIdempotencyKey() {
  let suffix;
  try {
    suffix = secureSuffix();
  } catch {
    suffix = fallbackSuffix();
  }
  return `prism-${Date.now().toString(36)}-${suffix}`;
}

function mergeHeaders(initHeaders, accessToken) {
  const headers = new Headers(initHeaders || undefined);
  if (accessToken) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  } else {
    headers.delete("Authorization");
  }
  return headers;
}

// Attach a Bearer only when the resolved URL is same-origin with the
// active API origin (scheme+host exact; no userinfo, backslash, or
// unexpected port). If the caller also passed the pre-resolution path,
// that path must itself be an API-relative or same-origin absolute URL
// so a /tech-app asset cannot pick up a token after being rewritten.
function bearerForUrl(accessToken, url, baseUrl, originalPath) {
  if (!accessToken) return null;
  if (!isSameApiOrigin(url, baseUrl)) return null;
  if (
    originalPath != null &&
    originalPath !== url &&
    !isSameApiOrigin(originalPath, baseUrl)
  ) {
    return null;
  }
  return accessToken;
}

// Capture the platform fetch at module load, before src/__create/polyfills
// replaces globalThis.fetch with the app wrapper. Using the live global at
// request time would recurse through that wrapper.
const platformFetch = globalThis.fetch.bind(globalThis);

export const STAGE_SERVER_UNAVAILABLE_MESSAGE =
  "Stage server not available. The stage API (stage-api.prismplus.ai) is not reachable right now. Nothing was sent to production.";

// Fail closed in stage mode: when the stage API cannot be reached (for
// example its DNS record does not exist yet) surface a clear message. The
// request is never retried against any other origin. Production mode and
// injected fetch implementations (tests) are untouched.
async function defaultFetch(input, init) {
  try {
    return await platformFetch(input, init);
  } catch (error) {
    if (getApiEnvironment() === "stage" && error instanceof TypeError) {
      const unavailable = new Error(STAGE_SERVER_UNAVAILABLE_MESSAGE);
      unavailable.name = "StageServerUnavailableError";
      unavailable.cause = error;
      throw unavailable;
    }
    throw error;
  }
}

function getRawFetch(fetchImpl) {
  return fetchImpl || defaultFetch;
}

export function createApiClient({
  fetchImpl,
  storage = defaultTokenStorage,
  getBaseUrl = getApiBaseUrl,
  onForcedSignOut,
  // F2: clears cached jobs and the offline queue on sign-out. Defaults to the real
  // cleanup; tests inject a fake. Never allowed to block or fail a sign-out.
  clearUserData,
} = {}) {
  let refreshInFlight = null;
  let signedOut = false;
  const forcedSignOutListeners = new Set();

  if (typeof onForcedSignOut === "function") {
    forcedSignOutListeners.add(onForcedSignOut);
  }

  function subscribeForcedSignOut(listener) {
    forcedSignOutListeners.add(listener);
    return () => forcedSignOutListeners.delete(listener);
  }

  // detail = the pending-deletion result; info = { hadSession } (QA Gate B F-5): whether a refresh token existed
  // when the sign-out started. No token = nobody was signed in (fresh install, relaunch after Sign Out), so
  // listeners must not tell the user their session "ended".
  async function notifyForcedSignOut(detail, info) {
    for (const listener of [...forcedSignOutListeners]) {
      try {
        await listener(detail, info);
      } catch {
        // Listeners must not block wipe / sign-out.
      }
    }
  }

  // POST /v1/auth/logout requires Authorization: Bearer. If the access
  // token is missing and allowRefresh is set, try one refresh first.
  // Never refresh from forceSignOut (the refresh token may already be revoked).
  async function logoutOnServer({ allowRefresh = false } = {}) {
    const fetchFn = getRawFetch(fetchImpl);
    let accessToken = null;
    let refreshToken = null;
    try {
      accessToken = await storage.getAccessToken();
      refreshToken = await storage.getRefreshToken();
    } catch {
      accessToken = null;
      refreshToken = null;
    }
    if (!accessToken && allowRefresh && refreshToken) {
      try {
        await refreshSession();
        accessToken = await storage.getAccessToken();
      } catch {
        accessToken = await storage.getAccessToken().catch(() => null);
      }
    }
    if (!accessToken) {
      return;
    }
    try {
      const url = resolveApiUrl(AUTH_LOGOUT_PATH, getBaseUrl());
      const headers = mergeHeaders(
        {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Idempotency-Key": newIdempotencyKey(),
        },
        bearerForUrl(accessToken, url, getBaseUrl()),
      );
      await fetchFn(url, {
        method: "POST",
        headers,
        body: JSON.stringify(refreshToken ? { refresh_token: refreshToken } : {}),
      });
    } catch {
      // Best-effort revoke. Local wipe still happens.
    }
  }

  async function runClearUserData() {
    try {
      if (typeof clearUserData === "function") {
        await clearUserData();
      } else {
        const { clearUserDataOnSignOut } = require("@/utils/signOutCleanup");
        await clearUserDataOnSignOut();
      }
    } catch {
      // Replay is still protected by the owner check on queued ops.
    }
  }

  async function wipeSession() {
    signedOut = true;
    refreshInFlight = null;
    await storage.wipe();
  }

  async function forceSignOut() {
    let pending = { action: "none" };
    let hadSession = false;
    try {
      hadSession = !!(await storage.getRefreshToken());
    } catch {
      hadSession = false;
    }
    try {
      await logoutOnServer({ allowRefresh: false });
    } finally {
      try {
        const { stopBackgroundLocationTask } = require("@/utils/stopBackgroundLocation");
        await stopBackgroundLocationTask();
      } catch {
        // best-effort
      }
      // M6-1 (b): resolve any in-flight deletion BEFORE deleting tokens, so a
      // 401 from our own wipe is never treated as proof of deletion.
      try {
        const { resolvePendingDeletion } = require("@/utils/pendingDeletion");
        const { wipeLocalData } = require("@/utils/wipeLocalData");
        pending = await resolvePendingDeletion({
          probeRefresh,
          wipe: wipeLocalData,
        });
      } catch {
        pending = { action: "unknown" };
      }
      if (pending?.action !== "wiped") {
        await wipeSession();
        // F2: forced sign-out clears the cached jobs and queue too (kept while a
        // deletion is pending or deferred; wiped already cleared everything).
        await runClearUserData();
      }
      await notifyForcedSignOut(pending, { hadSession });
    }
    throw new AuthRequiredError();
  }

  // S1: a one-shot refresh that never signs the user out. Used to tell a "probably
  // done" 401 (session revoked) from an expired access token with a still-valid
  // refresh token. Returns { ok, status }.
  async function probeRefresh() {
    const fetchFn = getRawFetch(fetchImpl);
    let refreshToken = null;
    try {
      refreshToken = await storage.getRefreshToken();
    } catch {
      refreshToken = null;
    }
    if (!refreshToken) return { ok: false, status: 401, noRefreshToken: true };
    try {
      const url = resolveApiUrl(AUTH_REFRESH_PATH, getBaseUrl());
      if (!isSameApiOrigin(url, getBaseUrl())) {
        return { ok: false, status: 0 };
      }
      const headers = new Headers({
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": newIdempotencyKey(),
      });
      const response = await fetchFn(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (!response.ok) return { ok: false, status: response.status };
      const payload = await response.json();
      const pair = parseTokenPair(payload);
      await storage.saveTokenPair(pair);
      signedOut = false;
      return { ok: true, status: response.status };
    } catch {
      return { ok: false, status: 0 };
    }
  }

  async function refreshSession() {
    if (refreshInFlight) {
      return refreshInFlight;
    }
    refreshInFlight = (async () => {
      const fetchFn = getRawFetch(fetchImpl);
      const refreshToken = await storage.getRefreshToken();
      if (!refreshToken) {
        await forceSignOut();
      }
      const url = resolveApiUrl(AUTH_REFRESH_PATH, getBaseUrl());
      if (!isSameApiOrigin(url, getBaseUrl())) {
        throw new Error("Refusing to refresh against a different origin");
      }
      const headers = new Headers({
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": newIdempotencyKey(),
      });
      const response = await fetchFn(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (response.status === 401) {
        // Reuse of a rotated refresh token revokes the session family.
        await forceSignOut();
      }
      if (!response.ok) {
        throw new Error(`Token refresh failed (${response.status})`);
      }
      const payload = await response.json();
      const pair = parseTokenPair(payload);
      // Save the new pair before discarding the old values.
      await storage.saveTokenPair(pair);
      signedOut = false;
      return pair;
    })().finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  }

  async function signIn({ email, username, password } = {}) {
    signedOut = false;
    const fetchFn = getRawFetch(fetchImpl);
    const url = resolveApiUrl(AUTH_TOKEN_PATH, getBaseUrl());
    if (!isSameApiOrigin(url, getBaseUrl())) {
      throw new Error("Refusing to sign in against a different origin");
    }
    const response = await fetchFn(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      // Spec LoginRequest: only { email, password } (additionalProperties: false).
      body: JSON.stringify({ email: email ?? username, password }),
    });
    if (!response.ok) {
      let message = "Sign in failed";
      try {
        const payload = await response.json();
        if (payload && payload.error && typeof payload.error.message === "string") {
          message = payload.error.message;
        } else if (payload && typeof payload.error === "string") {
          message = payload.error;
        } else if (payload && typeof payload.message === "string") {
          message = payload.message;
        }
      } catch {
        // Keep the generic message. Never include tokens in errors.
      }
      const error = new Error(message);
      error.status = response.status;
      const retryAfter = response.headers?.get?.("Retry-After");
      if (retryAfter) error.retryAfter = Number(retryAfter) || retryAfter;
      throw error;
    }
    const payload = await response.json();
    const pair = parseTokenPair(payload);
    await storage.saveTokenPair(pair);
    try {
      const { endLocalWipe } = require("@/utils/wipeGate");
      endLocalWipe();
    } catch {}
    const session = await loadSession();
    return {
      user: session.profile,
      profile: session.profile,
      flags: session.flags,
    };
  }

  async function loadSession() {
    const meResponse = await request("/v1/me", { method: "GET" });
    if (!meResponse.ok) {
      throw new Error(`Failed to load profile (${meResponse.status})`);
    }
    const mePayload = await meResponse.json();
    const profile = parseProfile(mePayload);

    let flags = {};
    try {
      const bootstrapResponse = await request("/v1/bootstrap", { method: "GET" });
      if (bootstrapResponse.ok) {
        const bootstrapPayload = await bootstrapResponse.json();
        flags = parseFeatureFlags(bootstrapPayload);
      }
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        throw error;
      }
      // Flags default to off so DSD UI stays hidden until bootstrap succeeds.
      flags = {};
    }
    return { profile, flags };
  }

  async function logout() {
    try {
      await logoutOnServer({ allowRefresh: true });
    } finally {
      await wipeSession();
      // F2: normal sign-out clears the cached jobs and offline queue.
      await runClearUserData();
    }
  }

  async function request(path, init = {}) {
    const fetchFn = getRawFetch(fetchImpl);
    const url = resolveApiUrl(path, getBaseUrl());
    const skipAuth = isAuthPath(url);

    // noRefreshOn401 is ours, not a fetch option: the caller wants the raw 401 with
    // no refresh, retry or forced sign-out (a retried account deletion, where the
    // server has already revoked every session, so a 401 means "probably done").
    const { noRefreshOn401, ...fetchInit } = init;
    const send = async (accessToken) => {
      const token = skipAuth
        ? null
        : bearerForUrl(accessToken, url, getBaseUrl(), path);
      const headers = mergeHeaders(fetchInit.headers, token);
      return fetchFn(url, { ...fetchInit, headers });
    };

    if (skipAuth) {
      return send(null);
    }

    if (signedOut) {
      throw new AuthRequiredError();
    }

    let accessToken = await storage.getAccessToken();
    let response = await send(accessToken);

    if (response.status !== 401 || noRefreshOn401) {
      return response;
    }

    try {
      await refreshSession();
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        throw error;
      }
      throw error;
    }

    accessToken = await storage.getAccessToken();
    response = await send(accessToken);
    if (response.status === 401) {
      await forceSignOut();
    }
    return response;
  }

  return {
    signIn,
    logout,
    request,
    loadSession,
    refreshSession,
    forceSignOut,
    probeRefresh,
    subscribeForcedSignOut,
    wipeSession,
  };
}

export const apiClient = createApiClient();
