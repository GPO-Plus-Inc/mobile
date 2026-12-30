import { getApiBaseUrl, isAuthPath, resolveApiUrl } from "./config";
import { getApiEnvironment, isSameApiOrigin } from "./environments";
import { AuthRequiredError } from "./errors";
import { parseFeatureFlags, parseProfile } from "./session";
import {
  tokenStorage as defaultTokenStorage,
  getSessionGeneration,
  bumpSessionGeneration,
} from "./tokenStorage";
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

// vc19 startup hang fix. request() used to call fetch with no timeout unless the caller passed an
// AbortSignal. Calls made straight through apiClient.request (startup GET /v1/me) or straight through
// fetch (POST /v1/auth/refresh) had none, so a stalled mobile socket could hold the
// "Checking session..." screen for as long as the OS kept the connection open.
// Default timeout for requests that carry no signal of their own. Callers that pass a signal
// (v1.call, fetchWithAuth) keep their own timeout unchanged.
export const DEFAULT_REQUEST_TIMEOUT_MS = 20000;
// Per-request cap for the startup session check (/v1/me and the refresh it may trigger).
export const STARTUP_REQUEST_TIMEOUT_MS = 10000;
// Refresh the access token before /v1/me when it expires within this window.
export const PROACTIVE_REFRESH_SKEW_MS = 30000;

export class RequestTimeoutError extends Error {
  constructor(timeoutMs) {
    super(`Request timed out after ${timeoutMs}ms`);
    this.name = "RequestTimeoutError";
    this.code = "REQUEST_TIMEOUT";
    this.timedOut = true;
  }
}

// Runs fetchFn with a timeout. Resolves/rejects with the fetch result, or rejects with
// RequestTimeoutError. Always clears its timer (and unrefs it where supported) so no handle leaks.
function fetchWithTimeout(fetchFn, url, init, timeoutMs) {
  if (!(timeoutMs > 0) || typeof AbortController !== "function") {
    return fetchFn(url, init);
  }
  const controller = new AbortController();
  const callerSignal = init && init.signal;
  let onCallerAbort = null;
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else if (typeof callerSignal.addEventListener === "function") {
      onCallerAbort = () => controller.abort();
      callerSignal.addEventListener("abort", onCallerAbort);
    }
  }
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // ignore
      }
      reject(new RequestTimeoutError(timeoutMs));
    }, timeoutMs);
    timer?.unref?.();
  });
  const pending = Promise.resolve().then(() => fetchFn(url, { ...init, signal: controller.signal }));
  // If the timeout wins, a later rejection from the aborted fetch must not be unhandled.
  pending.catch(() => {});
  return Promise.race([pending, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
    if (onCallerAbort && typeof callerSignal.removeEventListener === "function") {
      callerSignal.removeEventListener("abort", onCallerAbort);
    }
  });
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeBase64UrlToString(input) {
  const clean = String(input).replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) return null;
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    buffer = (buffer << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

// Reads the exp claim (seconds) of a JWT access token, in ms. Returns null for opaque or malformed
// tokens, so callers fall back to the existing 401 -> refresh -> retry path. Never throws.
export function readJwtExpiryMs(token) {
  try {
    if (typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const json = decodeBase64UrlToString(parts[1]);
    if (!json) return null;
    const payload = JSON.parse(json);
    const exp = payload && typeof payload === "object" ? payload.exp : undefined;
    if (typeof exp !== "number" || !Number.isFinite(exp)) return null;
    return exp * 1000;
  } catch {
    return null;
  }
}

function apiOriginOf(getBaseUrl) {
  try {
    const base = getBaseUrl();
    return base ? new URL(String(base)).origin.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function createApiClient({
  fetchImpl,
  storage = defaultTokenStorage,
  getBaseUrl = getApiBaseUrl,
  onForcedSignOut,
  // F2: clears cached jobs and the offline queue on sign-out. Defaults to the real
  // cleanup; tests inject a fake. Never allowed to block or fail a sign-out.
  clearUserData,
  // vc19: the startup profile cache lives in SecureStore next to the tokens. Enabled for the real
  // token storage; tests that inject a storage fake opt in explicitly.
  profileCacheEnabled = storage === defaultTokenStorage,
} = {}) {
  let refreshInFlight = null;
  let signedOut = false;
  // Timeout applied to POST /v1/auth/refresh. Lowered only while a startup session check runs.
  let refreshTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS;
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
    // M-1: invalidate in-flight startup work synchronously, before any await.
    bumpSessionGeneration();
    refreshInFlight = null;
    await storage.wipe();
  }

  async function forceSignOut() {
    // M-1: forced sign-out is a session boundary from its first moment (server logout and the
    // deletion probe can take time before the tokens are wiped).
    bumpSessionGeneration();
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
      await rebindProfileCacheAfterRotation(refreshToken, pair);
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
      const response = await fetchWithTimeout(
        fetchFn,
        url,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ refresh_token: refreshToken }),
        },
        refreshTimeoutMs,
      );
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
      await rebindProfileCacheAfterRotation(refreshToken, pair);
      return pair;
    })().finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  }

  async function signIn({ email, username, password } = {}) {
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
      // Send both values unchanged. The sign-in screen trims the email; this
      // client must not trim, lowercase, or otherwise rewrite the email or the
      // password (leading/trailing spaces in a password are significant).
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
    // M-1 / L-1: signing in is a session boundary. Bump the generation first (synchronously) so an
    // earlier session's in-flight /v1/me can never write its profile back, then drop any cached
    // profile left by a previous user before the new tokens are saved.
    bumpSessionGeneration();
    await clearProfileCache();
    await storage.saveTokenPair(pair);
    signedOut = false;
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

  async function fetchBootstrapFlags(timeoutMs) {
    let flags = {};
    try {
      const bootstrapResponse = await request(
        "/v1/bootstrap",
        timeoutMs ? { method: "GET", timeoutMs } : { method: "GET" },
      );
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
    return flags;
  }

  // vc19: if the stored access token is a JWT whose exp has passed (or is within the skew) and a
  // refresh token exists, refresh once BEFORE /v1/me instead of paying a wasted 401 round trip.
  // Opaque or malformed tokens skip this and keep the existing 401 path. A refresh rejected with
  // 401 still forces sign-out inside refreshSession; any other refresh failure falls through to
  // /v1/me, which handles it as before.
  async function refreshIfAccessTokenExpired() {
    let accessToken = null;
    let refreshToken = null;
    try {
      accessToken = await storage.getAccessToken();
      refreshToken = await storage.getRefreshToken();
    } catch {
      return;
    }
    if (!refreshToken) return;
    const expMs = readJwtExpiryMs(accessToken);
    if (accessToken && (expMs == null || expMs - PROACTIVE_REFRESH_SKEW_MS > Date.now())) return;
    try {
      await refreshSession();
    } catch (error) {
      if (error instanceof AuthRequiredError) throw error;
      // Network / 5xx / timeout: continue to /v1/me.
    }
  }

  async function clearProfileCache() {
    try {
      if (!profileCacheEnabled) return;
      const { clearCachedProfile } = require("./profileCache");
      await clearCachedProfile();
    } catch {
      // best-effort
    }
  }

  // Current session binding tag for the profile cache (null when no refresh token).
  async function currentProfileBinding() {
    try {
      const [accessToken, refreshToken] = await Promise.all([
        storage.getAccessToken().catch(() => null),
        storage.getRefreshToken().catch(() => null),
      ]);
      if (!refreshToken) return null;
      const { profileBindingFor } = require("./profileCache");
      return profileBindingFor({ accessToken, refreshToken });
    } catch {
      return null;
    }
  }

  // M-1: true only while the session that started the work is still the current one AND a refresh
  // token is still stored.
  async function sessionUnchanged(startGen) {
    if (signedOut || getSessionGeneration() !== startGen) return false;
    try {
      if (!(await storage.getRefreshToken())) return false;
    } catch {
      return false;
    }
    return !signedOut && getSessionGeneration() === startGen;
  }

  async function rebindProfileCacheAfterRotation(oldRefreshToken, pair) {
    try {
      if (!profileCacheEnabled || !oldRefreshToken || !pair?.refreshToken) return;
      const { profileBindingFor, rebindCachedProfile } = require("./profileCache");
      const previous = profileBindingFor({ accessToken: null, refreshToken: oldRefreshToken });
      const next = profileBindingFor({ accessToken: pair.accessToken, refreshToken: pair.refreshToken });
      await rebindCachedProfile(previous, next);
    } catch {
      // cache is an optimization only
    }
  }

  // startGen: session generation captured before the /v1/me that produced this profile. The profile
  // is cached only if that session is still current and a refresh token is still stored.
  async function cacheProfile(profile, startGen = getSessionGeneration()) {
    try {
      if (!profileCacheEnabled) return;
      if (!(await sessionUnchanged(startGen))) return;
      const binding = await currentProfileBinding();
      if (!binding) return;
      const { saveCachedProfile } = require("./profileCache");
      const { isStaffRole } = require("@/utils/staffAccess");
      await saveCachedProfile(profile, apiOriginOf(getBaseUrl), {
        isStaffRole,
        binding,
        shouldWrite: () => sessionUnchanged(startGen),
      });
    } catch {
      // cache is an optimization only
    }
  }

  // options (all optional, used by startup):
  //   deferBootstrap: start /v1/bootstrap without waiting for it; resolves with flags {} and
  //     flagsPromise (never rejects; rejects-as-auth is delivered through forced sign-out).
  //   startup: proactive refresh of an expired access token, the shorter startup request timeout,
  //     and refresh the cached profile after /v1/me succeeds.
  async function loadSession({ deferBootstrap = false, startup = false } = {}) {
    // M-1: capture the session generation before any refresh or /v1/me call.
    const startGen = getSessionGeneration();
    const previousRefreshTimeout = refreshTimeoutMs;
    if (startup) {
      refreshTimeoutMs = STARTUP_REQUEST_TIMEOUT_MS;
      try {
        await refreshIfAccessTokenExpired();
      } catch (error) {
        refreshTimeoutMs = previousRefreshTimeout;
        throw error;
      }
    }
    let meResponse;
    try {
      meResponse = await request(
        "/v1/me",
        startup ? { method: "GET", timeoutMs: STARTUP_REQUEST_TIMEOUT_MS } : { method: "GET" },
      );
    } finally {
      refreshTimeoutMs = previousRefreshTimeout;
    }
    if (!meResponse.ok) {
      throw new Error(`Failed to load profile (${meResponse.status})`);
    }
    const mePayload = await meResponse.json();
    const profile = parseProfile(mePayload);
    // M-1: if the session was signed out, wiped, or replaced by another sign-in while /v1/me was in
    // flight, drop the late result: never cache it, never start bootstrap, never report a session.
    if (!(await sessionUnchanged(startGen))) {
      return { profile: null, flags: {}, stale: true, authenticated: false };
    }
    // Remember the verified profile (staff only) for the startup fallback on the next launch.
    await cacheProfile(profile, startGen);
    if (!(await sessionUnchanged(startGen))) {
      return { profile: null, flags: {}, stale: true, authenticated: false };
    }

    if (deferBootstrap) {
      const flagsPromise = fetchBootstrapFlags(startup ? STARTUP_REQUEST_TIMEOUT_MS : undefined).catch(
        (error) => {
          if (error instanceof AuthRequiredError) {
            // request()/refresh already ran forceSignOut and notified listeners.
            return {};
          }
          return {};
        },
      );
      return { profile, flags: {}, flagsPromise };
    }

    const flags = await fetchBootstrapFlags();
    return { profile, flags };
  }

  // Startup helper: the cached staff profile for the active origin, only while a refresh token
  // exists on this device. Returns null otherwise (never bypasses auth).
  async function getCachedStartupProfile() {
    try {
      if (signedOut || !profileCacheEnabled) return null;
      const refreshToken = await storage.getRefreshToken();
      if (!refreshToken) return null;
      const binding = await currentProfileBinding();
      if (!binding || signedOut) return null;
      const { readCachedProfile } = require("./profileCache");
      const { isStaffRole } = require("@/utils/staffAccess");
      return await readCachedProfile(apiOriginOf(getBaseUrl), { isStaffRole, binding });
    } catch {
      return null;
    }
  }

  async function logout() {
    // M-1: sign-out starts here; invalidate in-flight startup work before the server logout awaits.
    bumpSessionGeneration();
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
    // timeoutMs is ours, not a fetch option. Default applies only when the caller passed no signal.
    const { timeoutMs, ...restInit } = init;
    init = restInit;
    const effectiveTimeout =
      timeoutMs === 0
        ? 0
        : typeof timeoutMs === "number" && timeoutMs > 0
          ? timeoutMs
          : init.signal
            ? 0
            : DEFAULT_REQUEST_TIMEOUT_MS;
    const doFetch = (u, i) =>
      effectiveTimeout > 0 ? fetchWithTimeout(fetchFn, u, i, effectiveTimeout) : fetchFn(u, i);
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
      return doFetch(url, { ...fetchInit, headers });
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
    getCachedStartupProfile,
    getSessionGeneration,
    bumpSessionGeneration,
    refreshSession,
    forceSignOut,
    probeRefresh,
    subscribeForcedSignOut,
    wipeSession,
  };
}

export const apiClient = createApiClient();
