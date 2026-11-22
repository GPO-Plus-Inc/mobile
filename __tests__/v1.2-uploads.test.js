jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
const zlib = require("zlib");
import { createV1Api } from "../src/api/v1";
import { createOperation, processQueue } from "../src/api/offlineQueue";
import {
  pngDataUrlFromBase64,
  validatePhoto,
  validateSignature,
  isPngBytes,
  MAX_SIGNATURE_BYTES,
  MAX_PHOTO_BYTES,
} from "../src/utils/uploadRules";
import { EQUIPMENT_AI_ENABLED } from "../src/utils/featureLocks";
import fs from "fs";
import path from "path";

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

describe("signature PNG export guard", () => {
  it("accepts a real PNG (raw base64 or data URL) and checks magic bytes", () => {
    const b64 = makePng().toString("base64");
    const r = pngDataUrlFromBase64(b64);
    expect(r.dataUrl).toBe(`data:image/png;base64,${b64}`);
    expect(isPngBytes(r.bytes)).toBe(true);
    expect(Array.from(r.bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(pngDataUrlFromBase64(r.dataUrl).bytes.length).toBe(r.bytes.length);
  });
  it("rejects SVG, JPEG and WebP content", () => {
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64");
    expect(() => pngDataUrlFromBase64(svg)).toThrow("PNG");
    expect(() => pngDataUrlFromBase64(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString("base64"))).toThrow("PNG");
    expect(() => pngDataUrlFromBase64(Buffer.from("RIFF1234WEBP").toString("base64"))).toThrow("PNG");
    expect(() => pngDataUrlFromBase64("data:image/svg+xml;base64,AAAA")).toThrow();
  });
  it("rejects over 1 MB before upload", () => {
    const big = Buffer.concat([makePng(), Buffer.alloc(MAX_SIGNATURE_BYTES)]);
    expect(() => pngDataUrlFromBase64(big.toString("base64"))).toThrow("1 MB");
    expect(validateSignature({ size: MAX_SIGNATURE_BYTES })).toBeNull();
    expect(validateSignature({ size: MAX_SIGNATURE_BYTES + 1 })).toMatch("1 MB");
    expect(validateSignature({ size: 100, contentType: "image/jpeg" })).toMatch("PNG");
  });
  it("uploadJobFile refuses an oversize signature without any request", async () => {
    const request = jest.fn();
    const up = await createV1Api(request).uploadJobFile("j1", { blob: { size: MAX_SIGNATURE_BYTES + 1 }, contentType: "image/png", purpose: "signature" }, jest.fn());
    expect(up.ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
  it("SignaturePad exports through svg toDataURL as PNG, not an svg data URL", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/components/SignaturePad.jsx"), "utf8");
    expect(src).toMatch(/toDataURL/);
    expect(src).not.toMatch(/image\/svg\+xml/);
  });
});

describe("photo validation (v1.2)", () => {
  it("allows HEIC and 15 MB, refuses more", () => {
    expect(validatePhoto({ size: MAX_PHOTO_BYTES, contentType: "image/heic" })).toBeNull();
    expect(validatePhoto({ size: 12_000_000, contentType: "image/heif" })).toBeNull();
    expect(validatePhoto({ size: MAX_PHOTO_BYTES + 1, contentType: "image/jpeg" })).toMatch("15 MB");
    expect(validatePhoto({ size: 10, contentType: "image/gif" })).toMatch("JPEG");
  });
});

function fakeApi(responder) {
  const calls = [];
  const request = async (p, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: p, method: init.method || "GET", body });
    const { status = 200, json = {} } = responder(p, init) || {};
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}
const grant = (ext) => ({ status: 201, json: { upload_url: "https://s/put", method: "PUT", headers: {}, file_url: `https://s/f.${ext}`, storage_key: `org/k.${ext}`, expires_in: 300 } });

describe("storage_key payloads", () => {
  it("createAttachment and createSignature send storage_key, not the URL", async () => {
    const { api, calls } = fakeApi(() => ({ status: 201, json: {} }));
    await api.createAttachment("j1", { storage_key: "org/k.jpg", file_url: "https://s/f.jpg", caption: "c", purpose: "proof_of_delivery" });
    expect(calls[0].body).toEqual({ storage_key: "org/k.jpg", file_type: "image", caption: "c", purpose: "proof_of_delivery" });
    await api.createSignature("j1", { storage_key: "org/s.png", signature_url: "u", signer_name: "Pat" });
    expect(calls[1].body).toEqual({ storage_key: "org/s.png", signer_name: "Pat" });
    await api.createSignature("j1", { storage_key: "org/s.png", kind: "proof_of_delivery" });
    expect(calls[2].body).toEqual({ storage_key: "org/s.png", kind: "proof_of_delivery" });
  });
  it("falls back to the URL fields when no storage_key", async () => {
    const { api, calls } = fakeApi(() => ({ status: 201, json: {} }));
    await api.createSignature("j1", { signature_url: "u", signer_name: "Pat" });
    expect(calls[0].body).toEqual({ signature_url: "u", signer_name: "Pat" });
  });
  it("uploadJobFile returns the storage key from the grant", async () => {
    const { api } = fakeApi(() => grant("png"));
    const up = await api.uploadJobFile("j1", { blob: { size: 500 }, contentType: "image/png", purpose: "signature" }, async () => ({ ok: true, status: 200 }));
    expect(up).toEqual({ ok: true, url: "https://s/f.png", storageKey: "org/k.png" });
  });
});

describe("offline replay of signatures and photos", () => {
  const png = makePng();
  const mk = (blob, type, data) => {
    const { api, calls } = fakeApi((p) => (p.endsWith("/uploads") ? grant(type === "signature_upload" ? "png" : "heic") : { status: 201, json: {} }));
    const puts = [];
    const deps = { now: () => 1e6, readBlob: async () => blob, put: async (u, i) => { puts.push(i); return { ok: true, status: 200 }; } };
    const op = createOperation({ type, data: { jobId: "j1", ...data } }, 1e6);
    return { api, calls, deps, op, puts };
  };
  it("signature replay uploads a PNG and confirms with storage_key", async () => {
    const blob = { size: png.length, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length) };
    const { api, calls, deps, op } = mk(blob, "signature_upload", { dataUrl: "data:image/png;base64,x", signer_name: "Pat" });
    const r = await processQueue({ ops: [op], api, deps });
    expect(r.done).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ content_type: "image/png", purpose: "signature" });
    expect(calls[1].body).toEqual({ storage_key: "org/k.png", signer_name: "Pat" });
  });
  it("a queued non-PNG or oversize signature is dropped without any request", async () => {
    const svg = Buffer.from("<svg/>");
    for (const blob of [
      { size: svg.length, arrayBuffer: async () => svg.buffer.slice(svg.byteOffset, svg.byteOffset + svg.length) },
      { size: MAX_SIGNATURE_BYTES + 1 },
    ]) {
      const { api, calls, deps, op } = mk(blob, "signature_upload", { dataUrl: "d", signer_name: "Pat" });
      const r = await processQueue({ ops: [op], api, deps });
      expect(r.dropped).toHaveLength(1);
      expect(r.remaining).toHaveLength(0);
      expect(calls).toHaveLength(0);
    }
  });
  it("a queued HEIC photo up to 15 MB uploads with image/heic and storage_key", async () => {
    const { api, calls, deps, op } = mk({ size: 14_000_000 }, "photo_upload", { uri: "file:///a.heic", contentType: "image/heic", purpose: "after" });
    const r = await processQueue({ ops: [op], api, deps });
    expect(r.done).toHaveLength(1);
    expect(calls[0].body).toEqual({ content_type: "image/heic", byte_size: 14_000_000, purpose: "after" });
    expect(calls[1].body).toMatchObject({ storage_key: "org/k.heic", purpose: "after" });
  });
  it("a queued photo over 15 MB is dropped locally", async () => {
    const { api, calls, deps, op } = mk({ size: MAX_PHOTO_BYTES + 1 }, "photo_upload", { uri: "f", contentType: "image/jpeg", purpose: "before" });
    const r = await processQueue({ ops: [op], api, deps });
    expect(r.dropped).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });
});

describe("proof and delivery-lines client", () => {
  it("GETs the v1.2 routes", async () => {
    const { api, calls } = fakeApi(() => ({ json: { can_complete: false, missing: ["signature"], lines: [], ledger_available: false } }));
    const p = await api.getProof("j 1");
    await api.listDeliveryLines("j1");
    expect(p.data.missing).toEqual(["signature"]);
    expect(calls.map((c) => [c.method, c.path])).toEqual([["GET", "/v1/jobs/j%201/proof"], ["GET", "/v1/jobs/j1/delivery-lines"]]);
  });
});

describe("equipment AI identify hidden", () => {
  it("is hard-off and the job screen renders it only behind the flag", () => {
    expect(EQUIPMENT_AI_ENABLED).toBe(false);
    const src = fs.readFileSync(path.join(__dirname, "../src/app/(tabs)/job/[id].jsx"), "utf8");
    expect(src).toMatch(/EQUIPMENT_AI_ENABLED\s*&&/);
    expect(src).not.toMatch(/\{role !== "dsd" && <EquipmentAssetsSection/);
  });
});
