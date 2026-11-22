jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import { createV1Api, parseRetryAfter } from "../src/api/v1";
import {
  createOperation,
  ensureKeys,
  processQueue,
  classify,
  backoffMs,
  MAX_ATTEMPTS,
} from "../src/api/offlineQueue";

// responder(path, init, body, callIndex) -> { status, json, headers } | throws
function setup(responder) {
  const calls = [];
  const request = async (path, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const call = { path, method: init.method || "GET", key: init.headers?.["Idempotency-Key"], body };
    calls.push(call);
    const { status = 200, json = {}, headers = {} } = responder(path, init, body, calls.length) || {};
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (h) => headers[h] ?? null },
      text: async () => JSON.stringify(json),
    };
  };
  return { api: createV1Api(request), calls };
}

let clock = 1_000_000;
const puts = [];
const deps = {
  now: () => clock,
  readBlob: async () => ({ size: 2048 }),
  put: async (url, init) => {
    puts.push({ url, init });
    return { ok: true, status: 200 };
  },
};
beforeEach(() => {
  clock = 1_000_000;
  puts.length = 0;
});

const loc = () => createOperation({ type: "location_update", data: { latitude: 1, longitude: 2, accuracy: 3, jobId: "j1", timestamp: "t" } }, clock);
const err = (status, code, extra = {}) => ({ status, json: { error: { code, message: code } }, ...extra });

describe("offline queue: keys", () => {
  it("creates a stable key per item and ensureKeys adds one to legacy items once", () => {
    const op = loc();
    expect(op.idempotencyKey.length).toBeGreaterThanOrEqual(8);
    expect(op.idempotencyKey.length).toBeLessThanOrEqual(128);
    expect(createOperation({ type: "x" }).idempotencyKey).not.toBe(op.idempotencyKey);
    const [legacy] = ensureKeys([{ id: 1, type: "location_update", data: {} }]);
    expect(legacy.idempotencyKey).toBeTruthy();
    expect(ensureKeys([legacy])[0].idempotencyKey).toBe(legacy.idempotencyKey);
  });

  it("a replay after a 5xx reuses the same Idempotency-Key and succeeds", async () => {
    let n = 0;
    const { api, calls } = setup(() => (++n === 1 ? err(503, "UNAVAILABLE") : { status: 202, json: { accepted: 1 } }));
    const op = loc();
    const first = await processQueue({ ops: [op], api, deps });
    expect(first.remaining).toHaveLength(1);
    expect(first.remaining[0].idempotencyKey).toBe(op.idempotencyKey);
    expect(first.remaining[0].retryCount).toBe(1);
    clock += backoffMs(1) + 1;
    const second = await processQueue({ ops: first.remaining, api, deps });
    expect(second.done).toHaveLength(1);
    expect(second.remaining).toHaveLength(0);
    expect(calls).toHaveLength(2);
    expect(calls[0].key).toBe(op.idempotencyKey);
    expect(calls[1].key).toBe(op.idempotencyKey);
  });

  it("survives a persist/reload round trip (JSON) with the same key", async () => {
    const { api, calls } = setup(() => err(500, "BOOM"));
    const op = loc();
    const r = await processQueue({ ops: [op], api, deps });
    const reloaded = JSON.parse(JSON.stringify(r.remaining));
    clock += 600_000;
    await processQueue({ ops: reloaded, api, deps });
    expect(calls[1].key).toBe(calls[0].key);
  });
});

describe("offline queue: drop and retry rules", () => {
  it.each([
    ["409 NOT_CLOCKED_IN on location", err(409, "NOT_CLOCKED_IN")],
    ["404", err(404, "NOT_FOUND")],
    ["409 idempotency conflict", err(409, "IDEMPOTENCY_CONFLICT")],
    ["422 validation", err(422, "VALIDATION_ERROR")],
    ["403", err(403, "FORBIDDEN")],
  ])("drops on %s", async (_n, response) => {
    const { api, calls } = setup(() => response);
    const r = await processQueue({ ops: [loc()], api, deps });
    expect(r.remaining).toHaveLength(0);
    expect(r.dropped).toHaveLength(1);
    expect(r.dropped[0].reason).toBe(response.json.error.code);
    expect(calls).toHaveLength(1);
  });

  it("401 forces sign-out and discards the rest of the queue", async () => {
    const { api, calls } = setup(() => ({ status: 401, json: { error: { code: "UNAUTHENTICATED", message: "Sign in required." } } }));
    const r = await processQueue({ ops: [loc(), loc(), loc()], api, deps });
    expect(r.signedOut).toBe(true);
    expect(r.remaining).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("429 waits at least Retry-After and keeps the key", async () => {
    const { api } = setup(() => err(429, "RATE_LIMITED", { headers: { "Retry-After": "120" } }));
    const op = loc();
    const r = await processQueue({ ops: [op], api, deps });
    expect(r.remaining[0].nextAttemptAt).toBe(clock + 120_000);
    expect(r.remaining[0].idempotencyKey).toBe(op.idempotencyKey);
    expect(parseRetryAfter("3")).toBe(3);
    expect(parseRetryAfter(null)).toBeNull();
  });

  it("items not yet due are skipped; network errors retry with backoff", async () => {
    const calls = [];
    const api = createV1Api(async () => {
      calls.push(1);
      throw new TypeError("Network request failed");
    });
    const r = await processQueue({ ops: [loc()], api, deps });
    expect(r.remaining[0]).toMatchObject({ retryCount: 1, nextAttemptAt: clock + backoffMs(1) });
    const again = await processQueue({ ops: r.remaining, api, deps });
    expect(calls).toHaveLength(1); // not due, not called
    expect(again.remaining).toHaveLength(1);
    expect(backoffMs(0)).toBe(1000);
    expect(backoffMs(30)).toBe(300_000);
  });

  it("gives up after MAX_ATTEMPTS retryable failures", async () => {
    const { api } = setup(() => err(502, "BAD_GATEWAY"));
    let ops = [loc()];
    let dropped = [];
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      clock += 400_000;
      const r = await processQueue({ ops, api, deps });
      ops = r.remaining;
      dropped = dropped.concat(r.dropped);
    }
    expect(ops).toHaveLength(0);
    expect(dropped[0].reason).toBe("max_attempts");
  });

  it("a retryable failure holds later items for the same job, not other jobs", async () => {
    const { api, calls } = setup((path) => (path.includes("/jobs/j1/") ? err(503, "X") : { status: 201, json: { id: "a" } }));
    const t1 = createOperation({ type: "time_tracking", data: { jobId: "j1", action: "start" } }, clock);
    const t2 = createOperation({ type: "time_tracking", data: { jobId: "j1", action: "stop" } }, clock);
    const other = createOperation({ type: "activity_log", data: { jobId: "j2", activityType: "note", description: "d" } }, clock);
    const r = await processQueue({ ops: [t1, t2, other], api, deps });
    expect(calls.map((c) => c.path)).toEqual(["/v1/jobs/j1/time-tracking", "/v1/jobs/j2/activity-log"]);
    expect(r.remaining.map((o) => o.id)).toEqual([t1.id, t2.id]);
    expect(r.done).toHaveLength(1);
  });

  it("classify covers the table", () => {
    expect(classify({ ok: true, status: 200 })).toBe("ok");
    expect(classify({ ok: false, status: 401 })).toBe("signout");
    for (const s of [408, 429, 500, 503]) expect(classify({ ok: false, status: s })).toBe("retry");
    for (const s of [400, 403, 404, 409, 422]) expect(classify({ ok: false, status: s })).toBe("drop");
  });
});

describe("offline queue: replay routes and bodies", () => {
  it("time tracking, activity, documents use /v1 with the stored key; stop with nothing open is success", async () => {
    const { api, calls } = setup((path, init, body) => {
      if (path.endsWith("/time-tracking")) return { json: { stopped: false } };
      if (path.endsWith("/activity-log")) return { status: 201, json: { success: true, activity: { id: "1", activityType: "note", description: "d", at: "t", actor_name: "T" } } };
      return { status: 202, json: { id: "d1", status: "queued" } };
    });
    const ops = [
      createOperation({ type: "time_tracking", data: { jobId: "j1", action: "stop", notes: "n" } }, clock),
      createOperation({ type: "activity_log", data: { jobId: "j1", activityType: "note", description: "d", metadata: {}, durationSeconds: 0, locationData: {} } }, clock),
      createOperation({ type: "api_call", endpoint: "/v1/jobs/j1/service-report", data: { note: "x" } }, clock),
      createOperation({ type: "api_call", endpoint: "/api/jobs/j1/invoice", data: {} }, clock),
    ];
    const r = await processQueue({ ops, api, deps });
    expect(r.done).toHaveLength(4);
    expect(calls.map((c) => c.path)).toEqual([
      "/v1/jobs/j1/time-tracking",
      "/v1/jobs/j1/activity-log",
      "/v1/jobs/j1/service-report",
      "/v1/jobs/j1/invoice",
    ]);
    expect(calls.map((c) => c.key)).toEqual(ops.map((o) => o.idempotencyKey));
    expect(calls[0].body).toEqual({ action: "stop", notes: "n" });
    expect(calls[1].body.jobId).toBeUndefined();
  });

  it("unknown types and unmapped /api endpoints are dropped as invalid", async () => {
    const { api, calls } = setup(() => ({}));
    const r = await processQueue({
      ops: [
        createOperation({ type: "mystery", data: {} }, clock),
        createOperation({ type: "api_call", endpoint: "/api/estimates", data: {} }, clock),
      ],
      api,
      deps,
    });
    expect(r.dropped).toHaveLength(2);
    expect(calls).toHaveLength(0);
  });

  it("photo: presign, PUT, confirm; PUT failure resumes without a new presign and keeps keys", async () => {
    let putFails = true;
    const localDeps = {
      ...deps,
      put: async (url, init) => {
        puts.push({ url, init });
        return putFails ? { ok: false, status: 503 } : { ok: true, status: 200 };
      },
    };
    const { api, calls } = setup((path) =>
      path.endsWith("/uploads")
        ? { status: 201, json: { upload_url: "https://s.example/put", method: "PUT", headers: { "content-type": "image/jpeg" }, file_url: "https://s.example/f.jpg", storage_key: "k", expires_in: 300 } }
        : { status: 201, json: { id: "p1" } },
    );
    const op = createOperation({ type: "photo_upload", data: { jobId: "j1", uri: "file:///a.jpg", caption: "before photo", purpose: "before" } }, clock);
    const first = await processQueue({ ops: [op], api, deps: localDeps });
    expect(first.remaining).toHaveLength(1);
    expect(calls.map((c) => c.path)).toEqual(["/v1/jobs/j1/uploads"]);
    expect(calls[0].body).toEqual({ content_type: "image/jpeg", byte_size: 2048, purpose: "before" });

    putFails = false;
    clock += 10_000;
    const second = await processQueue({ ops: first.remaining, api, deps: localDeps });
    expect(second.done).toHaveLength(1);
    expect(calls.map((c) => c.path)).toEqual(["/v1/jobs/j1/uploads", "/v1/jobs/j1/attachments"]);
    expect(calls[1].key).toBe(op.idempotencyKey);
    expect(calls[0].key).toBe(`${op.idempotencyKey}:u0`);
    expect(calls[1].body).toEqual({ file_url: "https://s.example/f.jpg", file_type: "image", caption: "before photo", purpose: "before" });
    expect(puts[0].init.headers.Authorization).toBeUndefined();
  });

  it("after upload, a failed confirm retries with the same key and does not presign again", async () => {
    let n = 0;
    let confirms503 = 1;
    const localDeps = { ...deps, put: async () => ({ ok: true, status: 200 }) };
    const { api, calls } = setup((path) => {
      if (path.endsWith("/uploads")) return { status: 201, json: { upload_url: "https://s.example/p", method: "PUT", headers: {}, file_url: `https://s.example/f${++n}.png` } };
      return confirms503-- > 0 ? err(503, "X") : { status: 201, json: { id: "s" } };
    });
    const op = createOperation({ type: "signature_upload", data: { jobId: "j1", dataUrl: "data:image/png;base64,AA", signer_name: "Pat" } }, clock);
    const r1 = await processQueue({ ops: [op], api, deps: localDeps });
    expect(r1.remaining).toHaveLength(1);
    clock += 600_000; // grant older than 240 s
    const progressBefore = r1.remaining[0].progress;
    expect(progressBefore.file_url).toBeTruthy();
    // file_url already uploaded: no new presign, confirm retried with same key
    const r2 = await processQueue({ ops: r1.remaining, api, deps: localDeps });
    expect(r2.done).toHaveLength(1);
    const confirms = calls.filter((c) => c.path.endsWith("/signatures"));
    expect(confirms.map((c) => c.key)).toEqual([op.idempotencyKey, op.idempotencyKey]);
    expect(confirms[0].body).toEqual({ signature_url: "https://s.example/f1.png", signer_name: "Pat" });
    expect(calls.filter((c) => c.path.endsWith("/uploads"))).toHaveLength(1);
  });
});
