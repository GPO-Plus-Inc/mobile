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

/**
 * Explicit-base form, for tests and any caller that already knows the
 * prefix. Not for use as an Emscripten locateFile callback.
 */
export function locateSkiaWebFileWithBase(file, baseUrl) {
  const name = String(file || "").replace(/^\/+/, "");
  const prefix =
    typeof baseUrl === "string" && baseUrl.trim()
      ? baseUrl.endsWith("/")
        ? baseUrl
        : `${baseUrl.trim()}/`
      : "/";
  return `${prefix}${name}`;
}

/**
 * Skia/Emscripten locateFile callback. Emscripten calls
 * locateFile(path, scriptDirectory); the second argument is the JS bundle
 * directory (e.g. .../_expo/static/js/web/), not where the web export puts
 * canvaskit.wasm, so it is deliberately ignored and the prefix always comes
 * from experiments.baseUrl.
 */
export function locateSkiaWebFile(file) {
  return locateSkiaWebFileWithBase(file, getWebAssetBaseUrl());
}
