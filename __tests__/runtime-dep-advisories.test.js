// Security spec 1.9 S30/E7: the expo-router runtime chain (expo-router -> query-string -> decode-uri-component)
// must resolve to a decode-uri-component that is patched against the malformed-percent-encoding DoS
// (GHSA-vcc3-ghjq-m6fr, GHSA-qr28-fpjm-wq7f; fixed in 0.5.1), and decoding must not throw on bad input.
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..");
const PATCHED = "0.5.1";

function cmpVersion(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function installedDecodeCopies() {
  const nm = path.join(ROOT, "node_modules");
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.name === "decode-uri-component") {
        const pj = path.join(p, "package.json");
        if (fs.existsSync(pj)) out.push({ dir: p, version: JSON.parse(fs.readFileSync(pj, "utf8")).version });
        continue;
      }
      if (e.name === "node_modules" || e.name.startsWith("@") || fs.existsSync(path.join(p, "node_modules"))) walk(p);
      if (e.name === "node_modules") walk(p);
    }
  };
  walk(nm);
  return out;
}

describe("S30/E7: decode-uri-component in the expo-router chain is patched", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));

  test("package.json overrides decode-uri-component to the patched version", () => {
    expect(pkg.overrides["decode-uri-component"]).toBe(PATCHED);
  });

  test("every decode-uri-component entry in package-lock.json is at or above the patched version", () => {
    const entries = Object.entries(lock.packages).filter(([k]) => k === "node_modules/decode-uri-component" || k.endsWith("/node_modules/decode-uri-component"));
    expect(entries.length).toBeGreaterThan(0);
    for (const [, v] of entries) expect(cmpVersion(v.version, PATCHED)).toBeGreaterThanOrEqual(0);
  });

  test("the copy that query-string (via expo-router) resolves is at or above the patched version", () => {
    const qsDir = path.dirname(require.resolve("query-string/package.json", { paths: [path.dirname(require.resolve("expo-router/package.json"))] }));
    // decode-uri-component's "exports" map does not expose ./package.json, so walk up from its entry file.
    let dir = path.dirname(require.resolve("decode-uri-component", { paths: [qsDir] }));
    while (!fs.existsSync(path.join(dir, "package.json")) || JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).name !== "decode-uri-component") {
      dir = path.dirname(dir);
    }
    const version = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version;
    expect(cmpVersion(version, PATCHED)).toBeGreaterThanOrEqual(0);
  });

  test("no installed copy of decode-uri-component is below the patched version", () => {
    const copies = installedDecodeCopies();
    expect(copies.length).toBeGreaterThan(0);
    for (const c of copies) expect(cmpVersion(c.version, PATCHED)).toBeGreaterThanOrEqual(0);
  });

  test("expo-router stays on 6.x (no SDK major bump was needed)", () => {
    expect(JSON.parse(fs.readFileSync(require.resolve("expo-router/package.json"), "utf8")).version).toMatch(/^6\./);
  });
});

describe("S30/E7: malformed percent-encoding is decoded without throwing or hanging", () => {
  const decode = require("decode-uri-component");
  const queryString = require("query-string");

  test("decode-uri-component loads as a callable CommonJS export", () => {
    expect(typeof decode).toBe("function");
  });

  const malformed = ["%E0%A4%A", "%", "%2", "%ZZ", "%C3", "%E0%A4", "%FF%FE%FF", "%ED%A0%80", "%" + "E0%A4%A".repeat(2000), "%" + "C3%".repeat(5000)];

  test.each(malformed.map((s) => [s.length > 40 ? s.slice(0, 20) + "...(" + s.length + ")" : s, s]))(
    "decode-uri-component(%s) returns a string quickly",
    (_label, input) => {
      const t = Date.now();
      let out;
      expect(() => {
        out = decode(input);
      }).not.toThrow();
      expect(typeof out).toBe("string");
      expect(Date.now() - t).toBeLessThan(2000);
    }
  );

  test("query-string.parse handles malformed values and keys without throwing", () => {
    const t = Date.now();
    let parsed;
    expect(() => {
      parsed = queryString.parse("a=%E0%A4%A&%E0%A4%A=b&c=%ZZ&d=st%C3%A5le&e=x+y");
    }).not.toThrow();
    expect(parsed.a).toBe("%E0%A4%A");
    expect(parsed.d).toBe("ståle");
    expect(parsed.e).toBe("x y");
    expect(Date.now() - t).toBeLessThan(2000);
  });

  test("well-formed input still decodes as before", () => {
    expect(decode("st%C3%A5le")).toBe("ståle");
    expect(decode("%F0%9F%98%80")).toBe("😀");
    expect(queryString.parseUrl("prismplus://job/1?tab=notes%20x&id=42").query).toEqual({ tab: "notes x", id: "42" });
  });
});
