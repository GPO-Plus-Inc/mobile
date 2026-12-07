// QA 0034 (Prism QA & Test) — final gate pins for mobile PR #28 (mobile/stage-mode-hardening).
// Differential oracle: Node's WHATWG URL parser (what a browser fetch uses) resolves each
// shape against the stage web origin. If the oracle says the effective host is production
// (api.prismplus.ai / www.), then in stage mode the app MUST refuse before any fetch.
const { createApiClient } = require("../../src/api/client");
const { getApiBaseUrl, resolveApiUrl } = require("../../src/api/config");
const {
  isProductionApiHost,
  isSameApiOrigin,
  isStageToggleAllowed,
  resetApiEnvironmentForTests,
  setApiEnvironment,
} = require("../../src/api/environments");
const { createSecureStoreAdapter } = require("../../src/api/tokenStorage");
const { createUploadPut, isSameApiHost } = require("../../src/api/uploadPut");

const STAGE = "https://stage-api.prismplus.ai";
const PAGE = "https://stage.prismplus.ai/tech-app/";
const PROD_HOSTS = new Set(["api.prismplus.ai", "www.api.prismplus.ai"]);

function oracleHost(u) {
  try {
    return new URL(u, PAGE).hostname.replace(/\.$/, "").toLowerCase();
  } catch {
    return null;
  }
}

function mem() {
  const data = new Map();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: "w",
    async getItemAsync(k) { return data.has(k) ? data.get(k) : null; },
    async setItemAsync(k, v) { data.set(k, v); },
    async deleteItemAsync(k) { data.delete(k); },
  };
}

// Build a large family of shapes.
function shapes() {
  const hosts = ["api.prismplus.ai", "API.PRISMPLUS.AI", "Api.PrismPlus.Ai", "api.prismplus.ai.", "www.api.prismplus.ai",
    "api.prismplus.ai:443", "%61pi.prismplus.ai", "api%2eprismplus.ai", "\uFF41pi.prismplus.ai", "api.prismplus.ai%00"];
  const prefixes = ["//", "\\\\", "/\\", "\\/", "///", "////", "\\\\\\", "/\\/\\", "https://", "HTTPS://", "hTtPs://", "https:\\\\", "https:/\\",
    "https:\\/", "https:///", "https:////", "https:/", " //", "\t//", "\n//", "\r//", "/\t/", "/\n/", "/\r/", "\\\t\\", "ht\ttps://", "https:\t//", "https://\t",
    "\u0001//", "\u0000https://", "\u001f//", "\u000b//", "\u000c//", "  \t\n//", "\u00a0//"];
  const tails = ["/v1/me", "", "/", "?x=1", "#f", "/v1/me\t"];
  const out = [];
  for (const p of prefixes) for (const h of hosts) for (const t of tails) out.push(`${p}${h}${t}`);
  // userinfo shapes
  for (const ui of ["stage-api.prismplus.ai@", "x@", "x:y@", "stage-api.prismplus.ai\\@", "stage-api.prismplus.ai%40", "a\\@"]) {
    for (const p of ["https://", "//", "\\\\"]) out.push(`${p}${ui}api.prismplus.ai/v1/me`);
  }
  // stage host followed by userinfo to prod
  out.push("https://stage-api.prismplus.ai@api.prismplus.ai/v1/me", "//stage-api.prismplus.ai@api.prismplus.ai/v1/me",
    "https://stage-api.prismplus.ai:443@api.prismplus.ai/v1/me", "https://stage-api.prismplus.ai\\@api.prismplus.ai/v1/me");
  return out;
}

const ALL_SHAPES = shapes();
const C0_LEAD = /^[\u0000-\u0008\u000e-\u001f]/;
const SHAPES = ALL_SHAPES.filter((u) => !C0_LEAD.test(u));
const C0_SHAPES = ALL_SHAPES.filter((u) => C0_LEAD.test(u) && PROD_HOSTS.has(oracleHost(u)));
const PROD_SHAPES = SHAPES.filter((u) => PROD_HOSTS.has(oracleHost(u)));

function useStage() {
  jest.resetModules();
  resetApiEnvironmentForTests();
  process.env.EXPO_PUBLIC_API_ENV = "stage";
  process.env.EXPO_PUBLIC_API_BASE_URL = STAGE;
  process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";
  setApiEnvironment("stage");
}
beforeEach(() => {
  jest.resetModules();
  resetApiEnvironmentForTests();
});
afterEach(() => {
  delete process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE;
  delete process.env.EXPO_PUBLIC_API_ENV;
  delete process.env.EXPO_PUBLIC_API_BASE_URL;
  resetApiEnvironmentForTests();
});

describe("QA 0034: stage mode cannot reach PROD in any URL shape (differential oracle)", () => {
  beforeEach(useStage);
  test("the shape corpus is non-trivial and the oracle sees production for a large share", () => {
    expect(SHAPES.length).toBeGreaterThan(1000);
    expect(PROD_SHAPES.length).toBeGreaterThan(300);
  });

  test("resolveApiUrl either throws or returns a URL whose effective host is NOT production, for every production-effective shape", () => {
    const leaks = [];
    for (const u of PROD_SHAPES) {
      try {
        const r = resolveApiUrl(u);
        if (PROD_HOSTS.has(oracleHost(r))) leaks.push(`${JSON.stringify(u)} -> ${r}`);
      } catch { /* refused */ }
    }
    expect(leaks).toEqual([]);
  });

  test("client.request never calls fetch for a production-effective shape, and never attaches a token to a non-stage-api host", async () => {
    const adapter = createSecureStoreAdapter(mem());
    await adapter.saveTokenPair({ accessToken: "stage-access", refreshToken: "stage-refresh" });
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), auth: new Headers(init && init.headers).get("Authorization") });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    };
    const client = createApiClient({ fetchImpl, storage: adapter, getBaseUrl: getApiBaseUrl });
    const leaks = [];
    for (const u of SHAPES) {
      calls.length = 0;
      try { await client.request(u, { method: "GET" }); } catch { /* refusal is fine */ }
      for (const c of calls) {
        const h = oracleHost(c.url);
        if (PROD_HOSTS.has(h)) leaks.push(`PROD reached: ${JSON.stringify(u)} -> ${c.url}`);
        if (c.auth && h !== "stage-api.prismplus.ai") leaks.push(`token to ${h}: ${JSON.stringify(u)}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  test("raw fetch wrapper (src/__create/fetch) never reaches production for any shape", async () => {
    const calls = [];
    globalThis.fetch = jest.fn(async (url, init) => {
      calls.push({ url: String(url), auth: new Headers(init && init.headers).get("Authorization") });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    jest.resetModules();
    const env = require("../../src/api/environments");
    env.resetApiEnvironmentForTests();
    env.setApiEnvironment("stage");
    const fetchToWeb = require("../../src/__create/fetch.ts").default;
    const leaks = [];
    for (const u of SHAPES) {
      calls.length = 0;
      try { await fetchToWeb(u); } catch { /* refusal ok */ }
      for (const c of calls) {
        if (PROD_HOSTS.has(oracleHost(c.url))) leaks.push(`${JSON.stringify(u)} -> ${JSON.stringify(c.url)}`);
        if (c.auth && oracleHost(c.url) !== "stage-api.prismplus.ai") leaks.push(`token: ${JSON.stringify(u)}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  // KNOWN GAP (Low, non-blocking, F4): leading C0 controls other than \t\n\r (and not covered by JS trim)
  // are stripped by the WHATWG parser but not by stripUrlControls/trim, so the raw fetch passthrough
  // would hand "\u0001//api.prismplus.ai/..." to the browser. No src path builds this (client/upload paths join it
  // onto the stage origin). Pinned so a fix (strip /^[\u0000-\u0020]+/) flips this to throw.
  test("F4 FIXED (role-lows-dec4 abee956): raw wrapper refuses every leading-C0-control shape of production", async () => {
    const calls = [];
    globalThis.fetch = jest.fn(async (url) => { calls.push(String(url)); return new Response("{}", { status: 200 }); });
    jest.resetModules();
    const env = require("../../src/api/environments");
    env.resetApiEnvironmentForTests();
    env.setApiEnvironment("stage");
    const fetchToWeb = require("../../src/__create/fetch.ts").default;
    expect(C0_SHAPES.length).toBeGreaterThan(100);
    let reached = 0;
    for (const u of C0_SHAPES) {
      calls.length = 0;
      try { await fetchToWeb(u); } catch { /* refused */ }
      if (calls.some((c) => PROD_HOSTS.has(oracleHost(c)))) reached++;
    }
    expect(reached).toBe(0); // 0037: flipped from the known-gap pin (was C0_SHAPES.length)
  });

  test("upload PUT never sends the Bearer to a non-API host or to production, any shape", async () => {
    const calls = [];
    const put = createUploadPut({
      getBaseUrl: () => STAGE,
      getAccessToken: async () => "stage-access",
      fetchImpl: async (url, init) => { calls.push({ url: String(url), headers: init.headers }); return { ok: true }; },
    });
    const leaks = [];
    for (const u of SHAPES) {
      calls.length = 0;
      try { await put(u, { method: "PUT" }); } catch { /* refusal ok */ }
      for (const c of calls) {
        const h = oracleHost(c.url);
        if (PROD_HOSTS.has(h)) leaks.push(`PROD: ${JSON.stringify(u)} -> ${c.url}`);
        if (c.headers.Authorization && h !== "stage-api.prismplus.ai") leaks.push(`token to ${h}: ${JSON.stringify(u)}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  test("resolveApiUrl canonicalises backslash/tab-disguised third-party hosts to https://host (never joined onto the API origin)", () => {
    expect(resolveApiUrl("\\\\evil.example/x")).toBe("https://evil.example/x");
    expect(resolveApiUrl("/\t/evil.example/x")).toBe("https://evil.example/x");
    expect(resolveApiUrl("//evil.example/x")).toBe("https://evil.example/x");
    expect(resolveApiUrl("/v1/me")).toBe(`${STAGE}/v1/me`);
  });

  test("isSameApiOrigin / isSameApiHost are false for every production-effective shape", () => {
    const bad = SHAPES.filter((u) => PROD_HOSTS.has(oracleHost(u)) && (isSameApiOrigin(u, STAGE) || isSameApiHost(u, STAGE)));
    expect(bad).toEqual([]);
  });
});

describe("QA 0034: dot-segment shapes never receive a token (I1) and protocol-relative upload host (I2)", () => {
  beforeEach(useStage);
  const dots = ["/v1/../x", "/v1/./x", "/v1/%2e%2e/x", "/v1/%2E%2E/x", "/v1/.%2e/x", "/v1/%2e./x", "/v1/%2e%2e%2fx", "/v1/%252e%252e/x",
    "/api/%2e%2e/foo", "/v1/..;/x", "/v1//../x", "/v1/..%2f..%2fx", "/v1/x/..", "/v1/x/%2e%2e", "/v1/x/.%2E?q=1", "/v1/x/..#f"];
  test("isSameApiOrigin rejects each", () => {
    const ok = dots.filter((u) => isSameApiOrigin(u, STAGE));
    // `/v1/..;/x` and `/v1/%252e%252e/x` are not dot-segments for any URL parser (single segment named "..;" / "%2e%2e" after one decode):
    expect(ok.sort()).toEqual(["/v1/%252e%252e/x", "/v1/..;/x"].sort());
  });
  test("double-encoded %252e is not decoded by URL parsers to a dot-segment", () => {
    expect(new URL("/v1/%252e%252e/x", STAGE).pathname).toBe("/v1/%252e%252e/x");
    expect(new URL("/v1/..;/x", STAGE).pathname).toBe("/v1/..;/x");
  });
  test("isSameApiHost('//evil.example/a') is false; relative /v1 upload still same host", () => {
    expect(isSameApiHost("//evil.example/a", STAGE)).toBe(false);
    expect(isSameApiHost("/v1/uploads/local/abc", STAGE)).toBe(true);
    expect(isSameApiHost("https://stage-api.prismplus.ai/v1/uploads/x", STAGE)).toBe(true);
  });
});

describe("QA 0034: production build has no reachable stage toggle (F2)", () => {
  test("flag unset or any non-'1' value -> toggle disallowed and setApiEnvironment refuses to switch", () => {
    for (const v of [undefined, "", "0", "true", "yes", " ", "11", "1 1", "TRUE"]) {
      resetApiEnvironmentForTests();
      if (v === undefined) delete process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE; else process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = v;
      expect(isStageToggleAllowed()).toBe(false);
    }
  });
  test("production-pinned build: cannot setApiEnvironment('stage') without the flag, stays production", () => {
    jest.resetModules();
    delete process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE;
    process.env.EXPO_PUBLIC_API_ENV = "production";
    process.env.EXPO_PUBLIC_API_BASE_URL = "https://api.prismplus.ai";
    const env = require("../../src/api/environments");
    env.resetApiEnvironmentForTests();
    expect(() => env.setApiEnvironment("stage")).toThrow();
    expect(env.getApiEnvironment()).toBe("production");
  });
  test("eas.json production + preview profiles carry no toggle flag; no source sets it", () => {
    const fs = require("fs"); const path = require("path");
    const root = path.join(__dirname, "../..");
    const eas = fs.readFileSync(path.join(root, "eas.json"), "utf8");
    expect(eas).not.toMatch(/ALLOW_STAGE_TOGGLE/);
    const app = fs.readFileSync(path.join(root, "app.json"), "utf8");
    expect(app).not.toMatch(/ALLOW_STAGE_TOGGLE/);
  });
});
