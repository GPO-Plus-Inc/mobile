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

// Build-time flag that unlocks setApiEnvironment("stage") and the web
// sign-in toggle. Platform must set EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1
// when exporting the QA preview at https://stage.prismplus.ai/tech-app.
// Never set this in eas.json (native production and preview builds stay
// locked to the baked origin).
export const STAGE_TOGGLE_FLAG = "EXPO_PUBLIC_ALLOW_STAGE_TOGGLE";
export const STAGE_TOGGLE_FLAG_VALUE = "1";

const PRODUCTION_HOST = "api.prismplus.ai";
const STAGE_HOST = "stage-api.prismplus.ai";
const STAGE_WEB_HOST = "stage.prismplus.ai";

let runtimeOverride = null;

/**
 * Canonical form for comparing a hostname (or a scheme://host origin with
 * no port or path): lowercase, with every trailing FQDN dot removed.
 * "stage.prismplus.ai." and "STAGE.prismplus.ai.." name the same host as
 * "stage.prismplus.ai", so an exact comparison must not tell them apart
 * (QA #40 F1). Every hostname comparison in this module goes through here.
 */
export function normalizeHostname(host) {
  return String(host || "").toLowerCase().replace(/\.+$/, "");
}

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

/**
 * Strip embedded tab/CR/LF, then leading and trailing C0 controls and spaces (U+0000-U+0020, the way the
 * WHATWG URL parser does; QA F4), then trim. Used before classifying a URL.
 * Backslashes are left in place so hasUnsafeAuthority can still see them.
 */
export function stripUrlControls(url) {
  if (typeof url !== "string") return "";
  return url
    .replace(/[\t\r\n]/g, "")
    .replace(/^[\u0000-\u0020]+/, "")
    .replace(/[\u0000-\u0020]+$/, "")
    .trim();
}

/**
 * Strip embedded tab/CR/LF and map backslash to slash before deciding
 * whether a string is an absolute http(s) or protocol-relative URL
 * (QA #27 F1). Also trims leading and trailing whitespace.
 */
export function normalizeUrlForClassification(url) {
  return stripUrlControls(url).replace(/\\/g, "/");
}

/**
 * Security L1 (#36 review): WHATWG parsers read `https:/host`, `https:host` and `https:///host` as the
 * host `host`, so any `http(s):` followed by ANY number of slashes (after backslash mapping) is absolute.
 * A bare protocol-relative URL needs two or more slashes. One pattern, used by every classifier below.
 */
const ABSOLUTE_PREFIX = "(?:https?:[/]*|[/]{2,})";
const ABSOLUTE_PREFIX_RE = new RegExp(`^${ABSOLUTE_PREFIX}`, "i");
const AUTHORITY_RE = new RegExp(`^${ABSOLUTE_PREFIX}([^/?#]*)`, "i");

export function isAbsoluteHttpUrl(url) {
  return typeof url === "string" && ABSOLUTE_PREFIX_RE.test(
    normalizeUrlForClassification(url),
  );
}

/** Raw authority (between :// and the first / ? #), after F1 normalization. */
export function rawAuthority(url) {
  const trimmed = normalizeUrlForClassification(url);
  // Protocol-relative URLs (`//host/...`) and `https:/host`, `https:host` are absolute: take the
  // authority after the scheme and its slashes.
  const match = trimmed.match(AUTHORITY_RE);
  return match ? match[1] : null;
}

const NON_ASCII = /[^\u0000-\u007f]/;

/**
 * Security L1 (pr24-r3-review): a host with ANY non-ASCII character (fullwidth or ideographic dots,
 * fullwidth letters, a soft hyphen ...) is a look-alike of a named API host. Native stacks that apply
 * IDNA (and Node's URL) fold such a host to ascii, while react-native-url-polyfill reads it literally,
 * so the two disagree. NFKC folds the compatibility forms (fullwidth letters and dots); everything
 * else that is still non-ASCII is unsafe by itself.
 */
export function foldHostLookalikes(authority) {
  if (typeof authority !== "string") return "";
  try {
    return authority.normalize("NFKC");
  } catch {
    return authority;
  }
}

export function hasNonAsciiAuthority(url) {
  const authority = rawAuthority(url);
  return authority !== null && NON_ASCII.test(authority);
}

export function hasUnsafeAuthority(url) {
  const stripped = stripUrlControls(url);
  // Prefer the pre-map authority so `https://api.prismplus.ai\\@x/...`
  // keeps the backslash inside the authority (Security #22 F1). Mapping
  // `\\` to `/` first would turn that into a path slash and hide it.
  const unmapped = stripped.match(AUTHORITY_RE);
  if (unmapped) {
    const authority = unmapped[1];
    if (NON_ASCII.test(authority)) return true;
    if (authority.includes("@") || authority.includes("\\")) return true;
    if (/:\d+/.test(authority)) return true;
    return false;
  }
  // Backslash-disguised absolute URLs (`https:\\host`, `\\host`) are
  // classified after mapping; their mapped authority is checked here.
  const mapped = stripped.replace(/\\/g, "/");
  const match = mapped.match(AUTHORITY_RE);
  if (!match) return false;
  const authority = match[1];
  if (NON_ASCII.test(authority)) return true;
  if (authority.includes("@")) return true;
  if (/:\d+/.test(authority)) return true;
  return false;
}

function parseApiUrl(url) {
  const trimmed = normalizeUrlForClassification(url);
  if (!isAbsoluteHttpUrl(trimmed)) return null;
  // Resolve protocol-relative URLs against https (named API origins are
  // https-only). This never treats `//host` as a same-document path.
  const absolute = /^[/]{2,}/.test(trimmed) ? `https:${trimmed}` : trimmed;
  const authority = rawAuthority(url);
  const foldedAbsolute = authority && NON_ASCII.test(authority)
    ? absolute.replace(authority, foldHostLookalikes(authority))
    : absolute;
  const unsafe = hasUnsafeAuthority(url);
  try {
    // WHATWG treats "\" as "/", so normalize only for effective-host
    // comparison after we have already flagged the raw authority.
    const parsed = new URL(foldedAbsolute.replace(/\\/g, "/"));
    return {
      scheme: parsed.protocol.replace(/:$/, "").toLowerCase(),
      hostname: normalizeHostname(parsed.hostname),
      port: parsed.port,
      origin: `${parsed.protocol.toLowerCase()}//${normalizeHostname(parsed.hostname)}`,
      authority,
      unsafe,
    };
  } catch {
    return {
      scheme: null,
      hostname: null,
      port: "",
      origin: null,
      authority,
      unsafe: true,
    };
  }
}

function isNamedProductionHost(hostname) {
  return hostname === PRODUCTION_HOST || hostname === `www.${PRODUCTION_HOST}`;
}

export function isProductionApiHost(url) {
  const parsed = parseApiUrl(url);
  if (!parsed || !parsed.hostname) return false;
  return isNamedProductionHost(parsed.hostname);
}

export function isStageApiHost(url) {
  const parsed = parseApiUrl(url);
  if (!parsed || parsed.unsafe || !parsed.hostname) return false;
  return parsed.hostname === STAGE_HOST;
}

/**
 * True when a relative path contains a `.` or `..` segment, including
 * percent-encoded forms (%2e, %2E, %2e%2e, .%2e, and encoded slashes
 * that create new segments). Those must not count as API-origin
 * (Security #27 I1).
 */
function hasDisallowedDotSegments(path) {
  const pathname = String(path).split(/[?#]/, 1)[0];
  let normalized = pathname;
  let previous;
  do {
    previous = normalized;
    normalized = normalized.replace(/%2e/gi, ".").replace(/%2f/gi, "/");
  } while (normalized !== previous);
  return normalized.split("/").some((segment) => segment === "." || segment === "..");
}

/**
 * Same-origin against the active API origin: scheme + host must match
 * exactly. Authorities containing @, \, or an explicit port (including
 * :443) never match a bare named origin, so they never receive a token.
 * A custom loopback origin that itself includes a port may match that
 * exact port and no other.
 */
export function isSameApiOrigin(url, baseUrl) {
  if (typeof url !== "string" || !url) return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  // Protocol-relative (`//host/...`) and http(s) URLs are absolute.
  // Trim first so a leading space or tab cannot disguise an absolute
  // URL as a relative path (Security #22 N3).
  if (isAbsoluteHttpUrl(trimmed)) {
    if (hasUnsafeAuthority(trimmed) && !hasUnsafeAuthority(baseUrl)) {
      return false;
    }
    const parsed = parseApiUrl(trimmed);
    const base = parseApiUrl(baseUrl);
    if (!parsed || !base || !parsed.hostname || !base.hostname) return false;
    if (parsed.scheme !== base.scheme) return false;
    if (parsed.hostname !== base.hostname) return false;
    const urlPort = rawPort(parsed.authority);
    const basePort = rawPort(base.authority);
    return urlPort === basePort;
  }
  // Reject dot-segments (including percent-encoded forms) before the
  // /v1 or /api prefix test, so /v1/../tech-app/x and /api + encoded .. forms
  // never count as API-origin (Security #27 I1).
  if (hasDisallowedDotSegments(trimmed)) return false;
  // Only API-relative paths are same-origin with the API and may be
  // resolved against the active origin. Other same-document paths
  // (for example /tech-app/canvaskit.wasm) must not be re-targeted at
  // the API host or receive a Bearer token.
  return /^(?:\/v1|\/api)(?:\/|$)/.test(trimmed);
}

function rawPort(authority) {
  if (!authority || authority.includes("@") || authority.includes("\\")) {
    return null;
  }
  const match = authority.match(/:(\d+)$/);
  return match ? match[1] : "";
}

export function environmentForOrigin(url) {
  // trimOrigin drops the path and trailing slashes, so a trailing dot here
  // is the host's FQDN dot.
  const origin = normalizeHostname(trimOrigin(url));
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
    const host = normalizeHostname(window.location.hostname);
    if (host === STAGE_WEB_HOST) return "stage";
  }
  return null;
}

export function isApiEnvironmentLocked() {
  return getLockedApiEnvironment() != null;
}

export function isStageToggleAllowed() {
  // Static property access so Metro inlines the value in `expo export`.
  // `process.env[STAGE_TOGGLE_FLAG]` is a computed access and is left as
  // a runtime lookup, which is empty in the static web bundle.
  return (
    String(process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE || "").trim() ===
    STAGE_TOGGLE_FLAG_VALUE
  );
}

function configuredApiEnvFromVar() {
  const fromEnvVar = String(process.env.EXPO_PUBLIC_API_ENV || "")
    .trim()
    .toLowerCase();
  if (!fromEnvVar) return null;
  if (fromEnvVar !== "stage" && fromEnvVar !== "production") {
    throw new Error(
      `Invalid EXPO_PUBLIC_API_ENV: ${fromEnvVar}. Expected "stage" or "production".`,
    );
  }
  return fromEnvVar;
}

function isBuildPinnedToProduction() {
  const fromEnvVar = configuredApiEnvFromVar();
  if (fromEnvVar === "production") return true;
  if (fromEnvVar === "stage") return false;
  return environmentForOrigin(process.env.EXPO_PUBLIC_API_BASE_URL) === "production";
}

export function getApiEnvironment() {
  const locked = getLockedApiEnvironment();
  if (locked) return locked;

  if (runtimeOverride === "stage" || runtimeOverride === "production") {
    return runtimeOverride;
  }

  const fromEnvVar = configuredApiEnvFromVar();
  const inferred = environmentForOrigin(process.env.EXPO_PUBLIC_API_BASE_URL);
  if (fromEnvVar && inferred && fromEnvVar !== inferred) {
    throw new Error(
      `EXPO_PUBLIC_API_ENV (${fromEnvVar}) does not match EXPO_PUBLIC_API_BASE_URL (${inferred})`,
    );
  }
  if (fromEnvVar) return fromEnvVar;
  if (inferred) return inferred;

  return "custom";
}

/**
 * Select production or stage at runtime (web QA preview / tests).
 * Unknown names throw; stage is never remapped to production.
 * A runtime switch to either environment requires
 * EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1, except that setApiEnvironment("production")
 * is allowed without the flag when the build is already pinned to production
 * (Security #22 N2). Selecting stage still requires the flag (or a host
 * lock to stage). A build pinned to production cannot switch to stage.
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
  if (env === "stage" && locked !== "stage") {
    if (!isStageToggleAllowed()) {
      throw new Error(
        `Stage environment can only be selected when ${STAGE_TOGGLE_FLAG}=${STAGE_TOGGLE_FLAG_VALUE}`,
      );
    }
    if (isBuildPinnedToProduction()) {
      throw new Error(
        "Cannot switch to stage: this build is pinned to production",
      );
    }
  }
  if (env === "production" && locked !== "production") {
    if (!isBuildPinnedToProduction() && !isStageToggleAllowed()) {
      throw new Error(
        `Production environment can only be selected at runtime when ${STAGE_TOGGLE_FLAG}=${STAGE_TOGGLE_FLAG_VALUE}`,
      );
    }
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
 * In stage mode, any URL whose effective host is the production API is
 * rejected, including bypass shapes (explicit port, userinfo, backslash).
 * Host comparison uses WHATWG parsing; stage-api.prismplus.ai is not
 * production. Unsafe authorities are also rejected so a port or userinfo
 * cannot sneak past the guard.
 */
export function assertUrlAllowedForEnvironment(url, env = getApiEnvironment()) {
  if (env !== "stage") return url;
  if (typeof url === "string" && isAbsoluteHttpUrl(url)) {
    const trimmed = normalizeUrlForClassification(url);
    // Proper URL parsing so :443, userinfo and backslash cannot hide
    // the production host. Unsafe authorities that do not resolve to
    // production (e.g. a presigned URL with a port) are not first-party
    // and must not receive a token (isSameApiOrigin), but they are not
    // rewritten to prod either. Protocol-relative and leading-whitespace
    // https URLs are treated as absolute (Security #22 N3).
    if (isProductionApiHost(trimmed)) {
      throw new Error(
        "Stage mode must not contact production (api.prismplus.ai)",
      );
    }
    // Security L1: NFKC-fold the host, then refuse any host that still (or originally) carries a
    // non-ASCII character. Such a host can resolve to production on a stack that applies IDNA.
    if (hasNonAsciiAuthority(trimmed)) {
      throw new Error(
        "Stage mode refuses a host with non-ASCII characters (look-alike of a named API host)",
      );
    }
    if (hasUnsafeAuthority(trimmed) && isNamedProductionHost(
      (parseApiUrl(trimmed) || {}).hostname,
    )) {
      throw new Error(
        "Stage mode must not contact production (api.prismplus.ai)",
      );
    }
    const parsed = parseApiUrl(trimmed);
    if (parsed && parsed.hostname === STAGE_HOST && parsed.scheme !== "https") {
      throw new Error(
        "Stage mode must use https://stage-api.prismplus.ai (refusing non-https stage origin)",
      );
    }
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
