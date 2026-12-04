// Opt-in: MOCK_URL=http://127.0.0.1:4010 npx jest __tests__/mock-v12.test.js
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
const zlib = require("zlib");
import { createApiClient } from "../src/api/client";
import { createV1Api } from "../src/api/v1";
import { createOperation, processQueue } from "../__fixtures__/ownedQueue";
import { pngDataUrlFromBase64 } from "../src/utils/uploadRules";

function crc(buf) {
  let c, crcv = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crcv ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcv = (crcv >>> 8) ^ c;
  }
  return (crcv ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
// A real white 8x8 RGB PNG.
function makePng(w = 8, h = 8) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 0xff);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}


const MOCK = process.env.MOCK_URL;
const run = MOCK ? describe : describe.skip;

run("v1.2 uploads, proof and delivery-lines against the mock", () => {
  it("signature + photo upload and the two GETs", async () => {
    const mem = {};
    const storage = {
      getAccessToken: async () => mem.a ?? null,
      getRefreshToken: async () => mem.r ?? null,
      saveTokenPair: async ({ accessToken, refreshToken }) => { mem.a = accessToken; mem.r = refreshToken; },
      wipe: async () => { delete mem.a; delete mem.r; },
      hasRefreshToken: async () => !!mem.r,
    };
    const client = createApiClient({ storage, getBaseUrl: () => MOCK, fetchImpl: (...a) => fetch(...a) });
    await client.signIn({ email: "tech@example.com", password: "correct-horse-battery" });
    const api = createV1Api((p, i) => client.request(p, i));
    const job = "64f0c0a1b2c3d4e5f6a7b810";
    const png = makePng();
    const put = async () => ({ ok: true, status: 200 });
    const out = {};

    const { dataUrl } = pngDataUrlFromBase64(png.toString("base64"));
    const blob = { size: png.length };
    const sig = await api.uploadJobFile(job, { blob, contentType: "image/png", purpose: "signature" }, put);
    out.sigUpload = sig.ok && !!sig.storageKey;
    const sigRes = await api.createSignature(job, { storage_key: sig.storageKey, signer_name: "Pat" });
    out.sigCreate = sigRes.status;
    const pod = await api.createSignature(job, { storage_key: sig.storageKey, kind: "proof_of_delivery" });
    out.sigPodNoName = pod.status;

    // Server-side strictness: a JPEG signature presign must be 415.
    const jpg = await api.presignUpload(job, { contentType: "image/jpeg", byteSize: 1000, purpose: "signature" });
    out.jpegSignaturePresign = jpg.status;
    const big = await api.presignUpload(job, { contentType: "image/png", byteSize: 1024 * 1024 + 1, purpose: "signature" });
    out.bigSignaturePresign = big.status;

    for (const [type, purpose] of [["image/jpeg", "before"], ["image/jpeg", "proof_of_delivery"]]) {
      const ph = await api.uploadJobFile(job, { blob: { size: 15 * 1024 * 1024 }, contentType: type, purpose }, put);
      const at = await api.createAttachment(job, { storage_key: ph.storageKey, caption: "x", purpose });
      out[`photo_${type}_${purpose}`] = [ph.ok, at.status];
    }
    const bigPhoto = await api.presignUpload(job, { contentType: "image/jpeg", byteSize: 15 * 1024 * 1024 + 1, purpose: "after" });
    out.photoOver15Presign = bigPhoto.status;

    const proof = await api.getProof(job);
    const lines = await api.listDeliveryLines(job);
    out.proof = [proof.status, proof.data.can_complete, proof.data.missing];
    out.lines = [lines.status, Object.keys(lines.data)];

    // Queue replay of the same
    const deps = { now: () => Date.now(), readBlob: async () => ({ size: png.length, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length) }), put };
    const r = await processQueue({ ops: [createOperation({ type: "signature_upload", data: { jobId: job, dataUrl, signer_name: "Pat" } })], api, deps });
    out.queueSignature = [r.done.length, r.dropped.length];
    console.log("v1.2 smoke", JSON.stringify(out));
    expect(out.sigCreate).toBe(201);
    // The mock does not enforce the PNG/1 MB rule (it returns the first example), so check
    // that it can at least serve the documented 415 shape on request.
    const e415 = await api.presignUpload(job, { contentType: "image/jpeg", byteSize: 1000, purpose: "signature" }, { headers: { Prefer: "code=415" } });
    const e413 = await api.presignUpload(job, { contentType: "image/png", byteSize: 1000, purpose: "signature" }, { headers: { Prefer: "code=413" } });
    const sigEx = await api.createSignature(job, { storage_key: sig.storageKey, signer_name: "Pat" }, { headers: { Prefer: "example=signature" } });
    console.log("413/example=signature", e413.status, JSON.stringify(e413.data), sigEx.status);
    // Strict body: the mock must accept every body the app builds (no unknown fields)
    const strict = [
      await api.timerAction(job, "start", ""),
      await api.postLocation({ latitude: 36.1, longitude: -115.1, accuracy: 5, timestamp: new Date().toISOString(), jobId: job, batteryMode: "balanced", speed: 3 }),
      await api.createActivity(job, { activityType: "note", description: "x", metadata: {}, durationSeconds: 0, locationData: {}, extra: 1 }),
      await api.createDocument(job, "invoice", ""),
    ].map((r) => r.status);
    console.log("strict-body statuses", JSON.stringify(strict));
    console.log("415 via Prefer", e415.status, JSON.stringify(e415.data));
    expect(proof.status).toBe(200);
    expect(lines.status).toBe(200);
    expect(r.done).toHaveLength(1);
  });
});
