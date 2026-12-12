jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import {
  createV1Api,
  describeAccountDeletionFailure,
  describeAccountDeletionSuccess,
  accountDeletionCompletedAt,
  parseOpenJobsCounts,
  describeOpenJobsAssignedMessage,
  newDeletionIdempotencyKey,
  ACCOUNT_DELETION_MESSAGES,
  ACCOUNT_DELETION_PATH,
} from "../src/api/v1";
import { createApiClient } from "../src/api/client";

const contract = require("../__fixtures__/account-deletion-contract");

function fakeApi(responder) {
  const calls = [];
  const request = async (p, init = {}) => {
    calls.push({ path: p, method: init.method || "GET", headers: init.headers || {}, init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = responder(p, init, calls.length) || {};
    if (r.throw) throw r.throw;
    const { status = 200, json = {}, headers = {} } = r;
    return { ok: status < 300, status, headers: { get: (k) => headers[k] ?? null }, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}

describe("deleteMyAccount: request shape", () => {
  it("matches the documented contract", () => {
    expect(contract.method).toBe("POST");
    expect(contract.path).toBe(ACCOUNT_DELETION_PATH);
    expect(ACCOUNT_DELETION_PATH).toBe("/v1/me/account-deletion");
  });
  it("POSTs only { password, confirm } with an Idempotency-Key and JSON headers", async () => {
    const { api, calls } = fakeApi(() => ({ json: contract.responses[200] }));
    const r = await api.deleteMyAccount({ password: "pw-123", confirm: "DELETE", extra: "x", userId: "u1", discard_unsynced: true });
    expect(r.ok).toBe(true);
    expect(r.status).toBe(200);
    expect(r.data).toEqual(contract.responses[200]);
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/v1/me/account-deletion");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body).toEqual({ password: "pw-123", confirm: "DELETE" });
    expect(Object.keys(calls[0].body).sort()).toEqual(["confirm", "password"]);
    expect(calls[0].headers["Content-Type"]).toBe("application/json");
    expect(calls[0].headers["Idempotency-Key"]).toMatch(/^.{8,128}$/);
  });
  it("sends a different key per call by default and the caller's key when given", async () => {
    const { api, calls } = fakeApi(() => ({ json: {} }));
    await api.deleteMyAccount({ password: "a", confirm: "DELETE" });
    await api.deleteMyAccount({ password: "a", confirm: "DELETE" });
    expect(calls[0].headers["Idempotency-Key"]).not.toBe(calls[1].headers["Idempotency-Key"]);
    await api.deleteMyAccount({ password: "a", confirm: "DELETE" }, { idempotencyKey: "retry-key-123" });
    await api.deleteMyAccount({ password: "a", confirm: "DELETE" }, { idempotencyKey: "retry-key-123" });
    expect(calls[2].headers["Idempotency-Key"]).toBe("retry-key-123");
    expect(calls[3].headers["Idempotency-Key"]).toBe("retry-key-123");
  });
  it("a fresh attempt uses the normal 401 handling; only a retry asks for the raw 401", async () => {
    const { api, calls } = fakeApi(() => ({ json: {} }));
    await api.deleteMyAccount({ password: "a", confirm: "DELETE" });
    await api.deleteMyAccount({ password: "a", confirm: "DELETE" }, { idempotencyKey: "retry-key-123", isRetry: true });
    expect(calls[0].init.noRefreshOn401).toBeUndefined();
    expect(calls[1].init.noRefreshOn401).toBe(true);
    expect(calls[0].init.signal).toBeDefined();
  });
  it("does not put the password in the URL or headers", async () => {
    const { api, calls } = fakeApi(() => ({ json: {} }));
    await api.deleteMyAccount({ password: "s3cret-pw", confirm: "DELETE" });
    expect(calls[0].path).not.toContain("s3cret-pw");
    expect(JSON.stringify(calls[0].headers)).not.toContain("s3cret-pw");
  });
});

describe("deleteMyAccount: error mapping", () => {
  const run = async (resp, opts) => {
    const { api } = fakeApi(() => resp);
    const result = await api.deleteMyAccount({ password: "x", confirm: "DELETE" }, opts);
    return { result, failure: describeAccountDeletionFailure(result, opts) };
  };
  it("200 is ok and deleted", async () => {
    const { result, failure } = await run({ json: contract.responses[200] });
    expect(failure.kind).toBe("ok");
    expect(describeAccountDeletionSuccess(result)).toBe("deleted");
    expect(accountDeletionCompletedAt(result)).toBe(contract.responses[200].completed_at);
  });
  it("accepts the security-review 200 spelling", async () => {
    const { result } = await run({ json: contract.responses["200-alt"] });
    expect(describeAccountDeletionSuccess(result)).toBe("deleted");
    expect(accountDeletionCompletedAt(result)).toBe(contract.responses["200-alt"].deleted_at);
  });
  it("202 deletion_in_progress is success, in progress", async () => {
    const { result, failure } = await run({ status: 202, json: contract.responses[202] });
    expect(result.ok).toBe(true);
    expect(failure.kind).toBe("ok");
    expect(describeAccountDeletionSuccess(result)).toBe("in_progress");
    expect(result.data.request_id).toBe(contract.responses[202].request_id);
    expect(result.data.deleted).toBe(false);
  });
  it("the 200 retained list matches the server's fixed names and never says anonymized", () => {
    expect(contract.responses[200].retained).toEqual([
      "Job and service records (pseudonymized)",
      "Payroll and time records (pseudonymized)",
      "Inventory ledger (pseudonymized)",
      "Deletion record",
    ]);
    expect(JSON.stringify(contract.responses[200].retained)).not.toMatch(/anonymiz/i);
  });
  it("a body with status pending or code deletion_in_progress is in progress even on 200", () => {
    expect(describeAccountDeletionSuccess({ ok: true, status: 200, data: { status: "pending" } })).toBe("in_progress");
    expect(describeAccountDeletionSuccess({ ok: true, status: 200, data: { code: "deletion_in_progress" } })).toBe("in_progress");
  });
  it("422 REAUTH_FAILED is a wrong password and never a 401", async () => {
    const { result, failure } = await run({ status: 422, json: contract.responses[422] });
    expect(result.status).toBe(422);
    expect(failure).toMatchObject({ kind: "wrong_password", message: ACCOUNT_DELETION_MESSAGES.wrongPassword, retryable: false });
    expect(failure.message).toMatch(/incorrect/i);
  });
  it("accepts the { success:false, code } envelope for REAUTH_FAILED too", async () => {
    const { failure } = await run({ status: 422, json: { success: false, code: "REAUTH_FAILED", message: "no" } });
    expect(failure.kind).toBe("wrong_password");
  });
  it("another 422 code is not a wrong password", async () => {
    const { failure } = await run({ status: 422, json: { error: { code: "SOMETHING_ELSE", message: "x" } } });
    expect(failure.kind).toBe("unknown");
  });
  it("400 INVALID_REQUEST is a generic failure and a new key is needed", async () => {
    const { failure } = await run({ status: 400, json: contract.responses[400] });
    expect(failure).toMatchObject({ kind: "unknown", message: ACCOUNT_DELETION_MESSAGES.generic, retryable: false });
  });
  it("403 SYSTEM_USER says the account can't be deleted in the app", async () => {
    const { failure } = await run({ status: 403, json: contract.responses[403] });
    expect(failure).toMatchObject({ kind: "system_user", message: ACCOUNT_DELETION_MESSAGES.systemUser, retryable: false });
  });
  it("the old 401 INVALID_PASSWORD is not a wrong-password signal (fresh 401 = session expired)", async () => {
    const { failure } = await run({ status: 401, json: { error: { code: "INVALID_PASSWORD", message: "x" } } });
    expect(failure.kind).toBe("session_ended");
  });
  it("an idempotent replay of the 200 after the purge is a normal success", async () => {
    const { api } = fakeApi(() => ({ json: contract.responses[200] }));
    const a = await api.deleteMyAccount({ password: "x", confirm: "DELETE" }, { idempotencyKey: "same-key-12345", isRetry: true });
    expect(describeAccountDeletionSuccess(a)).toBe("deleted");
  });
  it("409 LAST_ADMIN gives the last-admin message", async () => {
    const { failure } = await run({ status: 409, json: contract.responses["409-last-admin"] });
    expect(failure).toMatchObject({ kind: "last_admin", message: ACCOUNT_DELETION_MESSAGES.lastAdmin, retryable: false });
    expect(failure.message).toMatch(/Make someone else an admin first/);
  });
  it("409 OPEN_JOBS_ASSIGNED is non-retryable, count-only, and never a last-admin/SSO message", async () => {
    const { result, failure } = await run({ status: 409, json: contract.responses["409-open-jobs"] });
    expect(result.status).toBe(409);
    expect(result.data.errorCode).toBe("OPEN_JOBS_ASSIGNED");
    expect(result.data.open_jobs_count).toBe(2);
    expect(failure).toMatchObject({
      kind: "open_jobs",
      message: "You have 2 open jobs. Ask your admin to reassign them first.",
      retryable: false,
    });
    expect(failure).not.toHaveProperty("jobs");
  });
  it("409 REAUTH_UNAVAILABLE: SSO message, company admin, no email", async () => {
    const { failure } = await run({ status: 409, json: contract.responses["409-sso"] });
    expect(failure).toMatchObject({ kind: "sso_unavailable", message: ACCOUNT_DELETION_MESSAGES.ssoUnavailable, retryable: false });
    expect(failure.message).toMatch(/single sign-on/i);
    expect(failure.message).toMatch(/company admin/i);
    expect(failure.message).not.toMatch(/@/);
  });
  it("another 409 is not the last-admin or SSO message", async () => {
    const { failure } = await run({ status: 409, json: { error: { code: "SOMETHING_ELSE", message: "x" } } });
    expect(failure.kind).toBe("unknown");
  });
  it("429 is too many attempts and carries Retry-After", async () => {
    const { failure } = await run({ status: 429, json: contract.responses[429], headers: { "Retry-After": "300" } });
    expect(failure).toMatchObject({ kind: "rate_limited", message: ACCOUNT_DELETION_MESSAGES.tooManyAttempts, retryAfter: 300, retryable: false });
  });
  it("5xx is a retryable server error", async () => {
    const { failure } = await run({ status: 500, json: contract.responses[500] });
    expect(failure).toMatchObject({ kind: "server", retryable: true });
  });
  it("a network error resolves to status 0 (offline, outcome unknown), never throws", async () => {
    const { result, failure } = await run({ throw: new TypeError("Network request failed") });
    expect(result).toMatchObject({ ok: false, status: 0 });
    expect(failure).toMatchObject({ kind: "offline", message: ACCOUNT_DELETION_MESSAGES.networkLost, retryable: true });
  });
  it("an aborted request (timeout) is also offline / unknown outcome", async () => {
    const abort = Object.assign(new Error("Aborted"), { name: "AbortError" });
    const { failure } = await run({ throw: abort });
    expect(failure.kind).toBe("offline");
  });
  it("401 on a fresh attempt is the normal session-expired path", async () => {
    const { failure } = await run({ status: 401, json: contract.responses[401] }, { isRetry: false });
    expect(failure).toMatchObject({ kind: "session_ended", message: ACCOUNT_DELETION_MESSAGES.sessionEnded });
    expect(describeAccountDeletionFailure({ ok: false, status: 401, data: { error: "Sign in required", errorCode: "UNAUTHENTICATED" } }).kind).toBe("session_ended");
  });
  it("401 on a retry of the same key means probably done", async () => {
    const { failure } = await run({ status: 401, json: contract.responses[401] }, { isRetry: true, idempotencyKey: "same-key-12345" });
    expect(failure).toMatchObject({ kind: "probably_done", retryable: false });
  });
  it("401 classification is by status only and does not need error.code", async () => {
    const bodies = [
      contract.responses[401],
      {},
      { success: false },
      { success: false, error: { message: "Unauthorized" } },
      "Unauthorized",
    ];
    for (const json of bodies) {
      const data = typeof json === "string" ? { error: json } : json;
      expect(describeAccountDeletionFailure({ ok: false, status: 401, data }, { isRetry: false }).kind).toBe("session_ended");
      expect(describeAccountDeletionFailure({ ok: false, status: 401, data }, { isRetry: true }).kind).toBe("probably_done");
    }
  });
  it("other 4xx is a generic failure", () => {
    expect(describeAccountDeletionFailure({ ok: false, status: 400, data: {} }).kind).toBe("unknown");
  });
});

describe("apiClient.request noRefreshOn401", () => {
  const BASE = "https://api.example.test";
  const resp = (status, body = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const storage = () => {
    const data = { accessToken: "a1", refreshToken: "r1" };
    return {
      data,
      wipe: jest.fn(async () => { delete data.accessToken; delete data.refreshToken; }),
      getAccessToken: async () => data.accessToken ?? null,
      getRefreshToken: async () => data.refreshToken ?? null,
      saveTokenPair: jest.fn(async () => {}),
      hasRefreshToken: async () => true,
    };
  };

  it("returns a 401 as-is: no refresh, no retry, no forced sign-out, tokens kept", async () => {
    const calls = [];
    const fetchImpl = jest.fn(async (url, init) => { calls.push({ url, init }); return resp(401, contract.responses[401]); });
    const st = storage();
    const onForced = jest.fn();
    const client = createApiClient({ fetchImpl, storage: st, getBaseUrl: () => BASE, onForcedSignOut: onForced });
    const r = await client.request("/v1/me/account-deletion", { method: "POST", body: "{}", noRefreshOn401: true });
    expect(r.status).toBe(401);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(st.wipe).not.toHaveBeenCalled();
    expect(onForced).not.toHaveBeenCalled();
    expect(st.data.accessToken).toBe("a1");
    // the private flag is not passed to fetch
    expect(calls[0].init).not.toHaveProperty("noRefreshOn401");
    expect(calls[0].init.headers.get("Authorization")).toBe("Bearer a1");
  });
  it("without the flag a 401 still refreshes and signs out (unchanged behavior)", async () => {
    const fetchImpl = jest.fn(async (url) => (url.includes("/v1/auth/refresh") ? resp(401) : resp(401)));
    const st = storage();
    const onForced = jest.fn();
    const client = createApiClient({ fetchImpl, storage: st, getBaseUrl: () => BASE, onForcedSignOut: onForced });
    await expect(client.request("/v1/jobs", { method: "GET" })).rejects.toMatchObject({ code: "SIGN_IN_REQUIRED" });
    expect(onForced).toHaveBeenCalled();
    expect(st.wipe).toHaveBeenCalled();
  });
});

describe("the password never reaches crash reporting", () => {
  const PASSWORD = "Sup3r-secret-pw!";
  const crash = require("../src/utils/crashReporting");
  const body = JSON.stringify({ password: PASSWORD, confirm: "DELETE" });

  it("scrubEvent drops request bodies and redacts passwords in messages, extra, contexts and breadcrumbs", () => {
    const event = {
      message: `POST /v1/me/account-deletion failed {"password":"${PASSWORD}","confirm":"DELETE"}`,
      request: { url: "https://api.example.test/v1/me/account-deletion", method: "POST", data: body, headers: { "Idempotency-Key": "prism-abc" } },
      exception: { values: [{ type: "Error", value: `bad request: {"password":"${PASSWORD}"} password=${PASSWORD}` }] },
      extra: { password: PASSWORD, requestBody: { password: PASSWORD, confirm: "DELETE" }, note: `password: ${PASSWORD}` },
      contexts: { request: { password: PASSWORD } },
      breadcrumbs: [
        { category: "fetch", message: `body ${body}`, data: { url: "https://api.example.test/v1/me/account-deletion", body, password: PASSWORD } },
        { category: "console", message: `password=${PASSWORD}` },
        { category: "ui.input", data: { password: PASSWORD } },
      ],
    };
    const out = JSON.stringify(crash.scrubEvent(event));
    expect(out).not.toContain(PASSWORD);
  });
  it("scrubBreadcrumb redacts a password in data and message", () => {
    const out = JSON.stringify([
      crash.scrubBreadcrumb({ category: "xhr", data: { password: PASSWORD, request_body: body } }),
      crash.scrubBreadcrumb({ category: "console", message: `{"password":"${PASSWORD}"}` }),
    ]);
    expect(out).not.toContain(PASSWORD);
  });
  it("deleteMyAccount puts the password only in the body: not the path, headers, key, or any returned error", async () => {
    const calls = [];
    const request = async (p, init = {}) => {
      calls.push({ p, init });
      return { ok: false, status: 422, headers: { get: () => null }, text: async () => JSON.stringify({ error: { code: "REAUTH_FAILED", message: "Incorrect password" } }) };
    };
    const api = createV1Api(request);
    const logs = [];
    for (const m of ["log", "info", "warn", "error", "debug"]) jest.spyOn(console, m).mockImplementation((...a) => logs.push(a));
    const r = await api.deleteMyAccount({ password: PASSWORD, confirm: "DELETE" });
    jest.restoreAllMocks();
    expect(calls[0].init.body).toContain(PASSWORD);
    expect(calls[0].p).not.toContain(PASSWORD);
    expect(JSON.stringify(calls[0].init.headers)).not.toContain(PASSWORD);
    expect(JSON.stringify(r)).not.toContain(PASSWORD);
    expect(JSON.stringify(logs)).not.toContain(PASSWORD);
  });
});

describe("open-jobs count copy", () => {
  const msg = describeOpenJobsAssignedMessage;
  it("open jobs only, including singular and plural", () => {
    expect(msg({ error: { open_jobs_count: 1, recurring_series_count: 0 } })).toBe(
      "You have 1 open job. Ask your admin to reassign them first.",
    );
    expect(msg({ open_jobs_count: 2, recurring_series_count: 0 })).toBe(
      "You have 2 open jobs. Ask your admin to reassign them first.",
    );
  });
  it("recurring series only, including singular and plural", () => {
    expect(msg({ error: { open_jobs_count: 0, recurring_series_count: 1 } })).toBe(
      "You have 1 recurring series. Ask your admin to reassign them first.",
    );
    expect(msg({ recurring_series_count: 3 })).toBe(
      "You have 3 recurring series. Ask your admin to reassign them first.",
    );
  });
  it("both counts", () => {
    expect(msg(contract.responses["409-open-jobs-both"].error)).toBe(
      "You have 2 open jobs and 1 recurring series. Ask your admin to reassign them first.",
    );
  });
  it("both missing or zero uses the fallback, and omits a zero/missing part", () => {
    expect(msg({})).toBe(ACCOUNT_DELETION_MESSAGES.openJobsFallback);
    expect(msg({ open_jobs_count: 0, recurring_series_count: 0 })).toBe(
      ACCOUNT_DELETION_MESSAGES.openJobsFallback,
    );
    expect(msg({ error: { code: "OPEN_JOBS_ASSIGNED" } })).toBe(
      ACCOUNT_DELETION_MESSAGES.openJobsFallback,
    );
  });
  it("reads counts hoisted from the error object by the API client", async () => {
    const { result } = await (async () => {
      const { api } = fakeApi(() => ({ status: 409, json: contract.responses["409-open-jobs-both"] }));
      return { result: await api.deleteMyAccount({ password: "x", confirm: "DELETE" }) };
    })();
    expect(parseOpenJobsCounts(result.data)).toEqual({ openJobsCount: 2, recurringSeriesCount: 1 });
  });
});

describe("deletion idempotency key (S3)", () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  it("is a CSPRNG UUID, not derived from the user, and is 8-128 chars", () => {
    const keys = new Set(Array.from({ length: 50 }, () => newDeletionIdempotencyKey()));
    expect(keys.size).toBe(50);
    const allowed = /^[A-Za-z0-9._:-]{8,128}$/;
    for (const k of keys) {
      expect(k).toMatch(uuid);
      expect(k).toMatch(allowed);
      expect(k.length).toBeGreaterThanOrEqual(8);
      expect(k.length).toBeLessThanOrEqual(128);
    }
  });
  it("falls back to crypto.getRandomValues when randomUUID is missing, and never uses Math.random", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../src/api/v1.js"), "utf8");
    const fn = src.slice(src.indexOf("export function newDeletionIdempotencyKey"), src.indexOf("export const ACCOUNT_DELETION_MESSAGES"));
    expect(fn).not.toMatch(/Math\.random/);
    const original = globalThis.crypto;
    const getRandomValues = jest.fn((bytes) => {
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 17 + 3) & 0xff;
      return bytes;
    });
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: { getRandomValues },
    });
    try {
      const key = newDeletionIdempotencyKey();
      expect(getRandomValues).toHaveBeenCalled();
      expect(key).toMatch(uuid);
      expect(key.charAt(14)).toBe("4");
    } finally {
      Object.defineProperty(globalThis, "crypto", { configurable: true, value: original });
    }
  });
  it("throws if neither crypto.randomUUID nor crypto.getRandomValues exists", () => {
    const original = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: {} });
    // Security #54 L-1: expo-crypto is the fallback source now, so it must be missing too for this case.
    jest.resetModules();
    jest.doMock("expo-crypto", () => {
      throw new Error("Cannot find native module 'ExpoCrypto'");
    });
    try {
      expect(() => newDeletionIdempotencyKey()).toThrow(/CSPRNG unavailable/);
    } finally {
      Object.defineProperty(globalThis, "crypto", { configurable: true, value: original });
      jest.dontMock("expo-crypto");
      jest.resetModules();
    }
  });
});
