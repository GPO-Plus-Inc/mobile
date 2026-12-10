const fs = require("fs");
const path = require("path");
const {
  locateSkiaWebFileWithBase,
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

  it("locateSkiaWebFileWithBase uses the given prefix and falls back to /", () => {
    expect(locateSkiaWebFileWithBase("canvaskit.wasm", "/")).toBe("/canvaskit.wasm");
    expect(locateSkiaWebFileWithBase("canvaskit.wasm", "/tech-app")).toBe(
      "/tech-app/canvaskit.wasm",
    );
    expect(locateSkiaWebFileWithBase("/canvaskit.wasm", "/tech-app/")).toBe(
      "/tech-app/canvaskit.wasm",
    );
  });
});

describe("locateSkiaWebFile as the Emscripten locateFile callback (QA B10)", () => {
  const BUNDLE_DIR = "https://h/tech-app/_expo/static/js/web/";

  // getWebAssetBaseUrl() requires expo-constants lazily at call time, so
  // every call runs inside the isolated registry that holds the mock.
  function withBaseUrl(baseUrl, run) {
    jest.isolateModules(() => {
      jest.doMock("expo-constants", () => ({
        __esModule: true,
        default: {
          expoConfig:
            baseUrl === undefined ? {} : { experiments: { baseUrl } },
        },
      }));
      run(require("../src/utils/webAssetBaseUrl").locateSkiaWebFile);
    });
  }

  afterEach(() => {
    jest.dontMock("expo-constants");
  });

  it("ignores Emscripten's scriptDirectory 2nd arg and resolves from the web base", () => {
    withBaseUrl("/tech-app", (locateFile) => {
      expect(locateFile("canvaskit.wasm", BUNDLE_DIR)).toBe(
        "/tech-app/canvaskit.wasm",
      );
    });
  });

  it("one-arg call resolves from the web base", () => {
    withBaseUrl("/tech-app", (locateFile) => {
      expect(locateFile("canvaskit.wasm")).toBe("/tech-app/canvaskit.wasm");
      expect(locateFile("/canvaskit.wasm")).toBe("/tech-app/canvaskit.wasm");
    });
  });

  it("root-hosted build (no baseUrl) stays at / even with a 2nd arg", () => {
    withBaseUrl(undefined, (locateFile) => {
      expect(locateFile("canvaskit.wasm")).toBe("/canvaskit.wasm");
      expect(locateFile("canvaskit.wasm", BUNDLE_DIR)).toBe("/canvaskit.wasm");
    });
  });

  it("index.web.tsx passes only the file name to locateSkiaWebFile", () => {
    const idx = fs.readFileSync(
      path.join(__dirname, "..", "index.web.tsx"),
      "utf8",
    );
    expect(idx).toMatch(
      /LoadSkiaWeb\(\{ locateFile: \(file: string\) => locateSkiaWebFile\(file\) \}\)/,
    );
    expect(idx).not.toMatch(/locateFile:\s*locateSkiaWebFile\b/);
  });
});
