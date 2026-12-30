jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: "AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

import { createApiClient } from "../src/api/client";
import { AuthRequiredError } from "../src/api/errors";
import { createSecureStoreAdapter, ACCESS_KEY, REFRESH_KEY } from "../src/api/tokenStorage";
import { getApiBaseUrl, normalizeApiBaseUrl, resolveApiUrl } from "../src/api/config";
import { parseProfile, parseFeatureFlags, isFeatureEnabled } from "../src/api/session";
import { useAuthStore } from "../src/utils/auth/store";
import { getFeatureFlag } from "../src/utils/useFeatureFlag";
import * as SecureStore from "expo-secure-store";

const BASE = "https://api.example.test";

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function memoryStorage(initial = {}) {
  const data = { ...initial };
  const writes = [];
  return {
    writes,
    data,
    async getAccessToken() {
      return data.accessToken ?? null;
    },
    async getRefreshToken() {
      return data.refreshToken ?? null;
    },
    async saveTokenPair({ accessToken, refreshToken }) {
      writes.push({ accessToken, refreshToken });
      data.accessToken = accessToken;
      data.refreshToken = refreshToken;
    },
    async wipe() {
      writes.push({ wipe: true });
      delete data.accessToken;
      delete data.refreshToken;
    },
    async hasRefreshToken() {
      return Boolean(data.refreshToken);
    },
  };
}

function createClient(fetchImpl, storage, extras = {}) {
  return createApiClient({
    fetchImpl,
    storage,
    getBaseUrl: () => BASE,
    ...extras,
  });
}

const DEFAULT_ME = {
  user: { id: "u1", name: "Pat", organization_id: "org-1" },
  role: { name: "Technician" },
  permissions: ["jobs.read"],
};

const DEFAULT_BOOTSTRAP = {
  featureFlags: { dsd: false },
};

const PARSED_PROFILE = {
  id: "u1",
  name: "Pat",
  role: "Technician",
  organizationId: "org-1",
  permissions: ["jobs.read"],
};

function withSessionRoutes(handler, { me = DEFAULT_ME, bootstrap = DEFAULT_BOOTSTRAP } = {}) {
  return async (url, init) => {
    const path = String(url);
    if (path.endsWith("/v1/me")) {
      const auth = new Headers(init?.headers).get("Authorization");
      if (!auth) {
        return jsonResponse({ error: "unauthorized" }, 401);
      }
      return jsonResponse(me);
    }
    if (path.endsWith("/v1/bootstrap")) {
      const auth = new Headers(init?.headers).get("Authorization");
      if (!auth) {
        return jsonResponse({ error: "unauthorized" }, 401);
      }
      return jsonResponse(bootstrap);
    }
    return handler(url, init);
  };
}

describe("normalizeApiBaseUrl", () => {
  it("accepts HTTPS origins", () => {
    expect(normalizeApiBaseUrl("https://api.example.test/")).toBe(
      "https://api.example.test",
    );
  });

  it("rejects HTTP origins by default", () => {
    expect(() => normalizeApiBaseUrl("http://example.test")).toThrow(
      /must use HTTPS/,
    );
  });

  it("allows loopback HTTP only when opted in", () => {
    expect(
      normalizeApiBaseUrl("http://127.0.0.1:4010", { allowLoopbackHttp: true }),
    ).toBe("http://127.0.0.1:4010");
    expect(
      normalizeApiBaseUrl("http://10.0.2.2:4010", { allowLoopbackHttp: true }),
    ).toBe("http://10.0.2.2:4010");
    expect(() =>
      normalizeApiBaseUrl("http://evil.example", { allowLoopbackHttp: true }),
    ).toThrow(/must use HTTPS/);
  });
});

describe("getApiBaseUrl when EXPO_PUBLIC_API_BASE_URL is unset", () => {
  const prev = process.env.EXPO_PUBLIC_API_BASE_URL;
  afterEach(() => {
    if (prev === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
    else process.env.EXPO_PUBLIC_API_BASE_URL = prev;
  });

  it("throws when unset or blank and does not fall back to production or a dev host", () => {
    for (const v of [undefined, "", "   "]) {
      if (v === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
      else process.env.EXPO_PUBLIC_API_BASE_URL = v;
      expect(() => getApiBaseUrl()).toThrow(/EXPO_PUBLIC_API_BASE_URL is not set/);
      expect(() => resolveApiUrl("/v1/me")).toThrow(/EXPO_PUBLIC_API_BASE_URL is not set/);
    }
  });
});

describe("resolveApiUrl", () => {
  it("joins a path to the base", () => {
    expect(resolveApiUrl("/v1/auth/token", BASE)).toBe(
      "https://api.example.test/v1/auth/token",
    );
  });
});

describe("createApiClient", () => {
  it("signs in via POST /v1/auth/token and persists snake_case or camelCase tokens", async () => {
    const storage = memoryStorage();
    const fetchImpl = jest.fn(withSessionRoutes(async (url, init) => {
      expect(url).toBe(`${BASE}/v1/auth/token`);
      expect(init.method).toBe("POST");
      expect(init.headers["Content-Type"]).toBe("application/json");
      const body = JSON.parse(init.body);
      expect(body.password).toBe("secret");
      return jsonResponse({
        access_token: "access-1",
        refresh_token: "refresh-1",
        user: { id: "u1", name: "Pat" },
      });
    }));
    const client = createClient(fetchImpl, storage);
    const result = await client.signIn({ username: "pat", password: "secret" });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ email: "pat", password: "secret" });
    expect(result.profile).toEqual(PARSED_PROFILE);
    expect(result.user).toEqual(PARSED_PROFILE);
    expect(result.flags).toEqual({ dsd: false });
    const urls = fetchImpl.mock.calls.map(([url]) => String(url));
    expect(urls).toEqual([
      `${BASE}/v1/auth/token`,
      `${BASE}/v1/me`,
      `${BASE}/v1/bootstrap`,
    ]);
    expect(new Headers(fetchImpl.mock.calls[1][1].headers).get("Authorization")).toBe(
      "Bearer access-1",
    );
    expect(new Headers(fetchImpl.mock.calls[2][1].headers).get("Authorization")).toBe(
      "Bearer access-1",
    );
    expect(storage.data).toEqual({
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
    expect(storage.writes[0]).toEqual({
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
  });

  it("sends Authorization Bearer and refreshes once, saving the new pair before later requests use it", async () => {
    const storage = memoryStorage({
      accessToken: "access-old",
      refreshToken: "refresh-old",
    });
    const calls = [];
    const fetchImpl = jest.fn(async (url, init) => {
      calls.push({ url, auth: new Headers(init.headers).get("Authorization"), method: init.method, body: init.body });
      if (url.endsWith("/v1/jobs")) {
        if (new Headers(init.headers).get("Authorization") === "Bearer access-old") {
          return jsonResponse({ error: "expired" }, 401);
        }
        if (new Headers(init.headers).get("Authorization") === "Bearer access-new") {
          return jsonResponse({ jobs: [] }, 200);
        }
      }
      if (url.endsWith("/v1/auth/refresh")) {
        const body = JSON.parse(init.body);
        expect(body.refresh_token).toBe("refresh-old"); expect(init.headers.get("Idempotency-Key")).toMatch(/^.{8,128}$/);
        expect(new Headers(init.headers).get("Authorization")).toBeNull();
        return jsonResponse({
          accessToken: "access-new",
          refreshToken: "refresh-new",
        });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const client = createClient(fetchImpl, storage);
    const response = await client.request("/v1/jobs");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jobs: [] });
    expect(storage.data).toEqual({
      accessToken: "access-new",
      refreshToken: "refresh-new",
    });
    const refreshIndex = calls.findIndex((c) => c.url.endsWith("/v1/auth/refresh"));
    const retryIndex = calls.findIndex(
      (c) => c.url.endsWith("/v1/jobs") && c.auth === "Bearer access-new",
    );
    expect(refreshIndex).toBeGreaterThanOrEqual(0);
    expect(retryIndex).toBeGreaterThan(refreshIndex);
  });

  it("uses a single-flight mutex so parallel 401s trigger one refresh", async () => {
    const storage = memoryStorage({
      accessToken: "access-old",
      refreshToken: "refresh-old",
    });
    let refreshStarts = 0;
    let releaseRefresh;
    const refreshGate = new Promise((resolve) => {
      releaseRefresh = resolve;
    });
    let sawRefreshStart;
    const refreshStarted = new Promise((resolve) => {
      sawRefreshStart = resolve;
    });
    const fetchImpl = jest.fn(async (url, init) => {
      if (url.endsWith("/v1/jobs") || url.endsWith("/v1/me")) {
        const auth = new Headers(init.headers).get("Authorization");
        if (auth === "Bearer access-old") {
          return jsonResponse({ error: "expired" }, 401);
        }
        return jsonResponse({ ok: true }, 200);
      }
      if (url.endsWith("/v1/auth/refresh")) {
        refreshStarts += 1;
        sawRefreshStart();
        await refreshGate;
        return jsonResponse({
          accessToken: "access-new",
          refreshToken: "refresh-new",
        });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const client = createClient(fetchImpl, storage);
    const pending = Promise.all([
      client.request("/v1/jobs"),
      client.request("/v1/me"),
    ]);
    await refreshStarted;
    expect(refreshStarts).toBe(1);
    releaseRefresh();
    const responses = await pending;
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect(refreshStarts).toBe(1);
    const refreshCalls = fetchImpl.mock.calls.filter(([url]) =>
      String(url).endsWith("/v1/auth/refresh"),
    );
    expect(refreshCalls).toHaveLength(1);
  });

  it("forces sign-out, calls logout, and wipes storage when a refresh token is reused (401)", async () => {
    const storage = memoryStorage({
      accessToken: "access-old",
      refreshToken: "refresh-reused",
    });
    const onForcedSignOut = jest.fn();
    const fetchImpl = jest.fn(async (url, init) => {
      if (url.endsWith("/v1/jobs")) {
        return jsonResponse({ error: "expired" }, 401);
      }
      if (url.endsWith("/v1/auth/refresh")) {
        return jsonResponse({ error: "reuse detected" }, 401);
      }
      if (url.endsWith("/v1/auth/logout")) {
        return jsonResponse({ ok: true }, 204);
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const client = createClient(fetchImpl, storage, { onForcedSignOut });
    await expect(client.request("/v1/jobs")).rejects.toBeInstanceOf(
      AuthRequiredError,
    );
    expect(storage.data.accessToken).toBeUndefined();
    expect(storage.data.refreshToken).toBeUndefined();
    expect(storage.writes.some((w) => w.wipe)).toBe(true);
    expect(onForcedSignOut).toHaveBeenCalledTimes(1);
    const urls = fetchImpl.mock.calls.map(([url]) => url);
    expect(urls.some((u) => String(u).endsWith("/v1/auth/logout"))).toBe(true);
  });

  it("calls logout and wipes storage on an explicit logout", async () => {
    const storage = memoryStorage({
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
    const fetchImpl = jest.fn(async (url, init) => {
      if (url.endsWith("/v1/auth/logout")) {
        expect(new Headers(init.headers).get("Authorization")).toBe("Bearer access-1");
        return jsonResponse({ ok: true }, 204);
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const client = createClient(fetchImpl, storage);
    await client.logout();
    expect(storage.data.accessToken).toBeUndefined();
    expect(storage.data.refreshToken).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0][0])).toBe(`${BASE}/v1/auth/logout`);
    expect(new Headers(fetchImpl.mock.calls[0][1].headers).get("Authorization")).toBe(
      "Bearer access-1",
    );
  });

  it("wipes storage if logout request fails", async () => {
    const storage = memoryStorage({
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
    const fetchImpl = jest.fn(async () => {
      throw new Error("network down");
    });
    const client = createClient(fetchImpl, storage);
    await client.logout();
    expect(storage.data).toEqual({});
  });

  it("does not send a stored token on the sign-in request", async () => {
    const storage = memoryStorage({
      accessToken: "stale",
      refreshToken: "stale-r",
    });
    const fetchImpl = jest.fn(withSessionRoutes(async (url, init) => {
      if (String(url).endsWith("/v1/auth/token")) {
        expect(new Headers(init.headers).get("Authorization")).toBeNull();
        return jsonResponse({
          accessToken: "access-2",
          refreshToken: "refresh-2",
          user: { id: "u2" },
        });
      }
      return jsonResponse({ error: "unexpected" }, 500);
    }));
    const client = createClient(fetchImpl, storage);
    await client.signIn({ username: "pat", password: "secret" });
    const tokenCall = fetchImpl.mock.calls.find(([url]) =>
      String(url).endsWith("/v1/auth/token"),
    );
    expect(new Headers(tokenCall[1].headers).get("Authorization")).toBeNull();
  });
});

describe("createSecureStoreAdapter", () => {
  it("writes tokens with WHEN_UNLOCKED_THIS_DEVICE_ONLY and never uses other keys", async () => {
    const setItemAsync = jest.fn(async () => {});
    const getItemAsync = jest.fn(async () => null);
    const deleteItemAsync = jest.fn(async () => {});
    const adapter = createSecureStoreAdapter({
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
      setItemAsync,
      getItemAsync,
      deleteItemAsync,
    });
    await adapter.saveTokenPair({
      accessToken: "a",
      refreshToken: "r",
    });
    expect(setItemAsync).toHaveBeenCalledTimes(2);
    for (const [, , options] of setItemAsync.mock.calls) {
      expect(options).toEqual({
        keychainAccessible: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
      });
    }
    expect(setItemAsync.mock.calls[0][0]).toBe(ACCESS_KEY);
    expect(setItemAsync.mock.calls[1][0]).toBe(REFRESH_KEY);
    await adapter.wipe();
    expect(deleteItemAsync.mock.calls.map((c) => c[0]).sort()).toEqual(
      [ACCESS_KEY, REFRESH_KEY].sort(),
    );
    // The test module mock is unused here; assert we did not write to it either
    // with a jwt key from the retired store.
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });
});


describe("session profile and feature flags", () => {
  it("parses id, name, role, organizationId, and permissions from GET /v1/me", () => {
    expect(
      parseProfile({
        user: { id: "u9", name: "Alex", organization_id: "org-9" },
        role: { name: "DSD Driver" },
        permissions: ["dsd.load"],
      }),
    ).toEqual({
      id: "u9",
      name: "Alex",
      role: "DSD Driver",
      organizationId: "org-9",
      permissions: ["dsd.load"],
    });
    expect(
      parseProfile({
        id: "u8",
        name: "Sam",
        role: "Technician",
        organizationId: "org-8",
        permissions: [],
      }),
    ).toEqual({
      id: "u8",
      name: "Sam",
      role: "Technician",
      organizationId: "org-8",
      permissions: [],
    });
  });

  it("parses feature flags including dsd from GET /v1/bootstrap shapes", () => {
    expect(parseFeatureFlags({ featureFlags: { dsd: true, qbo: false } })).toEqual({
      dsd: true,
      qbo: false,
    });
    expect(parseFeatureFlags({ feature_flags: { dsd: true } })).toEqual({ dsd: true });
    expect(parseFeatureFlags({ flags: { dsd: "on" } })).toEqual({ dsd: "on" });
    expect(parseFeatureFlags({ features: [{ name: "dsd", enabled: true }] })).toEqual({
      dsd: true,
    });
    expect(parseFeatureFlags({ attendance: { status: "clocked_out" } })).toEqual({});
  });

  it("treats a missing or off dsd flag as disabled", () => {
    expect(isFeatureEnabled({}, "dsd")).toBe(false);
    expect(isFeatureEnabled({ dsd: false }, "dsd")).toBe(false);
    expect(isFeatureEnabled({ dsd: true }, "dsd")).toBe(true);
    expect(isFeatureEnabled({ dsd: "on" }, "dsd")).toBe(true);
  });

  it("loads profile then flags with Bearer after sign-in, and on start when a token already exists", async () => {
    const storage = memoryStorage();
    const fetchImpl = jest.fn(
      withSessionRoutes(
        async (url, init) => {
          if (String(url).endsWith("/v1/auth/token")) {
            return jsonResponse({
              accessToken: "access-1",
              refreshToken: "refresh-1",
            });
          }
          return jsonResponse({ error: "unexpected" }, 500);
        },
        { bootstrap: { featureFlags: { dsd: true } } },
      ),
    );
    const client = createClient(fetchImpl, storage);
    const signedIn = await client.signIn({ username: "pat", password: "secret" });
    expect(signedIn.profile).toEqual(PARSED_PROFILE);
    expect(signedIn.flags).toEqual({ dsd: true });

    // Simulate app start with tokens already in secure storage.
    const existing = memoryStorage({
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
    const startFetch = jest.fn(
      withSessionRoutes(async () => jsonResponse({ error: "unexpected" }, 500), {
        bootstrap: { flags: { dsd: true } },
      }),
    );
    const started = createClient(startFetch, existing);
    const session = await started.loadSession();
    expect(session.profile).toEqual(PARSED_PROFILE);
    expect(session.flags).toEqual({ dsd: true });
    expect(startFetch.mock.calls.map(([url]) => String(url))).toEqual([
      `${BASE}/v1/me`,
      `${BASE}/v1/bootstrap`,
    ]);
    for (const [, init] of startFetch.mock.calls) {
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer access-1");
    }
  });

  it("keeps profile and flags in non-token state and hides dsd until the server turns it on", () => {
    useAuthStore.getState().clearAuth();
    expect(getFeatureFlag("dsd")).toBe(false);

    useAuthStore.getState().setAuth({
      isAuthenticated: true,
      user: PARSED_PROFILE,
      featureFlags: { dsd: false },
    });
    const state = useAuthStore.getState();
    expect(state.user).toEqual(PARSED_PROFILE);
    expect(state.auth).toEqual({ user: PARSED_PROFILE });
    expect(state.auth.jwt).toBeUndefined();
    expect(state.auth.token).toBeUndefined();
    expect(state.featureFlags).toEqual({ dsd: false });
    expect(JSON.stringify(state)).not.toMatch(/access-1|refresh-1|Bearer/);
    expect(getFeatureFlag("dsd")).toBe(false);

    useAuthStore.getState().setFeatureFlags({ dsd: true });
    expect(getFeatureFlag("dsd")).toBe(true);

    useAuthStore.getState().clearAuth();
    expect(getFeatureFlag("dsd")).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
  });

  it("leaves flags off when bootstrap fails so DSD UI stays hidden", async () => {
    const storage = memoryStorage({
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
    const fetchImpl = jest.fn(async (url, init) => {
      expect(new Headers(init.headers).get("Authorization")).toBe("Bearer access-1");
      if (String(url).endsWith("/v1/me")) {
        return jsonResponse(DEFAULT_ME);
      }
      if (String(url).endsWith("/v1/bootstrap")) {
        return jsonResponse({ error: "mock not ready" }, 503);
      }
      return jsonResponse({ error: "unexpected" }, 500);
    });
    const client = createClient(fetchImpl, storage);
    const session = await client.loadSession();
    expect(session.profile).toEqual(PARSED_PROFILE);
    expect(session.flags).toEqual({});
    expect(isFeatureEnabled(session.flags, "dsd")).toBe(false);
  });
});

describe("OpenAPI contract v1 wire format", () => {
  it("sends exactly { email, password } to POST /v1/auth/token and reads spec-shaped /me and /bootstrap", async () => {
    const storage = memoryStorage();
    const fetchImpl = jest.fn(async (url, init) => {
      const path = String(url).replace(BASE, "");
      if (path === "/v1/auth/token") {
        expect(JSON.parse(init.body)).toEqual({ email: "tech@example.com", password: "correct-horse-battery" });
        return jsonResponse({
          token_type: "Bearer",
          access_token: "a1",
          expiresIn: 900,
          refresh_token: "r1-refresh-token-value",
          refresh_expires_in: 2592000,
          refresh_idle_timeout: 604800,
          user: { id: "u1", name: "Terry Tech", email: "tech@example.com" },
        });
      }
      if (path === "/v1/me") {
        return jsonResponse({ id: "u1", name: "Terry Tech", role: "Technician", organizationId: "org1", permissions: ["job.view"] });
      }
      if (path === "/v1/bootstrap") {
        return jsonResponse({ feature_flags: { schedule_tab: false, dsd: true }, role: { name: "Technician", permissions: [] } });
      }
      return jsonResponse({}, 500);
    });
    const client = createClient(fetchImpl, storage);
    const out = await client.signIn({ email: "tech@example.com", password: "correct-horse-battery" });
    expect(out.profile).toEqual({ id: "u1", name: "Terry Tech", role: "Technician", organizationId: "org1", permissions: ["job.view"] });
    expect(out.flags).toEqual({ schedule_tab: false, dsd: true });
    expect(isFeatureEnabled(out.flags, "dsd")).toBe(true);
    expect(isFeatureEnabled(out.flags, "schedule_tab")).toBe(false);
  });

  it("logout sends refresh_token (snake_case), Bearer, and an Idempotency-Key", async () => {
    const storage = memoryStorage({ accessToken: "a1", refreshToken: "r1-refresh-token-value" });
    const fetchImpl = jest.fn(async () => new Response(null, { status: 204 }));
    await createClient(fetchImpl, storage).logout();
    const [, init] = fetchImpl.mock.calls[0];
    const h = new Headers(init.headers);
    expect(JSON.parse(init.body)).toEqual({ refresh_token: "r1-refresh-token-value" });
    expect(h.get("Authorization")).toBe("Bearer a1");
    expect(h.get("Idempotency-Key")).toMatch(/^.{8,128}$/);
  });

  it("surfaces the spec error body message and Retry-After on sign-in failures", async () => {
    const fetchImpl = jest.fn(async () =>
      new Response(JSON.stringify({ error: { code: "RATE_LIMITED", message: "Too many attempts. Try again shortly." } }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "30" },
      }),
    );
    await expect(createClient(fetchImpl, memoryStorage()).signIn({ email: "a@b.co", password: "x".repeat(12) })).rejects.toMatchObject({
      message: "Too many attempts. Try again shortly.",
      status: 429,
      retryAfter: 30,
    });
  });
});
