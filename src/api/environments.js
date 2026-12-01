/**
 * One source of truth for named API environments and their origins.
 * Origins are bare HTTPS hosts (no trailing slash, no /v1). resolveApiUrl
 * appends /v1/... paths. Stage never falls back to production.
 */

export const API_ENVIRONMENTS = Object.freeze({
  production: "https://api.prismplus.ai",
  stage: "https://stage-api.prismplus.ai",
});

export const PRODUCTION_API_ORIGIN = API_ENVIRONMENTS.production;
export const STAGE_API_ORIGIN = API_ENVIRONMENTS.stage;

const PRODUCTION_HOST = "api.prismplus.ai";
const STAGE_HOST = "stage-api.prismplus.ai";
const STAGE_WEB_HOST = "stage.prismplus.ai";

let runtimeOverride = null;

function trimOrigin(url) {
  if (!url || typeof url !== "string") return "";
  let trimmed = url.trim().replace(/\/+$/, "");
  // The historical preview shim used https://api.prismplus.ai/v1. Treat a
  // trailing /v1 as the same named origin so we never double it, and so a
  // mis-set "stage" URL that still ends in /v1 is recognized correctly.
  if (/\/v1$/i.test(trimmed)) {
    trimmed = trimmed.replace(/\/v1$/i, "").replace(/\/+$/, "");
  }
  return trimmed;
}

function hostOf(url) {
  const trimmed = String(url || "").trim();
  const match = trimmed.match(/^https?:\/\/([^/?#]+)/i);
  if (!match) return "";
  return match[1].replace(/\.$/, "").toLowerCase();
}

export function isProductionApiHost(url) {
  const host = hostOf(url);
  return host === PRODUCTION_HOST || host === `www.${PRODUCTION_HOST}`;
}

export function isStageApiHost(url) {
  const host = hostOf(url);
  return host === STAGE_HOST;
}

export function environmentForOrigin(url) {
  const origin = trimOrigin(url).toLowerCase();
  if (!origin) return null;
  if (origin === API_ENVIRONMENTS.production.toLowerCase()) return "production";
  if (origin === API_ENVIRONMENTS.stage.toLowerCase()) return "stage";
  return null;
}

/**
 * The stage web preview is hosted on stage.prismplus.ai. When the app is
 * running there, the API environment is locked to stage so a leftover
 * "Stage account" flag or a production EXPO_PUBLIC_API_BASE_URL cannot
 * send traffic (or tokens) to production.
 */
export function getLockedApiEnvironment() {
  if (typeof window !== "undefined" && window.location) {
    const host = String(window.location.hostname || "").toLowerCase();
    if (host === STAGE_WEB_HOST) return "stage";
  }
  return null;
}

export function isApiEnvironmentLocked() {
  return getLockedApiEnvironment() != null;
}

export function getApiEnvironment() {
  const locked = getLockedApiEnvironment();
  if (locked) return locked;

  if (runtimeOverride === "stage" || runtimeOverride === "production") {
    return runtimeOverride;
  }

  const fromEnvVar = String(process.env.EXPO_PUBLIC_API_ENV || "")
    .trim()
    .toLowerCase();
  if (fromEnvVar === "stage" || fromEnvVar === "production") {
    return fromEnvVar;
  }

  const inferred = environmentForOrigin(process.env.EXPO_PUBLIC_API_BASE_URL);
  if (inferred) return inferred;

  return "custom";
}

/**
 * Select production or stage at runtime (web QA preview / tests).
 * Unknown names throw; stage is never remapped to production.
 * A host lock (stage.prismplus.ai) rejects a switch to production.
 */
export function setApiEnvironment(env) {
  if (env !== "stage" && env !== "production") {
    throw new Error(`Unknown API environment: ${env}`);
  }
  const locked = getLockedApiEnvironment();
  if (locked && env !== locked) {
    throw new Error(`API environment is locked to ${locked}`);
  }
  runtimeOverride = env;
  return env;
}

/** Test helper. Do not use in app code. */
export function resetApiEnvironmentForTests() {
  runtimeOverride = null;
}

/**
 * Origin for a named environment. Stage has no production fallback: a
 * missing or unknown name throws rather than returning the prod host.
 */
export function originForEnvironment(env) {
  if (env === "stage") return API_ENVIRONMENTS.stage;
  if (env === "production") return API_ENVIRONMENTS.production;
  throw new Error(`No origin for API environment: ${env}`);
}

/**
 * In stage mode, any URL whose host is the production API is rejected.
 * Host comparison is exact (stage-api.prismplus.ai is not production).
 */
export function assertUrlAllowedForEnvironment(url, env = getApiEnvironment()) {
  if (env !== "stage") return url;
  if (isProductionApiHost(url)) {
    throw new Error(
      "Stage mode must not contact production (api.prismplus.ai)",
    );
  }
  return url;
}

/**
 * Token-storage key suffix. Production and custom keep the legacy keys
 * (`prism.v1.accessToken`) so existing prod sessions are unchanged.
 * Stage uses a separate suffix so a prod token is never read in stage
 * mode and a stage token is never sent to production.
 */
export function tokenKeySuffix(env = getApiEnvironment()) {
  return env === "stage" ? ".stage" : "";
}
