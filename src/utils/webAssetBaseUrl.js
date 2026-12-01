/**
 * Web asset prefix for Skia locateFile (and similar loaders).
 *
 * Derived from Expo's experiments.baseUrl, which Platform sets to
 * "/tech-app" in the stage preview overlay. Falls back to "/" so a
 * root-hosted web build keeps the default LoadSkiaWeb path. The preview
 * path is never hardcoded here.
 */
export function webAssetBaseUrlFromConfig(config) {
  const raw = config && config.experiments && config.experiments.baseUrl;
  if (typeof raw !== "string") return "/";
  const trimmed = raw.trim();
  if (!trimmed) return "/";
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

export function getWebAssetBaseUrl() {
  let config = null;
  try {
    const Constants = require("expo-constants").default;
    config = (Constants && Constants.expoConfig) || null;
  } catch {
    config = null;
  }
  return webAssetBaseUrlFromConfig(config);
}

export function locateSkiaWebFile(file, baseUrl = getWebAssetBaseUrl()) {
  const name = String(file || "").replace(/^\/+/, "");
  const prefix =
    typeof baseUrl === "string" && baseUrl.trim()
      ? baseUrl.endsWith("/")
        ? baseUrl
        : `${baseUrl.trim()}/`
      : "/";
  return `${prefix}${name}`;
}
