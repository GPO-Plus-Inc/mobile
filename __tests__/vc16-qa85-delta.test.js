// QA PR #85 delta: M-1 (toast timers after tests), M-2 (staged photo files deleted after the queue
// finishes a photo), L-1 (restored queued thumbnails filtered by owner).
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

const mockFiles = new Set();
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  EncodingType: { Base64: "base64" },
  makeDirectoryAsync: jest.fn(async () => {}),
  writeAsStringAsync: jest.fn(async (uri) => { mockFiles.add(uri); }),
  getInfoAsync: jest.fn(async (uri) => ({ exists: mockFiles.has(uri) })),
  deleteAsync: jest.fn(async (uri) => { mockFiles.delete(uri); }),
}));
jest.mock("expo-image", () => ({ Image: (props) => require("react").createElement("Image", props) }));
jest.mock("expo-image-picker", () => ({
  MediaTypeOptions: { Images: "Images" },
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: "file:///cache/ImagePicker/cam.jpg" }] })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
}));
jest.mock("../src/utils/photoPrep", () => ({ convertToJpeg: jest.fn(async (uri) => ({ uri })) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn() }));
jest.mock("../src/api/uploadPut", () => ({ putUpload: jest.fn(async () => ({ ok: true, status: 200, text: async () => "" })) }));
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const ok = async () => ({ ok: true, status: 200, data: {} });
  return { ...actual, v1: {
    headMe: jest.fn(async () => ({ status: 200 })),
    getJob: jest.fn(async () => ({ ok: true, status: 200, data: { job: { id: "j1" }, checklist: [], attachments: [], signatures: [] } })),
    presignUpload: jest.fn(async () => ({ ok: true, status: 200, data: { upload_url: "https://s3.example.invalid/put", method: "PUT", headers: { "Content-Type": "image/jpeg" }, file_url: "https://files.example.invalid/p.jpg", storage_key: "org/p.jpg" } })),
    createAttachment: jest.fn(ok), uploadJobFile: jest.fn(ok), createSignature: jest.fn(ok),
    postLocationBatch: jest.fn(ok), createActivity: jest.fn(ok), putChecklist: jest.fn(ok), updatePlanogramCell: jest.fn(ok),
  } };
});

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { putUpload } from "../src/api/uploadPut";
import { v1 } from "../src/api/v1";
import { createOperation } from "../src/api/offlineQueue";
import { __resetQueueStoreForTests } from "../src/api/offlineQueueStore";
import { __resetNetworkStateForTests } from "../src/utils/networkState";
import { useAuthStore } from "../src/utils/auth/store";
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { usePhotoCapture } from "../src/hooks/usePhotoCapture";
import { ToastHost, cancelPendingToastTimers } from "../src/components/Toast";
import { showToast } from "../src/utils/toast";

const QUEUE_KEY = "offlineSync_pendingOperations";
const USER_A = { id: "uA", organizationId: "org1", role: "technician" };
const OWNER_A = { user_id: "uA", org_id: "org1" };
const OWNER_B = { user_id: "uB", org_id: "org1" };
const PHOTO = "file:///cache/ImageManipulator/queued-photo.jpeg";
const PHOTO2 = "file:///cache/ImageManipulator/queued-photo-2.jpeg";

const realFetch = global.fetch;
let trees = [];

beforeEach(async () => {
  jest.clearAllMocks();
  mockFiles.clear();
  await AsyncStorage.clear();
  __resetQueueStoreForTests();
  __resetNetworkStateForTests();
  global.fetch = jest.fn(async (uri) => {
    if (String(uri).startsWith("file://")) return { ok: true, blob: async () => ({ size: 1000, type: "image/jpeg" }) };
    throw new TypeError("Network request failed");
  });
  v1.headMe.mockImplementation(async () => ({ status: 200 }));
  v1.presignUpload.mockImplementation(async () => ({ ok: true, status: 200, data: { upload_url: "https://s3.example.invalid/put", method: "PUT", headers: { "Content-Type": "image/jpeg" }, file_url: "https://files.example.invalid/p.jpg", storage_key: "org/p.jpg" } }));
  putUpload.mockImplementation(async () => ({ ok: true, status: 200, text: async () => "" }));
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: USER_A });
});
afterEach(() => {
  while (trees.length) { const t = trees.pop(); try { act(() => t && t.unmount()); } catch {} }
  global.fetch = realFetch;
  jest.restoreAllMocks();
});

function mountHook(hookFn) {
  const h = { renders: 0 };
  function H() { h.current = hookFn(); h.renders += 1; return null; }
  act(() => { h.tree = renderer.create(<H />); });
  trees.push(h.tree);
  h.unmount = () => act(() => h.tree.unmount());
  return h;
}
const flush = async (n = 12) => {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const stored = async () => JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || "[]");
const deleted = () => FileSystem.deleteAsync.mock.calls.map((c) => c[0]);
const photoOp = (id, uri, owner = OWNER_A, extra = {}) => ({
  ...createOperation({ type: "photo_upload", data: { jobId: "j1", uri, contentType: "image/jpeg", caption: "before photo", purpose: "before" } }, Date.now(), owner),
  id,
  ...extra,
});

describe("M-2: staged photo files are deleted once the queue finishes a photo", () => {
  test("successful upload deletes the staged JPEG", async () => {
    mockFiles.add(PHOTO);
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([photoOp("p1", PHOTO)]));
    const h = mountHook(() => useOfflineSync());
    await flush();
    await act(async () => { await h.current.forceSync(); });
    await flush();
    expect(await stored()).toHaveLength(0);
    expect(v1.createAttachment).toHaveBeenCalled();
    expect(deleted()).toContain(PHOTO);
    expect(mockFiles.has(PHOTO)).toBe(false);
  });

  test("terminal rejection (422) deletes the staged JPEG", async () => {
    mockFiles.add(PHOTO);
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([photoOp("p1", PHOTO)]));
    v1.presignUpload.mockImplementation(async () => ({ ok: false, status: 422, data: { error: "nope" } }));
    const h = mountHook(() => useOfflineSync());
    await flush();
    await act(async () => { await h.current.forceSync(); });
    await flush();
    expect(await stored()).toHaveLength(0);
    expect(deleted()).toContain(PHOTO);
  });

  test("retryable transient failure (network) keeps the staged JPEG queued", async () => {
    mockFiles.add(PHOTO);
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([photoOp("p1", PHOTO)]));
    putUpload.mockImplementation(async () => { throw new TypeError("Network request failed"); });
    const h = mountHook(() => useOfflineSync());
    await flush();
    await act(async () => { await h.current.forceSync(); });
    await flush();
    expect((await stored()).map((o) => o.id)).toEqual(["p1"]);
    expect(deleted()).not.toContain(PHOTO);
    expect(mockFiles.has(PHOTO)).toBe(true);
  });

  test("retryable server error (503) keeps the staged JPEG queued", async () => {
    mockFiles.add(PHOTO);
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([photoOp("p1", PHOTO)]));
    v1.presignUpload.mockImplementation(async () => ({ ok: false, status: 503, data: {} }));
    const h = mountHook(() => useOfflineSync());
    await flush();
    await act(async () => { await h.current.forceSync(); });
    await flush();
    expect((await stored()).map((o) => o.id)).toEqual(["p1"]);
    expect(deleted()).not.toContain(PHOTO);
  });

  test("a finished photo never deletes a file another queued op still references, or a non-app file", async () => {
    const gallery = "file:///storage/emulated/0/DCIM/Camera/IMG_9.jpg";
    mockFiles.add(PHOTO2);
    // p2 stays queued (backoff in the future) and shares its file with finished p1.
    const later = Date.now() + 10 * 60 * 1000;
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([
      photoOp("p1", PHOTO2),
      photoOp("p2", PHOTO2, OWNER_A, { nextAttemptAt: later }),
      photoOp("p3", gallery),
    ]));
    const h = mountHook(() => useOfflineSync());
    await flush();
    // Automatic replay (manual "Sync now" skips ordinary backoff).
    await act(async () => { await h.current.syncWhenOnline(); });
    await flush();
    const ids = (await stored()).map((o) => o.id).sort();
    expect(ids).toEqual(["p2"]);
    expect(deleted()).not.toContain(PHOTO2);
    expect(deleted()).not.toContain(gallery);
  });
});

describe("L-1: restored queued thumbnails are filtered by owner and job", () => {
  const seed = async () => {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([
      photoOp("mine", "file:///cache/mine.jpg", OWNER_A),
      photoOp("theirs", "file:///cache/theirs.jpg", OWNER_B),
      { id: "legacy", type: "photo_upload", data: { jobId: "j1", uri: "file:///cache/legacy.jpg", purpose: "before" } },
    ]));
  };
  const mountPhotos = () => mountHook(() =>
    usePhotoCapture({ id: "j1", status: "in_progress" }, jest.fn(async () => {}), { isOnline: false, queuePhotoUpload: jest.fn() }),
  );

  test("only the signed-in user's queued photos are restored", async () => {
    await seed();
    const h = mountPhotos();
    await flush();
    expect(h.current.pendingPhotos.before.map((p) => p.uri)).toEqual(["file:///cache/mine.jpg"]);
  });

  test("another user's queued photo is not restored for the next user and does not satisfy the before-photo gate", async () => {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([photoOp("theirs", "file:///cache/theirs.jpg", OWNER_B)]));
    const h = mountPhotos();
    await flush();
    expect(h.current.pendingPhotos.before).toHaveLength(0);
  });

  test("signed out: nothing is restored", async () => {
    useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
    await seed();
    const h = mountPhotos();
    await flush();
    expect(h.current.pendingPhotos.before).toHaveLength(0);
  });
});

describe("M-1: toast dismiss timers never fire after a test and never keep the process alive", () => {
  test("dismiss timer is unref()'d and is cancelled by cancelPendingToastTimers without unmounting", () => {
    jest.useFakeTimers();
    let tree;
    act(() => { tree = renderer.create(<ToastHost />); });
    trees.push(tree);
    act(() => { showToast("Job completed."); });
    const timers = jest.getTimerCount();
    expect(timers).toBeGreaterThanOrEqual(1);
    // Host stays mounted (as in suites that never unmount), yet the timer can be cancelled.
    act(() => { cancelPendingToastTimers(); });
    expect(jest.getTimerCount()).toBe(timers - 1);
    const before = tree.toJSON();
    expect(() => act(() => { jest.advanceTimersByTime(5000); })).not.toThrow();
    // Still showing: the cancelled timer never ran its dismiss.
    expect(JSON.stringify(before)).toContain("Job completed.");
    expect(JSON.stringify(tree.toJSON())).toContain("Job completed.");
    jest.useRealTimers();
  });

  test("a real dismiss timer does not hold the event loop (unref)", () => {
    let tree;
    act(() => { tree = renderer.create(<ToastHost />); });
    trees.push(tree);
    const spy = jest.spyOn(global, "setTimeout");
    act(() => { showToast("Signature saved"); });
    const timers = spy.mock.results.map((r) => r.value).filter((t) => t && typeof t.hasRef === "function");
    expect(timers.length).toBeGreaterThanOrEqual(1);
    expect(timers.every((t) => t.hasRef() === false)).toBe(true);
    act(() => tree.unmount());
  });
});
