// vc19: startup hang fix ("Checking session..." stayed up a long time on vc18).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
// Covers: request()/refresh timeouts, proactive refresh of an expired access token, /v1/bootstrap not
// blocking startup, the startup budget with a cached staff profile, and that background verification
// still forces sign-out (401/403) and staff-role lockout.
jest.mock("expo-router", () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() } }));

const mockSecure = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: "AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockSecure.has(k) ? mockSecure.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => {
    mockSecure.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k) => {
    mockSecure.delete(k);
  }),
}));

import React from "react";
import renderer, { act } from "react-test-renderer";
import {
  createApiClient,
  readJwtExpiryMs,
  DEFAULT_REQUEST_TIMEOUT_MS,
  STARTUP_REQUEST_TIMEOUT_MS,
} from "../src/api/client";
import { tokenStorage } from "../src/api/tokenStorage";
import { cachedProfileKey, saveCachedProfile, readCachedProfile } from "../src/api/profileCache";
import { isStaffRole } from "../src/utils/staffAccess";
import { useAuth, STARTUP_BUDGET_MS } from "../src/utils/auth/useAuth";
import { useAuthStore } from "../src/utils/auth/store";
import { apiOrigin } from "../src/api/offlineQueue";
import { apiClient } from "../src/api/client";
import { AuthRequiredError } from "../src/api/errors";
import { getApiBaseUrl } from "../src/api/config";

const BASE = "https://api.example.test";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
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

const ME = {
  user: { id: "u1", name: "Pat", organization_id: "org-1" },
  role: { name: "Technician" },
  permissions: ["jobs.read"],
};
const STAFF_PROFILE = { id: "u1", name: "Pat", role: "Technician", organizationId: "org-1", permissions: ["jobs.read"] };

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function jwt(expSeconds) {
  return b64url({ alg: "HS256", typ: "JWT" }) + "." + b64url({ sub: "u1", exp: expSeconds }) + ".sig";
}
const never = () => new Promise(() => {});
const flush = async (n = 20) => {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
};

beforeEach(() => {
  mockSecure.clear();
  jest.useFakeTimers();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("JWT exp parsing (pure JS, fail-safe)", () => {
  test("reads exp from a JWT and returns null for opaque or malformed tokens", () => {
    expect(readJwtExpiryMs(jwt(1700000000))).toBe(1700000000 * 1000);
    expect(readJwtExpiryMs("access-1")).toBeNull();
    expect(readJwtExpiryMs("a.b")).toBeNull();
    expect(readJwtExpiryMs("a.!!!.c")).toBeNull();
    expect(readJwtExpiryMs("a." + b64url({ sub: "x" }) + ".c")).toBeNull();
    expect(readJwtExpiryMs(null)).toBeNull();
  });
});

describe("request() timeouts", () => {
  test("a request without its own signal gets the default timeout, aborts, and clears its timer", async () => {
    const storage = memoryStorage({ accessToken: "access-1", refreshToken: "refresh-1" });
    let seenSignal;
    const fetchImpl = jest.fn((url, init) => {
      seenSignal = init.signal;
      return never();
    });
    const client = createApiClient({ fetchImpl, storage, getBaseUrl: () => BASE, clearUserData: async () => {} });
    const pending = client.request("/v1/jobs");
    const assertion = expect(pending).rejects.toMatchObject({ name: "RequestTimeoutError" });
    await flush();
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(DEFAULT_REQUEST_TIMEOUT_MS);
    await assertion;
    expect(seenSignal.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a custom timeoutMs is honored and a finished request clears its timer", async () => {
    const storage = memoryStorage({ accessToken: "access-1", refreshToken: "refresh-1" });
    const fetchImpl = jest.fn(async () => jsonResponse({ ok: true }));
    const client = createApiClient({ fetchImpl, storage, getBaseUrl: () => BASE, clearUserData: async () => {} });
    const res = await client.request("/v1/jobs", { timeoutMs: 3000 });
    expect(res.status).toBe(200);
    expect(jest.getTimerCount()).toBe(0);

    const hanging = createApiClient({ fetchImpl: jest.fn(() => never()), storage, getBaseUrl: () => BASE, clearUserData: async () => {} });
    const pending = hanging.request("/v1/jobs", { timeoutMs: 3000 });
    const assertion = expect(pending).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });
    await flush();
    jest.advanceTimersByTime(2999);
    await flush();
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(1);
    await assertion;
    expect(jest.getTimerCount()).toBe(0);
  });

  test("callers that pass their own signal (v1.call, fetchWithAuth) keep their own timeout", async () => {
    const storage = memoryStorage({ accessToken: "access-1", refreshToken: "refresh-1" });
    const controller = new AbortController();
    const fetchImpl = jest.fn(async (url, init) => {
      expect(init.signal).toBe(controller.signal);
      return jsonResponse({ ok: true });
    });
    const client = createApiClient({ fetchImpl, storage, getBaseUrl: () => BASE, clearUserData: async () => {} });
    await client.request("/v1/jobs", { signal: controller.signal });
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a stalled refresh is bounded by a timeout too", async () => {
    const storage = memoryStorage({ accessToken: "access-old", refreshToken: "refresh-old" });
    const fetchImpl = jest.fn((url) => {
      if (String(url).endsWith("/v1/auth/refresh")) return never();
      return Promise.resolve(jsonResponse({ error: "expired" }, 401));
    });
    const client = createApiClient({ fetchImpl, storage, getBaseUrl: () => BASE, clearUserData: async () => {} });
    const pending = client.request("/v1/jobs");
    const assertion = expect(pending).rejects.toMatchObject({ name: "RequestTimeoutError" });
    await flush();
    jest.advanceTimersByTime(DEFAULT_REQUEST_TIMEOUT_MS);
    await assertion;
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe("startup loadSession", () => {
  test("an expired access token is refreshed proactively: one /v1/me call, no wasted 401", async () => {
    const expired = jwt(Math.floor(Date.now() / 1000) - 60);
    const storage = memoryStorage({ accessToken: expired, refreshToken: "refresh-1" });
    const calls = [];
    const fetchImpl = jest.fn(async (url, init) => {
      const u = String(url);
      calls.push(u.replace(BASE, ""));
      if (u.endsWith("/v1/auth/refresh")) {
        return jsonResponse({ accessToken: jwt(Math.floor(Date.now() / 1000) + 3600), refreshToken: "refresh-2" });
      }
      if (u.endsWith("/v1/me")) {
        const auth = new Headers(init.headers).get("Authorization");
        return auth === "Bearer " + expired ? jsonResponse({ error: "expired" }, 401) : jsonResponse(ME);
      }
      if (u.endsWith("/v1/bootstrap")) return jsonResponse({ featureFlags: { dsd: true } });
      return jsonResponse({}, 500);
    });
    const client = createApiClient({ fetchImpl, storage, getBaseUrl: () => BASE, clearUserData: async () => {} });
    const session = await client.loadSession({ deferBootstrap: true, startup: true });
    expect(session.profile).toEqual(STAFF_PROFILE);
    expect(calls.filter((c) => c === "/v1/me")).toHaveLength(1);
    expect(calls[0]).toBe("/v1/auth/refresh");
    await session.flagsPromise;
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a still-valid or opaque access token is not refreshed proactively", async () => {
    for (const accessToken of ["access-opaque", jwt(Math.floor(Date.now() / 1000) + 3600)]) {
      const storage = memoryStorage({ accessToken, refreshToken: "refresh-1" });
      const calls = [];
      const fetchImpl = jest.fn(async (url) => {
        calls.push(String(url).replace(BASE, ""));
        if (String(url).endsWith("/v1/me")) return jsonResponse(ME);
        return jsonResponse({}, 500);
      });
      const client = createApiClient({ fetchImpl, storage, getBaseUrl: () => BASE, clearUserData: async () => {} });
      const session = await client.loadSession({ deferBootstrap: true, startup: true });
      await session.flagsPromise;
      expect(calls).toEqual(["/v1/me", "/v1/bootstrap"]);
    }
  });

  test("a proactive refresh rejected with 401 still forces sign-out", async () => {
    const expired = jwt(Math.floor(Date.now() / 1000) - 60);
    const storage = memoryStorage({ accessToken: expired, refreshToken: "refresh-revoked" });
    const onForcedSignOut = jest.fn();
    const fetchImpl = jest.fn(async (url) => {
      if (String(url).endsWith("/v1/auth/refresh")) return jsonResponse({ error: "revoked" }, 401);
      return jsonResponse(ME);
    });
    const client = createApiClient({ fetchImpl, storage, getBaseUrl: () => BASE, clearUserData: async () => {}, onForcedSignOut });
    await expect(client.loadSession({ deferBootstrap: true, startup: true })).rejects.toMatchObject({ code: "SIGN_IN_REQUIRED" });
    expect(onForcedSignOut).toHaveBeenCalled();
    expect(storage.data.refreshToken).toBeUndefined();
    expect(fetchImpl.mock.calls.some(([u]) => String(u).endsWith("/v1/me"))).toBe(false);
  });

  test("/v1/bootstrap does not block loadSession when deferred, even if it hangs", async () => {
    const storage = memoryStorage({ accessToken: "access-1", refreshToken: "refresh-1" });
    const fetchImpl = jest.fn((url) => {
      if (String(url).endsWith("/v1/me")) return Promise.resolve(jsonResponse(ME));
      if (String(url).endsWith("/v1/bootstrap")) return never();
      return Promise.resolve(jsonResponse({}, 500));
    });
    const client = createApiClient({ fetchImpl, storage, getBaseUrl: () => BASE, clearUserData: async () => {} });
    const session = await client.loadSession({ deferBootstrap: true, startup: true });
    expect(session.profile).toEqual(STAFF_PROFILE);
    expect(session.flags).toEqual({});
    let flags;
    session.flagsPromise.then((f) => {
      flags = f;
    });
    await flush();
    expect(flags).toBeUndefined();
    // The hanging bootstrap is still bounded by the startup request timeout.
    jest.advanceTimersByTime(STARTUP_REQUEST_TIMEOUT_MS);
    await flush();
    expect(flags).toEqual({});
    expect(jest.getTimerCount()).toBe(0);
  });

  test("default loadSession (sign-in) still waits for bootstrap and returns its flags", async () => {
    const storage = memoryStorage({ accessToken: "access-1", refreshToken: "refresh-1" });
    const fetchImpl = jest.fn(async (url) => {
      if (String(url).endsWith("/v1/me")) return jsonResponse(ME);
      if (String(url).endsWith("/v1/bootstrap")) return jsonResponse({ featureFlags: { dsd: true } });
      return jsonResponse({}, 500);
    });
    const client = createApiClient({ fetchImpl, storage, getBaseUrl: () => BASE, clearUserData: async () => {} });
    const session = await client.loadSession();
    expect(session.flags).toEqual({ dsd: true });
  });
});

describe("cached startup profile", () => {
  test("saved on successful /v1/me, bound to origin, staff only, cleared by token wipe", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    const fetchImpl = jest.fn(async (url) => {
      if (String(url).endsWith("/v1/me")) return jsonResponse(ME);
      if (String(url).endsWith("/v1/bootstrap")) return jsonResponse({});
      return jsonResponse({}, 500);
    });
    const client = createApiClient({ fetchImpl, getBaseUrl: () => BASE, clearUserData: async () => {}, profileCacheEnabled: true });
    await client.loadSession({ deferBootstrap: true, startup: true });
    expect(mockSecure.has(cachedProfileKey())).toBe(true);
    expect(await client.getCachedStartupProfile()).toEqual(STAFF_PROFILE);

    const origin = apiOrigin(() => BASE);
    expect(await readCachedProfile("https://other.example.test", { isStaffRole })).toBeNull();
    await saveCachedProfile({ ...STAFF_PROFILE, role: "customer" }, origin, { isStaffRole });
    expect(await client.getCachedStartupProfile()).toBeNull();

    await saveCachedProfile(STAFF_PROFILE, origin, { isStaffRole });
    await tokenStorage.wipe();
    expect(mockSecure.has(cachedProfileKey())).toBe(false);
    await tokenStorage.saveTokenPair({ accessToken: "a", refreshToken: "r" });
    expect(await client.getCachedStartupProfile()).toBeNull();
  });

  test("never returned without a refresh token", async () => {
    const origin = apiOrigin(getApiBaseUrl);
    await saveCachedProfile(STAFF_PROFILE, origin, { isStaffRole });
    const client = createApiClient({ fetchImpl: jest.fn(), getBaseUrl: () => BASE, clearUserData: async () => {}, profileCacheEnabled: true });
    expect(await client.getCachedStartupProfile()).toBeNull();
  });
});

describe("useAuth.initiate startup", () => {
  let hook;
  function Probe() {
    hook = useAuth();
    return null;
  }
  const mount = () => {
    act(() => {
      renderer.create(<Probe />);
    });
  };
  const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  beforeEach(() => {
    useAuthStore.setState({ isReady: false, isAuthenticated: false, user: null, auth: null, featureFlags: {} });
  });
  afterEach(async () => {
    await tokenStorage.wipe().catch(() => {});
    jest.restoreAllMocks();
  });

  test("reaches ready without waiting for a hanging /v1/bootstrap", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    const load = jest
      .spyOn(apiClient, "loadSession")
      .mockResolvedValue({ profile: STAFF_PROFILE, flags: {}, flagsPromise: never() });
    mount();
    await act(async () => {
      await hook.initiate();
    });
    expect(load).toHaveBeenCalledWith({ deferBootstrap: true, startup: true });
    const s = useAuthStore.getState();
    expect(s.isReady).toBe(true);
    expect(s.isAuthenticated).toBe(true);
    expect(s.user).toEqual(STAFF_PROFILE);
  });

  test("background bootstrap flags are applied once they arrive, never after sign-out", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    const flags = deferred();
    jest.spyOn(apiClient, "loadSession").mockResolvedValue({ profile: STAFF_PROFILE, flags: {}, flagsPromise: flags.promise });
    mount();
    await act(async () => {
      await hook.initiate();
    });
    expect(useAuthStore.getState().featureFlags).toEqual({});
    await act(async () => {
      flags.resolve({ dsd: true });
      await flush();
    });
    expect(useAuthStore.getState().featureFlags).toEqual({ dsd: true });

    const late = deferred();
    apiClient.loadSession.mockResolvedValue({ profile: STAFF_PROFILE, flags: {}, flagsPromise: late.promise });
    await act(async () => {
      await hook.initiate();
    });
    useAuthStore.getState().clearAuth();
    await act(async () => {
      late.resolve({ dsd: true });
      await flush();
    });
    expect(useAuthStore.getState().featureFlags).toEqual({});
  });

  test("network stall past the startup budget finishes startup with the cached staff profile, then applies background /v1/me", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(STAFF_PROFILE);
    const me = deferred();
    jest.spyOn(apiClient, "loadSession").mockReturnValue(me.promise);
    mount();
    let finished = false;
    await act(async () => {
      hook.initiate().then(() => {
        finished = true;
      });
      await flush(40);
    });
    expect(useAuthStore.getState().isReady).toBe(false);
    await act(async () => {
      jest.advanceTimersByTime(STARTUP_BUDGET_MS);
      await flush(40);
    });
    expect(finished).toBe(true);
    expect(useAuthStore.getState().isReady).toBe(true);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().user).toEqual(STAFF_PROFILE);

    await act(async () => {
      me.resolve({ profile: { ...STAFF_PROFILE, name: "Pat Updated" }, flags: {}, flagsPromise: Promise.resolve({ dsd: true }) });
      await flush(60);
    });
    expect(useAuthStore.getState().user.name).toBe("Pat Updated");
    expect(useAuthStore.getState().featureFlags).toEqual({ dsd: true });
    // Any timer still pending here is finite (expires on its own), never a leaked interval.
    jest.advanceTimersByTime(120000);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("without a cached profile, startup still waits for /v1/me (no early ready)", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(null);
    const me = deferred();
    jest.spyOn(apiClient, "loadSession").mockReturnValue(me.promise);
    mount();
    await act(async () => {
      hook.initiate();
      await flush(40);
    });
    await act(async () => {
      jest.advanceTimersByTime(STARTUP_BUDGET_MS * 3);
      await flush(40);
    });
    expect(useAuthStore.getState().isReady).toBe(false);
    await act(async () => {
      me.resolve({ profile: STAFF_PROFILE, flags: {} });
      await flush(40);
    });
    expect(useAuthStore.getState().isReady).toBe(true);
  });

  test("after the cached-profile fallback, a background 401/403 (isAuthRequiredError) still forces sign-out", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-old", refreshToken: "refresh-revoked" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(STAFF_PROFILE);
    const me = deferred();
    jest.spyOn(apiClient, "loadSession").mockReturnValue(me.promise);
    mount();
    await act(async () => {
      hook.initiate();
      await flush(40);
    });
    await act(async () => {
      jest.advanceTimersByTime(STARTUP_BUDGET_MS);
      await flush(40);
    });
    expect(useAuthStore.getState().isReady).toBe(true);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);

    await act(async () => {
      me.reject(new AuthRequiredError());
      await flush(40);
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
  });

  test("after the cached-profile fallback, a background non-staff /v1/me replaces the user (lockout applies)", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(STAFF_PROFILE);
    const me = deferred();
    jest.spyOn(apiClient, "loadSession").mockReturnValue(me.promise);
    mount();
    await act(async () => {
      hook.initiate();
      await flush(40);
    });
    await act(async () => {
      jest.advanceTimersByTime(STARTUP_BUDGET_MS);
      await flush(40);
    });
    expect(useAuthStore.getState().user).toEqual(STAFF_PROFILE);
    await act(async () => {
      me.resolve({ profile: { ...STAFF_PROFILE, role: "customer" }, flags: {} });
      await flush(40);
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(isStaffRole(useAuthStore.getState().user.role)).toBe(false);
  });

  test("after the cached-profile fallback, a background network error keeps the cached session", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(STAFF_PROFILE);
    const me = deferred();
    jest.spyOn(apiClient, "loadSession").mockReturnValue(me.promise);
    mount();
    await act(async () => {
      hook.initiate();
      await flush(40);
    });
    await act(async () => {
      jest.advanceTimersByTime(STARTUP_BUDGET_MS);
      await flush(40);
    });
    await act(async () => {
      me.reject(new TypeError("Network request failed"));
      await flush(40);
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().user).toEqual(STAFF_PROFILE);
  });

  test("no refresh token: never uses the cached profile and ends signed out", async () => {
    const cached = jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(STAFF_PROFILE);
    const load = jest.spyOn(apiClient, "loadSession");
    mount();
    await act(async () => {
      await hook.initiate();
    });
    expect(cached).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isReady).toBe(true);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
  });

  test("foreground startup: an auth-required error from loadSession clears auth", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-old", refreshToken: "refresh-revoked" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(null);
    jest.spyOn(apiClient, "loadSession").mockRejectedValue(new AuthRequiredError());
    mount();
    await act(async () => {
      await hook.initiate();
    });
    expect(useAuthStore.getState().isReady).toBe(true);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });
});

// Security vc19 M-1 / L-1: a late /v1/me that resolves after sign-out, forced sign-out, account wipe or a
// different user's sign-in must never re-write the profile cache or sign the UI back in, and a cached
// profile is only ever returned to the session that verified it.
describe("Security M-1: late /v1/me after a session boundary (client)", () => {
  const { getSessionGeneration } = require("../src/api/tokenStorage");
  const { wipeLocalData } = require("../src/utils/wipeLocalData");
  const deferred = () => {
    let resolve;
    const promise = new Promise((res) => {
      resolve = res;
    });
    return { promise, resolve };
  };
  const realClient = (fetchImpl) =>
    createApiClient({ fetchImpl, getBaseUrl: () => BASE, clearUserData: async () => {}, profileCacheEnabled: true });
  const meFetch = (gate, me = ME) =>
    jest.fn((url) => {
      const u = String(url);
      if (u.endsWith("/v1/me")) return gate ? gate.promise : Promise.resolve(jsonResponse(me));
      if (u.endsWith("/v1/bootstrap")) return Promise.resolve(jsonResponse({}));
      if (u.endsWith("/v1/auth/logout")) return Promise.resolve(jsonResponse({}));
      return Promise.resolve(jsonResponse({}, 500));
    });

  beforeEach(async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
  });

  for (const [label, end] of [
    ["logout()", (client) => client.logout()],
    ["wipeLocalData() (account deletion)", () => wipeLocalData()],
    ["forceSignOut()", (client) => client.forceSignOut().catch(() => {})],
    ["tokenStorage.wipe()", () => tokenStorage.wipe()],
  ]) {
    test(`${label} while /v1/me is in flight: the late 200 does not re-write prism.v1.cachedProfile`, async () => {
      const gate = deferred();
      const client = realClient(meFetch(gate));
      const genBefore = getSessionGeneration();
      const pending = client.loadSession({ deferBootstrap: true, startup: true });
      await flush(40);
      await end(client);
      expect(getSessionGeneration()).toBeGreaterThan(genBefore);
      expect(mockSecure.has(cachedProfileKey())).toBe(false);
      expect(await tokenStorage.getRefreshToken()).toBeNull();
      gate.resolve(jsonResponse(ME));
      const result = await pending;
      await flush(40);
      expect(result.stale).toBe(true);
      expect(result.authenticated).toBe(false);
      expect(mockSecure.has(cachedProfileKey())).toBe(false);
      expect(await client.getCachedStartupProfile()).toBeNull();
    });
  }

  test("without a session boundary, the same late /v1/me DOES cache the profile (control)", async () => {
    const gate = deferred();
    const client = realClient(meFetch(gate));
    const pending = client.loadSession({ deferBootstrap: true, startup: true });
    await flush(40);
    gate.resolve(jsonResponse(ME));
    const result = await pending;
    expect(result.stale).toBeUndefined();
    expect(mockSecure.has(cachedProfileKey())).toBe(true);
    expect(await client.getCachedStartupProfile()).toEqual(STAFF_PROFILE);
  });
});

describe("Security M-1 / L-1: shared-device user switch", () => {
  const { profileBindingFor } = require("../src/api/profileCache");
  const ME_B = { user: { id: "u2", name: "Bo", organization_id: "org-2" }, role: { name: "Technician" }, permissions: [] };
  const realClient = (fetchImpl) =>
    createApiClient({ fetchImpl, getBaseUrl: () => BASE, clearUserData: async () => {}, profileCacheEnabled: true });
  const fetchFor = ({ meGate, meBFails = false } = {}) =>
    jest.fn((url, init) => {
      const u = String(url);
      if (u.endsWith("/v1/auth/token")) {
        return Promise.resolve(jsonResponse({ accessToken: "access-b", refreshToken: "refresh-b" }));
      }
      if (u.endsWith("/v1/me")) {
        const auth = new Headers(init.headers).get("Authorization");
        if (auth === "Bearer access-b") {
          return meBFails ? Promise.reject(new TypeError("Network request failed")) : Promise.resolve(jsonResponse(ME_B));
        }
        return meGate ? meGate.promise : Promise.resolve(jsonResponse(ME));
      }
      if (u.endsWith("/v1/bootstrap")) return Promise.resolve(jsonResponse({}));
      if (u.endsWith("/v1/auth/logout")) return Promise.resolve(jsonResponse({}));
      if (u.endsWith("/v1/auth/refresh")) {
        return Promise.resolve(jsonResponse({ accessToken: "access-rot", refreshToken: "refresh-rot" }));
      }
      return Promise.resolve(jsonResponse({}, 500));
    });

  test("signIn clears user A's cached profile before saving user B's tokens", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    const client = realClient(fetchFor());
    await client.loadSession({ deferBootstrap: true, startup: true });
    expect(await client.getCachedStartupProfile()).toEqual(STAFF_PROFILE);
    await client.signIn({ email: "b@example.test", password: "pw" });
    // B's own /v1/me re-cached B's profile, bound to B.
    const stored = JSON.parse(mockSecure.get(cachedProfileKey()));
    expect(stored.profile.id).toBe("u2");
    expect(stored.binding).toBe(profileBindingFor({ accessToken: "access-b", refreshToken: "refresh-b" }));
  });

  test("signIn whose own /v1/me fails leaves no trace of user A's cached profile", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    const client = realClient(fetchFor({ meBFails: true }));
    await client.loadSession({ deferBootstrap: true, startup: true });
    expect(await client.getCachedStartupProfile()).toEqual(STAFF_PROFILE);
    await client.logout();
    await expect(client.signIn({ email: "b@example.test", password: "pw" })).rejects.toThrow();
    expect(mockSecure.has(cachedProfileKey())).toBe(false);
    expect(await client.getCachedStartupProfile()).toBeNull();
  });

  test("user A's leftover cache is rejected (and dropped) for user B with a different refresh token", async () => {
    const origin = apiOrigin(() => BASE);
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    await saveCachedProfile(STAFF_PROFILE, origin, {
      isStaffRole,
      binding: profileBindingFor({ accessToken: "access-1", refreshToken: "refresh-1" }),
    });
    const client = realClient(fetchFor({ meBFails: true }));
    expect(await client.getCachedStartupProfile()).toEqual(STAFF_PROFILE);
    // Simulate a leftover record surviving into B's session (failed delete / crash): B's tokens replace A's.
    await tokenStorage.saveTokenPair({ accessToken: "access-b", refreshToken: "refresh-b" });
    expect(await client.getCachedStartupProfile()).toBeNull();
    expect(mockSecure.has(cachedProfileKey())).toBe(false);
  });

  test("user A's leftover cache is rejected for user B when both use JWTs with different sub", async () => {
    const origin = apiOrigin(() => BASE);
    const jwtSub = (sub) => b64url({ alg: "HS256" }) + "." + b64url({ sub, exp: 4102444800 }) + ".s";
    await tokenStorage.saveTokenPair({ accessToken: jwtSub("u1"), refreshToken: "refresh-a" });
    await saveCachedProfile(STAFF_PROFILE, origin, {
      isStaffRole,
      binding: profileBindingFor({ accessToken: jwtSub("u1"), refreshToken: "refresh-a" }),
    });
    const client = realClient(fetchFor());
    expect(await client.getCachedStartupProfile()).toEqual(STAFF_PROFILE);
    await tokenStorage.saveTokenPair({ accessToken: jwtSub("u2"), refreshToken: "refresh-b" });
    expect(await client.getCachedStartupProfile()).toBeNull();
  });

  test("same user: a JWT-sub binding survives refresh-token rotation; an opaque binding is re-bound on refresh", async () => {
    const origin = apiOrigin(() => BASE);
    const jwtSub = (sub) => b64url({ alg: "HS256" }) + "." + b64url({ sub, exp: 4102444800 }) + ".s";
    const client = realClient(fetchFor());
    await tokenStorage.saveTokenPair({ accessToken: jwtSub("u1"), refreshToken: "refresh-a" });
    await saveCachedProfile(STAFF_PROFILE, origin, {
      isStaffRole,
      binding: profileBindingFor({ accessToken: jwtSub("u1"), refreshToken: "refresh-a" }),
    });
    await tokenStorage.saveTokenPair({ accessToken: jwtSub("u1"), refreshToken: "refresh-a2" });
    expect(await client.getCachedStartupProfile()).toEqual(STAFF_PROFILE);

    await tokenStorage.saveTokenPair({ accessToken: "opaque-a", refreshToken: "refresh-opaque" });
    await saveCachedProfile(STAFF_PROFILE, origin, {
      isStaffRole,
      binding: profileBindingFor({ accessToken: "opaque-a", refreshToken: "refresh-opaque" }),
    });
    await client.refreshSession();
    expect(await tokenStorage.getRefreshToken()).toBe("refresh-rot");
    expect(await client.getCachedStartupProfile()).toEqual(STAFF_PROFILE);
  });

  test("previous session's startup /v1/me resolving after user B signs in is dropped and never overwrites B's cache", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    let release;
    const gate = { promise: new Promise((res) => { release = res; }) };
    const client = realClient(fetchFor({ meGate: gate }));
    const pending = client.loadSession({ deferBootstrap: true, startup: true });
    await flush(40);
    await client.logout();
    await client.signIn({ email: "b@example.test", password: "pw" });
    release(jsonResponse(ME));
    const result = await pending;
    await flush(40);
    expect(result.stale).toBe(true);
    const stored = JSON.parse(mockSecure.get(cachedProfileKey()));
    expect(stored.profile.id).toBe("u2");
  });
});

describe("Security M-1: late background /v1/me after sign-out (useAuth)", () => {
  let hook;
  function Probe() {
    hook = useAuth();
    return null;
  }
  const mount = () => {
    act(() => {
      renderer.create(<Probe />);
    });
  };
  const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  beforeEach(() => {
    useAuthStore.setState({ isReady: false, isAuthenticated: false, user: null, auth: null, featureFlags: {} });
  });
  afterEach(async () => {
    await tokenStorage.wipe().catch(() => {});
    jest.restoreAllMocks();
  });

  const expectSignedOut = async () => {
    const s = useAuthStore.getState();
    expect(s.isAuthenticated).toBe(false);
    expect(s.user).toBeNull();
    expect(await tokenStorage.getRefreshToken()).toBeNull();
    expect(mockSecure.has(cachedProfileKey())).toBe(false);
  };

  test("cached-profile fallback, then sign-out while background /v1/me is in flight: late 200 does not sign back in", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(STAFF_PROFILE);
    const me = deferred();
    jest.spyOn(apiClient, "loadSession").mockReturnValue(me.promise);
    mount();
    await act(async () => {
      hook.initiate();
      await flush(40);
    });
    await act(async () => {
      jest.advanceTimersByTime(STARTUP_BUDGET_MS);
      await flush(40);
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    await act(async () => {
      expect(await hook.signOut()).toBe(true);
    });
    await expectSignedOut();
    await act(async () => {
      me.resolve({ profile: STAFF_PROFILE, flags: {}, flagsPromise: Promise.resolve({ dsd: true }) });
      await flush(60);
    });
    await expectSignedOut();
    expect(useAuthStore.getState().featureFlags).toEqual({});
  });

  test("cached-profile fallback, then forced sign-out while background /v1/me is in flight: late 200 does not sign back in", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(STAFF_PROFILE);
    const me = deferred();
    jest.spyOn(apiClient, "loadSession").mockReturnValue(me.promise);
    mount();
    await act(async () => {
      hook.initiate();
      await flush(40);
    });
    await act(async () => {
      jest.advanceTimersByTime(STARTUP_BUDGET_MS);
      await flush(40);
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    await act(async () => {
      await apiClient.forceSignOut().catch(() => {});
      useAuthStore.getState().clearAuth();
      await flush(40);
    });
    await expectSignedOut();
    await act(async () => {
      me.resolve({ profile: STAFF_PROFILE, flags: {} });
      await flush(60);
    });
    await expectSignedOut();
  });

  test("cached-profile fallback, then account wipe (wipeLocalData) while background /v1/me is in flight: late 200 does not sign back in", async () => {
    const { wipeLocalData } = require("../src/utils/wipeLocalData");
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(STAFF_PROFILE);
    const me = deferred();
    jest.spyOn(apiClient, "loadSession").mockReturnValue(me.promise);
    mount();
    await act(async () => {
      hook.initiate();
      await flush(40);
    });
    await act(async () => {
      jest.advanceTimersByTime(STARTUP_BUDGET_MS);
      await flush(40);
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    await act(async () => {
      await wipeLocalData();
      useAuthStore.getState().clearAuth();
      await flush(40);
    });
    await expectSignedOut();
    await act(async () => {
      me.resolve({ profile: STAFF_PROFILE, flags: {} });
      await flush(60);
    });
    await expectSignedOut();
  });

  test("no cached profile: sign-out while startup /v1/me is in flight, late 200 does not sign back in", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(null);
    const me = deferred();
    jest.spyOn(apiClient, "loadSession").mockReturnValue(me.promise);
    mount();
    await act(async () => {
      hook.initiate();
      await flush(40);
    });
    await act(async () => {
      expect(await hook.signOut()).toBe(true);
    });
    await expectSignedOut();
    await act(async () => {
      me.resolve({ profile: STAFF_PROFILE, flags: {} });
      await flush(60);
    });
    await expectSignedOut();
    expect(useAuthStore.getState().isReady).toBe(true);
  });

  test("a stale loadSession result ({ stale: true }) is never applied", async () => {
    await tokenStorage.saveTokenPair({ accessToken: "access-1", refreshToken: "refresh-1" });
    jest.spyOn(apiClient, "getCachedStartupProfile").mockResolvedValue(null);
    jest.spyOn(apiClient, "loadSession").mockImplementation(async () => {
      // The session ends while /v1/me is in flight; the client reports the stale result.
      await tokenStorage.wipe();
      return { profile: null, flags: {}, stale: true, authenticated: false };
    });
    mount();
    await act(async () => {
      await hook.initiate();
    });
    expect(useAuthStore.getState().isReady).toBe(true);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
  });
});
