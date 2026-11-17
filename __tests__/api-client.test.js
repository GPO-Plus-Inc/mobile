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
import { normalizeApiBaseUrl, resolveApiUrl } from "../src/api/config";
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
    const fetchImpl = jest.fn(async (url, init) => {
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
    });
    const client = createClient(fetchImpl, storage);
    const result = await client.signIn({ username: "pat", password: "secret" });
    expect(result.user).toEqual({ id: "u1", name: "Pat" });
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
        expect(body.refreshToken).toBe("refresh-old");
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
    const fetchImpl = jest.fn(async (url) => {
      if (url.endsWith("/v1/auth/logout")) {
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
    const fetchImpl = jest.fn(async (url, init) => {
      expect(new Headers(init.headers).get("Authorization")).toBeNull();
      return jsonResponse({
        accessToken: "access-2",
        refreshToken: "refresh-2",
        user: { id: "u2" },
      });
    });
    const client = createClient(fetchImpl, storage);
    await client.signIn({ username: "pat", password: "secret" });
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
