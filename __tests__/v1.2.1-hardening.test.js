jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import { createV1Api } from "../src/api/v1";
import { createOperation, processQueue } from "../__fixtures__/ownedQueue";
import { convertToJpeg } from "../src/utils/photoPrep";
import { createUploadPut, isSameApiHost } from "../src/api/uploadPut";
import { validatePhoto, MAX_PHOTO_BYTES } from "../src/utils/uploadRules";

function fakeApi(responder = () => ({ status: 201, json: {} })) {
  const calls = [];
  const request = async (p, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: p, method: init.method || "GET", body });
    const { status = 200, json = {} } = responder(p, init, calls.length) || {};
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}
const keys = (o) => Object.keys(o).sort();

describe("JPEG conversion", () => {
  const manip = (sizes) => {
    const calls = [];
    return {
      calls,
      SaveFormat: { JPEG: "jpeg" },
      manipulateAsync: jest.fn(async (uri, actions, opts) => {
        calls.push({ uri, actions, opts });
        return { uri: `file:///out${calls.length}.jpg`, width: 4000, height: 3000 };
      }),
    };
  };
  const sizeFetch = (sizes) => {
    let i = 0;
    return async () => ({ blob: async () => ({ size: sizes[Math.min(i++, sizes.length - 1)] }) });
  };
  it("converts a HEIC source to JPEG at 0.8 quality", async () => {
    const m = manip();
    const r = await convertToJpeg("file:///a.heic", { manipulator: m, fetchImpl: sizeFetch([2_000_000]) });
    expect(m.calls).toHaveLength(1);
    expect(m.calls[0].opts).toEqual({ compress: 0.8, format: "jpeg" });
    expect(r.contentType).toBe("image/jpeg");
    expect(r.size).toBe(2_000_000);
  });
  it("downscales when still over 15 MB", async () => {
    const m = manip();
    const r = await convertToJpeg("file:///a.jpg", { manipulator: m, fetchImpl: sizeFetch([MAX_PHOTO_BYTES + 5, 9_000_000]) });
    expect(m.calls).toHaveLength(2);
    expect(m.calls[1].actions).toEqual([{ resize: { width: 2800 } }]);
    expect(r.size).toBe(9_000_000);
  });
  it("throws when it cannot get under 15 MB", async () => {
    await expect(convertToJpeg("file:///a.jpg", { manipulator: manip(), fetchImpl: sizeFetch([MAX_PHOTO_BYTES + 1]) })).rejects.toThrow("15 MB");
  });
  it("HEIC is refused by the upload guard", async () => {
    expect(validatePhoto({ size: 10, contentType: "image/heic" })).toMatch("JPEG");
    const request = jest.fn();
    const up = await createV1Api(request).uploadJobFile("j1", { blob: { size: 10 }, contentType: "image/heic", purpose: "before" }, jest.fn());
    expect(up.ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("queued HEIC photos", () => {
  const grant = { status: 201, json: { upload_url: "https://s/put", method: "PUT", headers: {}, file_url: "https://s/f.jpg", storage_key: "org/k.jpg", expires_in: 300 } };
  const run = async (deps2) => {
    const { api, calls } = fakeApi((p) => (p.endsWith("/uploads") ? grant : { status: 201, json: {} }));
    const deps = { now: () => 1e6, readBlob: async () => ({ size: 5000 }), put: async () => ({ ok: true, status: 200 }), ...deps2 };
    const op = createOperation({ type: "photo_upload", data: { jobId: "j1", uri: "file:///a.heic", contentType: "image/heic", purpose: "before" } }, 1e6);
    return { r: await processQueue({ ops: [op], api, deps }), calls };
  };
  it("is converted to JPEG before replay", async () => {
    const { r, calls } = await run({ convertToJpeg: async () => ({ uri: "file:///a.jpg" }) });
    expect(r.done).toHaveLength(1);
    expect(calls[0].body).toEqual({ content_type: "image/jpeg", byte_size: 5000, purpose: "before" });
  });
  it("is dropped locally when conversion is unavailable or fails", async () => {
    for (const d of [{}, { convertToJpeg: async () => { throw new Error("x"); } }]) {
      const { r, calls } = await run(d);
      expect(r.dropped).toHaveLength(1);
      expect(calls).toHaveLength(0);
    }
  });
});

describe("strict request bodies (v1.2.1)", () => {
  it("payload keys snapshot", async () => {
    const { api, calls } = fakeApi();
    await api.workAction("clock_in", { latitude: 1, longitude: 2, accuracy: 3, extra: "x", jobId: "j" });
    await api.timerAction("j1", "start", "");
    await api.timerAction("j1", "stop", "done");
    await api.postLocation({ latitude: 1, longitude: 2, accuracy: 3, timestamp: "t", batteryMode: "b", jobId: "j", speed: 9, heading: null });
    await api.postLocationBatch([{ latitude: 1, longitude: 2, accuracy: 3, timestamp: "t", altitude: 4 }]);
    await api.createActivity("j1", { activityType: "note", description: "d", metadata: {}, durationSeconds: 0, locationData: {}, timestamp_occurred: "x", jobId: "j1" });
    await api.createLineItem("j1", { barcode: "1", quantity: 1, junk: 1 });
    await api.createLineItemsBulk("j1", [{ inventoryItemId: "i", quantity: 2, description: "d", name: "n" }]);
    await api.createDocument("j1", "invoice", "");
    await api.createDocument("j1", "service-report", "n");
    await api.createAttachment("j1", { storage_key: "k", file_url: "u", caption: "c", purpose: "before" });
    await api.createAttachment("j1", { file_url: "u" });
    await api.createSignature("j1", { storage_key: "k", signature_url: "u", signer_name: "P", kind: "proof_of_delivery" });
    await api.presignUpload("j1", { contentType: "image/png", byteSize: 5, purpose: "signature" });
    const snap = calls.map((c) => `${c.method} ${c.path} ${JSON.stringify(c.body === undefined ? null : c.body.points ? { points: c.body.points.map(keys) } : c.body.items ? { items: c.body.items.map(keys) } : keys(c.body))}`);
    expect(snap).toMatchInlineSnapshot(`
      [
        "POST /v1/clock-in ["accuracy","latitude","longitude"]",
        "POST /v1/jobs/j1/time-tracking ["action"]",
        "POST /v1/jobs/j1/time-tracking ["action","notes"]",
        "POST /v1/location ["accuracy","batteryMode","jobId","latitude","longitude","timestamp"]",
        "POST /v1/location-batches {"points":[["accuracy","batteryMode","latitude","longitude","timestamp"]]}",
        "POST /v1/jobs/j1/activity-log ["activityType","description","durationSeconds","locationData","metadata"]",
        "POST /v1/jobs/j1/line-items ["barcode","quantity"]",
        "POST /v1/jobs/j1/line-items/bulk {"items":[["description","inventoryItemId","quantity"]]}",
        "POST /v1/jobs/j1/invoice []",
        "POST /v1/jobs/j1/service-report ["note"]",
        "POST /v1/jobs/j1/attachments ["caption","file_type","purpose","storage_key"]",
        "POST /v1/jobs/j1/attachments ["file_type","file_url"]",
        "POST /v1/jobs/j1/signatures ["kind","signer_name","storage_key"]",
        "POST /v1/jobs/j1/uploads ["byte_size","content_type","purpose"]",
      ]
    `);
  });
});

describe("413/415 handling", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const blob = { size: png.length, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length) };
  it.each([413, 415])("a queued signature answered %i is dropped, not retried", async (status) => {
    const { api, calls } = fakeApi((p) => (p.endsWith("/uploads") ? { status, json: { error: { code: "X", message: "Signatures must be PNG." } } } : { status: 201 }));
    const deps = { now: () => 1e6, readBlob: async () => blob, put: jest.fn() };
    const op = createOperation({ type: "signature_upload", data: { jobId: "j1", dataUrl: "d", signer_name: "P" } }, 1e6);
    const r = await processQueue({ ops: [op], api, deps });
    expect(r.dropped).toHaveLength(1);
    expect(r.dropped[0].status).toBe(status);
    expect(r.remaining).toHaveLength(0);
    expect(calls).toHaveLength(1);
  });
  it("a queued PUT answered 413/415 is dropped; 403 re-presigns and retries", async () => {
    for (const [putStatus, outcome] of [[413, "dropped"], [415, "dropped"], [403, "remaining"]]) {
      const { api } = fakeApi((p) => (p.endsWith("/uploads") ? { status: 201, json: { upload_url: "https://s/p", method: "PUT", headers: {}, file_url: "u", storage_key: "k", expires_in: 300 } } : { status: 201 }));
      const deps = { now: () => 1e6, readBlob: async () => blob, put: async () => ({ ok: false, status: putStatus }) };
      const op = createOperation({ type: "signature_upload", data: { jobId: "j1", dataUrl: "d" } }, 1e6);
      const r = await processQueue({ ops: [op], api, deps });
      expect(r[outcome]).toHaveLength(1);
    }
  });
  it("uploadJobFile shows the server's message from a presign or PUT refusal", async () => {
    const { api } = fakeApi(() => ({ status: 415, json: { error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "Signatures must be PNG." } } }));
    const up = await api.uploadJobFile("j1", { blob: { size: 10 }, contentType: "image/png", purpose: "signature" }, jest.fn());
    expect(up.error).toBe("Signatures must be PNG.");
    const g = fakeApi(() => ({ status: 201, json: { upload_url: "https://s/p", method: "PUT", headers: {}, file_url: "u", storage_key: "k", expires_in: 300 } }));
    const up2 = await g.api.uploadJobFile("j1", { blob: { size: 10 }, contentType: "image/png", purpose: "signature" }, async () => ({ ok: false, status: 413, text: async () => JSON.stringify({ error: { message: "Signatures must be 1 MB or smaller." } }) }));
    expect(up2.error).toBe("Signatures must be 1 MB or smaller.");
  });
});

describe("Authorization only for same-host upload URLs", () => {
  const mk = () => {
    const seen = [];
    const put = createUploadPut({
      getBaseUrl: () => "https://api.prism.example",
      getAccessToken: async () => "tok",
      fetchImpl: async (url, init) => { seen.push({ url, headers: init.headers }); return { ok: true, status: 200 }; },
    });
    return { put, seen };
  };
  it("sends Bearer to the API host (relative or absolute)", async () => {
    const { put, seen } = mk();
    await put("/v1/uploads/local/abc", { method: "PUT", headers: { "Content-Type": "image/png" } });
    await put("https://api.prism.example/v1/uploads/local/abc", { method: "PUT", headers: {} });
    expect(seen[0].url).toBe("https://api.prism.example/v1/uploads/local/abc");
    expect(seen[0].headers.Authorization).toBe("Bearer tok");
    expect(seen[1].headers.Authorization).toBe("Bearer tok");
  });
  it("never sends it to S3 or look-alike hosts, and strips a supplied one", async () => {
    const { put, seen } = mk();
    await put("https://bucket.s3.amazonaws.com/k?X-Amz-Signature=1", { method: "PUT", headers: { Authorization: "Bearer leak" } });
    await put("https://api.prism.example.evil.com/x", { method: "PUT", headers: {} });
    await put("https://api.prism.example@evil.com/x", { method: "PUT", headers: {} });
    for (const s of seen) expect(Object.keys(s.headers).map((h) => h.toLowerCase())).not.toContain("authorization");
    expect(isSameApiHost("https://x.s3.amazonaws.com/a", "https://api.prism.example")).toBe(false);
  });
});
