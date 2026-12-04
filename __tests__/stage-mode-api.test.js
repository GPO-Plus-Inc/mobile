import { createApiClient } from "../src/api/client";
import {
  getApiBaseUrl,
  resolveApiUrl,
} from "../src/api/config";
import {
  API_ENVIRONMENTS,
  PRODUCTION_API_ORIGIN,
  STAGE_API_ORIGIN,
  STAGE_TOGGLE_FLAG,
  STAGE_TOGGLE_FLAG_VALUE,
  assertUrlAllowedForEnvironment,
  environmentForOrigin,
  getApiEnvironment,
  hasUnsafeAuthority,
  isAbsoluteHttpUrl,
  isProductionApiHost,
  isSameApiOrigin,
  isStageToggleAllowed,
  originForEnvironment,
  resetApiEnvironmentForTests,
  setApiEnvironment,
} from "../src/api/environments";
import {
  ACCESS_KEY,
  REFRESH_KEY,
  createSecureStoreAdapter,
  tokenStorageKeys,
} from "../src/api/tokenStorage";
import { createUploadPut, isSameApiHost } from "../src/api/uploadPut";
import { getSentryEnvironment } from "../src/utils/crashReporting";

const PROD = "https://api.prismplus.ai";
const STAGE = "https://stage-api.prismplus.ai";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async getAccessToken() {
      return data.accessToken ?? null;
    },
    async getRefreshToken() {
      return data.refreshToken ?? null;
    },
    async saveTokenPair({ accessToken, refreshToken }) {
      data.accessToken = accessToken;
      data.refreshToken = refreshToken;
    },
    async wipe() {
      delete data.accessToken;
      delete data.refreshToken;
    },
    async hasRefreshToken() {
      return Boolean(data.refreshToken);
    },
  };
}

function restoreEnv(name, prev) {
  if (prev === undefined) delete process.env[name];
  else process.env[name] = prev;
}

const prevBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const prevApiEnv = process.env.EXPO_PUBLIC_API_ENV;
const prevSentryEnv = process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT;
const prevToggle = process.env[STAGE_TOGGLE_FLAG];

beforeEach(() => {
  // Existing tests and QA 0029 select stage at runtime; unlock it here.
  // F2 tests that cover the flag-off path set the flag themselves.
  process.env[STAGE_TOGGLE_FLAG] = STAGE_TOGGLE_FLAG_VALUE;
});

afterEach(() => {
  resetApiEnvironmentForTests();
  restoreEnv("EXPO_PUBLIC_API_BASE_URL", prevBase);
  restoreEnv("EXPO_PUBLIC_API_ENV", prevApiEnv);
  restoreEnv("EXPO_PUBLIC_SENTRY_ENVIRONMENT", prevSentryEnv);
  restoreEnv(STAGE_TOGGLE_FLAG, prevToggle);
});

describe("API_ENVIRONMENTS source of truth", () => {
  it("maps production and stage to bare origins with no /v1", () => {
    expect(API_ENVIRONMENTS.production).toBe(PROD);
    expect(API_ENVIRONMENTS.stage).toBe(STAGE);
    expect(PRODUCTION_API_ORIGIN).toBe(PROD);
    expect(STAGE_API_ORIGIN).toBe(STAGE);
    expect(API_ENVIRONMENTS.stage).not.toMatch(/\/v1/);
    expect(API_ENVIRONMENTS.production).not.toMatch(/\/v1/);
    expect(API_ENVIRONMENTS.stage).not.toBe("https://stage.prismplus.ai");
  });

  it("matches eas.json preview and production origins", () => {
    const eas = require("../eas.json");
    expect(eas.build.production.env.EXPO_PUBLIC_API_BASE_URL).toBe(
      API_ENVIRONMENTS.production,
    );
    expect(eas.build.preview.env.EXPO_PUBLIC_API_BASE_URL).toBe(
      API_ENVIRONMENTS.stage,
    );
  });

  it("does not treat stage-api as the production host (substring trap)", () => {
    expect(isProductionApiHost(STAGE)).toBe(false);
    expect(isProductionApiHost(`${STAGE}/v1/me`)).toBe(false);
    expect(isProductionApiHost(`${PROD}/v1/me`)).toBe(true);
    expect(environmentForOrigin(`${PROD}/v1`)).toBe("production");
    expect(environmentForOrigin(`${STAGE}/v1`)).toBe("stage");
  });

  it("originForEnvironment never falls back to production for an unknown name", () => {
    expect(originForEnvironment("stage")).toBe(STAGE);
    expect(originForEnvironment("production")).toBe(PROD);
    expect(() => originForEnvironment("staging")).toThrow(/No origin/);
    expect(() => originForEnvironment("custom")).toThrow(/No origin/);
    expect(() => originForEnvironment(undefined)).toThrow(/No origin/);
  });
});

describe("stage mode origins", () => {
  it("uses the stage origin even when EXPO_PUBLIC_API_BASE_URL is production or unset", () => {
    delete process.env.EXPO_PUBLIC_API_BASE_URL;
    setApiEnvironment("stage");
    expect(getApiEnvironment()).toBe("stage");
    expect(getApiBaseUrl()).toBe(STAGE);
    expect(resolveApiUrl("/v1/me")).toBe(`${STAGE}/v1/me`);
    expect(resolveApiUrl("/v1/auth/token")).toBe(`${STAGE}/v1/auth/token`);
    expect(resolveApiUrl("/v1/auth/refresh")).toBe(`${STAGE}/v1/auth/refresh`);
    expect(resolveApiUrl("/v1/auth/logout")).toBe(`${STAGE}/v1/auth/logout`);
    expect(resolveApiUrl("/v1/location")).toBe(`${STAGE}/v1/location`);
    expect(resolveApiUrl("/v1/devices/push-token")).toBe(
      `${STAGE}/v1/devices/push-token`,
    );

    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    expect(getApiBaseUrl()).toBe(STAGE);
    expect(resolveApiUrl("/v1/me")).toBe(`${STAGE}/v1/me`);
  });

  it("throws when EXPO_PUBLIC_API_ENV and the base URL name different environments", () => {
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    process.env.EXPO_PUBLIC_API_ENV = "stage";
    expect(() => getApiEnvironment()).toThrow(/does not match/);
    expect(() => getApiBaseUrl()).toThrow(/does not match/);
  });

  it("rejects production URLs in stage mode and does not rewrite them to prod", () => {
    setApiEnvironment("stage");
    expect(() => resolveApiUrl(`${PROD}/v1/me`)).toThrow(
      /must not contact production/,
    );
    expect(() => resolveApiUrl("/v1/me", PROD)).toThrow(
      /must not contact production/,
    );
    expect(() => assertUrlAllowedForEnvironment(`${PROD}/v1/jobs`)).toThrow(
      /must not contact production/,
    );
    expect(assertUrlAllowedForEnvironment(`${STAGE}/v1/jobs`)).toBe(
      `${STAGE}/v1/jobs`,
    );
  });
});

describe("stage mode requests never reach production", () => {
  it("sends sign-in, refresh, logout, GET, location and upload-host calls only to stage-api", async () => {
    setApiEnvironment("stage");
    const storage = memoryStorage({
      accessToken: "stage-access",
      refreshToken: "stage-refresh",
    });
    const urls = [];
    const fetchImpl = jest.fn(async (url, init) => {
      urls.push({ url: String(url), method: (init?.method || "GET").toUpperCase() });
      const path = String(url);
      if (path.endsWith("/v1/auth/token")) {
        return jsonResponse({
          accessToken: "stage-access-2",
          refreshToken: "stage-refresh-2",
          user: { id: "u1", name: "Pat" },
        });
      }
      if (path.endsWith("/v1/auth/refresh")) {
        return jsonResponse({
          accessToken: "stage-access-3",
          refreshToken: "stage-refresh-3",
        });
      }
      if (path.endsWith("/v1/auth/logout")) {
        return new Response(null, { status: 204 });
      }
      if (path.endsWith("/v1/me") && (init?.method || "GET") === "GET") {
        return jsonResponse({
          user: { id: "u1", name: "Pat", organization_id: "org-1" },
          role: { name: "Technician" },
          permissions: ["jobs.read"],
        });
      }
      if (path.endsWith("/v1/bootstrap")) {
        return jsonResponse({ featureFlags: {} });
      }
      if (path.endsWith("/v1/location")) {
        return jsonResponse({ ok: true });
      }
      if (path.includes("/v1/uploads/local/")) {
        return new Response(null, { status: 200 });
      }
      return jsonResponse({ ok: true });
    });

    const client = createApiClient({
      fetchImpl,
      storage,
      getBaseUrl: getApiBaseUrl,
    });

    await client.signIn({ email: "pat@example.com", password: "secret" });
    await client.request("/v1/jobs");
    await client.request("/v1/location", { method: "POST", body: "{}" });
    await client.refreshSession();
    await client.logout();

    const put = createUploadPut({
      getBaseUrl: getApiBaseUrl,
      getAccessToken: () => storage.getAccessToken(),
      fetchImpl,
    });
    await put("/v1/uploads/local/tok", { method: "PUT", body: "x" });

    expect(urls.length).toBeGreaterThan(0);
    for (const { url } of urls) {
      expect(url.startsWith(STAGE)).toBe(true);
      expect(url).toEqual(expect.stringMatching(/^https:\/\/stage-api\.prismplus\.ai\//));
      expect(url).not.toEqual(expect.stringMatching(/https:\/\/api\.prismplus\.ai(?!-)/));
      expect(isProductionApiHost(url)).toBe(false);
    }
  });
});

describe("production mode is unchanged", () => {
  it("uses the production origin when the environment is production", () => {
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    expect(getApiEnvironment()).toBe("production");
    expect(getApiBaseUrl()).toBe(PROD);
    expect(resolveApiUrl("/v1/me")).toBe(`${PROD}/v1/me`);
    expect(resolveApiUrl("/v1/auth/token")).toBe(`${PROD}/v1/auth/token`);

    setApiEnvironment("production");
    expect(getApiBaseUrl()).toBe(PROD);
    expect(resolveApiUrl("/v1/location")).toBe(`${PROD}/v1/location`);
  });

  it("still uses a custom EXPO_PUBLIC_API_BASE_URL when it is not a named origin", () => {
    process.env.EXPO_PUBLIC_API_BASE_URL = "https://api.example.invalid";
    expect(getApiEnvironment()).toBe("custom");
    expect(getApiBaseUrl()).toBe("https://api.example.invalid");
    expect(resolveApiUrl("/v1/me")).toBe("https://api.example.invalid/v1/me");
  });

  it("still throws when no environment is selected and the env var is unset", () => {
    delete process.env.EXPO_PUBLIC_API_BASE_URL;
    delete process.env.EXPO_PUBLIC_API_ENV;
    expect(getApiEnvironment()).toBe("custom");
    expect(() => getApiBaseUrl()).toThrow(/EXPO_PUBLIC_API_BASE_URL is not set/);
  });

  it("sends production-mode requests only to api.prismplus.ai", async () => {
    setApiEnvironment("production");
    const storage = memoryStorage();
    const urls = [];
    const fetchImpl = jest.fn(async (url, init) => {
      urls.push(String(url));
      const path = String(url);
      if (path.endsWith("/v1/auth/token")) {
        return jsonResponse({
          accessToken: "prod-access",
          refreshToken: "prod-refresh",
          user: { id: "u1" },
        });
      }
      if (path.endsWith("/v1/me")) {
        return jsonResponse({
          user: { id: "u1", name: "Pat", organization_id: "org-1" },
          role: { name: "Technician" },
          permissions: [],
        });
      }
      if (path.endsWith("/v1/bootstrap")) {
        return jsonResponse({ featureFlags: {} });
      }
      return jsonResponse({ ok: true });
    });
    const client = createApiClient({
      fetchImpl,
      storage,
      getBaseUrl: getApiBaseUrl,
    });
    await client.signIn({ email: "pat@example.com", password: "secret" });
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith(PROD)).toBe(true);
      expect(url.startsWith(STAGE)).toBe(false);
    }
  });
});

describe("tokens are not shared across environments", () => {
  function keyStore() {
    const data = new Map();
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

  it("keeps production on the legacy keys and isolates stage keys", async () => {
    const store = keyStore();
    const adapter = createSecureStoreAdapter(store);

    setApiEnvironment("production");
    expect(tokenStorageKeys()).toEqual({
      accessKey: ACCESS_KEY,
      refreshKey: REFRESH_KEY,
    });
    await adapter.saveTokenPair({
      accessToken: "prod-access",
      refreshToken: "prod-refresh",
    });
    expect(store.data.get(ACCESS_KEY)).toBe("prod-access");
    expect(store.data.get(REFRESH_KEY)).toBe("prod-refresh");

    setApiEnvironment("stage");
    expect(tokenStorageKeys()).toEqual({
      accessKey: `${ACCESS_KEY}.stage`,
      refreshKey: `${REFRESH_KEY}.stage`,
    });
    expect(await adapter.getAccessToken()).toBeNull();
    expect(await adapter.getRefreshToken()).toBeNull();
    expect(await adapter.hasRefreshToken()).toBe(false);

    await adapter.saveTokenPair({
      accessToken: "stage-access",
      refreshToken: "stage-refresh",
    });
    expect(store.data.get(ACCESS_KEY)).toBe("prod-access");
    expect(store.data.get(REFRESH_KEY)).toBe("prod-refresh");
    expect(store.data.get(`${ACCESS_KEY}.stage`)).toBe("stage-access");
    expect(store.data.get(`${REFRESH_KEY}.stage`)).toBe("stage-refresh");

    setApiEnvironment("production");
    expect(await adapter.getAccessToken()).toBe("prod-access");
    expect(await adapter.getRefreshToken()).toBe("prod-refresh");
    expect(store.data.get(`${ACCESS_KEY}.stage`)).toBe("stage-access");

    setApiEnvironment("stage");
    await adapter.wipe();
    expect(store.data.get(`${ACCESS_KEY}.stage`)).toBeUndefined();
    expect(store.data.get(`${REFRESH_KEY}.stage`)).toBeUndefined();
    // Wiping stage must not clear the production session.
    expect(store.data.get(ACCESS_KEY)).toBe("prod-access");
    expect(store.data.get(REFRESH_KEY)).toBe("prod-refresh");
  });

  it("does not send a production token after switching to stage", async () => {
    const store = keyStore();
    const adapter = createSecureStoreAdapter(store);
    setApiEnvironment("production");
    await adapter.saveTokenPair({
      accessToken: "prod-access",
      refreshToken: "prod-refresh",
    });

    setApiEnvironment("stage");
    const urls = [];
    const auths = [];
    const fetchImpl = jest.fn(async (url, init) => {
      urls.push(String(url));
      auths.push(new Headers(init?.headers).get("Authorization"));
      if (String(url).endsWith("/v1/jobs")) {
        return jsonResponse({ jobs: [] }, 401);
      }
      return jsonResponse({ ok: true });
    });
    const client = createApiClient({
      fetchImpl,
      storage: adapter,
      getBaseUrl: getApiBaseUrl,
    });

    await expect(client.request("/v1/jobs")).rejects.toThrow();
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith(STAGE)).toBe(true);
      expect(isProductionApiHost(url)).toBe(false);
    }
    for (const auth of auths) {
      expect(auth).not.toBe("Bearer prod-access");
      if (auth) expect(auth).not.toContain("prod-access");
    }
  });
});

describe("Sentry environment follows the API environment", () => {
  it("tags stage when no explicit Sentry environment is set", () => {
    delete process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT;
    setApiEnvironment("stage");
    expect(getSentryEnvironment()).toBe("stage");
  });

  it("keeps an explicit Sentry environment", () => {
    process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT = "preview";
    setApiEnvironment("stage");
    expect(getSentryEnvironment()).toBe("preview");
  });
});

describe("F1: stage-to-production guard parses the authority", () => {
  const BYPASS_SHAPES = [
    "https://api.prismplus.ai:443/v1/me",
    "https://stage-api.prismplus.ai@api.prismplus.ai/v1/me",
    "https://user:pw@api.prismplus.ai/v1/me",
    "https://api.prismplus.ai\\@x/v1/me",
  ];
  const PLAIN = "https://api.prismplus.ai/v1/me";

  it("flags an explicit port, userinfo, and backslash as unsafe authorities", () => {
    for (const url of BYPASS_SHAPES) {
      expect(hasUnsafeAuthority(url)).toBe(true);
    }
    expect(hasUnsafeAuthority(PLAIN)).toBe(false);
    expect(hasUnsafeAuthority(`${STAGE}/v1/me`)).toBe(false);
  });

  it("treats all four bypass shapes and the plain prod URL as the production host", () => {
    setApiEnvironment("stage");
    for (const url of [...BYPASS_SHAPES, PLAIN]) {
      expect(isProductionApiHost(url)).toBe(true);
      expect(() => resolveApiUrl(url)).toThrow(/must not contact production/);
      expect(() => assertUrlAllowedForEnvironment(url)).toThrow(
        /must not contact production/,
      );
      expect(isSameApiOrigin(url, STAGE)).toBe(false);
    }
    // Already-blocked siblings from the review still fail closed.
    expect(isProductionApiHost("HTTPS://API.PRISMPLUS.AI/v1/me")).toBe(true);
    expect(isProductionApiHost("https://api.prismplus.ai./v1/me")).toBe(true);
    expect(isProductionApiHost("https://www.api.prismplus.ai/v1/me")).toBe(true);
    expect(isProductionApiHost(`${STAGE}/v1/me`)).toBe(false);
  });

  it("does not attach a token to any of the four shapes or the plain prod URL", async () => {
    setApiEnvironment("stage");
    const storage = memoryStorage({
      accessToken: "stage-access",
      refreshToken: "stage-refresh",
    });
    const fetchImpl = jest.fn(async () => jsonResponse({ ok: true }));
    const client = createApiClient({
      fetchImpl,
      storage,
      getBaseUrl: getApiBaseUrl,
    });
    for (const url of [...BYPASS_SHAPES, PLAIN]) {
      await expect(client.request(url)).rejects.toThrow(
        /must not contact production/,
      );
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects the four bypass shapes on the fetch wrapper in stage mode", async () => {
    setApiEnvironment("stage");
    const fetchToWeb = require("../src/__create/fetch.ts").default;
    for (const url of [...BYPASS_SHAPES, PLAIN]) {
      await expect(fetchToWeb(url)).rejects.toThrow(/must not contact production/);
    }
  });

  it("does not attach a production token to a bypass shape in production mode", async () => {
    setApiEnvironment("production");
    const storage = memoryStorage({
      accessToken: "prod-access",
      refreshToken: "prod-refresh",
    });
    const auths = [];
    const fetchImpl = jest.fn(async (url, init) => {
      auths.push(new Headers(init?.headers).get("Authorization"));
      return jsonResponse({ ok: true });
    });
    const client = createApiClient({
      fetchImpl,
      storage,
      getBaseUrl: getApiBaseUrl,
    });
    // These are not same-origin with the bare production origin, so no Bearer.
    for (const url of BYPASS_SHAPES) {
      expect(isSameApiOrigin(url, PROD)).toBe(false);
      const res = await client.request(url);
      expect(res.status).toBe(200);
    }
    expect(auths.length).toBe(BYPASS_SHAPES.length);
    for (const auth of auths) {
      expect(auth).toBeNull();
    }
  });
});

describe("F2: stage toggle is gated by EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1", () => {
  it("names the flag Platform must set for the stage web preview", () => {
    expect(STAGE_TOGGLE_FLAG).toBe("EXPO_PUBLIC_ALLOW_STAGE_TOGGLE");
    expect(STAGE_TOGGLE_FLAG_VALUE).toBe("1");
    const eas = require("../eas.json");
    const envKeys = [
      ...Object.keys(eas.build.preview.env || {}),
      ...Object.keys(eas.build.production.env || {}),
    ];
    expect(envKeys).not.toContain(STAGE_TOGGLE_FLAG);
  });

  it("throws when selecting stage if the flag is off", () => {
    delete process.env[STAGE_TOGGLE_FLAG];
    expect(isStageToggleAllowed()).toBe(false);
    expect(() => setApiEnvironment("stage")).toThrow(
      /EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1/,
    );
    process.env[STAGE_TOGGLE_FLAG] = "0";
    expect(isStageToggleAllowed()).toBe(false);
    expect(() => setApiEnvironment("stage")).toThrow(
      /EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1/,
    );
  });

  it("allows selecting stage when the flag is 1 and the build is not pinned to production", () => {
    process.env[STAGE_TOGGLE_FLAG] = "1";
    delete process.env.EXPO_PUBLIC_API_ENV;
    delete process.env.EXPO_PUBLIC_API_BASE_URL;
    expect(isStageToggleAllowed()).toBe(true);
    expect(setApiEnvironment("stage")).toBe("stage");
    expect(getApiEnvironment()).toBe("stage");
    expect(getApiBaseUrl()).toBe(STAGE);
  });

  it("throws when switching to stage if the build is pinned to production, even with the flag on", () => {
    process.env[STAGE_TOGGLE_FLAG] = "1";
    process.env.EXPO_PUBLIC_API_ENV = "production";
    expect(() => setApiEnvironment("stage")).toThrow(/pinned to production/);

    delete process.env.EXPO_PUBLIC_API_ENV;
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    resetApiEnvironmentForTests();
    expect(() => setApiEnvironment("stage")).toThrow(/pinned to production/);
  });

  it("still allows stage when the stage.prismplus.ai host lock is on", () => {
    const prevWindow = global.window;
    try {
      global.window = { location: { hostname: "stage.prismplus.ai" } };
      delete process.env[STAGE_TOGGLE_FLAG];
      process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
      process.env.EXPO_PUBLIC_API_ENV = "production";
      expect(getApiEnvironment()).toBe("stage");
      expect(getApiBaseUrl()).toBe(STAGE);
      expect(setApiEnvironment("stage")).toBe("stage");
      expect(() => setApiEnvironment("production")).toThrow(/locked to stage/);
    } finally {
      if (prevWindow === undefined) delete global.window;
      else global.window = prevWindow;
    }
  });
});

describe("F3: an invalid EXPO_PUBLIC_API_ENV throws and never falls through to production", () => {
  it("throws on a typo such as stagging even when the base URL is production", () => {
    process.env.EXPO_PUBLIC_API_ENV = "stagging";
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    expect(() => getApiEnvironment()).toThrow(/Invalid EXPO_PUBLIC_API_ENV: stagging/);
    expect(() => getApiBaseUrl()).toThrow(/Invalid EXPO_PUBLIC_API_ENV: stagging/);
  });
});

describe("N1 / Platform: isStageToggleAllowed uses a static process.env read", () => {
  it("reads process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE literally so Metro inlines it", () => {
    const fs = require("fs");
    const path = require("path");
    const src = fs.readFileSync(
      path.join(__dirname, "../src/api/environments.js"),
      "utf8",
    );
    // Assert the runtime read, not the comment that names the old computed form.
    expect(src).toMatch(/String\(process\.env\.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE/);
    expect(src).not.toMatch(/String\(process\.env\[STAGE_TOGGLE_FLAG\]/);
  });
});

describe("N2: setApiEnvironment('production') is gated by the same flag", () => {
  it("throws without the flag when the build is not pinned to production", () => {
    delete process.env[STAGE_TOGGLE_FLAG];
    delete process.env.EXPO_PUBLIC_API_ENV;
    delete process.env.EXPO_PUBLIC_API_BASE_URL;
    expect(isStageToggleAllowed()).toBe(false);
    expect(() => setApiEnvironment("production")).toThrow(
      /EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1/,
    );
  });

  it("allows production without the flag when the build is pinned via EXPO_PUBLIC_API_ENV", () => {
    delete process.env[STAGE_TOGGLE_FLAG];
    process.env.EXPO_PUBLIC_API_ENV = "production";
    delete process.env.EXPO_PUBLIC_API_BASE_URL;
    expect(setApiEnvironment("production")).toBe("production");
    expect(getApiEnvironment()).toBe("production");
    expect(getApiBaseUrl()).toBe(PROD);
  });

  it("allows production without the flag when the build is pinned via the production base URL", () => {
    delete process.env[STAGE_TOGGLE_FLAG];
    delete process.env.EXPO_PUBLIC_API_ENV;
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    expect(setApiEnvironment("production")).toBe("production");
    expect(getApiBaseUrl()).toBe(PROD);
  });

  it("allows a switch to production when the flag is on, even on a stage-configured build", () => {
    process.env[STAGE_TOGGLE_FLAG] = "1";
    process.env.EXPO_PUBLIC_API_ENV = "stage";
    delete process.env.EXPO_PUBLIC_API_BASE_URL;
    expect(getApiEnvironment()).toBe("stage");
    expect(setApiEnvironment("production")).toBe("production");
    expect(getApiBaseUrl()).toBe(PROD);
  });
});

describe("N3: protocol-relative and leading-whitespace URLs are absolute", () => {
  it("treats a leading // as absolute, never as a relative / same-origin path", () => {
    expect(isSameApiOrigin("//api.prismplus.ai/v1/me", STAGE)).toBe(false);
    expect(isSameApiOrigin("//stage-api.prismplus.ai/v1/me", STAGE)).toBe(true);
    expect(isSameApiOrigin("//stage-api.prismplus.ai/v1/me", PROD)).toBe(false);
    expect(isSameApiOrigin("//evil.example/v1/me", STAGE)).toBe(false);
    expect(isSameApiOrigin("//api.prismplus.ai@stage-api.prismplus.ai/v1", STAGE)).toBe(
      false,
    );
    expect(isSameApiOrigin("//stage-api.prismplus.ai:443/v1/me", STAGE)).toBe(false);
    // `//v1/...` is a host named "v1", not the relative path /v1.
    expect(isSameApiOrigin("//v1/me", STAGE)).toBe(false);
    expect(isProductionApiHost("//api.prismplus.ai/v1/me")).toBe(true);
    expect(isProductionApiHost("//stage-api.prismplus.ai/v1/me")).toBe(false);
  });

  it("trims before classifying, so a leading space or tab cannot disguise an absolute URL", () => {
    expect(isSameApiOrigin("  https://api.prismplus.ai/v1/me", STAGE)).toBe(false);
    expect(isSameApiOrigin("\thttps://api.prismplus.ai/v1/me", STAGE)).toBe(false);
    expect(isSameApiOrigin("  https://stage-api.prismplus.ai/v1/me", STAGE)).toBe(
      true,
    );
    expect(isSameApiOrigin("  /v1/me", STAGE)).toBe(true);
    expect(isSameApiOrigin("  /tech-app/canvaskit.wasm", STAGE)).toBe(false);
  });

  it("does not rewrite protocol-relative or padded production URLs onto the stage origin", () => {
    setApiEnvironment("stage");
    expect(() => resolveApiUrl("//api.prismplus.ai/v1/me")).toThrow(
      /must not contact production/,
    );
    expect(() => resolveApiUrl("  https://api.prismplus.ai/v1/me")).toThrow(
      /must not contact production/,
    );
    expect(() => resolveApiUrl("\thttps://api.prismplus.ai/v1/me")).toThrow(
      /must not contact production/,
    );
    expect(resolveApiUrl("//stage-api.prismplus.ai/v1/me")).toBe(
      `${STAGE}/v1/me`,
    );
    expect(resolveApiUrl("  https://stage-api.prismplus.ai/v1/me")).toBe(
      `${STAGE}/v1/me`,
    );
    expect(resolveApiUrl("  /v1/me")).toBe(`${STAGE}/v1/me`);
    expect(resolveApiUrl("//evil.example/v1/me")).toBe("https://evil.example/v1/me");
  });
});

describe("QA: non-https stage origin is refused", () => {
  it("throws on http://stage-api.prismplus.ai in stage mode", () => {
    setApiEnvironment("stage");
    expect(() =>
      assertUrlAllowedForEnvironment("http://stage-api.prismplus.ai"),
    ).toThrow(/non-https stage origin/);
    expect(() =>
      assertUrlAllowedForEnvironment("http://stage-api.prismplus.ai/v1/me"),
    ).toThrow(/non-https stage origin/);
    expect(() => resolveApiUrl("http://stage-api.prismplus.ai/v1/me")).toThrow(
      /non-https stage origin/,
    );
    expect(assertUrlAllowedForEnvironment(`${STAGE}/v1/me`)).toBe(`${STAGE}/v1/me`);
  });
});

describe("token attach refuses non-API paths after the relative-origin fix", () => {
  it("does not attach a Bearer to /tech-app assets, protocol-relative third parties, or padded production URLs", async () => {
    setApiEnvironment("stage");
    const storage = memoryStorage({
      accessToken: "stage-access",
      refreshToken: "stage-refresh",
    });
    const auths = [];
    const urls = [];
    const fetchImpl = jest.fn(async (url, init) => {
      urls.push(String(url));
      auths.push(new Headers(init?.headers).get("Authorization"));
      return jsonResponse({ ok: true });
    });
    const client = createApiClient({
      fetchImpl,
      storage,
      getBaseUrl: getApiBaseUrl,
    });

    expect(isSameApiOrigin("/tech-app/canvaskit.wasm", STAGE)).toBe(false);
    expect(isSameApiOrigin("/v1/me", STAGE)).toBe(true);
    expect(isSameApiOrigin("/api/foo", STAGE)).toBe(true);

    const assetRes = await client.request("/tech-app/canvaskit.wasm");
    expect(assetRes.status).toBe(200);
    expect(auths[0]).toBeNull();

    const meRes = await client.request("/v1/me");
    expect(meRes.status).toBe(200);
    expect(auths[1]).toBe("Bearer stage-access");

    const thirdRes = await client.request("//evil.example/v1/me");
    expect(thirdRes.status).toBe(200);
    expect(auths[2]).toBeNull();
    expect(urls[2]).toBe("https://evil.example/v1/me");
    expect(urls[2]).not.toMatch(/stage-api\.prismplus\.ai/);
  });
});

describe("I1: relative paths with dot-segments are not API-origin", () => {
  const rejected = [
    "/v1/../tech-app/x",
    "/v1/../",
    "/v1/..",
    "/v1/./x",
    "/api/%2e%2e/foo",
    "/v1/%2e%2e/x",
    "/v1/%2E%2E/x",
    "/v1/.%2e/x",
    "/v1/%2e./x",
    "/v1/%2e%2e%2fx",
    "/api/foo/%2e%2e/bar",
    "/v1/me/../secret",
  ];

  it("rejects '.' and '..' segments, including percent-encoded forms, before the /v1|/api test", () => {
    for (const url of rejected) {
      expect(isSameApiOrigin(url, STAGE)).toBe(false);
      expect(isSameApiOrigin(url, PROD)).toBe(false);
    }
  });

  it("still treats plain /v1 and /api paths, including dotted filenames, as API-origin", () => {
    expect(isSameApiOrigin("/v1/me", STAGE)).toBe(true);
    expect(isSameApiOrigin("/v1/me.json", STAGE)).toBe(true);
    expect(isSameApiOrigin("/api/foo", STAGE)).toBe(true);
    expect(isSameApiOrigin("/v1", STAGE)).toBe(true);
    expect(isSameApiOrigin("/api", STAGE)).toBe(true);
  });

  it("does not attach a Bearer to a /v1/../ path", async () => {
    setApiEnvironment("stage");
    const storage = memoryStorage({
      accessToken: "stage-access",
      refreshToken: "stage-refresh",
    });
    const auths = [];
    const fetchImpl = jest.fn(async (url, init) => {
      auths.push(new Headers(init?.headers).get("Authorization"));
      return jsonResponse({ ok: true });
    });
    const client = createApiClient({
      fetchImpl,
      storage,
      getBaseUrl: getApiBaseUrl,
    });
    const res = await client.request("/v1/../tech-app/x");
    expect(res.status).toBe(200);
    expect(auths[0]).toBeNull();
  });
});

describe("I2: isSameApiHost treats a leading // as absolute without resolveApiUrl", () => {
  it("does not treat //evil.example as the API host when called directly", () => {
    expect(isSameApiHost("//evil.example/a", STAGE)).toBe(false);
    expect(isSameApiHost("//api.prismplus.ai/v1/uploads/x", STAGE)).toBe(false);
    expect(isSameApiHost("//stage-api.prismplus.ai/v1/uploads/x", STAGE)).toBe(true);
    expect(isSameApiHost("//stage-api.prismplus.ai/v1/uploads/x", PROD)).toBe(false);
  });

  it("still treats relative /v1 upload paths as the API host", () => {
    expect(isSameApiHost("/v1/uploads/local/token", STAGE)).toBe(true);
    expect(isSameApiHost("https://x.s3.amazonaws.com/a", STAGE)).toBe(false);
  });
});

describe("F1: backslash and embedded tab/CR/LF shapes classify as absolute", () => {
  const shapes = [
    "\\\\api.prismplus.ai/v1/me",
    "/\\api.prismplus.ai/v1/me",
    "https:\\\\api.prismplus.ai/v1/me",
    "https:/\\api.prismplus.ai/v1/me",
    "/\t/api.prismplus.ai/v1/me",
    "https://api.prismplus.ai/\r\nv1/me",
  ];

  it("flags those shapes as the production host and not same-origin with stage", () => {
    for (const url of shapes) {
      expect(isAbsoluteHttpUrl(url)).toBe(true);
      expect(isProductionApiHost(url)).toBe(true);
      expect(isSameApiOrigin(url, STAGE)).toBe(false);
    }
  });

  it("throws in stage mode and does not send the request", async () => {
    setApiEnvironment("stage");
    for (const url of shapes) {
      expect(() => assertUrlAllowedForEnvironment(url)).toThrow(
        /must not contact production/,
      );
      expect(() => resolveApiUrl(url)).toThrow(/must not contact production/);
    }
    const fetchToWeb = require("../src/__create/fetch.ts").default;
    for (const url of shapes) {
      await expect(fetchToWeb(url)).rejects.toThrow(/must not contact production/);
    }
  });
});

describe("F2: a toggle-enabled build is documented as stage.prismplus.ai only", () => {
  it("names the serving restriction in README and .env.example", () => {
    const fs = require("fs");
    const path = require("path");
    const readme = fs.readFileSync(path.join(__dirname, "../README.md"), "utf8");
    const envExample = fs.readFileSync(
      path.join(__dirname, "../.env.example"),
      "utf8",
    );
    expect(readme).toMatch(/EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1/);
    expect(readme).toMatch(/stage\.prismplus\.ai/);
    expect(readme).toMatch(/must only be served at/);
    expect(envExample).toMatch(/EXPO_PUBLIC_ALLOW_STAGE_TOGGLE/);
    expect(envExample).toMatch(/must only be served at/);
    expect(envExample).toMatch(/stage\.prismplus\.ai/);
  });
});
