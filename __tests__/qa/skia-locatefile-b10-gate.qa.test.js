// QA gate for mobile PR #39 (stage blocker B10: Skia locateFile ignores
// Emscripten's scriptDirectory) @ ceea3c90. Test-side only; builder tests untouched.
// Pins: the locateFile callback resolves canvaskit.wasm from
// experiments.baseUrl no matter what 2nd argument Emscripten passes; the
// resolved URL is the same for the preview root, nested routes, deep-link
// reloads and the phone wrapper page; root-hosted builds stay at /; the
// result is a same-origin absolute path (never off-origin / CDN / _expo
// bundle dir); the callback is wired web-only and forwards only the file.
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "../..");
const STAGE_WEB = "https://stage.prismplus.ai";
const SCRIPT_DIRS = [
  "https://stage.prismplus.ai/tech-app/_expo/static/js/web/",
  "/tech-app/_expo/static/js/web/",
  "https://cdn.example.com/",
  "http://localhost:8081/_expo/static/js/web/",
  "",
  undefined,
  null,
];

function withBaseUrl(baseUrl, run) {
  jest.isolateModules(() => {
    jest.doMock("expo-constants", () => ({
      __esModule: true,
      default: { expoConfig: baseUrl === undefined ? {} : { experiments: { baseUrl } } },
    }));
    run(require("../../src/utils/webAssetBaseUrl").locateSkiaWebFile);
  });
}

afterEach(() => {
  jest.dontMock("expo-constants");
});

describe("QA B10: locateSkiaWebFile as Emscripten locateFile(path, scriptDirectory)", () => {
  for (const base of ["/tech-app", "/tech-app/", " /tech-app "]) {
    test(`baseUrl ${JSON.stringify(base)}: every scriptDirectory resolves to /tech-app/canvaskit.wasm`, () => {
      withBaseUrl(base, (locateFile) => {
        for (const dir of SCRIPT_DIRS) {
          const out = locateFile("canvaskit.wasm", dir);
          expect(out).toBe("/tech-app/canvaskit.wasm");
          expect(out).not.toMatch(/_expo/);
          expect(out).not.toMatch(/^(?:[a-z]+:)?\/\//i);
        }
        expect(locateFile("canvaskit.wasm")).toBe("/tech-app/canvaskit.wasm");
        expect(locateFile("/canvaskit.wasm", SCRIPT_DIRS[0])).toBe("/tech-app/canvaskit.wasm");
      });
    });
  }

  test("root-hosted build (no / empty baseUrl): every scriptDirectory resolves to /canvaskit.wasm", () => {
    for (const base of [undefined, "", "   ", 5]) {
      withBaseUrl(base, (locateFile) => {
        for (const dir of SCRIPT_DIRS) expect(locateFile("canvaskit.wasm", dir)).toBe("/canvaskit.wasm");
      });
    }
  });

  test("resolved URL is identical for preview root, nested route, deep-link reload and phone wrapper", () => {
    withBaseUrl("/tech-app", (locateFile) => {
      const want = `${STAGE_WEB}/tech-app/canvaskit.wasm`;
      const pages = [
        `${STAGE_WEB}/tech-app/`,
        `${STAGE_WEB}/tech-app`,
        `${STAGE_WEB}/tech-app/jobs`,
        `${STAGE_WEB}/tech-app/jobs/64f0c0ffee/checklist`,
        `${STAGE_WEB}/tech-app/jobs/64f0c0ffee/checklist?tab=parts#top`,
        `${STAGE_WEB}/tech-app-phone.html?path=%2Ftech-app%2Fjobs%2F1`,
      ];
      for (const page of pages) {
        for (const dir of SCRIPT_DIRS) {
          expect(new URL(locateFile("canvaskit.wasm", dir), page).href).toBe(want);
        }
      }
    });
    withBaseUrl(undefined, (locateFile) => {
      for (const page of [`${STAGE_WEB}/`, `${STAGE_WEB}/jobs/1`, `${STAGE_WEB}/jobs/1?x=1#y`]) {
        expect(new URL(locateFile("canvaskit.wasm", SCRIPT_DIRS[0]), page).href).toBe(`${STAGE_WEB}/canvaskit.wasm`);
      }
    });
  });
});

describe("QA B10: wiring is web-only and forwards only the file name", () => {
  const web = fs.readFileSync(path.join(ROOT, "index.web.tsx"), "utf8");
  const native = fs.readFileSync(path.join(ROOT, "index.tsx"), "utf8");

  test("index.web.tsx: exactly one LoadSkiaWeb call, one-param arrow, one-arg forward", () => {
    const calls = web.match(/LoadSkiaWeb\(/g) || [];
    expect(calls).toHaveLength(1);
    const m = web.match(/LoadSkiaWeb\(\{\s*locateFile:\s*\(([^)]*)\)\s*=>\s*locateSkiaWebFile\(([^)]*)\)\s*\}\)/);
    expect(m).not.toBeNull();
    const params = m[1].split(",").map((s) => s.trim()).filter(Boolean);
    const args = m[2].split(",").map((s) => s.trim()).filter(Boolean);
    expect(params).toHaveLength(1);
    expect(args).toEqual([params[0].split(":")[0].trim()]);
    expect(web).not.toMatch(/locateFile:\s*locateSkiaWebFile\b/);
  });

  test("native entry and app.json never load Skia web / canvaskit or a CDN", () => {
    expect(native).not.toMatch(/LoadSkiaWeb|webAssetBaseUrl|canvaskit/);
    const app = fs.readFileSync(path.join(ROOT, "app.json"), "utf8");
    expect(app).not.toMatch(/canvaskit|tech-app/);
    const src = fs.readFileSync(path.join(ROOT, "src/utils/webAssetBaseUrl.js"), "utf8");
    expect(src).not.toMatch(/https?:\/\//);
    expect(src).not.toMatch(/unpkg|jsdelivr|cdnjs|cdn\./i);
  });
});
