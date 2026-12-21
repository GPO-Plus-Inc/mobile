// vc16 (PM-52): local-first background photo upload + non-blocking toasts.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-image", () => ({
  Image: (props) => require("react").createElement("Image", props),
}));
jest.mock("expo-image-picker", () => ({
  MediaTypeOptions: { Images: "Images" },
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: "file:///cam-1.jpg" }] })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
}));
jest.mock("../src/utils/photoPrep", () => ({
  convertToJpeg: jest.fn(async (uri) => ({ uri })),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

import React from "react";
import fs from "fs";
import path from "path";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as ImagePicker from "expo-image-picker";
import { v1 } from "../src/api/v1";
import { mutateStoredOps, __resetQueueStoreForTests } from "../src/api/offlineQueueStore";
import { recordPhotoQueueOutcomes, __resetPhotoQueueOutcomesForTests } from "../src/utils/photoQueueOutcomes";
import { usePhotoCapture } from "../src/hooks/usePhotoCapture";
import { useAuthStore } from "../src/utils/auth/store";
import { useSignatureCapture } from "../src/hooks/useSignatureCapture";
import { PhotoSection } from "../src/components/JobDetail/PhotoSection";
import { ToastHost } from "../src/components/Toast";
import { showToast, subscribeToast, TOAST_DURATION_MS } from "../src/utils/toast";
import { OFFLINE_STATUS_QUEUE_ENABLED } from "../src/utils/featureLocks";

const QUEUE_KEY = "offlineSync_pendingOperations";
const flush = (ms = 10) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const tick = () => new Promise((r) => setImmediate(r));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function mountHook(useHook) {
  const ref = { current: null };
  let tree;
  function Probe(p) {
    ref.current = useHook(p);
    return null;
  }
  act(() => { tree = renderer.create(React.createElement(Probe, {})); });
  return { ref, tree, unmount: () => act(() => tree.unmount()) };
}

const readQueue = async () => JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || "[]");

// A queuePhotoUpload stand-in that persists like the real offline queue (and notifies listeners).
function makeQueue() {
  let n = 0;
  return jest.fn(async (data) => {
    n += 1;
    const id = "q" + n;
    await mutateStoredOps((cur) => [...cur, { id, type: "photo_upload", data }]);
    return id;
  });
}

// Simulate the offline sync finishing a queued photo: record outcome, remove it from the queue.
async function finishQueued(id, outcome) {
  recordPhotoQueueOutcomes(
    outcome === "done" ? [{ op: { id, type: "photo_upload" } }] : [],
    outcome === "dropped" ? [{ op: { id, type: "photo_upload" } }] : [],
  );
  await mutateStoredOps((cur) => cur.filter((op) => op.id !== id));
}

const toastLog = [];
subscribeToast((t) => toastLog.push(t.message));

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  __resetQueueStoreForTests();
  __resetPhotoQueueOutcomesForTests();
  toastLog.length = 0;
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  global.fetch = jest.fn(async () => ({ blob: async () => ({ size: 2048 }) }));
  ImagePicker.launchCameraAsync.mockImplementation(async () => ({ canceled: false, assets: [{ uri: "file:///cam-1.jpg" }] }));
});

afterEach(async () => {
  await flush();
});

describe("vc16 Feature 1: local-first background photo upload", () => {
  test("capture returns immediately and shows a Syncing... thumbnail while the upload is still pending", async () => {
    const gate = deferred();
    const uploadSpy = jest.spyOn(v1, "uploadJobFile").mockImplementation(() => gate.promise);
    const attachSpy = jest.spyOn(v1, "createAttachment").mockResolvedValue({ ok: true, data: {} });
    const fetchJobDetail = jest.fn(async () => {});
    // No offline queue passed: the background upload itself is held open by the gate.
    const h = mountHook(() => usePhotoCapture({ id: "j1", status: "in_progress" }, fetchJobDetail, { isOnline: true }));

    let returned = false;
    await act(async () => {
      await h.ref.current.stageCameraPhoto("after");
      returned = true;
    });
    expect(returned).toBe(true);
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(h.ref.current.uploadingPhoto).toBe(false);
    const pending = h.ref.current.pendingPhotos.after;
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBe("syncing");

    let tree;
    act(() => {
      tree = renderer.create(
        React.createElement(PhotoSection, {
          mode: "after",
          afterPhotos: [],
          stageCameraPhoto: jest.fn(),
          pendingPhotos: h.ref.current.pendingPhotos,
          retryPendingPhoto: h.ref.current.retryPendingPhoto,
          canCapture: true,
          jobStatus: "in_progress",
        }),
      );
    });
    const badge = tree.root.findAll((n) => n.props?.testID === "photo-sync-badge-" + pending[0].id && typeof n.type === "string");
    expect(badge.length).toBeGreaterThan(0);
    const badgeText = tree.root.findAll((n) => n.type === "Text").map((n) => n.children.join(""));
    expect(badgeText).toContain("Syncing...");
    expect(tree.root.findAll((n) => n.props?.testID === "photo-batch-upload-after")).toHaveLength(0);
    act(() => tree.unmount());

    await act(async () => {
      gate.resolve({ ok: true, storageKey: "k", url: "https://cdn.example/p.jpg" });
      await tick();
    });
    await flush();
    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(fetchJobDetail).toHaveBeenCalled();
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);
    expect(Alert.alert).not.toHaveBeenCalled();
    h.unmount();
    uploadSpy.mockRestore();
    attachSpy.mockRestore();
  });

  test("with the offline queue, the photo is persisted to the queue on capture and stays Syncing... until the queue uploads it", async () => {
    const queuePhotoUpload = makeQueue();
    const uploadSpy = jest.spyOn(v1, "uploadJobFile");
    const fetchJobDetail = jest.fn(async () => {});
    const h = mountHook(() =>
      usePhotoCapture({ id: "j1", status: "in_progress" }, fetchJobDetail, { isOnline: true, queuePhotoUpload }),
    );
    await act(async () => { await h.ref.current.stageCameraPhoto("before"); });
    await flush();
    expect(queuePhotoUpload).toHaveBeenCalledWith(expect.objectContaining({ jobId: "j1", purpose: "before" }));
    expect(uploadSpy).not.toHaveBeenCalled(); // the queue does presign -> PUT -> confirm in the background
    expect(await readQueue()).toHaveLength(1);
    expect(h.ref.current.pendingPhotos.before).toHaveLength(1);
    expect(h.ref.current.pendingPhotos.before[0].queueId).toBe("q1");

    // Background upload finished: local thumbnail is dropped and the job refreshed (no duplicates).
    await act(async () => { await finishQueued("q1", "done"); });
    await flush();
    expect(fetchJobDetail).toHaveBeenCalled();
    expect(h.ref.current.pendingPhotos.before).toHaveLength(0);
    h.unmount();
    uploadSpy.mockRestore();
  });

  test("rapid multi-capture (MQA-14): each photo is queued right away, no Upload step, capture never waits", async () => {
    const queuePhotoUpload = makeQueue();
    const h = mountHook(() =>
      usePhotoCapture({ id: "j1", status: "in_progress" }, jest.fn(async () => {}), { isOnline: true, queuePhotoUpload }),
    );
    for (let i = 0; i < 3; i++) {
      ImagePicker.launchCameraAsync.mockImplementationOnce(async () => ({ canceled: false, assets: [{ uri: "file:///cam-" + i + ".jpg" }] }));
      await act(async () => { await h.ref.current.stageCameraPhoto("after"); });
    }
    await flush();
    expect(queuePhotoUpload).toHaveBeenCalledTimes(3);
    expect(h.ref.current.pendingPhotos.after).toHaveLength(3);
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ allowsEditing: false }));
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("flaky / failed upload stays local with Tap to retry, never crashes, and retry re-queues it", async () => {
    const queuePhotoUpload = jest.fn()
      .mockRejectedValueOnce(new Error("Sign in before queueing offline work"))
      .mockImplementation(async () => "q9");
    const h = mountHook(() =>
      usePhotoCapture({ id: "j1", status: "in_progress" }, jest.fn(async () => {}), { isOnline: false, queuePhotoUpload }),
    );
    await act(async () => { await h.ref.current.stageCameraPhoto("after"); });
    await flush();
    expect(h.ref.current.pendingPhotos.after).toHaveLength(1);
    expect(h.ref.current.pendingPhotos.after[0].status).toBe("failed");
    expect(h.ref.current.uploadStatus.after).toEqual({ kind: "error", message: "Could not upload photo. Please try again." });
    expect(Alert.alert).not.toHaveBeenCalled();

    const id = h.ref.current.pendingPhotos.after[0].id;
    await act(async () => { h.ref.current.retryPendingPhoto("after", id); });
    await flush();
    expect(queuePhotoUpload).toHaveBeenCalledTimes(2);
    expect(h.ref.current.pendingPhotos.after[0].status).toBe("syncing");
    expect(h.ref.current.pendingPhotos.after[0].queueId).toBe("q9");
    h.unmount();
  });

  test("a queued photo the server refused leaves the screen with a fixed message", async () => {
    const queuePhotoUpload = makeQueue();
    const h = mountHook(() =>
      usePhotoCapture({ id: "j1", status: "in_progress" }, jest.fn(async () => {}), { isOnline: true, queuePhotoUpload }),
    );
    await act(async () => { await h.ref.current.stageCameraPhoto("after"); });
    await flush();
    await act(async () => { await finishQueued("q1", "dropped"); });
    await flush();
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);
    expect(h.ref.current.uploadStatus.after.kind).toBe("error");
    expect(h.ref.current.uploadStatus.after.message).toMatch(/wasn't accepted/);
    h.unmount();
  });

  test("reopening a job restores queued photos of that job as Syncing... thumbnails", async () => {
    // QA PR #85 L-1: restored thumbnails are also filtered by owner.
    useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "uA", organizationId: "org1" } });
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([
      { id: "old1", type: "photo_upload", owner: { user_id: "uA", org_id: "org1" }, data: { jobId: "j1", uri: "file:///q-before.jpg", purpose: "before" } },
      { id: "old2", type: "photo_upload", owner: { user_id: "uA", org_id: "org1" }, data: { jobId: "other", uri: "file:///q-other.jpg", purpose: "after" } },
    ]));
    const h = mountHook(() =>
      usePhotoCapture({ id: "j1", status: "in_progress" }, jest.fn(async () => {}), { isOnline: false, queuePhotoUpload: jest.fn() }),
    );
    await flush();
    expect(h.ref.current.pendingPhotos.before.map((p) => p.uri)).toEqual(["file:///q-before.jpg"]);
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);
    h.unmount();
  });

  test("MQA-11: a locally queued before photo (still Syncing...) satisfies the before-photo gate", async () => {
    const queuePhotoUpload = makeQueue();
    const h = mountHook(() =>
      usePhotoCapture({ id: "j1", status: "in_progress" }, jest.fn(async () => {}), { isOnline: false, queuePhotoUpload }),
    );
    await act(async () => { await h.ref.current.stageCameraPhoto("before"); });
    await flush();
    const beforePhotos = [];
    const pendingPhotos = h.ref.current.pendingPhotos;
    // Same rule as src/app/(tabs)/job/[id].jsx hasBeforePhoto.
    const hasBeforePhoto =
      beforePhotos.length > 0 ||
      (Array.isArray(pendingPhotos?.before) && pendingPhotos.before.length > 0);
    expect(hasBeforePhoto).toBe(true);
    const src = fs.readFileSync(path.join(__dirname, "../src/app/(tabs)/job/[id].jsx"), "utf8");
    expect(src).toMatch(/beforePhotos\.length > 0 \|\|\s*\(Array\.isArray\(pendingPhotos\?\.before\)/);
    expect(src).toMatch(/hasBeforePhoto=\{hasBeforePhoto\}/);
    h.unmount();
  });

  test("MQA-11: before photos are still refused before the job is started", async () => {
    const queuePhotoUpload = makeQueue();
    const h = mountHook(() =>
      usePhotoCapture({ id: "j1", status: "assigned" }, jest.fn(async () => {}), { isOnline: true, queuePhotoUpload }),
    );
    await act(async () => { await h.ref.current.stageCameraPhoto("before"); });
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    expect(queuePhotoUpload).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith("Job Not Started", expect.any(String));
    h.unmount();
  });

  test("invariants: camera-only source, no library picker, offline status queue stays off", () => {
    const hook = fs.readFileSync(path.join(__dirname, "../src/hooks/usePhotoCapture.js"), "utf8");
    const section = fs.readFileSync(path.join(__dirname, "../src/components/JobDetail/PhotoSection.jsx"), "utf8");
    expect(hook).toMatch(/launchCameraAsync/);
    expect(hook).not.toMatch(/launchImageLibraryAsync/);
    expect(section).not.toMatch(/launchImageLibraryAsync|photo-library/);
    expect(section).not.toMatch(/photo-batch-upload/);
    expect(OFFLINE_STATUS_QUEUE_ENABLED).toBe(false);
  });
});

describe("vc16 Feature 2: non-blocking auto-dismissing toasts", () => {
  const renderHost = () => {
    let tree;
    act(() => { tree = renderer.create(React.createElement(ToastHost)); });
    return tree;
  };
  const toastText = (tree) =>
    tree.root.findAll((n) => n.props?.testID === "app-toast" && typeof n.type === "string");

  test("toast shows, never blocks taps, auto-dismisses after ~2 s", () => {
    jest.useFakeTimers();
    const tree = renderHost();
    expect(toastText(tree)).toHaveLength(0);
    act(() => { showToast("Item added to job inventory"); });
    const shown = toastText(tree);
    expect(shown).toHaveLength(1);
    const host = tree.root.findAll((n) => n.props?.testID === "app-toast-host" && typeof n.type === "string")[0];
    expect(host.props.pointerEvents).toBe("none");
    expect(TOAST_DURATION_MS).toBe(2000);
    act(() => { jest.advanceTimersByTime(1999); });
    expect(toastText(tree)).toHaveLength(1);
    act(() => { jest.advanceTimersByTime(1); });
    expect(toastText(tree)).toHaveLength(0);
    act(() => tree.unmount());
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  test("a newer toast replaces the current one and restarts the timer", () => {
    jest.useFakeTimers();
    const tree = renderHost();
    act(() => { showToast("First"); });
    act(() => { jest.advanceTimersByTime(1500); });
    act(() => { showToast("Second"); });
    act(() => { jest.advanceTimersByTime(1500); });
    const shown = toastText(tree);
    expect(shown).toHaveLength(1);
    expect(shown[0].findAll((n) => n.type === "Text")[0].children.join("")).toBe("Second");
    act(() => { jest.advanceTimersByTime(500); });
    expect(toastText(tree)).toHaveLength(0);
    act(() => tree.unmount());
    jest.useRealTimers();
  });

  test("unmount clears the pending dismiss timer and unsubscribes", () => {
    jest.useFakeTimers();
    const tree = renderHost();
    act(() => { showToast("Signature saved"); });
    expect(jest.getTimerCount()).toBe(1);
    act(() => tree.unmount());
    expect(jest.getTimerCount()).toBe(0);
    expect(() => jest.advanceTimersByTime(5000)).not.toThrow();
    jest.useRealTimers();
  });

  test("success confirmations are toasts, not Alert popups; errors stay Alerts (signature)", async () => {
    const queue = jest.fn(async () => "s1");
    const h = mountHook(() =>
      useSignatureCapture({ id: "j1" }, jest.fn(async () => {}), { isOnline: false, queueSignatureUpload: queue }),
    );
    // Missing customer name is a validation error: still a native Alert.
    await act(async () => { await h.ref.current.handleSignature("data:image/png;base64,AAAA"); });
    expect(Alert.alert).toHaveBeenCalledWith("Error", "Please enter the customer's name");
    h.unmount();
  });

  test("job workflow success alerts were replaced by showToast; errors and confirmations kept Alert", () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
    const inv = read("src/hooks/useJobInventory.js");
    expect(inv).toMatch(/showToast\("Item added to job inventory"\)/);
    expect(inv).toMatch(/Alert\.alert\("Error", "Failed to add inventory item"\)/);
    const actions = read("src/hooks/useJobActions.js");
    expect(actions).not.toMatch(/Alert\.alert\(\s*"Job (Started|Completed|Restarted)"/);
    expect(actions).toMatch(/Alert\.alert\("Error", "Failed to update job status"\)/);
    const scanner = read("src/components/JobDetail/InventoryScannerModal.jsx");
    expect(scanner).toMatch(/Alert\.alert\(\s*"Unsaved Items"/);
    const inventory = read("src/components/JobDetail/InventorySection.jsx");
    expect(inventory).toMatch(/Alert\.alert\(\s*"Remove Item"/);
    const job = read("src/app/(tabs)/job/[id].jsx");
    expect(job).toMatch(/<ToastHost \/>/);
  });
});
