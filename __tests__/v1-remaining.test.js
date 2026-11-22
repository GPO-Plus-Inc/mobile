jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: "file:///cam.heic" }] })),
  MediaTypeOptions: { Images: "Images" },
}));
jest.mock("../src/utils/photoPrep", () => ({ convertToJpeg: jest.fn(async () => ({ uri: "file:///cam.jpg", size: 1234, contentType: "image/jpeg" })) }));
const zlib = require("zlib");
import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { createV1Api, describeFailure, adaptDocuments } from "../src/api/v1";
import { classify } from "../src/api/offlineQueue";
import * as locks from "../src/utils/featureLocks";
import { getVisibleStaffTabs } from "../src/utils/staffAccess";
import { usePhotoCapture } from "../src/hooks/usePhotoCapture";
import { useSignatureCapture } from "../src/hooks/useSignatureCapture";
import { isNetworkError, queueSignatureOffline } from "../src/utils/offlineCapture";
import { createOperation, processQueue } from "../src/api/offlineQueue";

function fakeApi(responder = () => ({ json: {} })) {
  const calls = [];
  const request = async (p, init = {}) => {
    calls.push({ path: p, method: init.method || "GET", headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined });
    const { status = 200, json = {} } = responder(p, init) || {};
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}

describe("rewired /v1 calls", () => {
  it("exact paths, strict bodies and Idempotency-Key on POSTs", async () => {
    const { api, calls } = fakeApi((p) => (p.endsWith("service-reports") || p.endsWith("/invoices") ? { json: { documents: [{ id: "64f0aaaaaaaaaaaaaaaaab12", status: "ready" }] } } : { json: {} }));
    const reports = await api.listServiceReports("j1");
    const invoices = await api.listInvoices("j1");
    await api.listServices();
    await api.getNotificationSettings();
    await api.notifyOnWay("j1");
    await api.getOrganization();
    await api.sendDocument({ documentId: "d1", to: "pat@example.com", message: "dropped", method: "sms" });
    await api.getClient("c1");
    await api.getPlanogram("p1");
    await api.getPlanogramProgress("j1");
    await api.savePlanogramProgress("j1", { planogramId: "p1", completed: 1, cells: [1] });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /v1/jobs/j1/service-reports", "GET /v1/jobs/j1/invoices", "GET /v1/services", "GET /v1/admin/notifications",
      "POST /v1/jobs/j1/notify-on-way", "GET /v1/organization", "POST /v1/send-document", "GET /v1/clients/c1",
      "GET /v1/inventory/planograms/p1", "GET /v1/jobs/j1/planogram-progress", "POST /v1/jobs/j1/planogram-progress",
    ]);
    const byPath = (p) => calls.find((c) => c.path === p);
    expect(byPath("/v1/send-document").body).toEqual({ documentId: "d1", channel: "email", to: "pat@example.com" });
    expect(byPath("/v1/jobs/j1/notify-on-way").body).toBeUndefined();
    expect(calls.at(-1).body).toEqual({ planogramId: "p1", completed: true });
    for (const c of calls.filter((x) => x.method === "POST")) expect(c.headers["Idempotency-Key"]).toBeTruthy();
    expect(reports.data.reports[0]).toMatchObject({ id: "64f0aaaaaaaaaaaaaaaaab12", report_number: "SR-AAAB12", created_at: null });
    expect(invoices.data.invoices[0].invoice_number).toBe("INV-AAAB12");
    expect(api.pdfPath("invoice", "i 1")).toBe("/v1/invoices/i%201/pdf");
    expect(api.pdfPath("service-report", "r1")).toBe("/v1/service-reports/r1/pdf");
  });
  it("a caller idempotency key is reused for retries", async () => {
    const { api, calls } = fakeApi();
    await api.sendDocument({ documentId: "d" }, { idempotencyKey: "k-1" });
    await api.notifyOnWay("j", { idempotencyKey: "k-2" });
    expect(calls.map((c) => c.headers["Idempotency-Key"])).toEqual(["k-1", "k-2"]);
  });
  it("adaptDocuments tolerates an empty or missing list", () => {
    expect(adaptDocuments(undefined, "report")).toEqual([]);
  });
});

describe("integration failures", () => {
  it("409 NOT_CONFIGURED / NOT_CONNECTED show the server message and are not retried", async () => {
    for (const code of ["NOT_CONFIGURED", "NOT_CONNECTED"]) {
      const { api } = fakeApi(() => ({ status: 409, json: { error: { code, message: `Email: ${code}` } } }));
      const r = await api.sendDocument({ documentId: "d", to: "a@b.co" });
      const f = describeFailure(r, "sending documents");
      expect(f).toEqual({ message: `Email: ${code}`, retryable: false });
      expect(classify(r)).toBe("drop");
    }
  });
  it("502 UPSTREAM_ERROR is retryable with a friendly message (not the raw server text)", async () => {
    const { api } = fakeApi(() => ({ status: 502, json: { error: { code: "UPSTREAM_ERROR", message: "smtp 421 relay denied" } } }));
    const r = await api.notifyOnWay("j1");
    const f = describeFailure(r, "notifications");
    expect(f.retryable).toBe(true);
    expect(f.message).toMatch(/try again/i);
    expect(f.message).not.toMatch(/smtp/);
    expect(classify(r)).toBe("retry");
  });
});

describe("hard-off locks and remaining /api", () => {
  it("locks are off", () => {
    expect([locks.EQUIPMENT_AI_ENABLED, locks.SALES_TAB_ENABLED, locks.PLANOGRAM_GRID_ENABLED, locks.PDF_DOWNLOAD_ENABLED, locks.SMS_DOCUMENT_SHARE_ENABLED]).toEqual([false, false, false, false, false]);
    expect(getVisibleStaffTabs({ role: "admin" }).sales).toBe(false);
  });
  it("only locked or hidden files still mention /api/", () => {
    const root = path.join(__dirname, "../src");
    const hits = [];
    const walk = (d) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, f.name);
        if (f.isDirectory()) { if (f.name !== "legacy") walk(full); continue; }
        if (!/\.(js|jsx|ts|tsx)$/.test(f.name)) continue;
        if (/["'`]\/(_create\/)?api\//.test(fs.readFileSync(full, "utf8"))) hits.push(path.relative(root, full));
      }
    };
    walk(root);
    expect(hits.sort()).toEqual([
      "__create/fetch.ts",
      "app/(tabs)/sales.jsx",
      "components/JobDetail/EquipmentAssetsSection.jsx",
      "utils/useUpload.js",
    ]);
  });
});

function harness(useHook) {
  const ref = {};
  function H() { ref.current = useHook(); return null; }
  act(() => { renderer.create(<H />); });
  return ref;
}
const makePng = () => {
  const crc = (buf) => { let c, v = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (v ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; v = (v >>> 8) ^ c; } return (v ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(4, 0); ihdr.writeUInt32BE(4, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc(13 * 4, 0xff); for (let y = 0; y < 4; y++) raw[y * 13] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
};

describe("offline capture", () => {
  beforeEach(() => {
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    global.fetch = jest.fn(async () => ({ blob: async () => ({ size: 1234 }) }));
  });
  it("offline photo is queued (JPEG, jobId, purpose) and shows the saved message", async () => {
    const queuePhotoUpload = jest.fn(async () => "op1");
    const ref = harness(() => usePhotoCapture({ id: "j1" }, jest.fn(), { isOnline: false, queuePhotoUpload }));
    await act(async () => { await ref.current.takePicture("Before"); });
    expect(queuePhotoUpload).toHaveBeenCalledWith({ jobId: "j1", uri: "file:///cam.jpg", contentType: "image/jpeg", caption: "Before photo", purpose: "before" });
    expect(Alert.alert).toHaveBeenCalledWith("Photo saved", expect.stringMatching(/back online/));
    expect(global.fetch).toHaveBeenCalledTimes(1); // only the local blob read, no API call
  });
  it("a network failure while online also queues the photo", async () => {
    const queuePhotoUpload = jest.fn(async () => "op2");
    const { v1 } = require("../src/api/v1");
    jest.spyOn(v1, "uploadJobFile").mockRejectedValue(new TypeError("Network request failed"));
    const ref = harness(() => usePhotoCapture({ id: "j1" }, jest.fn(), { isOnline: true, queuePhotoUpload }));
    await act(async () => { await ref.current.takePicture("After"); });
    expect(queuePhotoUpload).toHaveBeenCalledWith(expect.objectContaining({ purpose: "after", contentType: "image/jpeg" }));
    v1.uploadJobFile.mockRestore();
  });
  it("offline signature is queued as a PNG data URL with the signer name", async () => {
    const dataUrl = `data:image/png;base64,${makePng().toString("base64")}`;
    const queueSignatureUpload = jest.fn(async () => "op3");
    const ref = harness(() => useSignatureCapture({ id: "j1" }, jest.fn(), { isOnline: false, queueSignatureUpload }));
    act(() => ref.current.setCustomerName("Pat"));
    await act(async () => { await ref.current.handleSignature(dataUrl); });
    expect(queueSignatureUpload).toHaveBeenCalledWith({ jobId: "j1", dataUrl, signer_name: "Pat" });
    expect(Alert.alert).toHaveBeenCalledWith("Signature saved", expect.stringMatching(/back online/));
  });
  it("an SVG or oversize signature is refused and never queued", async () => {
    const queue = jest.fn();
    await expect(queueSignatureOffline(queue, { jobId: "j", dataUrl: "data:image/svg+xml;base64,PHN2Zy8+", signerName: "P" })).rejects.toThrow();
    const big = `data:image/png;base64,${Buffer.concat([makePng(), Buffer.alloc(1024 * 1024)]).toString("base64")}`;
    await expect(queueSignatureOffline(queue, { jobId: "j", dataUrl: big, signerName: "P" })).rejects.toThrow("1 MB");
    expect(queue).not.toHaveBeenCalled();
  });
  it("a queued photo and signature replay with a stable key and storage_key", async () => {
    const png = makePng();
    const mk = () => fakeApi((p) => (p.endsWith("/uploads") ? { status: 201, json: { upload_url: "https://s/p", method: "PUT", headers: {}, file_url: "u", storage_key: "org/k", expires_in: 300 } } : { status: 201, json: {} }));
    for (const [type, data, blob] of [
      ["photo_upload", { jobId: "j1", uri: "file:///cam.jpg", contentType: "image/jpeg", caption: "c", purpose: "before" }, { size: 1234 }],
      ["signature_upload", { jobId: "j1", dataUrl: "d", signer_name: "Pat" }, { size: png.length, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length) }],
    ]) {
      const { api, calls } = mk();
      const op = createOperation({ type, data }, 1e6);
      const r = await processQueue({ ops: [op], api, deps: { now: () => 1e6, readBlob: async () => blob, put: async () => ({ ok: true, status: 200 }) } });
      expect(r.done).toHaveLength(1);
      expect(calls.at(-1).headers["Idempotency-Key"]).toBe(op.idempotencyKey);
      expect(calls.at(-1).body.storage_key).toBe("org/k");
    }
  });
  it("isNetworkError", () => {
    expect(isNetworkError(new TypeError("x"))).toBe(true);
    expect(isNetworkError(new Error("Network request failed"))).toBe(true);
    expect(isNetworkError(new Error("Signatures must be PNG."))).toBe(false);
  });
});

describe("modals no longer use /api", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "../src/components/JobDetail", f), "utf8");
  it("OnTheWayModal, DocumentShareModal, ServicePickerModal, PlanogramSection use v1", () => {
    expect(read("OnTheWayModal.jsx")).toMatch(/v1\.notifyOnWay/);
    expect(read("OnTheWayModal.jsx")).toMatch(/v1\.getNotificationSettings/);
    expect(read("DocumentShareModal.jsx")).toMatch(/v1\.sendDocument/);
    expect(read("ServicePickerModal.jsx")).toMatch(/v1\.listServices/);
    expect(read("PlanogramSection.jsx")).toMatch(/v1\.getPlanogramProgress/);
    for (const f of ["OnTheWayModal.jsx", "DocumentShareModal.jsx", "ServicePickerModal.jsx", "PlanogramSection.jsx"]) {
      expect(read(f)).not.toMatch(/["'`]\/api\//);
    }
  });
});
