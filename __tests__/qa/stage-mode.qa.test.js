// QA (Prism QA & Test) — 0029-v2 — Mobile PR #22 v2 / 8384176 stage-mode gate.
// Re-applied 0029 on v2. Setup sets EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1 so
// setApiEnvironment("stage") works (F2). Adds F1/F2/F3 pins.
// Pins: stage never reaches //api.prismplus.ai (anchored; stage-api is not prod),
// no /v1/v1 doubling, per-env token keys, sign-out/wipe clears only the current env,
// production mode and eas.json/app.json unchanged, host lock on stage.prismplus.ai.
const fs = require("fs");
const path = require("path");
const { createApiClient } = require("../../src/api/client");
const { getApiBaseUrl, resolveApiUrl } = require("../../src/api/config");
const {
  API_ENVIRONMENTS,
  STAGE_TOGGLE_FLAG,
  STAGE_TOGGLE_FLAG_VALUE,
  assertUrlAllowedForEnvironment,
  getApiEnvironment,
  getLockedApiEnvironment,
  hasUnsafeAuthority,
  isApiEnvironmentLocked,
  isProductionApiHost,
  isSameApiOrigin,
  isStageToggleAllowed,
  resetApiEnvironmentForTests,
  setApiEnvironment,
} = require("../../src/api/environments");
const {
  ACCESS_KEY,
  REFRESH_KEY,
  createSecureStoreAdapter,
  tokenStorageKeys,
} = require("../../src/api/tokenStorage");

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

function walkFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name.startsWith(".")) {
      continue;
    }
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(p, acc);
    else acc.push(p);
  }
  return acc;
}

const prevBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const prevApiEnv = process.env.EXPO_PUBLIC_API_ENV;
const prevToggle = process.env[STAGE_TOGGLE_FLAG];
const prevWindow = global.window;

// v2 F2: setApiEnvironment("stage") requires the preview build flag.
// Existing 0029 cases call setApiEnvironment("stage"); the flag is what
// Platform will set for the stage.prismplus.ai preview.
beforeEach(() => {
  process.env[STAGE_TOGGLE_FLAG] = STAGE_TOGGLE_FLAG_VALUE;
});

afterEach(() => {
  resetApiEnvironmentForTests();
  restoreEnv("EXPO_PUBLIC_API_BASE_URL", prevBase);
  restoreEnv("EXPO_PUBLIC_API_ENV", prevApiEnv);
  restoreEnv(STAGE_TOGGLE_FLAG, prevToggle);
  if (prevWindow === undefined) {
    delete global.window;
  } else {
    global.window = prevWindow;
  }
});

// QA 0039 (#33 L-2): whole-line comments (// ..., /* ..., * ...) are documentation, not a reachable
// URL, so they are exempt. Any code line, including one with a trailing comment, is still checked.
function codeOnly(text) {
  return text.split("\n").filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join("\n");
}

describe("QA stage-mode: anchored //api.prismplus.ai is not reachable from stage", () => {
  test("no src file other than environments.js contains //api.prismplus.ai", () => {
    const hits = [];
    for (const file of walkFiles(path.join(ROOT, "src"))) {
      const rel = path.relative(ROOT, file);
      if (rel === "src/api/environments.js") continue;
      const text = codeOnly(fs.readFileSync(file, "utf8"));
      if (ANCHORED_PROD.test(text)) hits.push(rel);
    }
    expect(hits).toEqual([]);
  });

  test("the comment-line exemption still catches the literal in code", () => {
    expect(ANCHORED_PROD.test(codeOnly('const u = "https://api.prismplus.ai/v1";'))).toBe(true);
    expect(ANCHORED_PROD.test(codeOnly('  fetch("//api.prismplus.ai/x"); // note'))).toBe(true);
    expect(ANCHORED_PROD.test(codeOnly("  // see //api.prismplus.ai/...\n   * //api.prismplus.ai\n"))).toBe(false);
  });

  test("environments.js holds the production origin only as the named map entry", () => {
    const text = fs.readFileSync(path.join(ROOT, "src/api/environments.js"), "utf8");
    expect(text).toMatch(/production:\s*"https:\/\/api\.prismplus\.ai"/);
    expect(API_ENVIRONMENTS.production).toBe(PROD);
    expect(API_ENVIRONMENTS.stage).toBe(STAGE);
    // stage-api must not be classified as production (substring trap).
    expect(ANCHORED_PROD.test(STAGE)).toBe(false);
    expect(ANCHORED_PROD.test(PROD)).toBe(true);
  });

  test("stage mode rejects prod and www.api hosts and never rewrites them", () => {
    setApiEnvironment("stage");
    expect(getApiBaseUrl()).toBe(STAGE);
    expect(() => resolveApiUrl(`${PROD}/v1/me`)).toThrow(/must not contact production/);
    expect(() => resolveApiUrl("/v1/me", PROD)).toThrow(/must not contact production/);
    expect(() => resolveApiUrl("https://www.api.prismplus.ai/v1/me")).toThrow(
      /must not contact production/,
    );
    expect(isProductionApiHost(STAGE)).toBe(false);
    expect(isProductionApiHost(`${STAGE}/v1/auth/token`)).toBe(false);
    expect(assertUrlAllowedForEnvironment(`${STAGE}/v1/me`)).toBe(`${STAGE}/v1/me`);
  });

  test("raw fetch wrapper throws on a production URL in stage mode", async () => {
    setApiEnvironment("stage");
    const fetchToWeb = require("../../src/__create/fetch.ts").default;
    await expect(fetchToWeb(`${PROD}/v1/me`)).rejects.toThrow(/must not contact production/);
    await expect(fetchToWeb(`https://www.api.prismplus.ai/v1/jobs`)).rejects.toThrow(
      /must not contact production/,
    );
  });
});

describe("QA stage-mode: no /v1/v1 doubling", () => {
  const paths = [
    "/v1/me",
    "/v1/auth/token",
    "/v1/auth/refresh",
    "/v1/auth/logout",
    "/v1/location",
    "/v1/devices/push-token",
  ];

  test("stage and production resolve /v1 paths onto a bare origin once", () => {
    setApiEnvironment("stage");
    for (const p of paths) {
      const url = resolveApiUrl(p);
      expect(url).toBe(`${STAGE}${p}`);
      expect(url).not.toMatch(/\/v1\/v1/);
    }
    setApiEnvironment("production");
    for (const p of paths) {
      const url = resolveApiUrl(p);
      expect(url).toBe(`${PROD}${p}`);
      expect(url).not.toMatch(/\/v1\/v1/);
    }
  });

  test("a historical trailing /v1 on the env var is stripped, not doubled", () => {
    process.env.EXPO_PUBLIC_API_BASE_URL = `${STAGE}/v1`;
    expect(getApiEnvironment()).toBe("stage");
    expect(getApiBaseUrl()).toBe(STAGE);
    expect(resolveApiUrl("/v1/me")).toBe(`${STAGE}/v1/me`);
    expect(resolveApiUrl("/v1/me")).not.toMatch(/\/v1\/v1/);

    resetApiEnvironmentForTests();
    process.env.EXPO_PUBLIC_API_BASE_URL = `${PROD}/v1`;
    expect(getApiEnvironment()).toBe("production");
    expect(getApiBaseUrl()).toBe(PROD);
    expect(resolveApiUrl("/v1/me")).toBe(`${PROD}/v1/me`);
    expect(resolveApiUrl("/v1/me")).not.toMatch(/\/v1\/v1/);
  });
});

describe("QA stage-mode: tokens are keyed per environment", () => {
  test("switching env does not reuse the other env's access or refresh tokens", async () => {
    const store = keyStore();
    const adapter = createSecureStoreAdapter(store);
    setApiEnvironment("production");
    await adapter.saveTokenPair({
      accessToken: "prod-access",
      refreshToken: "prod-refresh",
    });
    expect(tokenStorageKeys()).toEqual({
      accessKey: ACCESS_KEY,
      refreshKey: REFRESH_KEY,
    });

    setApiEnvironment("stage");
    expect(tokenStorageKeys()).toEqual({
      accessKey: `${ACCESS_KEY}.stage`,
      refreshKey: `${REFRESH_KEY}.stage`,
    });
    expect(await adapter.getAccessToken()).toBeNull();
    expect(await adapter.getRefreshToken()).toBeNull();
    expect(store.data.get(ACCESS_KEY)).toBe("prod-access");
    expect(store.data.get(REFRESH_KEY)).toBe("prod-refresh");

    await adapter.saveTokenPair({
      accessToken: "stage-access",
      refreshToken: "stage-refresh",
    });
    expect(await adapter.getAccessToken()).toBe("stage-access");
    expect(await adapter.getRefreshToken()).toBe("stage-refresh");
    expect(store.data.get(ACCESS_KEY)).toBe("prod-access");
    expect(store.data.get(`${ACCESS_KEY}.stage`)).toBe("stage-access");

    setApiEnvironment("production");
    expect(await adapter.getAccessToken()).toBe("prod-access");
    expect(await adapter.getRefreshToken()).toBe("prod-refresh");
  });

  test("sign-out / wipe clears only the current environment's keys", async () => {
    const store = keyStore();
    const adapter = createSecureStoreAdapter(store);
    setApiEnvironment("production");
    await adapter.saveTokenPair({
      accessToken: "prod-access",
      refreshToken: "prod-refresh",
    });
    setApiEnvironment("stage");
    await adapter.saveTokenPair({
      accessToken: "stage-access",
      refreshToken: "stage-refresh",
    });

    const urls = [];
    const auths = [];
    const fetchImpl = jest.fn(async (url, init) => {
      urls.push(String(url));
      auths.push(new Headers(init?.headers).get("Authorization"));
      return new Response(null, { status: 204 });
    });
    const client = createApiClient({
      fetchImpl,
      storage: adapter,
      getBaseUrl: getApiBaseUrl,
    });

    // Stage logout must hit stage-api only, send the stage token, and leave prod keys.
    await client.logout();
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith(STAGE)).toBe(true);
      expect(url).not.toMatch(ANCHORED_PROD);
      expect(url).not.toMatch(/\/v1\/v1/);
    }
    for (const auth of auths) {
      if (auth) {
        expect(auth).toBe("Bearer stage-access");
        expect(auth).not.toContain("prod-access");
      }
    }
    expect(store.data.has(`${ACCESS_KEY}.stage`)).toBe(false);
    expect(store.data.has(`${REFRESH_KEY}.stage`)).toBe(false);
    expect(store.data.get(ACCESS_KEY)).toBe("prod-access");
    expect(store.data.get(REFRESH_KEY)).toBe("prod-refresh");

    // Production wipe must not clear a later stage session either.
    setApiEnvironment("stage");
    await adapter.saveTokenPair({
      accessToken: "stage-access-2",
      refreshToken: "stage-refresh-2",
    });
    setApiEnvironment("production");
    await adapter.wipe();
    expect(store.data.has(ACCESS_KEY)).toBe(false);
    expect(store.data.has(REFRESH_KEY)).toBe(false);
    expect(store.data.get(`${ACCESS_KEY}.stage`)).toBe("stage-access-2");
    expect(store.data.get(`${REFRESH_KEY}.stage`)).toBe("stage-refresh-2");
  });
});

describe("QA stage-mode: production mode and config unchanged", () => {
  test("production still uses the legacy keys and the bare prod origin", async () => {
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    expect(getApiEnvironment()).toBe("production");
    expect(getApiBaseUrl()).toBe(PROD);
    expect(tokenStorageKeys()).toEqual({
      accessKey: ACCESS_KEY,
      refreshKey: REFRESH_KEY,
    });
  });

  test("eas.json and app.json are unchanged by this commit and stay bare origins", () => {
    const eas = JSON.parse(fs.readFileSync(path.join(ROOT, "eas.json"), "utf8"));
    const app = JSON.parse(fs.readFileSync(path.join(ROOT, "app.json"), "utf8"));
    expect(eas.build.preview.env.EXPO_PUBLIC_API_BASE_URL).toBe(STAGE);
    expect(eas.build.production.env.EXPO_PUBLIC_API_BASE_URL).toBe(PROD);
    expect(eas.build.preview.env.EXPO_PUBLIC_API_BASE_URL).not.toMatch(/\/v1/);
    expect(eas.build.production.env.EXPO_PUBLIC_API_BASE_URL).not.toMatch(/\/v1/);
    expect(app.expo.slug).toBe("prismplus-technician");
    // Confirm the on-disk files match the PR base (this PR must not touch them). Was pinned to
    // 0dd4147, which went stale once #29 changed app.json; now compares against mobile main d2f7a50.
    const { execFileSync } = require("child_process");
    const diff = execFileSync(
      "git",
      // eas.json dropped from this diff pin in item 91 (internal-stage profile added); its
      // preview/production origins stay pinned by the expects above and in eas-internal-stage.test.js.
      // item 91 identity: app.json now also gains expo.owner + extra.eas.projectId; everything
      // else must still equal d2f7a50 (compared as parsed JSON with those two keys removed).
      ["show", "d2f7a50:app.json"],
      { cwd: ROOT, encoding: "utf8" },
    );
    const base = JSON.parse(diff);
    const now = JSON.parse(JSON.stringify(app));
    delete now.expo.owner;
    if (now.expo.extra) delete now.expo.extra.eas;
    // Gate B F-1: the only other app.json change since d2f7a50 is POST_NOTIFICATIONS (foreground-service notice).
    now.expo.android.permissions = now.expo.android.permissions.filter((p) => p !== "android.permission.POST_NOTIFICATIONS");
    // Gate B vc5 F-7: the notification-icon config plugin (resources only) is the other addition.
    now.expo.plugins = now.expo.plugins.filter((p) => p !== "./plugins/withNotificationIcon");
    // vc14 item 4 (Bryan, Dec 20): the Android app display name is renamed to "PRISM+" (was
    // "PRISM+ Technician"). Only expo.name may differ; slug, ids and every other key stay pinned.
    expect(now.expo.name).toBe("PRISM+");
    expect(base.expo.name).toBe("PRISM+ Technician");
    now.expo.name = base.expo.name;
    expect(now).toEqual(base);
    // QA 0041 (mobile #50): restore the eas.json coverage the diff pin gave. Apart from the
    // internal-stage build and submit profiles, eas.json must still equal d2f7a50 exactly
    // (cli, development, preview, production, submit.production; no extra profiles).
    const baseEas = JSON.parse(
      execFileSync("git", ["show", "d2f7a50:eas.json"], { cwd: ROOT, encoding: "utf8" }),
    );
    const { "internal-stage": _ib, ...buildRest } = eas.build;
    const { "internal-stage": _is, ...submitRest } = eas.submit || {};
    // item 91: production.autoIncrement "versionCode" -> true (eas-cli 28.3.1 requires a boolean;
    // appVersionSource stays remote). That is the only allowed production change.
    expect(eas.cli.appVersionSource).toBe("remote");
    expect(eas.build.production.autoIncrement).toBe(true);
    expect(baseEas.build.production.autoIncrement).toBe("versionCode");
    baseEas.build.production.autoIncrement = true;
    // Security L-1(a): production gains "channel": "production" (internal-stage has its own channel).
    expect(baseEas.build.production.channel).toBeUndefined();
    expect(eas.build.production.channel).toBe("production");
    baseEas.build.production.channel = "production";
    // Security #53 N-1: development and preview gain their own channels; nothing else changes.
    expect(baseEas.build.development.channel).toBeUndefined();
    expect(baseEas.build.preview.channel).toBeUndefined();
    expect(eas.build.development.channel).toBe("development");
    expect(eas.build.preview.channel).toBe("preview");
    baseEas.build.development.channel = "development";
    baseEas.build.preview.channel = "preview";
    expect({ ...eas, build: buildRest, submit: submitRest }).toEqual(baseEas);
  });
});

describe("QA stage-mode 0041: internal-stage (Play internal) build is stage-only", () => {
  const eas = JSON.parse(fs.readFileSync(path.join(ROOT, "eas.json"), "utf8"));
  const profile = eas.build["internal-stage"];

  test("internal-stage points at stage-api only, pins EXPO_PUBLIC_API_ENV=stage, never the toggle", () => {
    expect(profile.env.EXPO_PUBLIC_API_BASE_URL).toBe(STAGE);
    expect(profile.env.EXPO_PUBLIC_API_BASE_URL).not.toMatch(ANCHORED_PROD);
    expect(profile.env.EXPO_PUBLIC_API_ENV).toBe("stage");
    expect(profile.env).not.toHaveProperty(STAGE_TOGGLE_FLAG);
    expect(JSON.stringify(profile)).not.toMatch(ANCHORED_PROD);
  });

  test("no profile other than production can reach //api.prismplus.ai", () => {
    const offenders = Object.entries(eas.build)
      .filter(([name, p]) => name !== "production" && ANCHORED_PROD.test(JSON.stringify(p)))
      .map(([name]) => name);
    expect(offenders).toEqual([]);
  });

  test("internal-stage submit never targets the Play production track and carries no key", () => {
    const sub = eas.submit["internal-stage"];
    expect(sub).toEqual({ android: { track: "internal", releaseStatus: "draft" } });
    expect(sub.android.track).not.toBe("production");
  });

  test("runtime with the internal-stage env: stage, locked, production unreachable", () => {
    delete process.env[STAGE_TOGGLE_FLAG];
    process.env.EXPO_PUBLIC_API_BASE_URL = profile.env.EXPO_PUBLIC_API_BASE_URL;
    process.env.EXPO_PUBLIC_API_ENV = profile.env.EXPO_PUBLIC_API_ENV;
    resetApiEnvironmentForTests();
    expect(isStageToggleAllowed()).toBe(false);
    expect(getApiEnvironment()).toBe("stage");
    expect(getApiBaseUrl()).toBe(STAGE);
    expect(() => setApiEnvironment("production")).toThrow();
    expect(getApiEnvironment()).toBe("stage");
    expect(isProductionApiHost(getApiBaseUrl())).toBe(false);
  });
});

describe("QA stage-mode: host lock on the stage web preview", () => {
  test("stage.prismplus.ai locks the environment to stage and rejects production", () => {
    global.window = { location: { hostname: "stage.prismplus.ai" } };
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    process.env.EXPO_PUBLIC_API_ENV = "production";
    expect(getLockedApiEnvironment()).toBe("stage");
    expect(isApiEnvironmentLocked()).toBe(true);
    expect(getApiEnvironment()).toBe("stage");
    expect(getApiBaseUrl()).toBe(STAGE);
    expect(() => setApiEnvironment("production")).toThrow(/locked to stage/);
    expect(getApiEnvironment()).toBe("stage");
    expect(resolveApiUrl("/v1/me")).toBe(`${STAGE}/v1/me`);
  });

  test("other hosts are not locked", () => {
    global.window = { location: { hostname: "localhost" } };
    expect(getLockedApiEnvironment()).toBe(null);
    expect(isApiEnvironmentLocked()).toBe(false);
  });
});


const BYPASS = {
  port: "https://api.prismplus.ai:443/v1/me",
  userinfoAt: "https://stage-api.prismplus.ai@api.prismplus.ai/v1/me",
  userPass: "https://user:pw@api.prismplus.ai/v1/me",
  backslash: "https://api.prismplus.ai\\@x/v1/me",
  plain: "https://api.prismplus.ai/v1/me",
};

describe("QA 0029-v2 F1: strict same-origin authority guard", () => {
  test("flags port, userinfo, and backslash as unsafe; rejects them as production in stage", () => {
    expect(hasUnsafeAuthority(BYPASS.port)).toBe(true);
    expect(hasUnsafeAuthority(BYPASS.userinfoAt)).toBe(true);
    expect(hasUnsafeAuthority(BYPASS.userPass)).toBe(true);
    expect(hasUnsafeAuthority(BYPASS.backslash)).toBe(true);
    expect(hasUnsafeAuthority(BYPASS.plain)).toBe(false);
    expect(hasUnsafeAuthority(STAGE)).toBe(false);
    expect(hasUnsafeAuthority(`${STAGE}/v1/me`)).toBe(false);

    setApiEnvironment("stage");
    expect(getApiBaseUrl()).toBe(STAGE);
    for (const url of Object.values(BYPASS)) {
      expect(isProductionApiHost(url)).toBe(true);
      expect(isSameApiOrigin(url, STAGE)).toBe(false);
      expect(() => resolveApiUrl(url)).toThrow(/must not contact production/);
      expect(() => assertUrlAllowedForEnvironment(url)).toThrow(/must not contact production/);
    }
    // Case and trailing-dot tricks still resolve to the production host.
    for (const url of [
      "https://API.prismplus.ai/v1/me",
      "https://Api.Prismplus.AI/v1/me",
      "https://api.prismplus.ai./v1/me",
      "https://www.api.prismplus.ai/v1/me",
    ]) {
      expect(isProductionApiHost(url)).toBe(true);
      expect(isSameApiOrigin(url, STAGE)).toBe(false);
      expect(() => resolveApiUrl(url)).toThrow(/must not contact production/);
    }
    // Lookalikes are not the named production host and are not same-origin.
    expect(isProductionApiHost("https://api.prismplus.ai.evil.invalid/v1/me")).toBe(false);
    expect(isSameApiOrigin("https://api.prismplus.ai.evil.invalid/v1/me", STAGE)).toBe(false);
    expect(isSameApiOrigin("https://stage-api.prismplus.ai.evil.invalid/v1/me", STAGE)).toBe(false);
  });

  test("refuses a protocol downgrade: http is not same-origin with the https stage origin", () => {
    setApiEnvironment("stage");
    const httpStage = "http://stage-api.prismplus.ai/v1/me";
    const httpProd = "http://api.prismplus.ai/v1/me";
    expect(isSameApiOrigin(httpStage, STAGE)).toBe(false);
    expect(isSameApiOrigin(httpProd, STAGE)).toBe(false);
    expect(isProductionApiHost(httpProd)).toBe(true);
    expect(() => resolveApiUrl(httpProd)).toThrow(/must not contact production/);
    // 0033 (e319d6f): the Info residual is closed. http://stage-api is not production but
    // assertUrlAllowed now throws on a non-https stage origin; it still gets no token.
    expect(isProductionApiHost(httpStage)).toBe(false);
    expect(() => assertUrlAllowedForEnvironment(httpStage)).toThrow(/non-https stage origin/);
    expect(isSameApiOrigin(httpStage, getApiBaseUrl())).toBe(false);
  });

  test("does not attach a token to bypass shapes, and the fetch wrapper rejects them", async () => {
    setApiEnvironment("stage");
    const store = keyStore();
    const adapter = createSecureStoreAdapter(store);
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
    await expect(client.request(BYPASS.plain)).rejects.toThrow(/must not contact production/);
    await expect(client.request(BYPASS.port)).rejects.toThrow(/must not contact production/);
    expect(auths).toEqual([]);

    const fetchToWeb = require("../../src/__create/fetch.ts").default;
    for (const url of Object.values(BYPASS)) {
      await expect(fetchToWeb(url)).rejects.toThrow(/must not contact production/);
    }
  });
});

describe("QA 0029-v2 F2: stage toggle is behind EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1", () => {
  test("eas.json does not set the toggle flag; sign-in requires the flag on web", () => {
    const eas = JSON.parse(fs.readFileSync(path.join(ROOT, "eas.json"), "utf8"));
    for (const profile of Object.keys(eas.build)) {
      const env = (eas.build[profile] && eas.build[profile].env) || {};
      expect(env[STAGE_TOGGLE_FLAG]).toBeUndefined();
    }
    const signIn = fs.readFileSync(path.join(ROOT, "src/app/sign-in.jsx"), "utf8");
    expect(signIn).toMatch(/canSwitchEnv = Platform\.OS === "web" && isStageToggleAllowed\(\)/);
  });

  test("without the flag, setApiEnvironment('stage') throws and a production build stays on production", () => {
    delete process.env[STAGE_TOGGLE_FLAG];
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    delete process.env.EXPO_PUBLIC_API_ENV;
    expect(isStageToggleAllowed()).toBe(false);
    expect(getApiEnvironment()).toBe("production");
    expect(() => setApiEnvironment("stage")).toThrow(/EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1/);
    expect(getApiEnvironment()).toBe("production");
    expect(getApiBaseUrl()).toBe(PROD);
  });

  test("a production-pinned build cannot switch to stage even with the flag on", () => {
    process.env[STAGE_TOGGLE_FLAG] = "1";
    process.env.EXPO_PUBLIC_API_ENV = "production";
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    expect(() => setApiEnvironment("stage")).toThrow(/pinned to production/);
    expect(getApiEnvironment()).toBe("production");
  });

  test("host lock still selects stage without the flag, and cannot be switched to production", () => {
    delete process.env[STAGE_TOGGLE_FLAG];
    global.window = { location: { hostname: "stage.prismplus.ai" } };
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    process.env.EXPO_PUBLIC_API_ENV = "production";
    expect(getApiEnvironment()).toBe("stage");
    expect(getApiBaseUrl()).toBe(STAGE);
    expect(() => setApiEnvironment("production")).toThrow(/locked to stage/);
    expect(getApiEnvironment()).toBe("stage");
  });
});

describe("QA 0029-v2 F3: invalid or conflicting EXPO_PUBLIC_API_ENV throws", () => {
  test("a typo such as stagging throws and does not fall through to production", () => {
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    process.env.EXPO_PUBLIC_API_ENV = "stagging";
    expect(() => getApiEnvironment()).toThrow(/Invalid EXPO_PUBLIC_API_ENV: stagging/);
    expect(() => getApiBaseUrl()).toThrow(/Invalid EXPO_PUBLIC_API_ENV/);
  });

  test("ENV=stage with a production base URL throws rather than honouring one over the other", () => {
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    process.env.EXPO_PUBLIC_API_ENV = "stage";
    expect(() => getApiEnvironment()).toThrow(/does not match/);
    expect(() => getApiBaseUrl()).toThrow(/does not match/);
  });
});
