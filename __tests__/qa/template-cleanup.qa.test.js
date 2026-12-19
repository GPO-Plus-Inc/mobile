// QA (Prism QA & Test) 0019 - template package cleanup guards + module-resolution smoke.
// No device/simulator here: this loads every route/screen module under jest-expo (native modules mocked),
// statically resolves every import specifier in src/, and renders the signature pad and offline status.
const fs = require("fs");
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const path = require("path");
const ROOT = path.join(__dirname, "../..");
const REMOVED = ["@gorhom/bottom-sheet", "@react-native-picker/picker", "color2k", "date-fns", "expo-audio", "expo-av",
  "expo-blur", "expo-calendar", "expo-clipboard", "expo-contacts", "expo-device", "expo-document-picker", "expo-gl",
  "expo-haptics", "expo-linear-gradient", "expo-sensors", "expo-symbols", "expo-three", "expo-video", "papaparse",
  "react-native-calendars", "react-native-graph", "react-native-purchases", "react-native-purchases-ui",
  "react-native-reanimated-carousel", "three", "yup"];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(jsx?|tsx?)$/.test(e.name)) out.push(p);
  }
  return out;
}
const SRC_FILES = [...walk(path.join(ROOT, "src")), ...walk(path.join(ROOT, "polyfills")),
  ...["App.tsx", "index.tsx", "index.web.tsx", "metro.config.js", "babel.config.js"].map((f) => path.join(ROOT, f)).filter(fs.existsSync),
  ...walk(path.join(ROOT, "__create"))];
const SPEC_RE = /(?:import\s[^'"]*?from\s*|import\s*\(\s*|require\s*\(\s*|^\s*import\s*)['"]([^'"]+)['"]/gm;
const specsOf = (f) => [...fs.readFileSync(f, "utf8").matchAll(SPEC_RE)].map((m) => m[1]);
const pkgName = (s) => (s.startsWith("@") ? s.split("/").slice(0, 2).join("/") : s.split("/")[0]);

describe("QA 0019: removed packages stay removed", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  test("not in package.json deps/devDeps", () => {
    const all = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(REMOVED.filter((r) => r in all)).toEqual([]);
  });
  test("no source/config/entry/polyfill file imports a removed package", () => {
    const hits = [];
    for (const f of SRC_FILES) for (const s of specsOf(f)) if (REMOVED.includes(pkgName(s))) hits.push(`${path.relative(ROOT, f)} -> ${s}`);
    expect(hits).toEqual([]);
  });
  test("no patches/ file targets a removed package; every patch targets an installed version", () => {
    const bad = [];
    // PM-35 (#63 N-2/N-3): only *.patch files are patches; a doc note next to a patch (e.g. the
    // decode-uri-component README) is ignored by patch-package and by this check.
    for (const p of fs.readdirSync(path.join(ROOT, "patches")).filter((f) => f.endsWith(".patch"))) {
      const m = p.match(/^(.+)\+(\d[^+]*)\.patch$/);
      const name = m[1].replace(/\+/g, "/");
      if (REMOVED.includes(name)) bad.push(`${p}: removed package`);
      const pj = path.join(ROOT, "node_modules", name, "package.json");
      if (!fs.existsSync(pj)) bad.push(`${p}: not installed`);
      else if (JSON.parse(fs.readFileSync(pj, "utf8")).version !== m[2]) bad.push(`${p}: version mismatch`);
    }
    expect(bad).toEqual([]);
  });
  test("app.json has no plugin for a removed package and no RevenueCat config", () => {
    const app = fs.readFileSync(path.join(ROOT, "app.json"), "utf8");
    const plugins = JSON.parse(app).expo.plugins.map((p) => (Array.isArray(p) ? p[0] : p));
    expect(plugins.filter((p) => REMOVED.includes(pkgName(p)))).toEqual([]);
    expect(app).not.toMatch(/revenuecat|purchases/i);
  });
});

describe("QA 0019: module-resolution smoke", () => {
  test("every bare import in src/ resolves from node_modules; every @/ and relative import exists", () => {
    const missing = [];
    const exts = ["", ".js", ".jsx", ".ts", ".tsx", ".native.js", ".native.jsx", ".ios.js", ".android.js", "/index.js", "/index.jsx", "/index.ts", "/index.tsx"];
    const existsAny = (base) => exts.some((e) => fs.existsSync(base + e));
    for (const f of walk(path.join(ROOT, "src"))) {
      for (const s of specsOf(f)) {
        if (s.startsWith("@/")) { if (!existsAny(path.join(ROOT, "src", s.slice(2)))) missing.push(`${path.relative(ROOT, f)} -> ${s}`); continue; }
        if (s.startsWith(".")) { if (!existsAny(path.resolve(path.dirname(f), s))) missing.push(`${path.relative(ROOT, f)} -> ${s}`); continue; }
        if (/\.(png|jpe?g|svg|ttf|otf|css|json)$/.test(s)) continue;
        // secfix N4: expo-notifications was removed until push ships (TODO(push)); this one import is in the unrouted legacy customer layout.
        if (s === "expo-notifications" && /src\/legacy\/customer-v2\/_layout\.jsx$/.test(f.split(path.sep).join("/"))) continue;
        if (!fs.existsSync(path.join(ROOT, "node_modules", pkgName(s), "package.json"))) missing.push(`${path.relative(ROOT, f)} -> ${s}`);
      }
    }
    expect(missing).toEqual([]);
  });

  // §3.5-path screens and components: requiring them evaluates their whole import graph.
  const MODULES = [
    "src/app/_layout.jsx", "src/app/sign-in.jsx", "src/app/sign-in-required.jsx", "src/app/index.jsx",
    "src/app/(tabs)/_layout.jsx", "src/app/(tabs)/jobs.jsx", "src/app/(tabs)/job/[id].jsx", "src/app/(tabs)/photos.jsx",
    "src/app/(tabs)/settings.jsx", "src/app/(tabs)/scanner.jsx", "src/app/(tabs)/schedule.jsx", "src/app/(tabs)/home.jsx",
    "src/components/SignaturePad.jsx", "src/components/JobDetail/SignatureModal.jsx", "src/components/OfflineSyncStatus.jsx",
    "src/hooks/usePhotoCapture.js", "src/hooks/useSignatureCapture.js", "src/hooks/useOfflineSync.js",
  ];
  test.each(MODULES)("loads %s", (rel) => {
    let mod;
    jest.isolateModules(() => { mod = require(path.join(ROOT, rel)); });
    expect(mod).toBeTruthy();
    const exported = mod.default ?? Object.values(mod)[0];
    expect(typeof exported === "function" || typeof exported === "object").toBe(true);
  });

  test("renders SignaturePad and OfflineSyncStatus without throwing", () => {
    const React = require("react");
    const renderer = require("react-test-renderer");
    const SignaturePad = require(path.join(ROOT, "src/components/SignaturePad.jsx")).default;
    const { OfflineSyncStatus } = require(path.join(ROOT, "src/components/OfflineSyncStatus.jsx"));
    let t1, t2;
    renderer.act(() => { t1 = renderer.create(React.createElement(SignaturePad, { onSave: () => {}, onCancel: () => {} })); });
    expect(t1.toJSON()).toBeTruthy();
    renderer.act(() => { t2 = renderer.create(React.createElement(OfflineSyncStatus, {})); });
    expect(t2).toBeTruthy();
    renderer.act(() => { t1.unmount(); t2.unmount(); });
  });
});
