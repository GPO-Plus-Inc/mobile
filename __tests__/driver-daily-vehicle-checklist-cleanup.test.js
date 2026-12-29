// r3: QA #95 regressions, Security L-1 leftover defect photo files, Security I-2 safePhotoUrl.
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///data/user/0/app/cache/",
  documentDirectory: "file:///data/user/0/app/files/",
  deleteAsync: jest.fn(async () => {}),
  readDirectoryAsync: jest.fn(async () => []),
}));
jest.mock("expo-image-manipulator", () => ({
  SaveFormat: { JPEG: "jpeg" },
  manipulateAsync: jest.fn(),
}));

const fs = require("fs");
const path = require("path");
const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const AsyncStorage = require("@react-native-async-storage/async-storage");
const FileSystem = require("expo-file-system/legacy");
const ImageManipulator = require("expo-image-manipulator");
const {
  saveVehicleChecklistDraft,
  clearVehicleChecklistLocalData,
  loadVehicleChecklistDrafts,
  VEHICLE_DRAFTS_STORAGE_KEY,
} = require("../src/utils/vehicleChecklistDrafts");
const { VEHICLE_PHOTO_FILES_KEY } = require("../src/utils/vehicleChecklistPhotoFiles");
const { createVehicleInspectionsApi } = require("../src/api/vehicleInspections");
const { VehicleManagementCard } = require("../src/components/VehicleChecklist/VehicleManagementCard");

const OWNER_A = { user_id: "driver-a", org_id: "org-1", origin: "https://stage.prismplus.ai" };
const OWNER_B = { user_id: "driver-b", org_id: "org-1", origin: "https://stage.prismplus.ai" };
const CACHE = "file:///data/user/0/app/cache/";

function draftWith(photos) {
  return {
    phase: "start_of_day",
    vehicle_id: "veh-1",
    mileage: "100",
    groups: {
      tires_wheels_spare: { result: photos.length ? "fail" : "pass", note: photos.length ? "Low tire" : "", photos },
    },
    sign_off_name: "Jordan Driver",
    sign_off_confirmed: true,
  };
}

const deleted = () => FileSystem.deleteAsync.mock.calls.map((c) => c[0]);

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  FileSystem.readDirectoryAsync.mockImplementation(async () => []);
});

describe("QA #95 regressions", () => {
  test("signOutCleanup loads vehicle checklist cleanup lazily", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/utils/signOutCleanup.js"), "utf8");
    expect(src).not.toMatch(/^import .*vehicleChecklistDrafts/m);
    expect(src).toContain('require("@/utils/vehicleChecklistDrafts").clearVehicleChecklistLocalData()');
    const wipe = fs.readFileSync(path.join(__dirname, "../src/utils/wipeLocalData.js"), "utf8");
    expect(wipe).not.toMatch(/^import .*vehicleChecklistDrafts/m);
  });
});

describe("Security L-1: leftover defect photo files", () => {
  test("removing a photo deletes its file but keeps the photos still in the draft", async () => {
    const a = { localUri: CACHE + "ImagePicker/a.jpg" };
    const b = { localUri: CACHE + "ImagePicker/b.jpg" };
    await saveVehicleChecklistDraft("start_of_day", draftWith([a, b]), OWNER_A);
    FileSystem.deleteAsync.mockClear();
    await saveVehicleChecklistDraft("start_of_day", draftWith([b]), OWNER_A);
    expect(deleted()).toContain(a.localUri);
    expect(deleted()).not.toContain(b.localUri);
  });

  test("switching a failed group to Pass deletes its photo files", async () => {
    const a = { localUri: CACHE + "ImagePicker/a.jpg" };
    await saveVehicleChecklistDraft("start_of_day", draftWith([a]), OWNER_A);
    FileSystem.deleteAsync.mockClear();
    await saveVehicleChecklistDraft("start_of_day", draftWith([]), OWNER_A);
    expect(deleted()).toContain(a.localUri);
  });

  test("replacing another owner's leftover envelope deletes that owner's photo files", async () => {
    const a = { localUri: CACHE + "ImagePicker/owner-a.jpg" };
    await saveVehicleChecklistDraft("start_of_day", draftWith([a]), OWNER_A);
    FileSystem.deleteAsync.mockClear();
    await saveVehicleChecklistDraft("end_of_day", { ...draftWith([]), phase: "end_of_day" }, OWNER_B);
    expect(deleted()).toContain(a.localUri);
    expect(await loadVehicleChecklistDrafts(OWNER_A)).toEqual({});
  });

  test("JPEG copies made for upload, including shrink steps, are deleted after the upload", async () => {
    const source = CACHE + "ImagePicker/src.jpg";
    const copies = [CACHE + "ImageManipulator/one.jpg", CACHE + "ImageManipulator/two.jpg"];
    let n = 0;
    ImageManipulator.manipulateAsync.mockImplementation(async () => ({ uri: copies[n++], width: 4000, height: 3000 }));
    const request = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({ data: { upload: { upload_url: "https://s3.example.test/p", storage_key: "k1" } } }),
    }));
    const api = createVehicleInspectionsApi(request);
    const sizes = [20 * 1024 * 1024, 1000];
    let f = 0;
    const fetchImpl = jest.fn(async () => ({ blob: async () => ({ size: sizes[Math.min(f++, 1)] }) }));
    const putImpl = jest.fn(async () => ({ ok: true, status: 200 }));
    const res = await api.uploadPhoto({ vehicleId: "veh-1", uri: source }, { putImpl, fetchImpl });
    expect(res.ok).toBe(true);
    expect(deleted()).toEqual(expect.arrayContaining(copies));
    expect(deleted()).not.toContain(source);
    expect(await AsyncStorage.getItem(VEHICLE_PHOTO_FILES_KEY)).toBeNull();
  });

  test("sign-out deletes removed photo files and tracked JPEG copies, never files outside the app folders", async () => {
    const kept = { localUri: CACHE + "ImagePicker/kept.jpg" };
    await saveVehicleChecklistDraft("start_of_day", draftWith([kept]), OWNER_A);
    await AsyncStorage.setItem(
      VEHICLE_PHOTO_FILES_KEY,
      JSON.stringify([CACHE + "ImageManipulator/leftover.jpg", "content://media/external/images/5", "file:///sdcard/x.jpg"]),
    );
    FileSystem.deleteAsync.mockClear();
    await clearVehicleChecklistLocalData();
    expect(deleted()).toContain(kept.localUri);
    expect(deleted()).toContain(CACHE + "ImageManipulator/leftover.jpg");
    expect(deleted()).not.toContain("content://media/external/images/5");
    expect(deleted()).not.toContain("file:///sdcard/x.jpg");
    expect(await AsyncStorage.getItem(VEHICLE_DRAFTS_STORAGE_KEY)).toBeNull();
    expect(await AsyncStorage.getItem(VEHICLE_PHOTO_FILES_KEY)).toBeNull();
  });

  test("sign-out sweeps untracked leftovers in the camera and manipulator cache folders but keeps queued uploads", async () => {
    FileSystem.readDirectoryAsync.mockImplementation(async (dir) => {
      if (dir === CACHE + "ImagePicker/") return ["orphan.jpg", "queued.jpg"];
      if (dir === CACHE + "ImageManipulator/") return ["copy.jpg"];
      return [];
    });
    await AsyncStorage.setItem(
      "offlineSync_pendingOperations",
      JSON.stringify([{ data: { uri: CACHE + "ImagePicker/queued.jpg" } }]),
    );
    await clearVehicleChecklistLocalData();
    expect(deleted()).toContain(CACHE + "ImagePicker/orphan.jpg");
    expect(deleted()).toContain(CACHE + "ImageManipulator/copy.jpg");
    expect(deleted()).not.toContain(CACHE + "ImagePicker/queued.jpg");
  });
});

describe("Security I-2: returned photos use safePhotoUrl", () => {
  function render(url) {
    let tree;
    act(() => {
      tree = renderer.create(
        React.createElement(VehicleManagementCard, {
          todayData: {
            vehicle: { id: "veh-1", name: "Van 12", service_status: "in_service" },
            start_of_day: {
              id: "i1",
              mileage: 1,
              groups: [{ key: "g", number: 1, label: "G", result: "fail", note: "n", photos: [{ id: "p", filename: "p.jpg", url }] }],
            },
            end_of_day: null,
          },
          drafts: {},
          onOpenPhase: jest.fn(),
        }),
      );
    });
    return tree;
  }

  test("https photo links render", () => {
    const tree = render("https://cdn.example.test/p.jpg");
    expect(tree.root.findByProps({ accessibilityLabel: "p.jpg" }).props.source).toEqual({
      uri: "https://cdn.example.test/p.jpg",
    });
    act(() => tree.unmount());
  });

  test.each(["javascript:alert(1)", "http://evil.example.test/p.jpg", "file:///data/user/0/app/cache/p.jpg", "data:image/png;base64,AAAA"])(
    "unsafe photo link %s is not rendered",
    (url) => {
      const tree = render(url);
      const images = tree.root.findAll((node) => node.type === "Image" || node.props?.accessibilityLabel === "p.jpg");
      expect(images.filter((n) => n.props?.source?.uri === url)).toHaveLength(0);
      act(() => tree.unmount());
    },
  );
});
