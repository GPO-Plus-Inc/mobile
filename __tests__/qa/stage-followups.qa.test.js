// QA 0033 (Prism QA & Test) — gate pins for mobile/stage-mode-followups e319d6f
// on mobile main 0a2a965 (renumbered from the 52f17c7 quick-check patch). Complements 0029-v2 (F1/F2/F3).
// Pins: fail-closed sends only to stage-api; isSameApiOrigin allows only
// /v1 and /api relative paths (token stays on stage-api, no token on
// off-origin / preview assets / //host / encoded / mixed-case / lookalikes);
// literal EXPO_PUBLIC_ALLOW_STAGE_TOGGLE read; flag absent from eas.json.
const fs = require("fs");
const path = require("path");
const { createApiClient, STAGE_SERVER_UNAVAILABLE_MESSAGE } = require("../../src/api/client");
const { getApiBaseUrl, resolveApiUrl } = require("../../src/api/config");
const {
  STAGE_API_ORIGIN,
  STAGE_TOGGLE_FLAG,
  STAGE_TOGGLE_FLAG_VALUE,
  getApiEnvironment,
  isProductionApiHost,
  isSameApiOrigin,
  isStageToggleAllowed,
  resetApiEnvironmentForTests,
  setApiEnvironment,
} = require("../../src/api/environments");
const { createSecureStoreAdapter } = require("../../src/api/tokenStorage");

const PROD = "https://api.prismplus.ai";
const STAGE = "https://stage-api.prismplus.ai";
const ROOT = path.join(__dirname, "../..");
const ANCHORED_PROD = /\/\/api\.prismplus\.ai/;

function restoreEnv(name, prev) {
  if (prev === undefined) delete process.env[name];
  else process.env[name] = prev;
}

function keyStore(initial) {
  const data = new Map(initial ? Object.entries(initial) : []);
  return {
    data,
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
    async getItemAsync(key) {
      return data.has(key) ? data.get(key) : null;
    },
    async setItemAsync(key, value) {
      data.set(key, value);
    },
    async deleteItemAsync(key) {
      data.delete(key);
    },
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const prevBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const prevApiEnv = process.env.EXPO_PUBLIC_API_ENV;
const prevToggle = process.env[STAGE_TOGGLE_FLAG];
const prevWindow = global.window;

beforeEach(() => {
  process.env[STAGE_TOGGLE_FLAG] = STAGE_TOGGLE_FLAG_VALUE;
});

afterEach(() => {
  resetApiEnvironmentForTests();
  restoreEnv("EXPO_PUBLIC_API_BASE_URL", prevBase);
  restoreEnv("EXPO_PUBLIC_API_ENV", prevApiEnv);
  restoreEnv(STAGE_TOGGLE_FLAG, prevToggle);
  if (prevWindow === undefined) delete global.window;
  else global.window = prevWindow;
});

describe("QA followups: isSameApiOrigin relative-path narrowing", () => {
  const allowed = ["/v1", "/v1/", "/v1/auth/token", "/v1/me", "/api", "/api/", "/api/foo"];
  const noToken = [
    "//api.prismplus.ai/v1/me",
    "//host/v1/me",
    "/v1@evil",
    "/v1%2f../",
    "/v1%2F..%2F",
    "/v1%2fevil",
    "/%2Fv1/me",
    "/v1\\foo",
    "/v1\\../",
    "\\v1/me",
    "/api.evil",
    "/api.evil.com/v1/me",
    "/v1evil",
    "/v10/me",
    "/api2/foo",
    "/V1/me",
    "/V1",
    "/API/foo",
    "/API",
    "/Api/foo",
    "/tech-app/canvaskit.wasm",
    "/tech-app/index.html",
    "canvaskit.wasm",
    "/index.html",
    "/",
    "/assets/icon.png",
  ];

  test("only /v1 and /api relative paths are API-origin against stage", () => {
    for (const url of allowed) {
      expect(isSameApiOrigin(url, STAGE)).toBe(true);
      expect(isSameApiOrigin(url, STAGE_API_ORIGIN)).toBe(true);
    }
  });

  test("off-origin, asset, //host, encoded, backslash, lookalike and mixed-case paths are not API-origin", () => {
    for (const url of noToken) {
      expect(isSameApiOrigin(url, STAGE)).toBe(false);
    }
  });

  test("absolute stage-api keeps same-origin; absolute prod and //prod do not", () => {
    expect(isSameApiOrigin(`${STAGE}/v1/me`, STAGE)).toBe(true);
    expect(isSameApiOrigin(`${PROD}/v1/me`, STAGE)).toBe(false);
    expect(isSameApiOrigin("//api.prismplus.ai/v1/me", STAGE)).toBe(false);
    // #28 (Security I1): dot-segments are never API-origin, so no token (was: true).
    expect(isSameApiOrigin("/v1/../", STAGE)).toBe(false);
    expect(isSameApiOrigin("/v1/%2e%2e/", STAGE)).toBe(false);
  });
});

describe("QA followups: tokens stay on stage-api; withheld otherwise", () => {
  async function captureRequest(path) {
    setApiEnvironment("stage");
    const adapter = createSecureStoreAdapter(keyStore());
    await adapter.saveTokenPair({ accessToken: "stage-access", refreshToken: "stage-refresh" });
    const auths = [];
    const fetchImpl = jest.fn(async (url, init) => {
      auths.push({ url: String(url), auth: new Headers(init?.headers).get("Authorization") });
      return jsonResponse({ ok: true });
    });
    const client = createApiClient({
      fetchImpl,
      storage: adapter,
      getBaseUrl: getApiBaseUrl,
    });
    const response = await client.request(path, { method: "GET" });
    expect(response.ok).toBe(true);
    return auths;
  }

  test("relative /v1 and absolute stage-api requests carry the stage token and stay on stage-api", async () => {
    for (const path of ["/v1/me", `${STAGE}/v1/me`]) {
      const auths = await captureRequest(path);
      expect(auths).toHaveLength(1);
      expect(auths[0].url.startsWith(`${STAGE}/`)).toBe(true);
      expect(auths[0].url).not.toMatch(ANCHORED_PROD);
      expect(auths[0].auth).toBe("Bearer stage-access");
    }
  });

  test("/v1/../ is resolved on the stage origin only and carries NO token (#28 I1)", async () => {
    const auths = await captureRequest("/v1/../");
    expect(auths).toHaveLength(1);
    expect(auths[0].url).toBe(`${STAGE}/v1/../`);
    expect(auths[0].url).not.toMatch(ANCHORED_PROD);
    expect(new URL(auths[0].url).origin).toBe(STAGE);
    expect(auths[0].auth).toBeNull(); // #28 I1: was "Bearer stage-access"
  });

  test("N3: client.request of //api.prismplus.ai is refused as production, never rewritten onto stage-api", async () => {
    setApiEnvironment("stage");
    const fetchImpl = jest.fn(async () => jsonResponse({ ok: true }));
    const adapter = createSecureStoreAdapter(keyStore());
    await adapter.saveTokenPair({ accessToken: "stage-access", refreshToken: "stage-refresh" });
    const client = createApiClient({ fetchImpl, storage: adapter, getBaseUrl: getApiBaseUrl });
    for (const u of ["//api.prismplus.ai/v1/me", "  //api.prismplus.ai/v1/me", "\t//api.prismplus.ai/v1/me", "\n//api.prismplus.ai/v1/me", " https://api.prismplus.ai/v1/me", "//www.api.prismplus.ai/v1/me", "//API.PRISMPLUS.AI./v1/me", "//stage-api.prismplus.ai@api.prismplus.ai/v1/me"]) {
      await expect(client.request(u)).rejects.toThrow(/must not contact production/);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test("absolute prod is refused before any fetch", async () => {
    setApiEnvironment("stage");
    const fetchImpl = jest.fn(async () => jsonResponse({ ok: true }));
    const adapter = createSecureStoreAdapter(keyStore());
    await adapter.saveTokenPair({ accessToken: "stage-access", refreshToken: "stage-refresh" });
    const client = createApiClient({
      fetchImpl,
      storage: adapter,
      getBaseUrl: getApiBaseUrl,
    });
    await expect(client.request(`${PROD}/v1/me`)).rejects.toThrow(/must not contact production/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("QA followups: fetch wrapper does not attach a token off-origin", () => {
  test("relative non-API paths are not treated as app API URLs", () => {
    const { isSameApiOrigin: same } = require("../../src/api/environments");
    for (const url of ["/tech-app/canvaskit.wasm", "/tech-app/index.html", "canvaskit.wasm"]) {
      expect(same(url, STAGE)).toBe(false);
    }
  });

  test("RESIDUAL 1 closed: isProductionApiHost and the wrapper treat //api.prismplus.ai (and whitespace-led) as absolute production", () => {
    for (const url of ["//api.prismplus.ai/v1/me", " //api.prismplus.ai/v1/me", "//www.api.prismplus.ai/x"]) {
      expect(isSameApiOrigin(url, STAGE)).toBe(false);
      expect(isProductionApiHost(url)).toBe(true);
    }
    expect(isProductionApiHost("//stage-api.prismplus.ai/v1/me")).toBe(false);
    expect(isSameApiOrigin("//stage-api.prismplus.ai/v1/me", STAGE)).toBe(true);
  });

  test("no src file constructs a protocol-relative production API URL", () => {
    const hits = [];
    function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".git" || entry.name.startsWith(".")) {
          continue;
        }
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) {
          const text = fs.readFileSync(p, "utf8");
          // A protocol-relative prod host (not https://api.prismplus.ai).
          if (/(?:['"`]|=\s*)\/\/api\.prismplus\.ai/.test(text)) {
            hits.push(path.relative(ROOT, p));
          }
        }
      }
    }
    walk(path.join(ROOT, "src"));
    expect(hits).toEqual([]);
  });
});

describe("QA followups: fail-closed stage sign-in never falls back to prod", () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("TypeError in stage mode becomes Stage server not available; only stage-api is called", async () => {
    const calls = [];
    globalThis.fetch = jest.fn(async (url) => {
      calls.push(String(url));
      throw new TypeError("Failed to fetch");
    });
    jest.resetModules();
    process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";
    const { createApiClient: create, STAGE_SERVER_UNAVAILABLE_MESSAGE: MSG } = require("../../src/api/client");
    const env = require("../../src/api/environments");
    env.resetApiEnvironmentForTests();
    env.setApiEnvironment("stage");
    const client = create({
      storage: {
        getAccessToken: async () => null,
        getRefreshToken: async () => null,
        hasRefreshToken: async () => false,
        saveTokenPair: async () => {},
        wipe: async () => {},
      },
    });
    await expect(client.signIn({ email: "a@b.co", password: "x" })).rejects.toThrow(
      /Stage server not available/,
    );
    await expect(client.signIn({ email: "a@b.co", password: "x" })).rejects.toThrow(MSG);
    expect(calls).toHaveLength(2);
    for (const url of calls) {
      expect(url.startsWith(`${STAGE}/`)).toBe(true);
      expect(url).not.toMatch(ANCHORED_PROD);
    }
  });
});

describe("QA followups: F2 literal toggle read and eas.json", () => {
  test("isStageToggleAllowed reads process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE literally", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/api/environments.js"), "utf8");
    const fn = src.slice(
      src.indexOf("export function isStageToggleAllowed"),
      src.indexOf("export function isStageToggleAllowed") + 600,
    );
    expect(fn).toMatch(/String\(\s*process\.env\.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE\s*\|\|/);
    // The comment may mention the computed form; the return must not use it.
    const body = fn.slice(fn.indexOf("return"));
    expect(body).not.toMatch(/process\.env\[STAGE_TOGGLE_FLAG\]/);
  });

  test("unset, empty, and non-1 values do not enable the toggle", () => {
    delete process.env[STAGE_TOGGLE_FLAG];
    delete process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE;
    expect(isStageToggleAllowed()).toBe(false);
    process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "";
    expect(isStageToggleAllowed()).toBe(false);
    process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "0";
    expect(isStageToggleAllowed()).toBe(false);
    process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "true";
    expect(isStageToggleAllowed()).toBe(false);
    process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";
    expect(isStageToggleAllowed()).toBe(true);
  });

  test("eas.json prod, preview, and development profiles do not set the toggle", () => {
    const eas = JSON.parse(fs.readFileSync(path.join(ROOT, "eas.json"), "utf8"));
    for (const name of Object.keys(eas.build)) {
      const env = (eas.build[name] && eas.build[name].env) || {};
      expect(env[STAGE_TOGGLE_FLAG]).toBeUndefined();
      expect(env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE).toBeUndefined();
    }
    expect(eas.build.production.env.EXPO_PUBLIC_API_BASE_URL).toBe(PROD);
  });
});

describe("QA 0033: fetch wrapper (global fetch mocked, no network)", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  function loadWrapper() {
    const calls = [];
    globalThis.fetch = jest.fn(async (url, init) => {
      calls.push({ url: String(url), auth: new Headers(init && init.headers).get("Authorization") });
      return jsonResponse({ ok: true });
    });
    jest.resetModules();
    process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";
    process.env.EXPO_PUBLIC_API_ENV = "stage";
    process.env.EXPO_PUBLIC_API_BASE_URL = STAGE;
    const env = require("../../src/api/environments");
    env.resetApiEnvironmentForTests();
    env.setApiEnvironment("stage");
    return { calls, fetchToWeb: require("../../src/__create/fetch.ts").default };
  }

  test("canvaskit.wasm and other non-API paths are passed through raw with no token and never retargeted", async () => {
    const { calls, fetchToWeb } = loadWrapper();
    for (const u of ["/tech-app/canvaskit.wasm", "/canvaskit.wasm", "/tech-app/index.html", "/tech-app/_expo/static/js/web/x.js", "canvaskit.wasm", "/assets/icon.png", "/V1/me", "/v1evil", "/api.evil/x"]) {
      await fetchToWeb(u);
    }
    expect(calls).toHaveLength(9);
    for (const c of calls) {
      expect(c.auth).toBeNull();
      expect(c.url.includes("stage-api")).toBe(false);
      expect(c.url).not.toMatch(ANCHORED_PROD);
    }
  });

  test("protocol-relative and whitespace-led production URLs throw before any fetch; http://stage-api throws", async () => {
    const { calls, fetchToWeb } = loadWrapper();
    for (const u of ["//api.prismplus.ai/v1/me", " //api.prismplus.ai/v1/me", "\t//api.prismplus.ai/v1/me", " https://api.prismplus.ai/v1/me", "https://api.prismplus.ai/v1/me"]) {
      await expect(fetchToWeb(u)).rejects.toThrow(/must not contact production/);
    }
    expect(calls).toHaveLength(0);
  });

  // F1 CLOSED by #28: backslash / embedded-tab/CR/LF shapes of //api.prismplus.ai are now
  // classified as production, and stage mode refuses them; the token is still withheld.
  test("F1 (closed in #28): backslash / embedded-tab shapes of //api.prismplus.ai are flagged as production and refused in stage", () => {
    setApiEnvironment("stage");
    for (const u of ["\\\\api.prismplus.ai/v1/me", "/\\api.prismplus.ai/v1/me", "https:\\\\api.prismplus.ai/v1/me", "https:/\\api.prismplus.ai/v1/me", "/\t/api.prismplus.ai/v1/me"]) {
      expect(isProductionApiHost(u)).toBe(true); // was false (the documented gap)
      expect(isSameApiOrigin(u, STAGE)).toBe(false); // token still withheld
      expect(() => resolveApiUrl(u)).toThrow(/must not contact production/);
    }
  });
});

describe("QA 0033: http://stage-api throws", () => {
  test("resolveApiUrl / assert / client.request / v1 refuse non-https stage origin; https stage unchanged", async () => {
    setApiEnvironment("stage");
    const { assertUrlAllowedForEnvironment } = require("../../src/api/environments");
    for (const u of ["http://stage-api.prismplus.ai", "http://stage-api.prismplus.ai/v1/me", "HTTP://STAGE-API.PRISMPLUS.AI/v1/me", " http://stage-api.prismplus.ai/v1/me"]) {
      expect(() => resolveApiUrl(u)).toThrow(/non-https stage origin/);
      expect(() => assertUrlAllowedForEnvironment(u)).toThrow(/non-https stage origin/);
    }
    expect(resolveApiUrl(`${STAGE}/v1/me`)).toBe(`${STAGE}/v1/me`);
    const fetchImpl = jest.fn(async () => jsonResponse({}));
    const client = createApiClient({ fetchImpl, storage: createSecureStoreAdapter(keyStore()), getBaseUrl: getApiBaseUrl });
    await expect(client.request("http://stage-api.prismplus.ai/v1/me")).rejects.toThrow(/non-https stage origin/);
    expect(fetchImpl).not.toHaveBeenCalled();
    // production mode is unaffected by the stage-only rule
    setApiEnvironment("production");
    expect(resolveApiUrl("/v1/me")).toBe(`${PROD}/v1/me`);
  });
});

describe("QA 0033: Security N1/N2/N3", () => {
  test("N1: toggle read is literal and off when unset (also the Metro-inline form)", () => {
    delete process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE;
    expect(isStageToggleAllowed()).toBe(false);
    process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";
    expect(isStageToggleAllowed()).toBe(true);
  });

  test("N2: runtime switch to production needs the flag unless the build is pinned to production; host lock still refuses", () => {
    delete process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE;
    process.env.EXPO_PUBLIC_API_ENV = "stage";
    process.env.EXPO_PUBLIC_API_BASE_URL = STAGE;
    expect(() => setApiEnvironment("production")).toThrow(/EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1/);
    expect(getApiEnvironment()).toBe("stage");
    // no env at all (custom): also refused without the flag
    delete process.env.EXPO_PUBLIC_API_ENV;
    process.env.EXPO_PUBLIC_API_BASE_URL = "https://custom.example";
    expect(() => setApiEnvironment("production")).toThrow(/EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1/);
    // pinned to production: allowed without the flag, stage still refused
    process.env.EXPO_PUBLIC_API_ENV = "production";
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    expect(setApiEnvironment("production")).toBe("production");
    expect(() => setApiEnvironment("stage")).toThrow();
    // host lock on stage.prismplus.ai: production refused even with the flag
    resetApiEnvironmentForTests();
    process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";
    process.env.EXPO_PUBLIC_API_ENV = "stage";
    process.env.EXPO_PUBLIC_API_BASE_URL = STAGE;
    global.window = { location: { hostname: "stage.prismplus.ai" } };
    expect(() => setApiEnvironment("production")).toThrow(/locked to stage/);
    expect(getApiEnvironment()).toBe("stage");
  });

  test("RESIDUAL 2 (documented gap): the stage preview bake (flag=1, ENV=stage) on a NON-locked host can still select production", () => {
    process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";
    process.env.EXPO_PUBLIC_API_ENV = "stage";
    process.env.EXPO_PUBLIC_API_BASE_URL = STAGE;
    global.window = { location: { hostname: "localhost" } };
    expect(setApiEnvironment("production")).toBe("production"); // by design of the web toggle; host-only guarantee is Platform's
    expect(getApiBaseUrl()).toBe(PROD);
  });

  test("N3: leading whitespace / protocol-relative are never joined onto the stage origin", () => {
    setApiEnvironment("stage");
    for (const u of ["//api.prismplus.ai/v1/me", " //api.prismplus.ai/v1/me", "\t//api.prismplus.ai/v1/me", "\n//api.prismplus.ai/v1/me", " https://api.prismplus.ai/v1/me"]) {
      expect(() => resolveApiUrl(u)).toThrow(/must not contact production/);
    }
    expect(resolveApiUrl("//stage-api.prismplus.ai/v1/me")).toBe(`${STAGE}/v1/me`);
    expect(resolveApiUrl(" /v1/me")).toBe(`${STAGE}/v1/me`);
  });
});

describe("QA 0033: Skia locateFile resolves from baseUrl", () => {
  const { locateSkiaWebFileWithBase, webAssetBaseUrlFromConfig } = require("../../src/utils/webAssetBaseUrl");
  test("prefix from experiments.baseUrl; default /; no hardcoded /tech-app in src", () => {
    expect(webAssetBaseUrlFromConfig({ experiments: { baseUrl: "/tech-app" } })).toBe("/tech-app/");
    expect(webAssetBaseUrlFromConfig({ experiments: { baseUrl: "/tech-app/" } })).toBe("/tech-app/");
    for (const cfg of [null, {}, { experiments: {} }, { experiments: { baseUrl: "" } }, { experiments: { baseUrl: 5 } }]) {
      expect(webAssetBaseUrlFromConfig(cfg)).toBe("/");
    }
    expect(locateSkiaWebFileWithBase("canvaskit.wasm", "/tech-app/")).toBe("/tech-app/canvaskit.wasm");
    expect(locateSkiaWebFileWithBase("canvaskit.wasm", "/tech-app")).toBe("/tech-app/canvaskit.wasm");
    expect(locateSkiaWebFileWithBase("/canvaskit.wasm", "/")).toBe("/canvaskit.wasm");
    expect(locateSkiaWebFileWithBase("canvaskit.wasm", "")).toBe("/canvaskit.wasm");
    // a locateFile result is never an absolute / off-origin URL
    expect(locateSkiaWebFileWithBase("canvaskit.wasm", "/tech-app/")).not.toMatch(/^(?:https?:)?\/\//);
    const hits = [];
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const q = path.join(d, e.name);
        if (e.isDirectory()) walk(q);
        else if (/\.(js|jsx|ts|tsx)$/.test(e.name) && /["'`]\/tech-app/.test(fs.readFileSync(q, "utf8"))) hits.push(path.relative(ROOT, q));
      }
    })(path.join(ROOT, "src"));
    // only doc comments in webAssetBaseUrl.js may name the preview path
    expect(hits.filter((h) => h !== "src/utils/webAssetBaseUrl.js")).toEqual([]);
    const idx = fs.readFileSync(path.join(ROOT, "index.web.tsx"), "utf8");
    expect(idx).toMatch(/LoadSkiaWeb\(\{ locateFile: \(file: string\) => locateSkiaWebFile\(file\) \}\)/);
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8"));
    expect(JSON.stringify(app)).not.toMatch(/tech-app/);
  });
});

describe("QA 0033: client token rules for relative paths", () => {
  async function run(path) {
    setApiEnvironment("stage");
    const adapter = createSecureStoreAdapter(keyStore());
    await adapter.saveTokenPair({ accessToken: "stage-access", refreshToken: "r" });
    const seen = [];
    const fetchImpl = jest.fn(async (url, init) => { seen.push({ url: String(url), auth: new Headers(init && init.headers).get("Authorization") }); return jsonResponse({}); });
    const client = createApiClient({ fetchImpl, storage: adapter, getBaseUrl: getApiBaseUrl });
    await client.request(path);
    return seen[0];
  }
  test("non-API relative paths resolve on stage-api but carry NO token; /v1 and /api keep it", async () => {
    for (const p of ["/tech-app/canvaskit.wasm", "/canvaskit.wasm", "/V1/me", "/v1evil", "/api.evil/x"]) {
      const s = await run(p);
      expect(s.auth).toBeNull();
      expect(new URL(s.url).origin).toBe(STAGE);
    }
    for (const p of ["/v1/me", "/v1/me?x=1", "/api/x", ` /v1/me`, `${STAGE}/v1/me`]) {
      const s = await run(p);
      expect(s.auth).toBe("Bearer stage-access");
      expect(new URL(s.url).origin).toBe(STAGE);
    }
  });
  test("a path with no leading slash (v1/me) is not given a token (pre-resolution rule)", async () => {
    const s = await run("v1/me");
    expect(s.auth).toBeNull();
    expect(s.url).toBe(`${STAGE}/v1/me`);
  });
});
