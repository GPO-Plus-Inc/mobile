const mockAlerts = [];
// Signature upload + sync fix (Dec 17 stage test, PRISM DRIVER TEST 1).
// Android cannot fetch() a data: URL ("Network request failed"), and RN 0.81 cannot build a PNG
// Blob from raw bytes, so signatures go through a cache file like photos go through their file.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

// In-memory expo-file-system/legacy.
const mockFiles = new Map();
const mockFsState = { writeFails: false };
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///data/user/0/app/cache/",
  documentDirectory: "file:///data/user/0/app/files/",
  EncodingType: { Base64: "base64" },
  makeDirectoryAsync: jest.fn(async () => {}),
  writeAsStringAsync: jest.fn(async (uri, contents) => {
    if (mockFsState.writeFails) throw new Error("ENOSPC");
    mockFiles.set(uri, contents);
  }),
  getInfoAsync: jest.fn(async (uri) => ({ exists: mockFiles.has(uri) })),
  deleteAsync: jest.fn(async (uri) => { mockFiles.delete(uri); }),
}));
jest.mock("../src/api/uploadPut", () => ({ putUpload: jest.fn(async () => ({ ok: true, status: 200, text: async () => "" })) }));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const ok = async () => ({ ok: true, status: 200, data: {} });
  return { ...actual, v1: {
    headMe: jest.fn(async () => ({ status: 200 })),
    getJob: jest.fn(async () => ({ ok: true, status: 200, data: { job: { id: "j1" }, checklist: [], attachments: [], signatures: [] } })),
    uploadJobFile: jest.fn(async () => ({ ok: true, url: "https://files.example.invalid/s.png", storageKey: "org/s.png" })),
    createSignature: jest.fn(async () => ({ ok: true, status: 201, data: { id: "sig1" } })),
    presignUpload: jest.fn(async () => ({ ok: true, status: 200, data: { upload_url: "https://s3.example.invalid/put", method: "PUT", headers: { "Content-Type": "image/png" }, file_url: "https://files.example.invalid/s.png", storage_key: "org/s.png" } })),
    createAttachment: jest.fn(ok), postLocationBatch: jest.fn(ok), createActivity: jest.fn(ok),
    putChecklist: jest.fn(ok), updatePlanogramCell: jest.fn(ok),
  } };
});


import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { subscribeToast } from "../src/utils/toast";

const toastLog = [];
subscribeToast((t) => toastLog.push(t.message));
import { putUpload } from "../src/api/uploadPut";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { v1 } from "../src/api/v1";
import { useSignatureCapture } from "../src/hooks/useSignatureCapture";
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { useJobDetail } from "../src/hooks/useJobDetail";
import { useAuthStore } from "../src/utils/auth/store";
import { queryClient } from "../src/utils/queryClient";
import { isNetworkError, SAVED_OFFLINE_MESSAGE } from "../src/utils/offlineCapture";
import { writeSignatureFile, LocalFileError, signatureDir } from "../src/utils/signatureFile";
import { processQueue, createOperation } from "../__fixtures__/ownedQueue";
import { __resetQueueStoreForTests } from "../src/api/offlineQueueStore";
import { __resetNetworkStateForTests } from "../src/utils/networkState";

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const DATA_URL = `data:image/png;base64,${PNG_B64}`;
const QUEUE_KEY = "offlineSync_pendingOperations";
const USER = { id: "uA", organizationId: "org1", role: "technician" };

// fetch(): local file:// reads work; data: URLs fail the way Android reports them.
const realFetch = global.fetch;
let fetchCalls;
function installFetch() {
  fetchCalls = [];
  global.fetch = jest.fn(async (uri) => {
    fetchCalls.push(String(uri));
    if (/^data:/i.test(String(uri))) throw new TypeError("Network request failed");
    if (String(uri).startsWith("file://")) {
      if (!mockFiles.has(String(uri))) throw new TypeError("Network request failed");
      const size = Buffer.from(mockFiles.get(String(uri)), "base64").length;
      return { ok: true, blob: async () => ({ size, type: "image/png", uri }) };
    }
    throw new TypeError("Network request failed");
  });
}

const stored = async () => JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || "[]");
const alertTexts = () => mockAlerts.map((a) => `${a[0]}|${a[1]}`);

let trees = [];
beforeEach(async () => {
  toastLog.length = 0;
  jest.clearAllMocks();
  mockFiles.clear();
  mockFsState.writeFails = false;
  mockAlerts.length = 0;
  await AsyncStorage.clear();
  queryClient.clear();
  __resetQueueStoreForTests();
  __resetNetworkStateForTests();
  installFetch();
  v1.headMe.mockImplementation(async () => ({ status: 200 }));
  jest.spyOn(Alert, "alert").mockImplementation((...a) => mockAlerts.push(a));
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: USER });
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "info").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  while (trees.length) { const t = trees.pop(); try { act(() => t && t.unmount()); } catch {} }
  global.fetch = realFetch;
  jest.restoreAllMocks();
});

function mount(hookFn) {
  const h = {};
  function H() { h.current = hookFn(); return null; }
  act(() => { trees.push(renderer.create(<H />)); });
  return h;
}
async function mountAsync(hookFn) {
  const h = {};
  function H() { h.current = hookFn(); return null; }
  await act(async () => { trees.push(renderer.create(<H />)); });
  return h;
}

function sigHook({ isOnline = true, queue = jest.fn(async () => "q1"), fetchJobDetail = jest.fn(async () => {}) } = {}) {
  const h = mount(() => useSignatureCapture({ id: "j1" }, fetchJobDetail, { isOnline, queueSignatureUpload: queue }));
  act(() => h.current.setCustomerName("Pat"));
  return { h, queue, fetchJobDetail };
}

describe("signature cache file", () => {
  test("writes the PNG base64 to a cache file and never calls fetch on the data URL", async () => {
    const f = await writeSignatureFile(DATA_URL);
    expect(f.uri.startsWith(signatureDir())).toBe(true);
    expect(mockFiles.get(f.uri)).toBe(PNG_B64);
    expect(FileSystem.writeAsStringAsync).toHaveBeenCalledWith(f.uri, PNG_B64, { encoding: "base64" });
    expect(fetchCalls).toEqual([]);
  });
  test("raw base64 from the pad is accepted; non-PNG is an invalid local error", async () => {
    const f = await writeSignatureFile(PNG_B64);
    expect(mockFiles.has(f.uri)).toBe(true);
    await expect(writeSignatureFile("data:image/jpeg;base64,/9j/4AAQ")).rejects.toMatchObject({ local: true, invalid: true });
  });
});

describe("online signature save", () => {
  test("uploads immediately from the cache file: presigned flow, storage_key confirm, no queue, no offline message", async () => {
    const { h, queue, fetchJobDetail } = sigHook();
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(fetchCalls.some((u) => u.startsWith("data:"))).toBe(false);
    expect(fetchCalls.some((u) => u.startsWith(signatureDir()))).toBe(true);
    expect(v1.uploadJobFile).toHaveBeenCalledWith("j1", expect.objectContaining({ contentType: "image/png", purpose: "signature" }));
    expect(v1.createSignature).toHaveBeenCalledWith("j1", { storage_key: "org/s.png", signer_name: "Pat" });
    expect(queue).not.toHaveBeenCalled();
    expect(alertTexts()).not.toContain("Success|Customer signature saved successfully!");
    expect(toastLog).toContain("Customer signature saved successfully!");
    expect(alertTexts().join("\n")).not.toContain(SAVED_OFFLINE_MESSAGE);
    // refreshed so the signature shows on the job / service report
    expect(fetchJobDetail).toHaveBeenCalled();
    // temp cache file removed after success
    expect(mockFiles.size).toBe(0);
  });

  test("three saves in a row while online leave nothing pending", async () => {
    const { h, queue } = sigHook();
    for (let i = 0; i < 3; i++) {
      act(() => h.current.setCustomerName("Pat"));
      await act(async () => { await h.current.handleSignature(DATA_URL); });
    }
    expect(v1.createSignature).toHaveBeenCalledTimes(3);
    expect(queue).not.toHaveBeenCalled();
  });

  test("real network failure on upload still queues and shows the offline message", async () => {
    v1.uploadJobFile.mockImplementationOnce(async () => { throw new TypeError("Network request failed"); });
    const { h, queue } = sigHook();
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(queue).toHaveBeenCalledWith(expect.objectContaining({ jobId: "j1", dataUrl: DATA_URL, signer_name: "Pat" }));
    expect(alertTexts()).not.toContain(`Signature saved|${SAVED_OFFLINE_MESSAGE}`);
    expect(toastLog).toContain("Signature saved. " + SAVED_OFFLINE_MESSAGE);
  });

  test("known offline (isOnline false) queues without trying the network", async () => {
    const { h, queue } = sigHook({ isOnline: false });
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(queue).toHaveBeenCalledTimes(1);
    expect(v1.uploadJobFile).not.toHaveBeenCalled();
  });

  test("server 4xx refusal is not queued as offline and shows fixed text, not the server message", async () => {
    v1.uploadJobFile.mockImplementationOnce(async () => ({ ok: false, status: 415, error: "Signatures must be PNG. raw" }));
    const { h, queue } = sigHook();
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(queue).not.toHaveBeenCalled();
    const t = alertTexts().join("\n");
    expect(t).not.toContain(SAVED_OFFLINE_MESSAGE);
    expect(t).not.toContain("raw");
    expect(t).toContain("The server didn't accept this signature");
  });

  test("confirm refused (409) is not queued and no raw server text", async () => {
    v1.createSignature.mockImplementationOnce(async () => ({ ok: false, status: 409, data: { error: "job closed server text" } }));
    const { h, queue } = sigHook();
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(queue).not.toHaveBeenCalled();
    expect(alertTexts().join("\n")).not.toContain("server text");
  });

  test("local file write failure is not reported as offline and is not queued", async () => {
    mockFsState.writeFails = true;
    const { h, queue } = sigHook();
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(queue).not.toHaveBeenCalled();
    const t = alertTexts().join("\n");
    expect(t).not.toContain(SAVED_OFFLINE_MESSAGE);
    expect(t).toContain("couldn't be saved on this phone");
  });

  test("invalid signature data is refused with fixed text", async () => {
    const { h, queue } = sigHook();
    await act(async () => { await h.current.handleSignature("data:image/png;base64,AAAA"); });
    expect(queue).not.toHaveBeenCalled();
    expect(v1.uploadJobFile).not.toHaveBeenCalled();
    expect(alertTexts().join("\n")).toContain("sign again");
  });
});

describe("false-offline classification", () => {
  test("network failures are offline", () => {
    expect(isNetworkError(new TypeError("Network request failed"))).toBe(true);
    expect(isNetworkError(Object.assign(new Error("Aborted"), { name: "AbortError" }))).toBe(true);
    expect(isNetworkError(new Error("timeout"))).toBe(true);
  });
  test("local, validation and HTTP errors are not offline", () => {
    expect(isNetworkError(new LocalFileError("x"))).toBe(false);
    expect(isNetworkError(new TypeError("undefined is not a function"))).toBe(false);
    expect(isNetworkError(new Error("The signature must be a PNG"))).toBe(false);
    expect(isNetworkError(Object.assign(new Error("Network request failed"), { status: 500 }))).toBe(false);
    expect(isNetworkError(null)).toBe(false);
  });
});

// ---- queue drain of legacy signature items ----
function drainDeps() {
  const { blobFromFileUri, writeSignatureFile: w, signatureFileExists, LocalFileError: L } = require("../src/utils/signatureFile");
  return {
    now: () => Date.now(),
    prepareSignature: async (data) => {
      if (data.uri && !/^data:/i.test(data.uri) && (await signatureFileExists(data.uri))) return data.uri;
      const raw = data.dataUrl || data.base64 || data.uri;
      if (!raw) throw new L("missing");
      const f = await w(raw);
      data.uri = f.uri;
      data.signatureFileOwned = true;
      return f.uri;
    },
    readBlob: async (data) => blobFromFileUri(data.uri),
    put: jest.fn(async () => ({ ok: true, status: 200 })),
  };
}

describe("queued signature drain", () => {
  const owner = { user_id: "uA", org_id: "org1" };
  test("legacy data: URL signature items upload from a cache file and clear", async () => {
    const ops = [1, 2, 3].map((n) => createOperation({ type: "signature_upload", data: { jobId: "j1", dataUrl: DATA_URL, signer_name: `P${n}` } }, Date.now(), owner));
    const deps = drainDeps();
    const r = await processQueue({ ops, api: v1, deps, session: owner });
    expect(r.done).toHaveLength(3);
    expect(r.remaining).toHaveLength(0);
    expect(fetchCalls.some((u) => u.startsWith("data:"))).toBe(false);
    expect(v1.presignUpload).toHaveBeenCalledWith("j1", expect.objectContaining({ contentType: "image/png", purpose: "signature" }), expect.anything());
    expect(deps.put).toHaveBeenCalledTimes(3);
    expect(v1.createSignature).toHaveBeenCalledTimes(3);
  });
  test("legacy raw base64 signature items also drain", async () => {
    const ops = [createOperation({ type: "signature_upload", data: { jobId: "j1", base64: PNG_B64 } }, Date.now(), owner)];
    const r = await processQueue({ ops, api: v1, deps: drainDeps(), session: owner });
    expect(r.done).toHaveLength(1);
  });
  test("an invalid queued signature is dropped as 422, not retried forever", async () => {
    const ops = [createOperation({ type: "signature_upload", data: { jobId: "j1", dataUrl: "data:image/png;base64,AAAA" } }, Date.now(), owner)];
    const r = await processQueue({ ops, api: v1, deps: drainDeps(), session: owner });
    expect(r.dropped).toHaveLength(1);
    expect(r.remaining).toHaveLength(0);
  });
  test("manual sync skips ordinary backoff but honors a 429 hold", async () => {
    const future = Date.now() + 60_000;
    const a = { ...createOperation({ type: "activity_log", data: { jobId: "j1", activityType: "note" } }, Date.now(), owner), nextAttemptAt: future };
    let r = await processQueue({ ops: [a], api: v1, deps: drainDeps(), session: owner });
    expect(r.remaining).toHaveLength(1);
    r = await processQueue({ ops: [a], api: v1, deps: drainDeps(), session: owner, ignoreBackoff: true });
    expect(r.done).toHaveLength(1);
    const b = { ...a, rateLimitedUntil: future };
    r = await processQueue({ ops: [b], api: v1, deps: drainDeps(), session: owner, ignoreBackoff: true });
    expect(r.remaining).toHaveLength(1);
  });
});

// ---- hook-level: stuck pending ops cleared by Sync Now, bidirectional ----
async function seedLegacySignatures(n = 3) {
  const owner = { user_id: "uA", org_id: "org1" };
  const ops = Array.from({ length: n }, (_, i) => ({
    ...createOperation({ type: "signature_upload", data: { jobId: "j1", dataUrl: DATA_URL, signer_name: `P${i}` } }, Date.now(), owner),
    nextAttemptAt: Date.now() + 120_000, // backed off after earlier failures
  }));
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(ops));
}

describe("Sync Now / Settings Sync Data: full bidirectional sync", () => {
  test("Sync Now drains 3 stuck legacy signature ops, pulls server state, pending count 0", async () => {
    await seedLegacySignatures(3);
    const h = await mountAsync(() => useOfflineSync());
    expect(h.current.pendingCount).toBe(3);
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    let result;
    await act(async () => { result = await h.current.forceSync(); });
    expect(await stored()).toHaveLength(0);
    expect(h.current.pendingCount).toBe(0);
    expect(v1.createSignature).toHaveBeenCalledTimes(3);
    expect(fetchCalls.some((u) => u.startsWith("data:"))).toBe(false);
    expect(invalidate).toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, pending: 0 });
    // uploaded signature cache files cleaned up after success
    expect([...mockFiles.keys()].filter((k) => k.includes("/signatures/"))).toHaveLength(0);
  });

  test("pull still happens when nothing is pending (addresses refresh)", async () => {
    const h = await mountAsync(() => useOfflineSync());
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    await act(async () => { await h.current.forceSync(); });
    expect(invalidate).toHaveBeenCalled();
  });

  test("offline: Sync Now reports offline and does not claim success", async () => {
    v1.headMe.mockImplementation(async () => ({ status: 503 }));
    const h = await mountAsync(() => useOfflineSync());
    let result;
    await act(async () => { result = await h.current.forceSync(); });
    expect(result).toMatchObject({ ok: false, offline: true });
  });

  test("a queued signature whose upload fails on the network stays pending (kept, not lost)", async () => {
    await seedLegacySignatures(1);
    v1.presignUpload.mockImplementationOnce(async () => { throw new TypeError("Network request failed"); });
    const h = await mountAsync(() => useOfflineSync());
    await act(async () => { await h.current.forceSync(); });
    expect(h.current.pendingCount).toBe(1);
  });
});

describe("job detail / service report refresh", () => {
  test("a saved signature refreshes the mounted job detail so the signature shows", async () => {
    const d = await mountAsync(() => useJobDetail("j1"));
    expect(d.current.signatures).toEqual([]);
    v1.getJob.mockImplementation(async () => ({ ok: true, status: 200, data: { job: { id: "j1" }, checklist: [], attachments: [], signatures: [{ id: "sig1", signer_name: "Pat", signature_url: "https://files.example.invalid/s.png", signed_at: "2026-12-17T00:00:00Z" }] } }));
    const { h } = sigHook();
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(d.current.signatures).toHaveLength(1);
    expect(d.current.signatures[0].signature_url).toBe("https://files.example.invalid/s.png");
  });

  test("Sync Now reloads the mounted job detail from the server", async () => {
    const d = await mountAsync(() => useJobDetail("j1"));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const before = v1.getJob.mock.calls.length;
    const h = await mountAsync(() => useOfflineSync());
    await act(async () => { res = await h.current.forceSync(); });
    expect(v1.getJob.mock.calls.length).toBeGreaterThan(before);
    void d;
  });
});

// ---- r2: QA M-3, QA L-1, Security L-1 ----
describe("r2 M-3: presign network failure", () => {
  test("uploadJobFile marks a thrown presign network failure as network (status 0)", async () => {
    const { createV1Api } = jest.requireActual("../src/api/v1");
    const api = createV1Api(async () => { throw new TypeError("Network request failed"); });
    const r = await api.uploadJobFile("j1", { blob: { size: 70 }, contentType: "image/png", purpose: "signature" }, jest.fn());
    expect(r).toMatchObject({ ok: false, status: 0, network: true });
  });
  test("uploadJobFile passes a 4xx presign refusal through with its status, not network", async () => {
    const { createV1Api } = jest.requireActual("../src/api/v1");
    const api = createV1Api(async () => ({ ok: false, status: 415, text: async () => JSON.stringify({ error: "no" }), headers: { get: () => null } }));
    const r = await api.uploadJobFile("j1", { blob: { size: 70 }, contentType: "image/png", purpose: "signature" }, jest.fn());
    expect(r.ok).toBe(false);
    expect(r.network).toBeUndefined();
  });
  test("presign network failure while saving a signature queues it offline, no server-rejection message", async () => {
    v1.uploadJobFile.mockImplementationOnce(async () => ({ ok: false, status: 0, network: true, error: "Upload was refused" }));
    const { h, queue } = sigHook();
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(queue).toHaveBeenCalledWith(expect.objectContaining({ jobId: "j1", dataUrl: DATA_URL }));
    const t = alertTexts().join("\n");
    // vc16: the offline-saved confirmation is a non-blocking toast now.
    expect(toastLog.join("\n")).toContain(SAVED_OFFLINE_MESSAGE);
    expect(t).not.toContain("The server didn't accept this signature");
  });
  test("a presign 4xx refusal is still reported as rejected and not queued", async () => {
    v1.uploadJobFile.mockImplementationOnce(async () => ({ ok: false, status: 415, error: "x" }));
    const { h, queue } = sigHook();
    await act(async () => { await h.current.handleSignature(DATA_URL); });
    expect(queue).not.toHaveBeenCalled();
    expect(alertTexts().join("\n")).toContain("The server didn't accept this signature");
  });
});

describe("r2 QA L-1: unrecoverable queued signature is dropped", () => {
  test("queued signature with only a missing cache file and no data URL is dropped, pending 0", async () => {
    const owner = { user_id: "uA", org_id: "org1" };
    const op = { ...createOperation({ type: "signature_upload", data: { jobId: "j1", uri: `${signatureDir()}signature-gone.png`, signatureFileOwned: true } }, Date.now(), owner) };
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([op]));
    const h = await mountAsync(() => useOfflineSync());
    await act(async () => { await h.current.forceSync(); });
    expect(await stored()).toHaveLength(0);
    expect(h.current.pendingCount).toBe(0);
    expect(v1.presignUpload).not.toHaveBeenCalled();
    expect(h.current.syncIssues.length).toBeGreaterThan(0);
  });
});

describe("r2 Security L-1: signature cache cleanup", () => {
  test("a failed write removes the partial file", async () => {
    const { writeSignatureFile } = require("../src/utils/signatureFile");
    FileSystem.writeAsStringAsync.mockImplementationOnce(async (uri) => { mockFiles.set(uri, "partial"); throw new Error("ENOSPC"); });
    await expect(writeSignatureFile(DATA_URL)).rejects.toMatchObject({ local: true });
    expect(mockFiles.size).toBe(0);
    expect(FileSystem.deleteAsync).toHaveBeenCalled();
  });
  test("deleteQueuedFiles removes the whole signatures cache folder even with an empty queue", async () => {
    const { deleteQueuedFiles } = require("../src/utils/wipeLocalData");
    await deleteQueuedFiles();
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(signatureDir(), { idempotent: true });
  });
});
