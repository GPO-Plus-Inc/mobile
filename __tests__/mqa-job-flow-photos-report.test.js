import React from "react";
import fs from "fs";
import path from "path";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { subscribeToast } from "../src/utils/toast";

const toastLog = [];
subscribeToast((t) => toastLog.push(t.message));
const toastMessages = () => toastLog;
beforeEach(() => { toastLog.length = 0; });

jest.mock("expo-image", () => ({
  Image: (props) => require("react").createElement("Image", props),
}));
jest.mock("expo-image-picker", () => ({
  MediaTypeOptions: { Images: "Images" },
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({
    canceled: false,
    assets: [{ uri: "file:///cam-1.jpg" }],
  })),
  launchImageLibraryAsync: jest.fn(async () => ({
    canceled: false,
    assets: [{ uri: "file:///lib-1.jpg" }, { uri: "file:///lib-2.jpg" }],
  })),
}));
jest.mock("../src/utils/photoPrep", () => ({
  convertToJpeg: jest.fn(async (uri) => ({ uri })),
}));

import * as ImagePicker from "expo-image-picker";
import { v1 } from "../src/api/v1";
import {
  usePhotoCapture,
  isBeforePhotoAllowed,
  BEFORE_PHOTO_START_REQUIRED,
} from "../src/hooks/usePhotoCapture";
import { PhotoSection } from "../src/components/JobDetail/PhotoSection";
import { SendDocumentSection } from "../src/components/JobDetail/SendDocumentSection";
import {
  downloadServiceReportPdf,
  printServiceReportPdf,
  safeReportFileName,
  PDF_NOT_READY,
  PDF_BAD_LINK,
  PDF_LOAD_FAILED,
  PDF_DOWNLOAD_FAILED,
  PDF_PRINT_FAILED,
} from "../src/utils/openPdf";
import { getStatusActions } from "../src/utils/jobStatusActions";
import { useJobActions, startRefusalMessage } from "../src/hooks/useJobActions";
import { useJobInventory } from "../src/hooks/useJobInventory";
import { getRoleCapabilities } from "../src/utils/roleCapabilities";

const API_BASE = "https://stage-api.prismplus.ai/v1";
const SAFE_PDF_URL = "https://stage-api.prismplus.ai/v1/documents/pdf/tok_abc123";

function harness(useHook) {
  const ref = { current: null };
  function Probe() {
    ref.current = useHook();
    return null;
  }
  let tree;
  act(() => {
    tree = renderer.create(React.createElement(Probe));
  });
  return { ref, unmount: () => act(() => tree.unmount()) };
}

function countButtons(tree, testID) {
  return tree.root.findAll((n) => n.type === "View" && n.props?.testID === testID).length;
}

function renderEl(el) {
  let tree;
  act(() => {
    tree = renderer.create(el);
  });
  return tree;
}

describe("MQA-11: Before photo gated on job start", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });

  test("isBeforePhotoAllowed only allows in_progress when status is present", () => {
    expect(isBeforePhotoAllowed({ id: "j1", status: "in_progress" })).toBe(true);
    expect(isBeforePhotoAllowed({ id: "j1", status: "In_Progress" })).toBe(true);
    expect(isBeforePhotoAllowed({ id: "j1", status: "assigned" })).toBe(false);
    expect(isBeforePhotoAllowed({ id: "j1", status: "scheduled" })).toBe(false);
    expect(isBeforePhotoAllowed({ id: "j1", status: "pending" })).toBe(false);
    expect(isBeforePhotoAllowed({ id: "j1", status: "completed" })).toBe(false);
    expect(isBeforePhotoAllowed({ id: "j1" })).toBe(true);
  });

  test("PhotoSection hides before capture and shows fixed copy when job is not started", () => {
    for (const status of ["pending", "assigned", "scheduled"]) {
      const tree = renderEl(
        React.createElement(PhotoSection, {
          mode: "before",
          beforePhotos: [],
          afterPhotos: [],
          takePicture: jest.fn(),
          uploadingPhoto: false,
          canCapture: true,
          jobStatus: status,
        }),
      );
      expect(Array(countButtons(tree, "photo-capture"))).toHaveLength(0);
      const gate = tree.root.findByProps({ testID: "before-photo-start-gate" });
      expect(gate.props.children).toBe(BEFORE_PHOTO_START_REQUIRED);
      act(() => tree.unmount());
    }
  });

  test("PhotoSection enables before capture when job is in_progress", () => {
    const tree = renderEl(
      React.createElement(PhotoSection, {
        mode: "before",
        beforePhotos: [],
        afterPhotos: [],
        takePicture: jest.fn(),
        uploadingPhoto: false,
        canCapture: true,
        jobStatus: "in_progress",
      }),
    );
    expect(Array(countButtons(tree, "photo-capture"))).toHaveLength(1);
    expect(tree.root.findAllByProps({ testID: "before-photo-start-gate" })).toHaveLength(0);
    act(() => tree.unmount());
  });

  test("usePhotoCapture blocks camera before-photo capture when job is not started", async () => {
    const h = harness(() =>
      usePhotoCapture({ id: "j1", status: "assigned" }, jest.fn(), { isOnline: true }),
    );
    await act(async () => {
      await h.ref.current.stageCameraPhoto("before");
      await h.ref.current.takePicture("before");
    });
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith("Job Not Started", BEFORE_PHOTO_START_REQUIRED);
    h.unmount();
  });
});

describe("MQA-12 + MQA-19: Job detail step order", () => {
  test("job/[id].jsx renders Before -> Inventory -> NoInventory -> Signature -> After -> Checklist -> Notes -> ServiceReport -> ActivityTimeline (vc16: Checklist below After Photos)", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "..", "src/app/(tabs)/job/[id].jsx"),
      "utf8",
    );
    const idxBefore = src.indexOf('mode="before"');
    const idxInv = src.indexOf("<InventorySection");
    const idxNoInv = src.indexOf("<NoInventoryRequiredCheckbox");
    const idxChecklist = src.indexOf("<ChecklistSection");
    const idxSig = src.indexOf("<SignatureSection");
    const idxAfter = src.indexOf('mode="after"');
    const idxSendDoc = src.indexOf("<SendDocumentSection");
    const idxTimeline = src.indexOf("<ActivityTimeline");

    expect(idxBefore).toBeGreaterThan(-1);
    expect(idxInv).toBeGreaterThan(idxBefore);
    expect(idxNoInv).toBeGreaterThan(idxInv);
    expect(idxSig).toBeGreaterThan(idxNoInv);
    expect(idxAfter).toBeGreaterThan(idxSig);
    // vc16 (Bryan): Checklist moved below After Photos; bottom order After Photos -> Checklist -> Notes.
    const idxNotes = src.indexOf("<JobNotesSection");
    expect(idxNotes).toBeGreaterThan(-1);
    expect(idxChecklist).toBeGreaterThan(idxAfter);
    expect(idxNotes).toBeGreaterThan(idxChecklist);
    expect(idxSendDoc).toBeGreaterThan(idxNotes);
    expect(idxTimeline).toBeGreaterThan(idxSendDoc);
  });

  test("PhotoSection supports mode='before', mode='after', and default mode='both'", () => {
    const tBefore = renderEl(
      React.createElement(PhotoSection, {
        mode: "before",
        beforePhotos: [],
        afterPhotos: [],
        takePicture: jest.fn(),
        uploadingPhoto: false,
      }),
    );
    expect(Array(countButtons(tBefore, "photo-capture"))).toHaveLength(1);
    act(() => tBefore.unmount());

    const tAfter = renderEl(
      React.createElement(PhotoSection, {
        mode: "after",
        beforePhotos: [],
        afterPhotos: [],
        takePicture: jest.fn(),
        uploadingPhoto: false,
      }),
    );
    expect(Array(countButtons(tAfter, "photo-capture"))).toHaveLength(1);
    act(() => tAfter.unmount());

    const tBoth = renderEl(
      React.createElement(PhotoSection, {
        beforePhotos: [],
        afterPhotos: [],
        takePicture: jest.fn(),
        uploadingPhoto: false,
      }),
    );
    expect(Array(countButtons(tBoth, "photo-capture"))).toHaveLength(2);
    act(() => tBoth.unmount());
  });
});

describe("MQA-13 + MQA-14: No forced crop, no per-photo success popup, rapid multi-capture + batch upload", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    global.fetch = jest.fn(async () => ({ blob: async () => ({ size: 2048 }) }));
  });

  // MQA-25: library picker removed; camera-only assertions kept.
  test("camera capture disables allowsEditing (no crop)", async () => {
    const h = harness(() =>
      usePhotoCapture({ id: "j1", status: "in_progress" }, jest.fn(), { isOnline: true }),
    );
    await act(async () => {
      await h.ref.current.stageCameraPhoto("before");
      await h.ref.current.stageCameraPhoto("after");
    });

    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledTimes(2);
    for (const call of ImagePicker.launchCameraAsync.mock.calls) {
      expect(call[0].allowsEditing).toBe(false);
      expect(call[0].aspect).toBeUndefined();
    }
    h.unmount();
  });

  test("vc16: rapid multi-capture uploads each photo in the background right away (no Upload step, no Alert popups)", async () => {
    const fetchJobDetail = jest.fn(async () => {});
    const uploadSpy = jest.spyOn(v1, "uploadJobFile").mockResolvedValue({
      ok: true,
      storageKey: "k1",
      url: "https://cdn.example/p.jpg",
    });
    const attachSpy = jest.spyOn(v1, "createAttachment").mockResolvedValue({ ok: true, data: {} });

    const h = harness(() =>
      usePhotoCapture({ id: "j1", status: "in_progress" }, fetchJobDetail, { isOnline: true }),
    );

    await act(async () => {
      await h.ref.current.stageCameraPhoto("before");
      // MQA-25: two more live camera captures replace the former 2-photo library pick.
      await h.ref.current.stageCameraPhoto("before");
      await h.ref.current.stageCameraPhoto("before");
    });
    // No queue passed: each capture uploads in the background without any Upload tap.
    expect(uploadSpy).toHaveBeenCalledTimes(3);
    expect(attachSpy).toHaveBeenCalledTimes(3);
    expect(fetchJobDetail).toHaveBeenCalled();
    expect(h.ref.current.pendingPhotos.before).toHaveLength(0);
    expect(Alert.alert).not.toHaveBeenCalled();

    uploadSpy.mockRestore();
    attachSpy.mockRestore();
    h.unmount();
  });

  test("single takePicture does not show 'uploaded successfully' Alert popup", async () => {
    const fetchJobDetail = jest.fn(async () => {});
    const uploadSpy = jest.spyOn(v1, "uploadJobFile").mockResolvedValue({
      ok: true,
      storageKey: "k1",
      url: "https://cdn.example/p.jpg",
    });
    const attachSpy = jest.spyOn(v1, "createAttachment").mockResolvedValue({ ok: true, data: {} });

    const h = harness(() =>
      usePhotoCapture({ id: "j1", status: "in_progress" }, fetchJobDetail, { isOnline: true }),
    );
    await act(async () => {
      await h.ref.current.takePicture("after");
    });

    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith(
      expect.objectContaining({ allowsEditing: false }),
    );
    expect(Alert.alert).not.toHaveBeenCalled();
    // vc16: no blocking upload; the photo went up in the background and the job was refreshed.
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(fetchJobDetail).toHaveBeenCalled();
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);

    uploadSpy.mockRestore();
    attachSpy.mockRestore();
    h.unmount();
  });

  test("vc16: captured photos are queued for background upload right away (flaky signal never blocks)", async () => {
    const queuePhotoUpload = jest.fn(async () => "op-1");
    const uploadSpy = jest
      .spyOn(v1, "uploadJobFile")
      .mockRejectedValue(new TypeError("Network request failed"));

    const h = harness(() =>
      usePhotoCapture({ id: "j1", status: "in_progress" }, jest.fn(), {
        isOnline: true,
        queuePhotoUpload,
      }),
    );

    await act(async () => {
      // MQA-25: two live camera captures replace the former 2-photo library pick.
      await h.ref.current.stageCameraPhoto("after");
      await h.ref.current.stageCameraPhoto("after");
    });
    expect(h.ref.current.pendingPhotos.after).toHaveLength(2);

    // Queued on capture; they stay visible as "Syncing..." thumbnails until the queue uploads them.
    expect(queuePhotoUpload).toHaveBeenCalledTimes(2);
    expect(uploadSpy).not.toHaveBeenCalled();
    expect(h.ref.current.pendingPhotos.after).toHaveLength(2);
    expect(h.ref.current.pendingPhotos.after.every((p) => p.status === "syncing")).toBe(true);
    expect(Alert.alert).not.toHaveBeenCalled();

    uploadSpy.mockRestore();
    h.unmount();
  });

  test("vc16: PhotoSection shows Syncing... thumbnails and NO Upload N Photos button", () => {
    const onUpload = jest.fn();
    const tree = renderEl(
      React.createElement(PhotoSection, {
        mode: "after",
        afterPhotos: [],
        stageCameraPhoto: jest.fn(),
        pickLibraryPhotos: jest.fn(),
        pendingPhotos: {
          before: [],
          after: [
            { id: "p1", uri: "file:///a.jpg" },
            { id: "p2", uri: "file:///b.jpg" },
          ],
        },
        removePendingPhoto: jest.fn(),
        uploadPendingPhotos: onUpload,
        uploadingPhoto: false,
        canCapture: true,
        jobStatus: "in_progress",
      }),
    );
    expect(tree.root.findAllByProps({ testID: "photo-batch-upload-after" })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: "photo-sync-badge-p1" }).length).toBeGreaterThan(0);
    expect(tree.root.findAllByProps({ testID: "photo-sync-badge-p2" }).length).toBeGreaterThan(0);
    expect(onUpload).not.toHaveBeenCalled();
    act(() => tree.unmount());
  });
});

describe("MQA-15: Service report Download PDF + Print buttons", () => {
  test("SendDocumentSection renders Email, Download PDF, and Print buttons on a completed job", () => {
    const onEmail = jest.fn();
    const onDownload = jest.fn();
    const onPrint = jest.fn();
    const tree = renderEl(
      React.createElement(SendDocumentSection, {
        caps: getRoleCapabilities("DSD Driver"),
        job: { status: "completed" },
        onPress: onEmail,
        onDownloadPdf: onDownload,
        onPrintPdf: onPrint,
        pdfStatus: { kind: "success", message: "PDF downloaded." },
      }),
    );
    act(() => tree.root.findByProps({ testID: "send-document-open" }).props.onPress());
    act(() => tree.root.findByProps({ testID: "service-report-download-pdf" }).props.onPress());
    act(() => tree.root.findByProps({ testID: "service-report-print-pdf" }).props.onPress());
    expect(onEmail).toHaveBeenCalledTimes(1);
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(onPrint).toHaveBeenCalledTimes(1);
    expect(tree.root.findByProps({ testID: "service-report-pdf-status" }).props.children).toBe(
      "PDF downloaded.",
    );
    act(() => tree.unmount());
  });

  test("safeReportFileName sanitizes report identifiers against path traversal", () => {
    expect(safeReportFileName({ report_number: "../../etc/passwd" })).toBe(
      "service-report-etcpasswd.pdf",
    );
    expect(safeReportFileName({ id: "SR-1042" })).toBe("service-report-SR-1042.pdf");
    expect(safeReportFileName({})).toBe("service-report-latest.pdf");
  });

  test("downloadServiceReportPdf validates signed URL, downloads locally, and opens", async () => {
    const downloadFile = jest.fn(async (url, name) => `file:///cache/${name}`);
    const openDownloaded = jest.fn(async () => {});
    const res = await downloadServiceReportPdf({
      list: async () => ({
        ok: true,
        data: { reports: [{ id: "r1", report_number: "SR-99", pdf_url: SAFE_PDF_URL }] },
      }),
      baseUrl: API_BASE,
      downloadFile,
      openDownloaded,
    });
    expect(res).toEqual({ ok: true, uri: "file:///cache/service-report-SR-99.pdf" });
    expect(downloadFile).toHaveBeenCalledWith(SAFE_PDF_URL, "service-report-SR-99.pdf");
    expect(openDownloaded).toHaveBeenCalledWith(
      "file:///cache/service-report-SR-99.pdf",
      SAFE_PDF_URL,
    );
  });

  test("downloadServiceReportPdf & printServiceReportPdf return fixed copy on missing/unsafe/failed PDFs", async () => {
    const notReady = await downloadServiceReportPdf({
      list: async () => ({ ok: true, data: { reports: [{ id: "r1", pdf_url: null }] } }),
      baseUrl: API_BASE,
    });
    expect(notReady).toEqual({ ok: false, error: PDF_NOT_READY });

    const unsafe = await printServiceReportPdf({
      list: async () => ({
        ok: true,
        data: { reports: [{ id: "r1", pdf_url: "https://evil.example/v1/documents/pdf/tok" }] },
      }),
      baseUrl: API_BASE,
    });
    expect(unsafe).toEqual({ ok: false, error: PDF_BAD_LINK });

    const listFailed = await printServiceReportPdf({
      list: async () => ({ ok: false, data: { error: "RAW_INTERNAL_SQL_TEXT" } }),
      baseUrl: API_BASE,
    });
    expect(listFailed).toEqual({ ok: false, error: PDF_LOAD_FAILED });

    const dlFailed = await downloadServiceReportPdf({
      list: async () => ({
        ok: true,
        data: { reports: [{ id: "r1", pdf_url: SAFE_PDF_URL }] },
      }),
      baseUrl: API_BASE,
      downloadFile: async () => {
        throw new Error("disk full");
      },
    });
    expect(dlFailed).toEqual({ ok: false, error: PDF_DOWNLOAD_FAILED });

    const printFailed = await printServiceReportPdf({
      list: async () => ({
        ok: true,
        data: { reports: [{ id: "r1", pdf_url: SAFE_PDF_URL }] },
      }),
      baseUrl: API_BASE,
      openForPrint: async () => {
        throw new Error("browser failed");
      },
    });
    expect(printFailed).toEqual({ ok: false, error: PDF_PRINT_FAILED });
  });

  test("printServiceReportPdf opens safe signed URL for printing", async () => {
    const openForPrint = jest.fn(async () => {});
    const res = await printServiceReportPdf({
      list: async () => ({
        ok: true,
        data: { reports: [{ id: "r1", pdf_url: SAFE_PDF_URL }] },
      }),
      baseUrl: API_BASE,
      openForPrint,
    });
    expect(res).toEqual({ ok: true });
    expect(openForPrint).toHaveBeenCalledWith(SAFE_PDF_URL);
  });
});

describe("MQA-16: Restart Job for assigned drivers & technicians", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });

  test("getStatusActions offers Restart Job for assigned DSD Driver and Technician", () => {
    const job = { id: "j1", status: "completed", assignee_ids: ["u1"] };
    for (const role of ["DSD Driver", "Technician"]) {
      const update = jest.fn();
      const actions = getStatusActions(job, null, update, { userId: "u1", role });
      expect(actions).toHaveLength(1);
      expect(actions[0].label).toBe("Restart Job");
      actions[0].action();
      expect(update).toHaveBeenCalledWith("in_progress");
    }
  });

  test("useJobActions restart success refreshes job, does not auto-start timer, and shows single Job Restarted alert", async () => {
    const fetchJobDetail = jest.fn(async () => {});
    const startTimer = jest.fn(async () => {});
    const spy = jest.spyOn(v1, "updateJobStatus").mockResolvedValue({ ok: true, data: {} });

    const h = harness(() =>
      useJobActions({ id: "j1", status: "completed" }, fetchJobDetail, {
        isClockedIn: true,
        startTimer,
        isOnline: true,
      }),
    );

    await act(async () => {
      await h.ref.current.updateJobStatus("in_progress");
    });

    expect(spy).toHaveBeenCalledWith("j1", expect.objectContaining({ status: "in_progress" }));
    expect(fetchJobDetail).toHaveBeenCalledTimes(1);
    expect(startTimer).not.toHaveBeenCalled();
    // vc16: routine success confirmations are non-blocking toasts, not Alert popups.
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(toastMessages()).toContain("Job restarted.");

    spy.mockRestore();
    h.unmount();
  });

  test("useJobActions restart 403 shows fixed restart refusal copy and refetches job", async () => {
    const fetchJobDetail = jest.fn(async () => {});
    const spy = jest.spyOn(v1, "updateJobStatus").mockResolvedValue({
      ok: false,
      status: 403,
      data: { error: "You cannot reopen a completed job." },
    });

    const h = harness(() =>
      useJobActions({ id: "j1", status: "completed" }, fetchJobDetail, {
        isClockedIn: true,
        isOnline: true,
      }),
    );

    await act(async () => {
      await h.ref.current.updateJobStatus("in_progress");
    });

    expect(Alert.alert).toHaveBeenCalledWith(
      "Can't restart this job",
      startRefusalMessage({ status: 403 }, { isRestart: true }),
    );
    expect(fetchJobDetail).toHaveBeenCalledTimes(1);

    spy.mockRestore();
    h.unmount();
  });
});

describe("MQA-20: Inventory line items write quantity > 0 and refresh cleanly", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });

  test("addMultipleInventoryItems writes bulk JobLineItems with positive quantity and refreshes list", async () => {
    const getSpy = jest.spyOn(v1, "listLineItems").mockResolvedValue({
      ok: true,
      data: {
        lineItems: [
          { id: "li1", inventoryItemId: "inv1", quantity: 2, description: "Widget A" },
          { id: "li2", inventoryItemId: "inv2", quantity: 1, description: "Widget B" },
        ],
      },
    });
    const bulkSpy = jest.spyOn(v1, "createLineItemsBulk").mockResolvedValue({ ok: true, data: {} });

    const h = harness(() => useJobInventory("j1", { isOnline: true }));
    let ok;
    await act(async () => {
      ok = await h.ref.current.addMultipleInventoryItems([
        { item: { id: "inv1", name: "Widget A" }, quantity: 2 },
        { item: { id: "inv2", name: "Widget B" }, quantity: 1 },
      ]);
    });

    expect(ok).toBe(true);
    expect(bulkSpy).toHaveBeenCalledWith("j1", [
      { inventoryItemId: "inv1", quantity: 2, description: "Widget A" },
      { inventoryItemId: "inv2", quantity: 1, description: "Widget B" },
    ]);
    expect(getSpy).toHaveBeenCalledWith("j1");
    expect(h.ref.current.lineItems).toHaveLength(2);

    getSpy.mockRestore();
    bulkSpy.mockRestore();
    h.unmount();
  });
});
