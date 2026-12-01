// Crash reporting (Sentry). Off unless EXPO_PUBLIC_SENTRY_DSN is set at build time.
// No DSN, org, project or auth token lives in the repo. Platform & DevOps own the
// Sentry account and provide the DSN per environment (see /workspace/prism/mobile-sentry.md).
//
// Everything sent is scrubbed first: no tokens, auth headers, Idempotency-Keys,
// cookies, signed URLs, emails, phone numbers, or request/response bodies.
import * as Sentry from "@sentry/react-native";
import { getApiEnvironment } from "../api/environments";

const REDACTED = "[Filtered]";

// Keys whose values are always removed. Matched by pattern on the normalized key
// (lower case, with "_", "-", "." and spaces removed), so customer.name, street,
// address_line1, accessToken, X-Api-Key and so on are all caught.
const SENSITIVE_KEY_RE = new RegExp(
  [
    // credentials
    "authorization", "cookie", "token", "secret", "password", "passwd", "apikey",
    "session", "^sid$", "bearer", "idempotency", "credential",
    // signed / private URLs and storage
    "^pdfurl$", "^fileurl$", "^uploadurl$", "presignedurl", "signedurl", "storagekey", "signature",
    // personal data
    "name$", "^username$", "email", "phone", "mobile", "^tel$", "telephone",
    "address", "street", "^line[12]$", "^city$", "postal", "zip",
    "^lat$", "^lng$", "^lon$", "latitude", "longitude", "coords", "coordinate", "location",
    "^ip$", "ipaddress",
  ].join("|")
);

// Normalized keys that look sensitive by pattern but carry code/debug info only.
const NEVER_FILTER_KEYS = new Set([
  "filename", "functionname", "modulename", "componentname", "routename",
  "screenname", "eventname", "typename", "packagename",
]);

// System contexts (os, app, runtime...) whose plain "name" is not personal.
const SYSTEM_CONTEXTS = new Set(["os", "app", "runtime", "device", "culture", "reactnativecontext", "expo", "trace"]);

export function isSensitiveKey(k) {
  const nk = normKey(k);
  if (NEVER_FILTER_KEYS.has(nk)) return false;
  return SENSITIVE_KEY_RE.test(nk);
}

// Keys that carry request/response bodies; removed outright.
const BODY_KEYS = new Set(
  ["body", "data", "request_body", "response_body", "requestbody", "responsebody", "payload"].map(
    (k) => normKey(k)
  )
);

function normKey(k) {
  return String(k).toLowerCase().replace(/[-_.\s]/g, "");
}

// Only credential-like values (16+ chars) so prose such as "Token refresh failed" survives (R2-2).
const BEARER_RE = /\b(Bearer|Basic|Token)\s+(?=[A-Za-z0-9\-._~+/=]{16,})[A-Za-z0-9\-._~+/=]+/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g;
// /v1/documents/pdf/{token} is a public, signed link.
const PDF_TOKEN_RE = /(\/v1\/documents\/pdf\/)[^\s/?#"']+/gi;
// Query strings (signed URL signatures, X-Amz-*, token=...) are dropped from any URL.
const URL_QUERY_RE = /(https?:\/\/[^\s?#"']+)[?#][^\s"']*/gi;
// "password":"v", token=v, Idempotency-Key: v, Cookie: sid=v ... (JSON, query and header style).
const KV_SENSITIVE_RE =
  /(["']?\b(?:password|passwd|secret|client[-_]?secret|token|access[-_]?token|refresh[-_]?token|id[-_]?token|authorization|proxy-authorization|cookie|set-cookie|sid|session(?:[-_]?id)?|idempotency[-_]key|x-idempotency-key|x-api-key|api[-_]?key)\b["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;&}]+)/gi;
const KV_SECRET_RE =
  /\b(access_token|refresh_token|token|idempotency[-_]key|signature|x-amz-signature|x-amz-credential|sig)=([^&\s"']+)/gi;

// KNOWN LIMITATION (D5b): a street address written as plain text inside an error message
// (e.g. "Geocode failed for 1234 Elm Street") is NOT detected. Addresses are filtered by key
// only. By Bryan's decision (Nov 30, 2026) there is no regex for free-text addresses, so never
// put addresses, names or other customer data in error strings; pass ids instead.
export function scrubString(value) {
  if (typeof value !== "string" || value.length === 0) return value;
  return value
    .replace(BEARER_RE, `$1 ${REDACTED}`)
    .replace(JWT_RE, REDACTED)
    .replace(PDF_TOKEN_RE, `$1${REDACTED}`)
    .replace(URL_QUERY_RE, "$1")
    .replace(KV_SECRET_RE, `$1=${REDACTED}`)
    .replace(KV_SENSITIVE_RE, `$1"${REDACTED}"`)
    .replace(EMAIL_RE, REDACTED)
    .replace(PHONE_RE, REDACTED);
}

export function scrubUrl(url) {
  if (typeof url !== "string") return url;
  return scrubString(url.split(/[?#]/)[0]);
}

export function scrubValue(value, depth = 0, allowKeys = null) {
  if (depth > 8) return REDACTED;
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const nk = normKey(k);
      if (BODY_KEYS.has(nk)) continue;
      if (!(allowKeys && allowKeys.has(nk)) && isSensitiveKey(k)) {
        out[k] = REDACTED;
        continue;
      }
      if (nk === "url" || nk === "to" || nk === "from") {
        out[k] = scrubUrl(v);
        continue;
      }
      out[k] = scrubValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

function scrubUser(user) {
  if (!user || typeof user !== "object") return undefined;
  const out = {};
  if (user.id != null) out.id = String(user.id);
  if (user.org_id != null) out.org_id = String(user.org_id);
  return Object.keys(out).length ? out : undefined;
}

export function scrubEvent(event) {
  if (!event || typeof event !== "object") return event;
  const e = { ...event };
  if (e.request) {
    const r = { ...e.request };
    delete r.data;
    delete r.cookies;
    delete r.headers;
    delete r.query_string;
    delete r.env;
    if (r.url) r.url = scrubUrl(r.url);
    e.request = r;
  }
  if (typeof e.message === "string") e.message = scrubString(e.message);
  if (e.logentry && typeof e.logentry === "object") e.logentry = scrubValue(e.logentry);
  if (e.exception && Array.isArray(e.exception.values)) {
    e.exception = {
      ...e.exception,
      values: e.exception.values.map((ex) => ({
        ...ex,
        value: scrubString(ex.value),
        ...(ex.stacktrace ? { stacktrace: scrubValue(ex.stacktrace) } : {}),
        ...(ex.mechanism ? { mechanism: scrubValue(ex.mechanism) } : {}),
      })),
    };
  }
  if (e.threads) e.threads = scrubValue(e.threads);
  if (e.extra) e.extra = scrubValue(e.extra);
  if (e.contexts) {
    const c = {};
    for (const [name, ctx] of Object.entries(e.contexts)) {
      if (normKey(name) === "response") continue;
      if (isSensitiveKey(name)) {
        c[name] = REDACTED;
        continue;
      }
      c[name] = SYSTEM_CONTEXTS.has(normKey(name))
        ? scrubValue(ctx, 1, new Set(["name", "appname"]))
        : scrubValue(ctx, 1);
    }
    // Device name can be the owner's name ("Bryan's iPhone").
    if (c.device && typeof c.device === "object") delete c.device.name;
    e.contexts = c;
  }
  if (e.tags) e.tags = scrubValue(e.tags);
  if (Array.isArray(e.breadcrumbs)) {
    e.breadcrumbs = e.breadcrumbs.map(scrubBreadcrumb).filter(Boolean);
  }
  const user = scrubUser(e.user);
  if (user) e.user = user;
  else delete e.user;
  return e;
}

const TOUCH_ALLOW_KEYS = new Set(["name"]);

export function scrubBreadcrumb(crumb) {
  if (!crumb || typeof crumb !== "object") return crumb;
  const b = { ...crumb };
  if (typeof b.message === "string") b.message = scrubString(b.message);
  if (b.data && b.category === "touch") {
    // Touch breadcrumbs carry component display names in data.path[].name (R2-1).
    const { path, ...rest } = b.data;
    b.data = scrubValue(rest, 0, TOUCH_ALLOW_KEYS);
    if (Array.isArray(path)) b.data.path = path.map((el) => scrubValue(el, 1, TOUCH_ALLOW_KEYS));
  } else if (b.data) {
    b.data = scrubValue(b.data);
  }
  return b;
}

let enabled = false;

export function getSentryDsn() {
  const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
  return typeof dsn === "string" && dsn.trim() ? dsn.trim() : null;
}

export function getSentryEnvironment() {
  const env = process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT;
  if (typeof env === "string" && env.trim()) return env.trim().toLowerCase();
  // Follow the API environment when it is a named one, so a stage build is
  // not tagged as production. An explicit EXPO_PUBLIC_SENTRY_ENVIRONMENT wins.
  const apiEnv = getApiEnvironment();
  if (apiEnv === "stage") return "stage";
  if (typeof __DEV__ !== "undefined" && __DEV__) return "development";
  if (apiEnv === "production") return "production";
  return "production";
}

/** Initializes Sentry when a DSN is configured. Returns true if enabled. Safe to call twice. */
export function initCrashReporting() {
  if (enabled) return true;
  const dsn = getSentryDsn();
  if (!dsn) return false;
  Sentry.init({
    dsn,
    environment: getSentryEnvironment(),
    sendDefaultPii: false,
    // No sample-rate keys: setting them (even to 0) makes the SDK install tracing/replay.
    enableAutoPerformanceTracing: false,
    integrations: (defaults) => defaults.filter((i) => i && i.name !== "MobileReplay"),
    attachScreenshot: false,
    attachViewHierarchy: false,
    maxBreadcrumbs: 50,
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: () => null,
    beforeBreadcrumb: (crumb) => scrubBreadcrumb(crumb),
  });
  enabled = true;
  return true;
}

export function isCrashReportingEnabled() {
  return enabled;
}

/** Wraps the root component (error boundary + touch breadcrumbs) only when enabled. */
export function wrapRoot(Component) {
  return enabled ? Sentry.wrap(Component) : Component;
}

/** Drops breadcrumbs already recorded (used by the account-deletion wipe). */
export function clearCrashBreadcrumbs() {
  if (!enabled) return;
  Sentry.getCurrentScope?.()?.clearBreadcrumbs?.();
  Sentry.getIsolationScope?.()?.clearBreadcrumbs?.();
}

/** Opaque ids only. Never pass name, email or phone. */
export function setCrashUser(user) {
  if (!enabled) return;
  if (!user || user.id == null) {
    Sentry.setUser(null);
    return;
  }
  const orgId = user.organization_id ?? user.organization?.id ?? null;
  Sentry.setUser(scrubUser({ id: user.id, org_id: orgId }) ?? null);
}

// Dev/QA crash test. Shown only in __DEV__, or when EXPO_PUBLIC_ENABLE_CRASH_TEST=1
// AND the Sentry environment is not "production".
export function isCrashTestEnabled({
  dev = typeof __DEV__ !== "undefined" && __DEV__,
  flag = process.env.EXPO_PUBLIC_ENABLE_CRASH_TEST,
  environment = getSentryEnvironment(),
} = {}) {
  if (String(environment ?? "").trim().toLowerCase() === "production") return dev === true;
  return dev === true || flag === "1";
}

export function triggerJsTestCrash() {
  throw new Error("PRISM+ crash test (JS). Safe to ignore.");
}

export function triggerNativeTestCrash() {
  Sentry.nativeCrash();
}
