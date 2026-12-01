const {
  locateSkiaWebFile,
  webAssetBaseUrlFromConfig,
} = require("../src/utils/webAssetBaseUrl");

describe("webAssetBaseUrl (Skia locateFile)", () => {
  it("falls back to / when experiments.baseUrl is missing or empty", () => {
    expect(webAssetBaseUrlFromConfig(undefined)).toBe("/");
    expect(webAssetBaseUrlFromConfig({})).toBe("/");
    expect(webAssetBaseUrlFromConfig({ experiments: {} })).toBe("/");
    expect(webAssetBaseUrlFromConfig({ experiments: { baseUrl: "" } })).toBe("/");
    expect(webAssetBaseUrlFromConfig({ experiments: { baseUrl: "   " } })).toBe(
      "/",
    );
  });

  it("derives the prefix from experiments.baseUrl and adds a trailing slash", () => {
    expect(
      webAssetBaseUrlFromConfig({ experiments: { baseUrl: "/tech-app" } }),
    ).toBe("/tech-app/");
    expect(
      webAssetBaseUrlFromConfig({ experiments: { baseUrl: "/tech-app/" } }),
    ).toBe("/tech-app/");
  });

  it("locateSkiaWebFile uses the derived prefix and falls back to /", () => {
    expect(locateSkiaWebFile("canvaskit.wasm", "/")).toBe("/canvaskit.wasm");
    expect(locateSkiaWebFile("canvaskit.wasm", "/tech-app")).toBe(
      "/tech-app/canvaskit.wasm",
    );
    expect(locateSkiaWebFile("/canvaskit.wasm", "/tech-app/")).toBe(
      "/tech-app/canvaskit.wasm",
    );
  });
});
