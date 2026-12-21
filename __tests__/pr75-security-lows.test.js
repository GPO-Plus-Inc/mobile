// Security pre-PROD Low follow-ups from PR #75 (mobile/mqa-job-flow-photos-report):
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
// L-1 downloaded service report PDFs wiped on sign-out / account deletion,
// L-2 staged photo batch bound to its job + cached photo files cleaned up,
// L-3 staged batch upload hidden/blocked on a closed job.
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";

jest.mock("expo-image", () => ({
  Image: (props) => require("react").createElement("Image", props),
}));
jest.mock("expo-image-picker", () => ({
  MediaTypeOptions: { Images: "Images" },
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: "file:///cache/ImagePicker/cam-1.jpg" }] })),
  launchImageLibraryAsync: jest.fn(async () => ({
    canceled: false,
    assets: [{ uri: "file:///cache/ImagePicker/lib-1.jpg" }, { uri: "file:///cache/ImagePicker/lib-2.jpg" }],
  })),
}));
jest.mock("../src/utils/photoPrep", () => ({
  convertToJpeg: jest.fn(async (uri) => ({ uri: uri.replace("/ImagePicker/", "/ImageManipulator/").replace(/\.jpg$/, ".jpeg") })),
}));

const mockFs = {
  dirs: new Set(),
  files: new Set(),
  listings: {},
};
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  deleteAsync: jest.fn(async (uri) => {
    mockFs.files.delete(uri);
    mockFs.dirs.delete(uri);
  }),
  makeDirectoryAsync: jest.fn(async (uri) => {
    mockFs.dirs.add(uri);
  }),
  getInfoAsync: jest.fn(async (uri) => ({ exists: mockFs.dirs.has(uri) || mockFs.files.has(uri) })),
  readDirectoryAsync: jest.fn(async (uri) => mockFs.listings[uri] || []),
  downloadAsync: jest.fn(async (url, dest) => {
    mockFs.files.add(dest);
    return { status: 200, uri: dest };
  }),
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import * as ImagePicker from "expo-image-picker";
import { v1 } from "../src/api/v1";
import {
  usePhotoCapture,
  deleteStagedPhotoFiles,
} from "../src/hooks/usePhotoCapture";
import { PhotoSection } from "../src/components/JobDetail/PhotoSection";
import {
  downloadServiceReportPdf,
  deleteServiceReportCacheFiles,
} from "../src/utils/openPdf";
import { wipeLocalData, deleteQueuedFiles } from "../src/utils/wipeLocalData";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";

const CACHE = "file:///cache/";
const DOCS = "file:///docs/";
const QUEUE_KEY = "offlineSync_pendingOperations";
const PROD = "https://api.prismplus.ai";
const SAFE_PDF_URL = "https://api.prismplus.ai/v1/documents/pdf/tok_abc123";

const deleted = () => FileSystem.deleteAsync.mock.calls.map((c) => c[0]);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

function harness(useHook) {
  const ref = { current: null };
  let props = {};
  function Probe(p) {
    ref.current = useHook(p);
    return null;
  }
  let tree;
  act(() => {
    tree = renderer.create(React.createElement(Probe, props));
  });
  return {
    ref,
    rerender: (p) => act(() => tree.update(React.createElement(Probe, p))),
    unmount: () => act(() => tree.unmount()),
  };
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockFs.dirs = new Set();
  mockFs.files = new Set();
  mockFs.listings = {};
  await AsyncStorage.clear();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  global.fetch = jest.fn(async () => ({ blob: async () => ({ size: 2048 }) }));
});

describe("L-1: downloaded service report PDFs are removed on sign-out / account deletion", () => {
  const prevBase = process.env.EXPO_PUBLIC_API_BASE_URL;
  beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = PROD; });
  afterAll(() => { if (prevBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = prevBase; });

  const list = async () => ({ ok: true, data: { reports: [{ id: "r1", report_number: "SR-99", pdf_url: SAFE_PDF_URL }] } });

  test("download stores the PDF in the dedicated <cache>/service-reports/ folder", async () => {
    const openDownloaded = jest.fn(async () => {});
    const res = await downloadServiceReportPdf({ list, openDownloaded });
    expect(res).toEqual({ ok: true, uri: `${CACHE}service-reports/service-report-SR-99.pdf` });
    expect(FileSystem.makeDirectoryAsync).toHaveBeenCalledWith(`${CACHE}service-reports/`, { intermediates: true });
    expect(FileSystem.downloadAsync).toHaveBeenCalledWith(SAFE_PDF_URL, `${CACHE}service-reports/service-report-SR-99.pdf`);
    expect(openDownloaded).toHaveBeenCalledWith(`${CACHE}service-reports/service-report-SR-99.pdf`, SAFE_PDF_URL);
  });

  test("a download that throws mid-way removes the partial file", async () => {
    FileSystem.downloadAsync.mockImplementationOnce(async (url, dest) => {
      mockFs.files.add(dest);
      throw new Error("Network request failed");
    });
    const res = await downloadServiceReportPdf({ list, openDownloaded: jest.fn() });
    expect(res.ok).toBe(false);
    expect(deleted()).toContain(`${CACHE}service-reports/service-report-SR-99.pdf`);
    expect(mockFs.files.has(`${CACHE}service-reports/service-report-SR-99.pdf`)).toBe(false);
  });

  test("deleteServiceReportCacheFiles removes the folder and legacy service-report-*.pdf files only", async () => {
    mockFs.dirs.add(`${CACHE}service-reports/`);
    mockFs.listings[CACHE] = ["service-report-SR-1.pdf", "service-report-latest.pdf", "service-reports", "ImageManipulator", "other.pdf", "service-report-x.pdf.exe"];
    mockFs.listings[DOCS] = ["service-report-D-2.pdf", "photos"];
    await deleteServiceReportCacheFiles(FileSystem);
    expect(deleted().sort()).toEqual([
      `${CACHE}service-reports/`,
      `${CACHE}service-report-SR-1.pdf`,
      `${CACHE}service-report-latest.pdf`,
      `${DOCS}service-report-D-2.pdf`,
    ].sort());
  });

  test("account-deletion wipe removes downloaded PDFs even when the offline queue is empty", async () => {
    mockFs.dirs.add(`${CACHE}service-reports/`);
    mockFs.listings[CACHE] = ["service-report-SR-7.pdf"];
    await wipeLocalData();
    expect(deleted()).toContain(`${CACHE}service-reports/`);
    expect(deleted()).toContain(`${CACHE}service-report-SR-7.pdf`);
    expect(deleted()).toContain(`${CACHE}signatures/`);
  });

  test("sign-out cleanup removes downloaded PDFs", async () => {
    mockFs.dirs.add(`${CACHE}service-reports/`);
    mockFs.listings[CACHE] = ["service-report-SR-8.pdf"];
    await clearUserDataOnSignOut();
    expect(deleted()).toContain(`${CACHE}service-reports/`);
    expect(deleted()).toContain(`${CACHE}service-report-SR-8.pdf`);
  });

  test("deleteQueuedFiles still succeeds when the PDF cleanup throws", async () => {
    FileSystem.getInfoAsync.mockRejectedValueOnce(new Error("EIO"));
    FileSystem.readDirectoryAsync.mockRejectedValue(new Error("EIO"));
    await expect(deleteQueuedFiles()).resolves.toBeUndefined();
    FileSystem.readDirectoryAsync.mockImplementation(async (uri) => mockFs.listings[uri] || []);
  });
});

describe("L-2: staged photo batch is bound to its job and cached files are cleaned up", () => {
  const cam = `${CACHE}ImagePicker/cam-1.jpg`;
  const lib1 = `${CACHE}ImagePicker/lib-1.jpg`;
  const lib2 = `${CACHE}ImagePicker/lib-2.jpg`;
  // MQA-25: the library picker is removed. Stage two photos with two live camera captures that
  // return the same URIs the former library mock returned, so the file-cleanup assertions are unchanged.
  const stageTwoAfterViaCamera = async (h) => {
    ImagePicker.launchCameraAsync
      .mockImplementationOnce(async () => ({ canceled: false, assets: [{ uri: lib1 }] }))
      .mockImplementationOnce(async () => ({ canceled: false, assets: [{ uri: lib2 }] }));
    await h.ref.current.stageCameraPhoto("after");
    await h.ref.current.stageCameraPhoto("after");
  };

  function mount(job, offline = { isOnline: true }) {
    let current = { job, fetch: jest.fn(async () => {}), offline };
    const h = harness((p) => usePhotoCapture(p.job, p.fetch, p.offline));
    h.rerender(current);
    h.setJob = (job2) => {
      current = { ...current, job: job2 };
      h.rerender(current);
    };
    return h;
  }

  test("deleteStagedPhotoFiles only deletes app-owned cache files not referenced by the offline queue", async () => {
    await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify([{ id: "q1", type: "photo_upload", data: { jobId: "j1", uri: `${CACHE}ImageManipulator/queued.jpeg` } }]));
    const n = await deleteStagedPhotoFiles([
      `${CACHE}ImagePicker/a.jpg`,
      `${CACHE}ImageManipulator/queued.jpeg`,
      "content://media/external/images/media/42",
      "file:///storage/emulated/0/DCIM/Camera/IMG_1.jpg",
      `${CACHE}../evil.jpg`,
      "file:///cache-evil/x.jpg",
    ]);
    expect(n).toBe(1);
    expect(deleted()).toEqual([`${CACHE}ImagePicker/a.jpg`]);
  });

  test("deleteStagedPhotoFiles deletes nothing when the queue cannot be read", async () => {
    await AsyncStorage.setItem(QUEUE_KEY, "{not json");
    expect(await deleteStagedPhotoFiles([`${CACHE}ImagePicker/a.jpg`])).toBe(0);
    expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
  });

  test("changing job.id clears the staged batch and deletes its cached files", async () => {
    jest.spyOn(v1, "uploadJobFile").mockResolvedValue({ ok: true, storageKey: "k", url: "https://cdn.example/p.jpg" });
    jest.spyOn(v1, "createAttachment").mockResolvedValue({ ok: true, data: {} });
    const h = mount({ id: "jobA", status: "in_progress" });
    await act(async () => {
      await h.ref.current.stageCameraPhoto("before");
      await stageTwoAfterViaCamera(h);
    });
    // vc16: each capture uploads in the background right away (no queue passed here), so nothing
    // stays staged; the uploaded photos' cached files are cleaned up as they finish.
    expect(h.ref.current.pendingPhotos.before).toHaveLength(0);
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);

    h.setJob({ id: "jobB", status: "in_progress" });
    await flush();
    expect(h.ref.current.pendingPhotos).toEqual({ before: [], after: [] });
    // vc16: uploaded photos also release their compressed JPEG copies.
    expect([...new Set(deleted())].sort()).toEqual([
      cam, lib1, lib2,
      ...[cam, lib1, lib2].map((u) => u.replace("/ImagePicker/", "/ImageManipulator/").replace(/\.jpg$/, ".jpeg")),
    ].sort());

    // Photos staged afterwards belong to job B and upload to job B only.
    const uploadSpy = jest.spyOn(v1, "uploadJobFile").mockResolvedValue({ ok: true, storageKey: "k", url: "https://cdn.example/p.jpg" });
    jest.spyOn(v1, "createAttachment").mockResolvedValue({ ok: true, data: {} });
    await act(async () => { await h.ref.current.stageCameraPhoto("after"); });
    await flush();
    expect(uploadSpy.mock.calls[uploadSpy.mock.calls.length - 1][0]).toBe("jobB");
    expect(uploadSpy.mock.calls.filter((c) => c[0] === "jobB")).toHaveLength(1);
    h.unmount();
  });

  test("a batch staged on job A is never uploaded to job B even before the clearing effect runs", async () => {
    const uploadSpy = jest.spyOn(v1, "uploadJobFile").mockResolvedValue({ ok: true, storageKey: "k", url: "https://cdn.example/p.jpg" });
    const h = mount({ id: "jobA", status: "in_progress" });
    await act(async () => { await h.ref.current.stageCameraPhoto("after"); });
    const staleUpload = h.ref.current.uploadPendingPhotos;
    // vc16: the capture already uploaded in the background, to job A only.
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy.mock.calls[0][0]).toBe("jobA");
    h.setJob({ id: "jobB", status: "in_progress" });
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);
    await act(async () => { await staleUpload("after"); });
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy.mock.calls.every((c) => c[0] === "jobA")).toBe(true);
    h.unmount();
  });

  test("picker results that arrive after the job changed are discarded, not staged", async () => {
    const h = mount({ id: "jobA", status: "in_progress" });
    let resolvePick;
    ImagePicker.launchCameraAsync.mockImplementationOnce(() => new Promise((r) => { resolvePick = r; }));
    let p;
    act(() => { p = h.ref.current.stageCameraPhoto("after"); });
    await flush();
    h.setJob({ id: "jobB", status: "in_progress" });
    await act(async () => {
      resolvePick({ canceled: false, assets: [{ uri: cam }] });
      await p;
    });
    await flush();
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);
    expect(deleted()).toContain(cam);
    h.unmount();
  });

  test("removing a staged photo deletes its cached file", async () => {
    // vc16: photos upload in the background on capture; only a photo whose upload failed stays
    // local (Tap to retry) and can be removed.
    jest.spyOn(v1, "uploadJobFile").mockResolvedValue({ ok: false, status: 500 });
    const h = mount({ id: "jobA", status: "in_progress" });
    await act(async () => { await stageTwoAfterViaCamera(h); });
    const id = h.ref.current.pendingPhotos.after[0].id;
    await act(async () => { h.ref.current.removePendingPhoto("after", id); });
    await flush();
    expect(h.ref.current.pendingPhotos.after).toHaveLength(1);
    expect(deleted()).toEqual([lib1]);
    h.unmount();
  });

  test("after a successful batch upload the staged and compressed cache files are deleted", async () => {
    jest.spyOn(v1, "uploadJobFile").mockResolvedValue({ ok: true, storageKey: "k", url: "https://cdn.example/p.jpg" });
    jest.spyOn(v1, "createAttachment").mockResolvedValue({ ok: true, data: {} });
    const h = mount({ id: "jobA", status: "in_progress" });
    await act(async () => { await stageTwoAfterViaCamera(h); });
    await act(async () => { await h.ref.current.uploadPendingPhotos("after"); });
    await flush();
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);
    expect([...new Set(deleted())].sort()).toEqual([
      lib1, lib2,
      `${CACHE}ImageManipulator/lib-1.jpeg`, `${CACHE}ImageManipulator/lib-2.jpeg`,
    ].sort());
    h.unmount();
  });

  test("failed uploads stay staged and keep their files for retry", async () => {
    jest.spyOn(v1, "uploadJobFile").mockResolvedValue({ ok: false, status: 500 });
    const h = mount({ id: "jobA", status: "in_progress" });
    await act(async () => { await stageTwoAfterViaCamera(h); });
    await act(async () => { await h.ref.current.uploadPendingPhotos("after"); });
    await flush();
    expect(h.ref.current.pendingPhotos.after).toHaveLength(2);
    expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("offline-queued photos keep the file the queue replays from", async () => {
    const queuePhotoUpload = jest.fn(async ({ uri }) => {
      const raw = await AsyncStorage.getItem(QUEUE_KEY);
      const ops = raw ? JSON.parse(raw) : [];
      ops.push({ id: `q${ops.length}`, type: "photo_upload", data: { jobId: "jobA", uri } });
      await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(ops));
      return "id";
    });
    const h = mount({ id: "jobA", status: "in_progress" }, { isOnline: false, queuePhotoUpload });
    await act(async () => { await stageTwoAfterViaCamera(h); });
    await act(async () => { await h.ref.current.uploadPendingPhotos("after"); });
    await flush();
    expect(queuePhotoUpload).toHaveBeenCalledTimes(2);
    // vc16: queued photos stay visible as "Syncing..." thumbnails until the queue uploads them.
    expect(h.ref.current.pendingPhotos.after).toHaveLength(2);
    // Picker copies are removed; the compressed files referenced by the queue are kept.
    expect([...new Set(deleted())].sort()).toEqual([lib1, lib2].sort());
    expect(deleted()).not.toContain(`${CACHE}ImageManipulator/lib-1.jpeg`);
    expect(deleted()).not.toContain(`${CACHE}ImageManipulator/lib-2.jpeg`);
    h.unmount();
    await flush();
    expect(deleted()).not.toContain(`${CACHE}ImageManipulator/lib-1.jpeg`);
  });

  test("leaving the screen deletes files of staged photos that were never uploaded", async () => {
    const h = mount({ id: "jobA", status: "in_progress" });
    await act(async () => { await h.ref.current.stageCameraPhoto("before"); });
    expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
    h.unmount();
    await flush();
    expect(deleted()).toEqual([cam]);
  });
});

describe("L-3: staged batch upload is hidden and blocked on a closed job", () => {
  const pending = { before: [{ id: "p1", uri: "file:///a.jpg" }], after: [{ id: "p2", uri: "file:///b.jpg" }] };
  const renderSection = (jobStatus, canCapture = true) => {
    let tree;
    act(() => {
      tree = renderer.create(
        React.createElement(PhotoSection, {
          mode: "both",
          pendingPhotos: pending,
          stageCameraPhoto: jest.fn(),
          pickLibraryPhotos: jest.fn(),
          removePendingPhoto: jest.fn(),
          uploadPendingPhotos: jest.fn(),
          canCapture,
          jobStatus,
        }),
      );
    });
    return tree;
  };
  const strips = (tree) =>
    tree.root.findAll((n) => typeof n.props?.testID === "string" && /^photo-pending-(before|after)$/.test(n.props.testID) && typeof n.type === "string").length;

  test("open job shows the staged batch strips", () => {
    const t = renderSection("in_progress");
    expect(strips(t)).toBe(2);
    act(() => t.unmount());
  });

  test.each(["completed", "cancelled", "canceled", " Cancelled ", "CANCELED"])(
    "closed job (%s) hides the staged batch strips",
    (status) => {
      const t = renderSection(status);
      expect(strips(t)).toBe(0);
      act(() => t.unmount());
    },
  );

  test("user without photo capture permission does not see the staged batch strips", () => {
    const t = renderSection("in_progress", false);
    expect(strips(t)).toBe(0);
    act(() => t.unmount());
  });

  test.each(["completed", "cancelled", "canceled"])("uploadPendingPhotos refuses on a closed job (%s)", async (status) => {
    const uploadSpy = jest.spyOn(v1, "uploadJobFile").mockResolvedValue({ ok: true, storageKey: "k", url: "https://cdn.example/p.jpg" });
    const h = harness((p) => usePhotoCapture(p.job, p.fetch, { isOnline: true }));
    h.rerender({ job: { id: "j1", status: "in_progress" }, fetch: jest.fn(async () => {}) });
    await act(async () => { await h.ref.current.stageCameraPhoto("after"); });
    await flush();
    // vc16: the capture uploaded in the background while the job was open.
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    h.rerender({ job: { id: "j1", status }, fetch: jest.fn(async () => {}) });
    await act(async () => { await h.ref.current.uploadPendingPhotos("after"); });
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      await h.ref.current.stageCameraPhoto("after");
      await h.ref.current.stageCameraPhoto("before");
    });
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);
    expect(h.ref.current.pendingPhotos.before).toHaveLength(0);
    h.unmount();
  });
});

describe("QA PR #78 M-1: unmount cleanup leaves no timer and keeps StrictMode safety", () => {
  const cam = `${CACHE}ImagePicker/cam-1.jpg`;

  afterEach(async () => {
    // Flush the deferred unmount cleanup before the test (and the Jest environment) ends.
    await flush();
  });

  test("unmount cleanup schedules no setTimeout", async () => {
    const h = harness((p) => usePhotoCapture(p.job, p.fetch, { isOnline: true }));
    h.rerender({ job: { id: "jobA", status: "in_progress" }, fetch: jest.fn(async () => {}) });
    await act(async () => { await h.ref.current.stageCameraPhoto("before"); });
    const timeoutSpy = jest.spyOn(global, "setTimeout");
    h.unmount();
    const zeroTimers = timeoutSpy.mock.calls.filter((c) => !c[1]).length;
    timeoutSpy.mockRestore();
    expect(zeroTimers).toBe(0);
    await flush();
    // vc16: the photo uploaded in the background, so its cached files were already cleaned up.
    expect([...new Set(deleted())].sort()).toEqual([cam, cam.replace("/ImagePicker/", "/ImageManipulator/").replace(/\.jpg$/, ".jpeg")].sort());
  });

  test("StrictMode simulated remount keeps staged files; real unmount deletes them", async () => {
    const ref = { current: null };
    function Probe() {
      ref.current = usePhotoCapture({ id: "jobA", status: "in_progress" }, jest.fn(async () => {}), { isOnline: true });
      return null;
    }
    let tree;
    act(() => {
      tree = renderer.create(React.createElement(React.StrictMode, null, React.createElement(Probe)));
    });
    await act(async () => { await ref.current.stageCameraPhoto("before"); });
    await flush();
    // vc16: uploaded in the background right after capture.
    expect(ref.current.pendingPhotos.before).toHaveLength(0);
    act(() => tree.unmount());
    await flush();
    expect([...new Set(deleted())].sort()).toEqual([cam, cam.replace("/ImagePicker/", "/ImageManipulator/").replace(/\.jpg$/, ".jpeg")].sort());
  });
});
