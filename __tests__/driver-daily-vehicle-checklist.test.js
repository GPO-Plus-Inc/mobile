// Tests for Driver Daily Vehicle Checklist & Vehicle Management (LD-001 Rev. 2 + CONTRACT.md)
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
const mockSecureStore = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockSecureStore.has(k) ? mockSecureStore.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => {
    mockSecureStore.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k) => {
    mockSecureStore.delete(k);
  }),
}));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///data/user/0/app/cache/",
  documentDirectory: "file:///data/user/0/app/files/",
  deleteAsync: jest.fn(async () => {}),
}));
jest.mock("@sentry/react-native", () => ({
  init: jest.fn(),
  wrap: jest.fn((C) => C),
  setUser: jest.fn(),
}));
jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({
    canceled: false,
    assets: [{ uri: "file:///data/user/0/app/cache/defect-1.jpg", fileName: "defect-1.jpg" }],
  })),
}));
jest.mock("react-native-gesture-handler", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    GestureHandlerRootView: ({ children, ...props }) =>
      React.createElement(View, { testID: "gesture-root", ...props }, children),
    PanGestureHandler: ({ children }) => React.createElement(View, null, children),
    State: { BEGAN: 2, END: 5, CANCELLED: 3, FAILED: 1 },
  };
});
jest.mock("react-native-svg", () => {
  const React = require("react");
  const { View } = require("react-native");
  const Svg = React.forwardRef(({ children, ...props }, ref) =>
    React.createElement(View, { ...props, ref }, children),
  );
  return {
    __esModule: true,
    default: Svg,
    Svg,
    Path: (props) => React.createElement(View, props),
    Rect: (props) => React.createElement(View, props),
  };
});
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("lucide-react-native", () => {
  const React = require("react");
  const { View } = require("react-native");
  return new Proxy(
    {},
    {
      get: (_, name) => (props) => React.createElement(View, { accessibilityLabel: String(name), ...props }),
    },
  );
});

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import * as ImagePicker from "expo-image-picker";
import {
  SAFETY_CRITICAL_DEFECTS,
  VEHICLE_CHECKLIST_ERRORS,
  VEHICLE_CHECKLIST_GUIDANCE_SECTIONS,
  VEHICLE_INSPECTION_GROUPS,
  VEHICLE_INSPECTION_PHASES,
  VEHICLE_INSPECTION_RESULTS,
  groupsForPhase,
} from "../src/constants/vehicleChecklist";
import {
  canAccessVehicleChecklist,
  getVehicleChecklistCapabilities,
} from "../src/utils/vehicleChecklistAccess";
import {
  buildVehicleInspectionBody,
  createVehicleInspectionsApi,
  validateVehicleInspectionDraft,
  vehicleInspectionErrorMessage,
} from "../src/api/vehicleInspections";
import {
  VEHICLE_DRAFTS_STORAGE_KEY,
  VEHICLE_TODAY_CACHE_KEY,
  loadVehicleChecklistDrafts,
  saveTodayVehicleCache,
  saveVehicleChecklistDraft,
  submitOrQueueVehicleChecklistDraft,
} from "../src/utils/vehicleChecklistDrafts";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";
import { WIPE_STEPS, wipeLocalData } from "../src/utils/wipeLocalData";
import { OFFLINE_STATUS_QUEUE_ENABLED } from "../src/utils/featureLocks";
import {
  VehicleInspectionForm,
  captureDefectPhotoLive,
} from "../src/components/VehicleChecklist/VehicleInspectionForm";
import { VehicleManagementCard } from "../src/components/VehicleChecklist/VehicleManagementCard";
import { VehicleGuidanceModal } from "../src/components/VehicleChecklist/VehicleGuidanceModal";

const OWNER_A = { user_id: "driver-a", org_id: "org-1", origin: "https://stage.prismplus.ai" };
const OWNER_B = { user_id: "driver-b", org_id: "org-1", origin: "https://stage.prismplus.ai" };

const SAMPLE_VEHICLE = {
  id: "veh-1",
  name: "Van 12",
  make: "Ford",
  model: "Transit 250",
  year: 2024,
  license_plate: "TX-4421",
  vin: "1FTBR1Y80PKA12345",
  hub_location: "Lubbock",
  current_mileage: 42150,
  service_status: "in_service",
};

function makeCompleteGroups(phase, override = {}) {
  const groups = {};
  for (const g of groupsForPhase(phase)) {
    groups[g.key] = { result: VEHICLE_INSPECTION_RESULTS.PASS, note: "", photos: [] };
  }
  return { ...groups, ...override };
}

function makeValidDraft(phase = VEHICLE_INSPECTION_PHASES.START_OF_DAY, override = {}) {
  return {
    phase,
    vehicle_id: SAMPLE_VEHICLE.id,
    mileage: "42150",
    groups: makeCompleteGroups(phase),
    notes: "",
    sign_off_name: "Jordan Driver",
    sign_off_confirmed: true,
    ...override,
  };
}

function textContent(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textContent).join(" ");
  if (node.children) return node.children.map(textContent).join(" ");
  return "";
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockSecureStore.clear();
  await AsyncStorage.clear();
});

describe("Role & permission gating (DSD drivers only)", () => {
  test("allows DSD Driver with dsd flag, inventory.view.scoped, and stock write key", () => {
    const caps = getVehicleChecklistCapabilities({
      role: "DSD Driver",
      permissions: ["inventory.view.scoped", "stock.load"],
      dsdEnabled: true,
    });
    expect(caps).toEqual({ canView: true, canSubmit: true });
    expect(
      canAccessVehicleChecklist({
        role: "dsd_driver",
        permissions: ["inventory.view.scoped", "stock.deliver"],
        dsdEnabled: true,
      }),
    ).toBe(true);
  });

  test("gates submit on stock.load, stock.deliver, or stock.return", () => {
    const viewOnly = getVehicleChecklistCapabilities({
      role: "DSD Driver",
      permissions: ["inventory.view.scoped"],
      dsdEnabled: true,
    });
    expect(viewOnly).toEqual({ canView: true, canSubmit: false });

    const withReturn = getVehicleChecklistCapabilities({
      role: "DSD Driver",
      permissions: ["inventory.view.scoped", "stock.return"],
      dsdEnabled: true,
    });
    expect(withReturn).toEqual({ canView: true, canSubmit: true });
  });

  test("blocks Admin, Technician, view-only roles, and disabled dsd flag", () => {
    const allPerms = ["inventory.view.scoped", "inventory.view", "stock.load", "stock.deliver", "stock.return"];
    for (const role of ["Admin", "Technician", "Dispatch Manager", "Billing Manager", "Sales Manager", "Customer"]) {
      expect(
        getVehicleChecklistCapabilities({ role, permissions: allPerms, dsdEnabled: true }),
      ).toEqual({ canView: false, canSubmit: false });
    }
    expect(
      getVehicleChecklistCapabilities({ role: "DSD Driver", permissions: allPerms, dsdEnabled: false }),
    ).toEqual({ canView: false, canSubmit: false });
  });
});

describe("LD-001 Rev. 2 groups, validation & strict contract payload", () => {
  test("Start of Day requires groups 1–7 and End of Day requires groups 1–8", () => {
    const startGroups = groupsForPhase(VEHICLE_INSPECTION_PHASES.START_OF_DAY);
    const endGroups = groupsForPhase(VEHICLE_INSPECTION_PHASES.END_OF_DAY);
    expect(startGroups.map((g) => g.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(endGroups.map((g) => g.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(VEHICLE_INSPECTION_GROUPS.map((g) => g.key)).toEqual([
      "exterior_visibility",
      "tires_wheels_spare",
      "cargo_doors_load",
      "fluids_leaks_exhaust",
      "exterior_lights",
      "cab_brakes_steering",
      "documents_safety_kit",
      "end_of_day_check_in",
    ]);
  });

  test("requires note on Fail, enforces sign-off gating, and builds strict CONTRACT.md body", () => {
    const missingFailNote = makeValidDraft(VEHICLE_INSPECTION_PHASES.START_OF_DAY, {
      groups: makeCompleteGroups(VEHICLE_INSPECTION_PHASES.START_OF_DAY, {
        tires_wheels_spare: { result: "fail", note: "   ", photos: [] },
      }),
    });
    const r1 = validateVehicleInspectionDraft(missingFailNote);
    expect(r1.valid).toBe(false);
    expect(r1.errors.some((e) => e.includes("defect note"))).toBe(true);

    const missingSignOff = makeValidDraft(
      VEHICLE_INSPECTION_PHASES.END_OF_DAY,
      {
        sign_off_confirmed: false,
      },
    );
    const r2 = validateVehicleInspectionDraft(missingSignOff);
    expect(r2.valid).toBe(false);
    expect(r2.errors.some((e) => e.includes("Confirm"))).toBe(true);

    const validFail = makeValidDraft(VEHICLE_INSPECTION_PHASES.END_OF_DAY, {
      client_submission_id: "vi_test_submission_001",
      occurred_at: "2026-12-29T17:30:00.000Z",
      mileage: "42290",
      notes: "Minor scuff on rear bumper",
      groups: makeCompleteGroups(VEHICLE_INSPECTION_PHASES.END_OF_DAY, {
        exterior_lights: {
          result: "fail",
          note: "Rear left brake light out",
          photos: [
            {
              localUri: "file:///data/user/0/app/cache/light.jpg",
              storage_key: "org-1/inspections/veh-1/light.jpg",
              content_type: "image/jpeg",
              filename: "light.jpg",
            },
          ],
        },
      }),
    });
    expect(validateVehicleInspectionDraft(validFail).valid).toBe(true);
    const body = buildVehicleInspectionBody(validFail);
    expect(body).toEqual({
      client_submission_id: "vi_test_submission_001",
      vehicle_id: "veh-1",
      phase: "end_of_day",
      occurred_at: "2026-12-29T17:30:00.000Z",
      mileage: 42290,
      notes: "Minor scuff on rear bumper",
      sign_off: { name: "Jordan Driver", confirmed: true },
      groups: expect.arrayContaining([
        { key: "exterior_visibility", result: "pass" },
        {
          key: "exterior_lights",
          result: "fail",
          note: "Rear left brake light out",
          photos: [
            {
              storage_key: "org-1/inspections/veh-1/light.jpg",
              content_type: "image/jpeg",
              filename: "light.jpg",
            },
          ],
        },
        { key: "end_of_day_check_in", result: "pass" },
      ]),
    });
    expect(body.groups).toHaveLength(8);
    // Pass groups never carry note or photos (400 per contract).
    const passGroup = body.groups.find((g) => g.key === "exterior_visibility");
    expect(passGroup.note).toBeUndefined();
    expect(passGroup.photos).toBeUndefined();
  });
});

describe("Live camera photo capture & presigned upload adapter", () => {
  test("captureDefectPhotoLive uses live camera with allowsEditing: false (MQA-13 & MQA-25)", async () => {
    const res = await captureDefectPhotoLive(ImagePicker);
    expect(res.ok).toBe(true);
    expect(ImagePicker.launchCameraAsync).toHaveBeenCalledWith({
      mediaTypes: ["images"],
      allowsEditing: false,
      quality: 0.8,
    });
    expect(res.photo.localUri).toBe("file:///data/user/0/app/cache/defect-1.jpg");
  });

  test("presigns via POST /v1/dsd/vehicle-inspections/uploads, PUTs bytes, and maps errors to fixed strings", async () => {
    const request = jest.fn(async (url, init) => {
      if (url === "/v1/dsd/vehicle-inspections/uploads") {
        expect(JSON.parse(init.body)).toEqual({
          vehicle_id: "veh-1",
          content_type: "image/jpeg",
          byte_size: 1234,
        });
        return {
          ok: true,
          status: 201,
          text: async () =>
            JSON.stringify({
              success: true,
              upload: {
                upload_url: "https://s3.example.test/presigned",
                method: "PUT",
                headers: { "Content-Type": "image/jpeg" },
                storage_key: "org-1/inspections/veh-1/abc.jpg",
                kind: "image",
                content_type: "image/jpeg",
              },
            }),
        };
      }
      return {
        ok: false,
        status: 404,
        text: async () => JSON.stringify({ success: false, error: { code: "NOT_FOUND", message: "RAW SERVER SECRET" } }),
      };
    });

    const api = createVehicleInspectionsApi(request);
    const putImpl = jest.fn(async () => ({ ok: true, status: 200 }));
    const fetchImpl = jest.fn(async () => ({ blob: async () => ({ size: 1234 }) }));
    const convertImpl = jest.fn(async (uri) => ({
      uri,
      size: 1234,
      contentType: "image/jpeg",
    }));

    const uploaded = await api.uploadPhoto(
      { vehicleId: "veh-1", uri: "file:///data/user/0/app/cache/defect-1.jpg", filename: "defect-1.jpg" },
      { convertImpl, putImpl, fetchImpl },
    );
    expect(uploaded.ok).toBe(true);
    expect(uploaded.attachment).toEqual({
      storage_key: "org-1/inspections/veh-1/abc.jpg",
      content_type: "image/jpeg",
      filename: "defect-1.jpg",
    });
    expect(putImpl).toHaveBeenCalledWith(
      "https://s3.example.test/presigned",
      expect.objectContaining({ method: "PUT" }),
    );

    // Never surfaces raw server error message; never pretends success on 404.
    const unavailable = await api.getToday();
    expect(unavailable.ok).toBe(false);
    expect(unavailable.error).toBe(VEHICLE_CHECKLIST_ERRORS.NOT_AVAILABLE);
    expect(unavailable.error).not.toContain("RAW SERVER SECRET");

    expect(vehicleInspectionErrorMessage({ status: 403, errorCode: "VEHICLE_NOT_ASSIGNED" })).toBe(
      VEHICLE_CHECKLIST_ERRORS.VEHICLE_NOT_ASSIGNED,
    );
  });
});

describe("Offline draft persistence, idempotent retry & owner isolation", () => {
  test("queues offline without pretending success, then uploads photo and reuses client_submission_id & occurred_at on retry", async () => {
    const draft = makeValidDraft(VEHICLE_INSPECTION_PHASES.START_OF_DAY, {
      groups: makeCompleteGroups(VEHICLE_INSPECTION_PHASES.START_OF_DAY, {
        cab_brakes_steering: {
          result: "fail",
          note: "Brake pedal feels soft",
          photos: [
            {
              localUri: "file:///data/user/0/app/cache/brake.jpg",
              filename: "brake.jpg",
              content_type: "image/jpeg",
            },
          ],
        },
      }),
    });

    const mockApi = {
      uploadPhoto: jest.fn(async () => ({
        ok: true,
        status: 201,
        attachment: {
          storage_key: "org-1/inspections/veh-1/brake.jpg",
          content_type: "image/jpeg",
          filename: "brake.jpg",
        },
      })),
      submitInspection: jest.fn(async () => ({
        ok: true,
        status: 200,
        replayed: true,
        data: { id: "insp-1", phase: "start_of_day", has_fail: true },
      })),
    };

    // 1. Offline attempt saves draft locally and reports queuedOffline (ok: false).
    const offlineRes = await submitOrQueueVehicleChecklistDraft(draft, {
      owner: OWNER_A,
      api: mockApi,
      online: false,
    });
    expect(offlineRes.ok).toBe(false);
    expect(offlineRes.queuedOffline).toBe(true);
    expect(mockApi.submitInspection).not.toHaveBeenCalled();

    const savedA = await loadVehicleChecklistDrafts(OWNER_A);
    expect(savedA.start_of_day.pendingSubmit).toBe(true);
    const id1 = savedA.start_of_day.client_submission_id;
    const occurredAt1 = savedA.start_of_day.occurred_at;
    expect(id1).toBeTruthy();
    expect(occurredAt1).toBeTruthy();

    // Owner isolation: User B cannot see User A's draft.
    const savedB = await loadVehicleChecklistDrafts(OWNER_B);
    expect(savedB).toEqual({});

    // 2. Retry when online uploads photo, submits with identical client_submission_id & occurred_at, and clears draft + local photo.
    const retryRes = await submitOrQueueVehicleChecklistDraft(savedA.start_of_day, {
      owner: OWNER_A,
      api: mockApi,
      online: true,
    });
    expect(retryRes.ok).toBe(true);
    expect(retryRes.replayed).toBe(true);
    expect(mockApi.uploadPhoto).toHaveBeenCalledTimes(1);
    const submittedBody = mockApi.submitInspection.mock.calls[0][0];
    expect(submittedBody.client_submission_id).toBe(id1);
    expect(submittedBody.occurred_at).toBe(occurredAt1);
    expect(await loadVehicleChecklistDrafts(OWNER_A)).toEqual({});
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
      "file:///data/user/0/app/cache/brake.jpg",
      { idempotent: true },
    );
  });

  test("failed submit followed by retry does NOT re-upload and sends identical storage_keys, client_submission_id, and occurred_at", async () => {
    const draft = makeValidDraft(VEHICLE_INSPECTION_PHASES.START_OF_DAY, {
      groups: makeCompleteGroups(VEHICLE_INSPECTION_PHASES.START_OF_DAY, {
        tires_wheels_spare: {
          result: "fail",
          note: "Rear tire sidewall cut",
          photos: [
            { localUri: "file:///data/user/0/app/cache/tire-1.jpg", filename: "tire-1.jpg" },
            { localUri: "file:///data/user/0/app/cache/tire-2.jpg", filename: "tire-2.jpg" },
          ],
        },
      }),
    });

    let uploadCounter = 0;
    const mockApi = {
      uploadPhoto: jest.fn(async ({ filename }) => {
        uploadCounter += 1;
        return {
          ok: true,
          status: 201,
          attachment: {
            storage_key: `org-1/inspections/veh-1/key-${uploadCounter}.jpg`,
            content_type: "image/jpeg",
            filename,
          },
        };
      }),
      submitInspection: jest
        .fn()
        // First submit attempt fails transiently (503 / dropped connection) AFTER photos were uploaded.
        .mockResolvedValueOnce({
          ok: false,
          status: 0,
          network: true,
          errorCode: "NETWORK_ERROR",
          error: VEHICLE_CHECKLIST_ERRORS.OFFLINE,
        })
        // Second submit attempt succeeds (replay or commit).
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          replayed: true,
          data: { id: "insp-retry-1", phase: "start_of_day", has_fail: true },
        }),
    };

    const t0 = Date.parse("2026-12-29T15:00:00.000Z");
    const firstRes = await submitOrQueueVehicleChecklistDraft(draft, {
      owner: OWNER_A,
      api: mockApi,
      online: true,
      now: () => t0,
    });
    expect(firstRes.ok).toBe(false);
    expect(firstRes.queuedOffline).toBe(true);
    expect(mockApi.uploadPhoto).toHaveBeenCalledTimes(2);

    // Persisted draft must already hold both storage_keys and uploaded_at before retry.
    const persisted = (await loadVehicleChecklistDrafts(OWNER_A)).start_of_day;
    expect(persisted.groups.tires_wheels_spare.photos.map((p) => p.storage_key)).toEqual([
      "org-1/inspections/veh-1/key-1.jpg",
      "org-1/inspections/veh-1/key-2.jpg",
    ]);
    expect(persisted.groups.tires_wheels_spare.photos.every((p) => Boolean(p.uploaded_at))).toBe(true);

    // Retry 2 hours later: must NOT re-upload and must send identical storage_keys, client_submission_id, and occurred_at.
    const retryRes = await submitOrQueueVehicleChecklistDraft(persisted, {
      owner: OWNER_A,
      api: mockApi,
      online: true,
      now: () => t0 + 2 * 60 * 60 * 1000,
    });
    expect(retryRes.ok).toBe(true);
    expect(mockApi.uploadPhoto).toHaveBeenCalledTimes(2); // unchanged — zero re-uploads!
    const body1 = mockApi.submitInspection.mock.calls[0][0];
    const body2 = mockApi.submitInspection.mock.calls[1][0];
    expect(body2.client_submission_id).toBe(body1.client_submission_id);
    expect(body2.occurred_at).toBe(body1.occurred_at);
    expect(body2.groups.find((g) => g.key === "tires_wheels_spare").photos).toEqual(
      body1.groups.find((g) => g.key === "tires_wheels_spare").photos,
    );
  });

  test("retry after >24h tries original storage_keys first, and on 400 re-uploads expired local photos under a fresh client_submission_id while keeping occurred_at", async () => {
    const t0 = Date.parse("2026-12-27T15:00:00.000Z");
    const tLater = t0 + 25 * 60 * 60 * 1000; // 25 hours later (> 24h attach window)
    const draft = makeValidDraft(VEHICLE_INSPECTION_PHASES.END_OF_DAY, {
      client_submission_id: "vi_old_attempt_001",
      occurred_at: new Date(t0).toISOString(),
      groups: makeCompleteGroups(VEHICLE_INSPECTION_PHASES.END_OF_DAY, {
        exterior_lights: {
          result: "fail",
          note: "Headlight out",
          photos: [
            {
              localUri: "file:///data/user/0/app/cache/headlight.jpg",
              filename: "headlight.jpg",
              storage_key: "org-1/inspections/veh-1/expired-key.jpg",
              content_type: "image/jpeg",
              uploaded_at: new Date(t0).toISOString(),
            },
          ],
        },
      }),
    });

    const mockApi = {
      uploadPhoto: jest.fn(async () => ({
        ok: true,
        status: 201,
        attachment: {
          storage_key: "org-1/inspections/veh-1/fresh-key.jpg",
          content_type: "image/jpeg",
          filename: "headlight.jpg",
        },
      })),
      submitInspection: jest
        .fn()
        // First call tries replay with original storage_key; server returns 400 because upload expired (>24h) and first attempt was never stored.
        .mockResolvedValueOnce({
          ok: false,
          status: 400,
          errorCode: "VALIDATION_ERROR",
          error: VEHICLE_CHECKLIST_ERRORS.VALIDATION,
        })
        // Second call with fresh storage_key and fresh client_submission_id succeeds.
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          data: { id: "insp-recovered-1", phase: "end_of_day", has_fail: true },
        }),
    };

    const res = await submitOrQueueVehicleChecklistDraft(draft, {
      owner: OWNER_A,
      api: mockApi,
      online: true,
      now: () => tLater,
    });

    expect(res.ok).toBe(true);
    expect(mockApi.submitInspection).toHaveBeenCalledTimes(2);
    // Attempt 1 tried the original client_submission_id & storage_key first (so a stored first attempt would replay 200).
    const attempt1 = mockApi.submitInspection.mock.calls[0][0];
    expect(attempt1.client_submission_id).toBe("vi_old_attempt_001");
    expect(attempt1.groups.find((g) => g.key === "exterior_lights").photos[0].storage_key).toBe(
      "org-1/inspections/veh-1/expired-key.jpg",
    );
    // Attempt 2 re-uploaded once, minted a fresh client_submission_id, and preserved occurred_at.
    expect(mockApi.uploadPhoto).toHaveBeenCalledTimes(1);
    const attempt2 = mockApi.submitInspection.mock.calls[1][0];
    expect(attempt2.client_submission_id).not.toBe("vi_old_attempt_001");
    expect(attempt2.occurred_at).toBe(new Date(t0).toISOString());
    expect(attempt2.groups.find((g) => g.key === "exterior_lights").photos[0].storage_key).toBe(
      "org-1/inspections/veh-1/fresh-key.jpg",
    );
  });

  test("stops auto-retry on 403 VEHICLE_NOT_ASSIGNED", async () => {
    const draft = makeValidDraft(VEHICLE_INSPECTION_PHASES.START_OF_DAY);
    const mockApi = {
      uploadPhoto: jest.fn(),
      submitInspection: jest.fn(async () => ({
        ok: false,
        status: 403,
        errorCode: "VEHICLE_NOT_ASSIGNED",
        error: VEHICLE_CHECKLIST_ERRORS.VEHICLE_NOT_ASSIGNED,
      })),
    };
    const res = await submitOrQueueVehicleChecklistDraft(draft, {
      owner: OWNER_A,
      api: mockApi,
      online: true,
    });
    expect(res.ok).toBe(false);
    expect(res.draft.pendingSubmit).toBe(false);
    expect(res.error).toBe(VEHICLE_CHECKLIST_ERRORS.VEHICLE_NOT_ASSIGNED);
  });
});

describe("UI components: Do-Not-Drive warning, Sign-Off confirmation, Guidance, Vehicle Management", () => {
  test("VehicleInspectionForm renders Do-Not-Drive safety-critical criteria when a group fails and gates Submit on sign-off", () => {
    const failDraft = makeValidDraft(VEHICLE_INSPECTION_PHASES.START_OF_DAY, {
      sign_off_confirmed: false,
      groups: makeCompleteGroups(VEHICLE_INSPECTION_PHASES.START_OF_DAY, {
        cab_brakes_steering: { result: "fail", note: "Soft brake pedal", photos: [] },
      }),
    });

    let tree;
    act(() => {
      tree = renderer.create(
        React.createElement(VehicleInspectionForm, {
          phase: VEHICLE_INSPECTION_PHASES.START_OF_DAY,
          vehicle: SAMPLE_VEHICLE,
          draft: failDraft,
          onChangeDraft: jest.fn(),
          onSaveDraft: jest.fn(),
          onSubmit: jest.fn(),
          onOpenGuidance: jest.fn(),
        }),
      );
    });

    const safetyList = tree.root.findByProps({ testID: "safety-critical-defects-list" });
    const txt = textContent(safetyList);
    for (const defect of SAFETY_CRITICAL_DEFECTS) {
      expect(txt).toContain(defect);
    }

    // Submit button is disabled until the driver confirms sign-off.
    const submitBtn = tree.root.findByProps({
      testID: "vehicle-submit-inspection-btn",
    });
    expect(submitBtn.props.disabled).toBe(true);
    act(() => tree.unmount());
  });

  test("driver signs off with a confirmation showing their name and no drawn signature", () => {
    let current = makeValidDraft(VEHICLE_INSPECTION_PHASES.START_OF_DAY, {
      sign_off_name: "",
      sign_off_confirmed: false,
    });
    const onSubmit = jest.fn();
    function Harness() {
      const [draft, setDraft] = React.useState(current);
      return React.createElement(VehicleInspectionForm, {
        phase: VEHICLE_INSPECTION_PHASES.START_OF_DAY,
        vehicle: SAMPLE_VEHICLE,
        driverName: "Jordan Driver",
        draft,
        onChangeDraft: (next) => {
          current = next;
          setDraft(next);
        },
        onSaveDraft: jest.fn(),
        onSubmit,
        onOpenGuidance: jest.fn(),
      });
    }
    let tree;
    act(() => {
      tree = renderer.create(React.createElement(Harness));
    });
    const section = tree.root.findByProps({
      testID: "vehicle-sign-off-section",
    });
    expect(
      textContent(
        tree.root.findAllByProps({ testID: "vehicle-sign-off-name" })[0],
      ),
    ).toContain("Jordan Driver");
    expect(textContent(section)).toContain("I, Jordan Driver, confirm");
    const rendered = JSON.stringify(tree.toJSON());
    expect(rendered).not.toMatch(
      /Draw Driver Signature|Signature Captured|gesture-root/,
    );
    expect(
      tree.root.findAllByProps({ testID: "vehicle-open-signature-pad-btn" }),
    ).toHaveLength(0);
    expect(
      fs.existsSync(
        path.join(
          __dirname,
          "../src/components/VehicleChecklist/VehicleSignOffModal.jsx",
        ),
      ),
    ).toBe(false);

    const submit = () =>
      tree.root.findAllByProps({ testID: "vehicle-submit-inspection-btn" })[0];
    const checkbox = () =>
      tree.root.findAllByProps({
        testID: "vehicle-sign-off-confirm-checkbox",
      })[0];
    expect(submit().props.disabled).toBe(true);
    act(() => checkbox().props.onPress());
    expect(current.sign_off_confirmed).toBe(true);
    expect(current).not.toHaveProperty("signed_drawn");
    expect(submit().props.disabled).toBe(false);
    expect(buildVehicleInspectionBody(current).sign_off).toEqual({
      name: "Jordan Driver",
      confirmed: true,
    });
    act(() => checkbox().props.onPress());
    expect(submit().props.disabled).toBe(true);
    act(() => tree.unmount());
  });

  test("stored drafts drop signature state from the previous version", async () => {
    await AsyncStorage.setItem(
      VEHICLE_DRAFTS_STORAGE_KEY,
      JSON.stringify({
        owner: OWNER_A,
        drafts: {
          start_of_day: {
            ...makeValidDraft(),
            signature: "data:image/png;base64,AAAA",
          },
        },
      }),
    );
    const loaded = await loadVehicleChecklistDrafts(OWNER_A);
    expect(loaded.start_of_day).not.toHaveProperty("signed_drawn");
    expect(loaded.start_of_day).not.toHaveProperty("signature");
    const raw = await AsyncStorage.getItem(VEHICLE_DRAFTS_STORAGE_KEY);
    expect(raw).not.toContain("signed_drawn");
    expect(raw).not.toContain("base64");
    const saved = await saveVehicleChecklistDraft(
      "end_of_day",
      { ...makeValidDraft("end_of_day"), signed_drawn: true },
      OWNER_A,
    );
    expect(saved).not.toHaveProperty("signed_drawn");
    expect(
      await AsyncStorage.getItem(VEHICLE_DRAFTS_STORAGE_KEY),
    ).not.toContain("signed_drawn");
  });

  test("VehicleGuidanceModal renders all LD-001 Rev. 2 sections", () => {
    let tree;
    act(() => {
      tree = renderer.create(
        React.createElement(VehicleGuidanceModal, { visible: true, onClose: jest.fn() }),
      );
    });
    for (const section of VEHICLE_CHECKLIST_GUIDANCE_SECTIONS) {
      expect(tree.root.findByProps({ testID: `guidance-section-${section.id}` })).toBeTruthy();
    }
    act(() => tree.unmount());
  });

  test("VehicleManagementCard displays Out of Service banner and returned inspection photos without storage_key", () => {
    const todayData = {
      vehicle: { ...SAMPLE_VEHICLE, service_status: "out_of_service" },
      date: "2026-12-29",
      start_of_day: {
        id: "insp-1",
        mileage: 42150,
        has_fail: true,
        sign_off: { name: "Jordan Driver", signed_at: "2026-12-29T14:00:00Z" },
        review_status: "reviewed",
        review: { decision: "out_of_service", note: "Hold van until brakes repaired" },
        groups: [
          {
            key: "cab_brakes_steering",
            number: 6,
            label: "Cab, Brakes & Steering",
            result: "fail",
            note: "Soft brake pedal",
            // Updated contract shape: no storage_key on returned photos.
            photos: [
              {
                id: "att-1",
                kind: "image",
                content_type: "image/jpeg",
                size_bytes: 51200,
                filename: "brake-pedal.jpg",
                url: "https://cdn.example.test/signed/brake-pedal.jpg",
              },
            ],
          },
        ],
      },
      end_of_day: null,
    };

    let tree;
    act(() => {
      tree = renderer.create(
        React.createElement(VehicleManagementCard, {
          todayData,
          drafts: {},
          onOpenPhase: jest.fn(),
        }),
      );
    });
    expect(tree.root.findByProps({ testID: "vehicle-out-of-service-warning" })).toBeTruthy();
    const img = tree.root.findByProps({ accessibilityLabel: "brake-pedal.jpg" });
    expect(img.props.source).toEqual({ uri: "https://cdn.example.test/signed/brake-pedal.jpg" });
    act(() => tree.unmount());
  });
});

describe("Sign-out cleanup, account wipe & standing constraints", () => {
  test("clearUserDataOnSignOut deletes local draft photos (inside app dirs only) and clears storage", async () => {
    await saveVehicleChecklistDraft(
      "start_of_day",
      makeValidDraft("start_of_day", {
        groups: makeCompleteGroups("start_of_day", {
          tires_wheels_spare: {
            result: "fail",
            note: "Low tire",
            photos: [
              { localUri: "file:///data/user/0/app/cache/tire.jpg", filename: "tire.jpg" },
              { localUri: "content://media/external/images/99", filename: "user-gallery.jpg" },
            ],
          },
        }),
      }),
      OWNER_A,
    );
    await saveTodayVehicleCache({ vehicle: SAMPLE_VEHICLE, date: "2026-12-29" }, OWNER_A);

    const res = await clearUserDataOnSignOut();
    expect(res.held).toBe(false);
    expect(res.failed).toEqual([]);
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith("file:///data/user/0/app/cache/tire.jpg", {
      idempotent: true,
    });
    expect(FileSystem.deleteAsync).not.toHaveBeenCalledWith(
      "content://media/external/images/99",
      expect.anything(),
    );
    expect(await AsyncStorage.getItem(VEHICLE_DRAFTS_STORAGE_KEY)).toBeNull();
    expect(await AsyncStorage.getItem(VEHICLE_TODAY_CACHE_KEY)).toBeNull();
  });

  test("wipeLocalData clears vehicle checklist draft photos and preserves 9-step WIPE_STEPS list", async () => {
    expect(WIPE_STEPS).toHaveLength(9);
    await saveVehicleChecklistDraft(
      "end_of_day",
      makeValidDraft("end_of_day", {
        groups: makeCompleteGroups("end_of_day", {
          exterior_visibility: {
            result: "fail",
            note: "Cracked mirror",
            photos: [{ localUri: "file:///data/user/0/app/files/mirror.jpg", filename: "mirror.jpg" }],
          },
        }),
      }),
      OWNER_A,
    );

    const res = await wipeLocalData();
    expect(res.ok).toBe(true);
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith("file:///data/user/0/app/files/mirror.jpg", {
      idempotent: true,
    });
    expect(await AsyncStorage.getItem(VEHICLE_DRAFTS_STORAGE_KEY)).toBeNull();
  });

  test("keeps OFFLINE_STATUS_QUEUE_ENABLED false and never writes forbidden identifiers", () => {
    expect(OFFLINE_STATUS_QUEUE_ENABLED).toBe(false);
    const newFiles = [
      "src/constants/vehicleChecklist.js",
      "src/utils/vehicleChecklistAccess.js",
      "src/api/vehicleInspections.js",
      "src/utils/vehicleChecklistDrafts.js",
      "src/components/VehicleChecklist/VehicleChecklistEntryCard.jsx",
      "src/components/VehicleChecklist/VehicleManagementCard.jsx",
      "src/components/VehicleChecklist/VehicleGuidanceModal.jsx",
      "src/components/VehicleChecklist/VehicleChecklistAutoSync.jsx",
      "src/components/VehicleChecklist/VehicleChecklistAutoSyncRunner.jsx",
      "src/utils/vehicleChecklistEvents.js",
      "src/components/VehicleChecklist/VehicleInspectionForm.jsx",
      "src/app/vehicle/index.jsx",
    ];
    const forbidden = ["completed" + "At", "cancelled" + "At"];
    for (const rel of newFiles) {
      const content = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
      for (const word of forbidden) {
        expect(content).not.toContain(word);
      }
    }
  });
});
