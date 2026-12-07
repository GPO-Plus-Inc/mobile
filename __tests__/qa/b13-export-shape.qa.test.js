// QA gate for B13 (mobile PR #43): "TypeError: (0, u.default) is not a function" on every
// tab screen after sign-in. Five screens default-imported src/utils/useUser, which only
// exported a named useUser, and jest missed it because screen tests mocked `default`.
// These pins use the REAL module shapes (no mocks):
//  (A) the real useUser module export shape is pinned;
//  (B) every import binding in the app (src/, polyfills/, __create/, root entries, plus the
//      Metro web/shared polyfill aliases) resolves to an export the target really has;
//  (C) every jest mock factory of an app module may only offer exports the real module has,
//      so a mock can no longer paper over a default-vs-named mismatch.
const fs = require("fs");
const path = require("path");
const parser = require("@babel/parser");

const ROOT = path.join(__dirname, "..", "..");
const EXT = [".js", ".jsx", ".ts", ".tsx", ".web.js", ".web.jsx", ".web.ts", ".web.tsx"];
// Mirrors metro.config.js WEB_ALIASES / SHARED_ALIASES for bare package names.
const ALIAS = {
  "expo-secure-store": "polyfills/web/secureStore.web.ts",
  "react-native-webview": "polyfills/web/webview.web.tsx",
  "react-native-safe-area-context": "polyfills/web/safeAreaContext.web.jsx",
  "react-native-maps": "polyfills/web/maps.web.jsx",
  "expo-status-bar": "polyfills/web/statusBar.web.tsx",
  "expo-location": "polyfills/web/location.web.ts",
  "expo-notifications": "polyfills/web/notifications.web.tsx",
  "expo-image": "polyfills/shared/expo-image.tsx",
};

function walk(d, o = []) {
  if (!fs.existsSync(d)) return o;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, o);
    else if (/\.(jsx?|tsx?)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) o.push(p);
  }
  return o;
}
const parse = (f) => parser.parse(fs.readFileSync(f, "utf8"), { sourceType: "module", plugins: ["jsx", "typescript", "exportDefaultFrom"], errorRecovery: true });
function resolve(from, spec, useAlias = true) {
  if (useAlias && ALIAS[spec] && !from.includes(`${path.sep}polyfills${path.sep}`)) return path.join(ROOT, ALIAS[spec]);
  let base;
  if (spec.startsWith("@/")) base = path.join(ROOT, "src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const p of [base, ...EXT.map((x) => base + x), ...EXT.map((x) => path.join(base, "index" + x))]) {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return "UNRESOLVED";
}
const cache = new Map();
function exportsOf(f, seen = new Set()) {
  if (cache.has(f)) return cache.get(f);
  const r = { names: new Set(), def: false, open: false };
  if (seen.has(f)) return { ...r, open: true };
  seen.add(f);
  const src = fs.readFileSync(f, "utf8");
  for (const n of parse(f).program.body) {
    if (n.type === "ExportDefaultDeclaration") r.def = true;
    else if (n.type === "ExportNamedDeclaration") {
      const d = n.declaration;
      if (d && d.id) r.names.add(d.id.name);
      if (d && d.declarations) for (const v of d.declarations) v.id.type === "Identifier" ? r.names.add(v.id.name) : (r.open = true);
      for (const s of n.specifiers || []) {
        const nm = s.exported.name || s.exported.value;
        nm === "default" ? (r.def = true) : r.names.add(nm);
      }
    } else if (n.type === "ExportAllDeclaration") {
      const t = resolve(f, n.source.value);
      if (t && t !== "UNRESOLVED") { const e = exportsOf(t, seen); e.names.forEach((x) => r.names.add(x)); if (e.open) r.open = true; } else r.open = true;
    } else if (n.type === "ExpressionStatement" && /^(module\.)?exports\b/.test(src.slice(n.start, n.end))) r.open = true; // CommonJS: not checked
  }
  cache.set(f, r);
  return r;
}
const rel = (f) => path.relative(ROOT, f);
const has = (e, want) => e.open || (want === "default" ? e.def : e.names.has(want));

describe("QA B13 (A): the real src/utils/useUser export shape", () => {
  test("exports exactly { useUser, default } and default is the same hook (no mock)", () => {
    const mod = jest.requireActual("../../src/utils/useUser");
    expect(Object.keys(mod).filter((k) => k !== "__esModule").sort()).toEqual(["default", "useUser"]);
    expect(typeof mod.useUser).toBe("function");
    expect(mod.default).toBe(mod.useUser);
  });
  test("statically: the module source declares a named useUser and a default export", () => {
    const e = exportsOf(path.join(ROOT, "src/utils/useUser.js"));
    expect(e.names.has("useUser")).toBe(true);
    expect(e.def).toBe(true);
  });
});

describe("QA B13 (B): every app import binding exists in the module it imports", () => {
  const files = [
    ...walk(path.join(ROOT, "src")), ...walk(path.join(ROOT, "polyfills")), ...walk(path.join(ROOT, "__create")),
    ...["App.tsx", "index.tsx", "index.web.tsx"].map((x) => path.join(ROOT, x)).filter((p) => fs.existsSync(p)),
  ];
  test("scans a real app (sanity)", () => { expect(files.length).toBeGreaterThan(100); });
  test("no default-vs-named (or missing named) import mismatch anywhere", () => {
    const bad = [];
    let checked = 0;
    for (const f of files) {
      const visit = (n) => {
        if (!n || typeof n !== "object") return;
        if (Array.isArray(n)) { n.forEach(visit); return; }
        if ((n.type === "ImportDeclaration" && n.importKind !== "type") || (n.type === "ExportNamedDeclaration" && n.source)) {
          const t = resolve(f, n.source.value);
          if (t === "UNRESOLVED") bad.push(`${rel(f)}:${n.loc.start.line}: unresolved ${n.source.value}`);
          else if (t && /\.(jsx?|tsx?)$/.test(t)) {
            const e = exportsOf(t);
            for (const s of n.specifiers || []) {
              if (s.importKind === "type" || s.exportKind === "type" || s.type === "ImportNamespaceSpecifier") continue;
              const want = s.type === "ImportDefaultSpecifier" ? "default" : s.type === "ImportSpecifier" ? (s.imported.name || s.imported.value) : s.local.name;
              checked++;
              if (!has(e, want)) bad.push(`${rel(f)}:${n.loc.start.line}: ${want === "default" ? "default import" : `{ ${want} }`} from "${n.source.value}" but ${rel(t)} has no such export`);
            }
          }
        }
        for (const k in n) if (k !== "loc" && n[k] && typeof n[k] === "object") visit(n[k]);
      };
      visit(parse(f).program);
    }
    expect(checked).toBeGreaterThan(300);
    expect(bad).toEqual([]);
  });
});

describe("QA B13 (C): jest mocks of app modules only offer exports the real module has", () => {
  test("no mock factory adds a `default` (or named export) the real module lacks", () => {
    const tests = walk(path.join(ROOT, "__tests__"));
    const bad = [];
    let checked = 0;
    for (const f of tests) {
      const visit = (n) => {
        if (!n || typeof n !== "object") return;
        if (Array.isArray(n)) { n.forEach(visit); return; }
        if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && n.callee.object.name === "jest"
          && ["mock", "doMock"].includes(n.callee.property.name) && n.arguments[0] && n.arguments[0].type === "StringLiteral" && n.arguments[1]) {
          const t = resolve(f, n.arguments[0].value, false);
          const fac = n.arguments[1];
          if (t && t !== "UNRESOLVED" && t.startsWith(path.join(ROOT, "src")) && /Function/.test(fac.type)) {
            // the factory's returned object literal: `() => ({...})` or a block ending in `return {...}`
            let obj = fac.body.type === "ObjectExpression" ? fac.body : null;
            if (!obj && fac.body.type === "BlockStatement") {
              const ret = [...fac.body.body].reverse().find((s) => s.type === "ReturnStatement");
              if (ret && ret.argument && ret.argument.type === "ObjectExpression") obj = ret.argument;
            }
            if (obj) {
              const e = exportsOf(t);
              for (const p of obj.properties) {
                if (p.type !== "ObjectProperty" || p.computed) continue;
                const key = p.key.name || p.key.value;
                if (key === "__esModule") continue;
                checked++;
                if (!has(e, key)) bad.push(`${rel(f)}:${p.loc.start.line}: mock of ${rel(t)} offers "${key}" which the real module does not export`);
              }
            }
          }
        }
        for (const k in n) if (k !== "loc" && n[k] && typeof n[k] === "object") visit(n[k]);
      };
      visit(parse(f).program);
    }
    expect(checked).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });
});
