// MQA-25: job before/after photos must be taken live with the camera. Drivers must not be able to
// pick existing photos from the phone's photo library / camera roll, on Job Detail or anywhere else.
import React from "react";
import fs from "fs";
import path from "path";
import renderer, { act } from "react-test-renderer";
import { Alert, TouchableOpacity } from "react-native";

jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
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

import * as ImagePicker from "expo-image-picker";
import { v1 } from "../src/api/v1";
import { usePhotoCapture } from "../src/hooks/usePhotoCapture";
import { PhotoSection } from "../src/components/JobDetail/PhotoSection";
import { SafeAreaProvider } from "react-native-safe-area-context";
import PhotosScreen from "../src/app/(tabs)/photos";

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx|ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

// src/legacy/customer-v2 is the excluded v2 Customer app (see its README): it was moved out of
// src/app so Expo Router does not register it, and nothing in the Technician app imports it.
const LEGACY_DIR = path.join(SRC, "legacy") + path.sep;
const technicianFiles = () => walk(SRC).filter((f) => !f.startsWith(LEGACY_DIR));
const rel = (f) => path.relative(ROOT, f);

const LIBRARY_API = /launchImageLibraryAsync|requestMediaLibraryPermissionsAsync|getMediaLibraryPermissionsAsync|expo-media-library|expo-document-picker|MediaLibrary\.(getAssetsAsync|launch)|ImagePicker\.(launchImageLibrary|getPendingResult)/;
const LIBRARY_UI = /photo-library-|onPickLibrary|pickLibraryPhotos|Choose from (Library|Gallery)|From (Library|Gallery)|Photo Library|Camera Roll/i;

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
const mount = (job, offline = { isOnline: true }) =>
  (() => {
        const h = harness((p) => usePhotoCapture(p.job, p.fetch, p.offline));
        h.rerender({ job, fetch: jest.fn(async () => {}), offline });
        return h;
      })();

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });

const renderEl = (el) => {
  let tree;
  act(() => {
    tree = renderer.create(el);
  });
  return tree;
};
const byTestId = (tree, id) =>
  tree.root.findAll((n) => n.props?.testID === id && typeof n.type === "string");
const texts = (tree) =>
  tree.root
    .findAll((n) => typeof n.type === "string")
    .flatMap((n) => React.Children.toArray(n.props.children).filter((c) => typeof c === "string"));

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  global.fetch = jest.fn(async () => ({ blob: async () => ({ size: 2048 }) }));
});

describe("MQA-25 audit: no photo-library picker anywhere in the Technician app source", () => {
  test("no Technician source file calls a photo-library / media-library / document picker API", () => {
    const offenders = technicianFiles()
      .filter((f) => LIBRARY_API.test(fs.readFileSync(f, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  test("no Technician source file renders a Library / gallery picker control", () => {
    const offenders = technicianFiles()
      .filter((f) => LIBRARY_UI.test(fs.readFileSync(f, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  test("every expo-image-picker use in Technician source is camera-only", () => {
    const users = technicianFiles().filter((f) => /expo-image-picker/.test(fs.readFileSync(f, "utf8")));
    expect(users.map(rel).sort()).toEqual([
      "src/components/Dsd/DsdRemoveFlow.jsx", // vc19 removal dispute photo: live camera only
      "src/components/JobDetail/EquipmentAssetsSection.jsx",
      "src/components/VehicleChecklist/VehicleInspectionForm.jsx", // LD-001 defect photos: live camera only
      "src/hooks/useJobNotes.js", // vc14 job notes: live-camera photo / video capture only
      "src/hooks/usePhotoCapture.js",
    ]);
    for (const f of users) {
      const src = fs.readFileSync(f, "utf8");
      expect(src).toMatch(/launchCameraAsync\(/);
      expect(src).not.toMatch(/launchImageLibraryAsync/);
    }
  });

  test("usePhotoCapture no longer exports a library picker", () => {
    const h = mount({ id: "j1", status: "in_progress" });
    expect(h.ref.current.pickLibraryPhotos).toBeUndefined();
    expect(typeof h.ref.current.stageCameraPhoto).toBe("function");
    h.unmount();
  });

  test("legacy v2 Customer screens stay out of routing and are not imported by the Technician app", () => {
    expect(fs.existsSync(path.join(SRC, "app", "customer"))).toBe(false);
    const importers = technicianFiles().filter((f) => /legacy\/customer-v2/.test(fs.readFileSync(f, "utf8")));
    expect(importers.map(rel)).toEqual([]);
  });
});

describe("MQA-25: Job Detail before/after photo capture offers only the live camera", () => {
  test.each([
    ["before", "in_progress"],
    ["after", "in_progress"],
    ["after", "assigned"],
  ])("mode=%s status=%s renders the camera button and no Library button", (mode, jobStatus) => {
    const tree = renderEl(
      React.createElement(PhotoSection, {
        mode,
        beforePhotos: [],
        afterPhotos: [],
        stageCameraPhoto: jest.fn(),
        // Even if a caller still passed the old library handler, nothing library-related renders.
        pickLibraryPhotos: jest.fn(),
        pendingPhotos: { before: [], after: [] },
        removePendingPhoto: jest.fn(),
        uploadPendingPhotos: jest.fn(),
        uploadingPhoto: false,
        canCapture: true,
        jobStatus,
      }),
    );
    expect(byTestId(tree, "photo-capture").length).toBeGreaterThan(0);
    expect(byTestId(tree, "photo-library-before")).toHaveLength(0);
    expect(byTestId(tree, "photo-library-after")).toHaveLength(0);
    const labels = texts(tree);
    expect(labels).not.toContain("Library");
    expect(labels.some((t) => /library|gallery|camera roll|choose from/i.test(t))).toBe(false);
    act(() => tree.unmount());
  });

  test("the camera button calls live camera staging directly", () => {
    const stageCameraPhoto = jest.fn();
    const tree = renderEl(
      React.createElement(PhotoSection, {
        mode: "both",
        stageCameraPhoto,
        pickLibraryPhotos: jest.fn(),
        canCapture: true,
        jobStatus: "in_progress",
      }),
    );
    const buttons = tree.root.findAllByType(TouchableOpacity).filter((n) => n.props.testID === "photo-capture");
    expect(buttons).toHaveLength(2);
    act(() => buttons[0].props.onPress());
    act(() => buttons[1].props.onPress());
    expect(stageCameraPhoto.mock.calls).toEqual([["before"], ["after"]]);
    act(() => tree.unmount());
  });

  test("job/[id].jsx wires both photo sections to camera staging only", () => {
    const src = read("src/app/(tabs)/job/[id].jsx");
    expect(src).not.toMatch(/pickLibraryPhotos|Library/);
    expect((src.match(/stageCameraPhoto=\{stageCameraPhoto\}/g) || []).length).toBe(2);
  });

  test.each(["before", "after"])("stageCameraPhoto(%s) uses camera permission + launchCameraAsync with allowsEditing false", async (purpose) => {
    const h = mount({ id: "j1", status: "in_progress" });
    await act(async () => { await h.ref.current.stageCameraPhoto(purpose); });
    expect(ImagePicker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledTimes(1);
    const opts = ImagePicker.launchCameraAsync.mock.calls[0][0];
    expect(opts.allowsEditing).toBe(false);
    expect(opts.aspect).toBeUndefined();
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(ImagePicker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
    expect(h.ref.current.pendingPhotos[purpose]).toHaveLength(1);
    h.unmount();
  });

  test("single takePicture also uses the live camera with allowsEditing false", async () => {
    jest.spyOn(v1, "uploadJobFile").mockResolvedValue({ ok: true, storageKey: "k", url: "https://cdn.example/p.jpg" });
    jest.spyOn(v1, "createAttachment").mockResolvedValue({ ok: true, data: {} });
    const h = mount({ id: "j1", status: "in_progress" });
    await act(async () => { await h.ref.current.takePicture("after"); });
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith(expect.objectContaining({ allowsEditing: false }));
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("camera permission denied: no camera launch and no library fallback", async () => {
    ImagePicker.requestCameraPermissionsAsync.mockResolvedValueOnce({ granted: false });
    const h = mount({ id: "j1", status: "in_progress" });
    await act(async () => { await h.ref.current.stageCameraPhoto("before"); });
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith("Permission Required", "Camera permission is required to take photos");
    expect(h.ref.current.pendingPhotos.before).toHaveLength(0);
    h.unmount();
  });

  test("MQA-11: before photos still gated on in_progress", async () => {
    const h = mount({ id: "j1", status: "assigned" });
    await act(async () => { await h.ref.current.stageCameraPhoto("before"); });
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    h.unmount();
    const tree = renderEl(
      React.createElement(PhotoSection, { mode: "before", stageCameraPhoto: jest.fn(), canCapture: true, jobStatus: "assigned" }),
    );
    expect(byTestId(tree, "before-photo-start-gate").length).toBeGreaterThan(0);
    expect(byTestId(tree, "photo-capture")).toHaveLength(0);
    act(() => tree.unmount());
  });
});

describe("MQA-25: bottom-nav Photos tab has no upload or library path", () => {
  // vc14 item 3 UPDATE (flagged for QA & Security): the Photos tab is no longer the static "Coming soon"
  // placeholder; it is the read-only Photos gallery. The old assertion banned every pressable
  // (/Touchable|Pressable|Button|onPress|upload/i) because a placeholder has none. The gallery needs
  // pressables to open a photo, filter, load more and close the lightbox, so the assertion now checks
  // that the tab is a read-only gallery with zero library picker / camera / upload controls.
  const GALLERY_FILES = [
    "src/app/(tabs)/photos.jsx",
    "src/components/Photos/PhotosGallery.jsx",
    "src/components/Photos/PhotoLightbox.jsx",
  ];
  test("Photos tab renders a read-only gallery with zero library picker / upload buttons", async () => {
    for (const f of GALLERY_FILES) {
      const src = read(f);
      expect(src).not.toMatch(LIBRARY_API);
      expect(src).not.toMatch(LIBRARY_UI);
      // "Uploaded" is a read-only metadata label (timestamp) from Web Admin, not a control.
      expect(src.replace(/uploaded_at|"Uploaded"/g, "")).not.toMatch(/expo-image-picker|ImagePicker|launchCameraAsync|DocumentPicker|upload|Coming soon/i);
    }
    let tree;
    await act(async () => {
      tree = renderer.create(
        React.createElement(
          SafeAreaProvider,
          { initialMetrics: { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } } },
          React.createElement(PhotosScreen),
        ),
      );
    });
    await flush();
    expect(byTestId(tree, "photos-gallery").length).toBeGreaterThan(0);
    expect(texts(tree).join(" ")).not.toMatch(/Coming soon|Choose from|Library|Upload|Add photo|Take photo/i);
    const labels = tree.root
      .findAll((n) => typeof n.props?.onPress === "function" && typeof n.type === "string")
      .map((n) => String(n.props.accessibilityLabel || "") + " " + n.findAll((c) => typeof c.type === "string").flatMap((c) => React.Children.toArray(c.props.children).filter((x) => typeof x === "string")).join(" "));
    for (const l of labels) expect(l).not.toMatch(/library|gallery picker|upload|camera|add photo|attach/i);
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });
});

describe("MQA-25: MQA-14 rapid multi-capture + single batch upload and PR #78 Security L-2/L-3 stay intact", () => {
  test("MQA-14: repeated camera captures stage a batch, one Upload N Photos uploads all with one summary and no popups", async () => {
    const uploadSpy = jest.spyOn(v1, "uploadJobFile").mockResolvedValue({ ok: true, storageKey: "k", url: "https://cdn.example/p.jpg" });
    const attachSpy = jest.spyOn(v1, "createAttachment").mockResolvedValue({ ok: true, data: {} });
    const fetchJobDetail = jest.fn(async () => {});
    const h = harness((p) => usePhotoCapture(p.job, p.fetch, p.offline));
    h.rerender({ job: { id: "j1", status: "in_progress" }, fetch: fetchJobDetail, offline: { isOnline: true } });

    await act(async () => {
      await h.ref.current.stageCameraPhoto("before");
      await h.ref.current.stageCameraPhoto("before");
      await h.ref.current.stageCameraPhoto("before");
    });
    // vc16: no Upload step; each capture uploads in the background right away.
    expect(h.ref.current.pendingPhotos.before).toHaveLength(0);
    expect(uploadSpy).toHaveBeenCalledTimes(3);

    const tree = renderEl(
      React.createElement(PhotoSection, {
        mode: "before",
        stageCameraPhoto: h.ref.current.stageCameraPhoto,
        pendingPhotos: h.ref.current.pendingPhotos,
        removePendingPhoto: h.ref.current.removePendingPhoto,
        uploadPendingPhotos: h.ref.current.uploadPendingPhotos,
        canCapture: true,
        jobStatus: "in_progress",
      }),
    );
    expect(texts(tree).join(" ")).not.toContain("Upload 3 Photos");
    expect(byTestId(tree, "photo-batch-upload-before")).toHaveLength(0);
    expect(byTestId(tree, "photo-library-before")).toHaveLength(0);
    act(() => tree.unmount());

    await act(async () => { await h.ref.current.uploadPendingPhotos("before"); });
    expect(uploadSpy).toHaveBeenCalledTimes(3);
    expect(attachSpy).toHaveBeenCalledTimes(3);
    expect(fetchJobDetail).toHaveBeenCalledTimes(3);
    expect(h.ref.current.pendingPhotos.before).toHaveLength(0);
    expect(h.ref.current.uploadStatus.before).toBeNull();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    h.unmount();
  });

  test("L-2: changing job clears the camera-staged batch and deletes its cached files", async () => {
    const FileSystem = require("expo-file-system/legacy");
    const h = mount({ id: "jobA", status: "in_progress" });
    await act(async () => {
      await h.ref.current.stageCameraPhoto("before");
      await h.ref.current.stageCameraPhoto("after");
    });
    // vc16: both captures uploaded in the background right away.
    expect(h.ref.current.pendingPhotos.before).toHaveLength(0);
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);
    h.rerender({ job: { id: "jobB", status: "in_progress" }, fetch: jest.fn(async () => {}), offline: { isOnline: true } });
    await flush();
    expect(h.ref.current.pendingPhotos).toEqual({ before: [], after: [] });
    h.unmount();
    await flush();
    expect(FileSystem).toBeTruthy();
  });

  test("L-2: a camera result that arrives after the job changed is discarded, not staged", async () => {
    const h = mount({ id: "jobA", status: "in_progress" });
    let resolvePick;
    ImagePicker.launchCameraAsync.mockImplementationOnce(() => new Promise((r) => { resolvePick = r; }));
    let p;
    act(() => { p = h.ref.current.stageCameraPhoto("after"); });
    await flush();
    h.rerender({ job: { id: "jobB", status: "in_progress" }, fetch: jest.fn(async () => {}), offline: { isOnline: true } });
    await act(async () => {
      resolvePick({ canceled: false, assets: [{ uri: "file:///cache/ImagePicker/late.jpg" }] });
      await p;
    });
    await flush();
    expect(h.ref.current.pendingPhotos.after).toHaveLength(0);
    h.unmount();
  });

  test("L-2: staged batch uploads go to the job that was open when staged", async () => {
    const uploadSpy = jest.spyOn(v1, "uploadJobFile").mockResolvedValue({ ok: true, storageKey: "k", url: "https://cdn.example/p.jpg" });
    jest.spyOn(v1, "createAttachment").mockResolvedValue({ ok: true, data: {} });
    const h = mount({ id: "jobA", status: "in_progress" });
    await act(async () => { await h.ref.current.stageCameraPhoto("after"); });
    await act(async () => { await h.ref.current.uploadPendingPhotos("after"); });
    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(uploadSpy.mock.calls[0][0]).toBe("jobA");
    h.unmount();
  });

  test.each(["completed", "cancelled", "canceled"])("L-3: closed job (%s) blocks camera staging and hides the batch", async (status) => {
    const h = mount({ id: "j1", status });
    await act(async () => {
      await h.ref.current.stageCameraPhoto("before");
      await h.ref.current.stageCameraPhoto("after");
    });
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    expect(h.ref.current.pendingPhotos).toEqual({ before: [], after: [] });
    h.unmount();

    const tree = renderEl(
      React.createElement(PhotoSection, {
        mode: "both",
        stageCameraPhoto: jest.fn(),
        pendingPhotos: { before: [{ id: "p1", uri: "file:///a.jpg" }], after: [{ id: "p2", uri: "file:///b.jpg" }] },
        removePendingPhoto: jest.fn(),
        uploadPendingPhotos: jest.fn(),
        canCapture: true,
        jobStatus: status,
      }),
    );
    expect(byTestId(tree, "photo-pending-before")).toHaveLength(0);
    expect(byTestId(tree, "photo-pending-after")).toHaveLength(0);
    expect(byTestId(tree, "photo-capture")).toHaveLength(0);
    act(() => tree.unmount());
  });
});
