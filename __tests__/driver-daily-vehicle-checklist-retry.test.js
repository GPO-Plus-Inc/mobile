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
    assets: [
      {
        uri: "file:///data/user/0/app/cache/defect-1.jpg",
        fileName: "defect-1.jpg",
      },
    ],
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
      get: (_, name) => (props) =>
        React.createElement(View, {
          accessibilityLabel: String(name),
          ...props,
        }),
    },
  );
});
import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn() },
}));

import { useAuthStore } from "../src/utils/auth/store";
import { currentOwner } from "../src/utils/sessionOwner";
import { vehicleInspectionsApi } from "../src/api/vehicleInspections";
import { groupsForPhase } from "../src/constants/vehicleChecklist";
import { __resetNetworkStateForTests, setNetworkReachable } from "../src/utils/networkState";
import { clearUserDataOnSignOut } from "../src/utils/signOutCleanup";
import { queryClient } from "../src/utils/queryClient";
import VehicleChecklistAutoSync from "../src/components/VehicleChecklist/VehicleChecklistAutoSync";
import { VEHICLE_RECONNECT_CHECK_MS } from "../src/components/VehicleChecklist/VehicleChecklistAutoSyncRunner";
import { VehicleChecklistEntryCard } from "../src/components/VehicleChecklist/VehicleChecklistEntryCard";
import {
  loadVehicleChecklistDrafts,
  saveTodayVehicleCache,
  saveVehicleChecklistDraft,
  submitOrQueueVehicleChecklistDraft,
} from "../src/utils/vehicleChecklistDrafts";

const driver = (id = "driver-a") => ({
  id,
  organizationId: "org-1",
  name: id === "driver-a" ? "Jordan Driver" : "Other Driver",
  role: "DSD Driver",
  permissions: ["inventory.view.scoped", "stock.load", "stock.deliver", "stock.return"],
});

function signIn(user = driver()) {
  useAuthStore.getState().setAuth({
    isReady: true,
    isAuthenticated: true,
    user,
    featureFlags: { dsd: true },
  });
  useAuthStore.getState().setReady(true);
}

function draftFor(extra = {}) {
  const groups = {};
  for (const g of groupsForPhase("start_of_day"))
    groups[g.key] = { result: "pass", note: "", photos: [] };
  return {
    phase: "start_of_day",
    vehicle_id: "veh-1",
    client_submission_id: "vi_pending_0001",
    occurred_at: new Date().toISOString(),
    mileage: "42150",
    groups,
    notes: "",
    sign_off_name: "Jordan Driver",
    sign_off_confirmed: true,
    pendingSubmit: true,
    ...extra,
  };
}

function todayData(start = null) {
  return {
    vehicle: {
      id: "veh-1",
      name: "Van 12",
      license_plate: "TX-4421",
      service_status: "in_service",
    },
    date: "2026-12-29",
    groups: [],
    start_of_day: start,
    end_of_day: null,
  };
}

const inspection = () => ({
  id: "insp-1",
  client_submission_id: "vi_pending_0001",
  vehicle_id: "veh-1",
  phase: "start_of_day",
  date: "2026-12-29",
  mileage: 42150,
  groups: [],
  sign_off: { name: "Jordan Driver", signed_at: "2026-12-29T15:00:00Z" },
});

let appListeners;
let trees = [];
let localClient;
let serverToday;

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setImmediate(r));
    });
  }
}

async function renderApp({ home = false, sync = true } = {}) {
  let tree;
  await act(async () => {
    tree = renderer.create(
      React.createElement(
        QueryClientProvider,
        { client: localClient },
        sync ? React.createElement(VehicleChecklistAutoSync) : null,
        home ? React.createElement(VehicleChecklistEntryCard) : null,
      ),
    );
  });
  trees.push(tree);
  await flush();
  return tree;
}

async function reconnect() {
  await act(async () => {
    setNetworkReachable(true);
  });
  await flush();
}

async function foreground() {
  await act(async () => {
    for (const fn of [...appListeners]) fn("background");
    for (const fn of [...appListeners]) fn("active");
  });
  await flush();
}

const text = (tree) => JSON.stringify(tree.toJSON());
const pendingBanner = (tree) =>
  tree.root.findAll(
    (n) =>
      n.props && n.props.testID === "home-vehicle-pending-submission" && typeof n.type === "string",
  );

beforeEach(async () => {
  jest.restoreAllMocks();
  useAuthStore.getState().clearAuth();
  await AsyncStorage.clear();
  queryClient.clear();
  __resetNetworkStateForTests();
  setNetworkReachable(false);
  trees = [];
  appListeners = new Set();
  jest.spyOn(AppState, "addEventListener").mockImplementation((type, fn) => {
    if (type === "change") appListeners.add(fn);
    return { remove: () => appListeners.delete(fn) };
  });
  Object.defineProperty(AppState, "currentState", {
    value: "active",
    configurable: true,
    writable: true,
  });
  localClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });

  serverToday = todayData();
  jest.spyOn(vehicleInspectionsApi, "getToday").mockImplementation(async () => ({
    ok: true,
    status: 200,
    data: serverToday,
  }));
  jest
    .spyOn(vehicleInspectionsApi, "checkConnection")
    .mockImplementation(async () => ({ ok: false, status: 0 }));
  jest.spyOn(vehicleInspectionsApi, "uploadPhoto").mockImplementation(async () => ({
    ok: true,
    status: 201,
    attachment: {
      storage_key: "stored-key-1",
      content_type: "image/jpeg",
      filename: "tire.jpg",
    },
  }));
  jest.spyOn(vehicleInspectionsApi, "submitInspection").mockImplementation(async () => {
    const insp = inspection();
    serverToday = todayData(insp);
    return { ok: true, status: 201, data: insp };
  });
  signIn();
});

afterEach(async () => {
  for (const tree of trees) {
    await act(async () => tree.unmount());
  }
  localClient.clear();
  queryClient.clear();
  useAuthStore.getState().clearAuth();
  await AsyncStorage.clear();
  __resetNetworkStateForTests();
  jest.restoreAllMocks();
});

describe("app-level vehicle inspection retry", () => {
  test("is mounted in the root layout", () => {
    const root = fs.readFileSync(path.join(__dirname, "../src/app/_layout.jsx"), "utf8");
    expect(root).toContain("<VehicleChecklistAutoSync />");
  });

  test("reconnect sends a pending inspection without the vehicle screen and updates the Home card", async () => {
    const owner = currentOwner();
    const d = draftFor();
    d.groups.tires_wheels_spare = {
      result: "fail",
      note: "Low rear tire",
      photos: [
        {
          localUri: "file:///data/user/0/app/cache/tire.jpg",
          filename: "tire.jpg",
        },
      ],
    };
    await saveTodayVehicleCache(serverToday, owner);
    await submitOrQueueVehicleChecklistDraft(d, { owner, online: false });

    const tree = await renderApp({ home: true });
    expect(vehicleInspectionsApi.getToday).toHaveBeenCalled();
    expect(vehicleInspectionsApi.submitInspection).not.toHaveBeenCalled();
    expect(text(tree)).toContain("1 inspection waiting to send");
    expect(text(tree)).toContain("Waiting to send");

    // The first attempt uploads the photo but fails with a server error.
    vehicleInspectionsApi.submitInspection.mockResolvedValueOnce({
      ok: false,
      status: 503,
      errorCode: "SERVER_ERROR",
    });
    await reconnect();
    expect(vehicleInspectionsApi.uploadPhoto).toHaveBeenCalledTimes(1);
    expect(text(tree)).toContain("1 inspection waiting to send");

    await foreground();
    expect(vehicleInspectionsApi.submitInspection).toHaveBeenCalledTimes(2);
    expect(vehicleInspectionsApi.uploadPhoto).toHaveBeenCalledTimes(1);
    const first = vehicleInspectionsApi.submitInspection.mock.calls[0][0];
    const second = vehicleInspectionsApi.submitInspection.mock.calls[1][0];
    expect(second).toEqual(first);
    expect(second.client_submission_id).toBe("vi_pending_0001");
    expect(second.occurred_at).toBe(d.occurred_at);
    expect(second.groups.find((g) => g.key === "tires_wheels_spare").photos[0].storage_key).toBe(
      "stored-key-1",
    );
    expect(await loadVehicleChecklistDrafts(owner)).toEqual({});
    expect(text(tree)).not.toContain("waiting to send");
    expect(pendingBanner(tree)).toHaveLength(0);
    expect(text(tree)).toContain('"Done"');
  });

  test("Home card shows an inspection as waiting immediately after it is queued and removes the notice after reconnect", async () => {
    setNetworkReachable(true);
    const tree = await renderApp({ home: true });
    expect(text(tree)).not.toContain("waiting to send");
    setNetworkReachable(false);

    await act(async () => {
      await submitOrQueueVehicleChecklistDraft(draftFor(), { online: false });
    });
    await flush();
    expect(text(tree)).toContain("1 inspection waiting to send");

    // Home must update even if the follow-up refresh fails.
    vehicleInspectionsApi.getToday.mockResolvedValue({
      ok: false,
      status: 500,
    });
    await reconnect();
    expect(vehicleInspectionsApi.submitInspection).toHaveBeenCalledTimes(1);
    expect(text(tree)).not.toContain("waiting to send");
    expect(text(tree)).toContain('"Done"');
  });

  test("foreground retries a pending inspection; unsaved-for-submission drafts are not sent", async () => {
    const owner = currentOwner();
    await saveVehicleChecklistDraft("start_of_day", draftFor(), owner);
    await renderApp();
    expect(vehicleInspectionsApi.submitInspection).not.toHaveBeenCalled();

    await foreground();
    expect(vehicleInspectionsApi.submitInspection).toHaveBeenCalledTimes(1);

    await saveVehicleChecklistDraft(
      "start_of_day",
      draftFor({
        client_submission_id: "vi_unsubmitted_01",
        pendingSubmit: false,
      }),
      owner,
    );
    await foreground();
    expect(vehicleInspectionsApi.submitInspection).toHaveBeenCalledTimes(1);
  });

  test("sends pending work when the signed-in app starts", async () => {
    setNetworkReachable(true);
    await saveVehicleChecklistDraft("start_of_day", draftFor(), currentOwner());
    await renderApp();
    expect(vehicleInspectionsApi.submitInspection).toHaveBeenCalledTimes(1);
  });

  test("probes for reconnection only while an inspection is waiting", async () => {
    jest.useFakeTimers({
      doNotFake: ["setImmediate", "nextTick", "queueMicrotask"],
    });
    try {
      await renderApp();
      await act(async () => {
        jest.advanceTimersByTime(VEHICLE_RECONNECT_CHECK_MS);
      });
      await flush();
      expect(vehicleInspectionsApi.checkConnection).not.toHaveBeenCalled();

      await saveVehicleChecklistDraft("start_of_day", draftFor(), currentOwner());
      // Registering the draft does not submit it; the next connectivity check does.
      vehicleInspectionsApi.checkConnection.mockImplementation(async () => {
        setNetworkReachable(true);
        return { ok: true, status: 200 };
      });
      await act(async () => {
        jest.advanceTimersByTime(VEHICLE_RECONNECT_CHECK_MS);
      });
      await flush();
      expect(vehicleInspectionsApi.checkConnection).toHaveBeenCalledTimes(1);
      expect(vehicleInspectionsApi.submitInspection).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test("app-level retry and a manual submission share one in-flight submission", async () => {
    const owner = currentOwner();
    const d = draftFor();
    d.groups.tires_wheels_spare = {
      result: "fail",
      note: "Low rear tire",
      photos: [
        {
          localUri: "file:///data/user/0/app/cache/tire.jpg",
          filename: "tire.jpg",
        },
      ],
    };
    await saveVehicleChecklistDraft("start_of_day", d, owner);
    await renderApp();

    const gate = deferred();
    vehicleInspectionsApi.submitInspection.mockImplementationOnce(async () => {
      await gate.promise;
      return { ok: true, status: 201, data: inspection() };
    });

    await reconnect();
    expect(vehicleInspectionsApi.submitInspection).toHaveBeenCalledTimes(1);

    let manual;
    await act(async () => {
      manual = submitOrQueueVehicleChecklistDraft(d, { owner, online: true });
    });
    await foreground();
    expect(vehicleInspectionsApi.submitInspection).toHaveBeenCalledTimes(1);
    expect(vehicleInspectionsApi.uploadPhoto).toHaveBeenCalledTimes(1);

    let result;
    await act(async () => {
      gate.resolve();
      result = await manual;
    });
    await flush();
    expect(result.ok).toBe(true);
    expect(vehicleInspectionsApi.submitInspection).toHaveBeenCalledTimes(1);
    expect(await loadVehicleChecklistDrafts(owner)).toEqual({});

    // A stale screen copy cannot resend or recreate the completed inspection.
    const stale = await submitOrQueueVehicleChecklistDraft(d, {
      owner,
      online: true,
    });
    expect(stale.alreadySent).toBe(true);
    expect(vehicleInspectionsApi.submitInspection).toHaveBeenCalledTimes(1);
    expect(await loadVehicleChecklistDrafts(owner)).toEqual({});
  });

  test.each([
    [400, "VALIDATION_ERROR", "submit"],
    [403, "VEHICLE_NOT_ASSIGNED", "submit"],
    [409, "IDEMPOTENCY_CONFLICT", "submit"],
    [400, "VALIDATION_ERROR", "upload"],
    [403, "FORBIDDEN", "upload"],
    [409, "IDEMPOTENCY_CONFLICT", "upload"],
  ])("does not automatically retry a permanent %s %s (%s)", async (status, errorCode, stage) => {
    const owner = currentOwner();
    const d = draftFor();
    if (stage === "upload") {
      d.groups.tires_wheels_spare = {
        result: "fail",
        note: "Low rear tire",
        photos: [
          {
            localUri: "file:///data/user/0/app/cache/tire.jpg",
            filename: "tire.jpg",
          },
        ],
      };
      vehicleInspectionsApi.uploadPhoto.mockResolvedValue({
        ok: false,
        status,
        errorCode,
      });
    } else {
      vehicleInspectionsApi.submitInspection.mockResolvedValue({
        ok: false,
        status,
        errorCode,
      });
    }
    await saveVehicleChecklistDraft("start_of_day", d, owner);
    const tree = await renderApp({ home: true });

    await reconnect();
    const calls = () =>
      vehicleInspectionsApi.submitInspection.mock.calls.length +
      vehicleInspectionsApi.uploadPhoto.mock.calls.length;
    expect(calls()).toBe(1);
    const stored = (await loadVehicleChecklistDrafts(owner)).start_of_day;
    expect(stored.pendingSubmit).toBe(false);
    expect(stored.retryStopped).toBe(true);

    // Saving a stale copy must not re-enable automatic retries.
    await act(async () => {
      await saveVehicleChecklistDraft("start_of_day", d, owner);
    });
    await foreground();
    await act(async () => setNetworkReachable(false));
    await reconnect();
    expect(calls()).toBe(1);
    expect(text(tree)).not.toContain("waiting to send");
    expect(text(tree)).toContain("An inspection could not be sent.");
  });

  test.each([
    ["signed out", null],
    ["technician", { ...driver(), role: "Technician" }],
    ["admin", { ...driver(), role: "Admin" }],
    ["driver without submit permission", { ...driver(), permissions: ["inventory.view.scoped"] }],
  ])("does not listen or retry for %s", async (_name, user) => {
    await saveVehicleChecklistDraft("start_of_day", draftFor(), currentOwner());
    if (user) {
      const owner = currentOwner();
      // Keep a draft for this same user id.
      signIn(user);
      await saveVehicleChecklistDraft("start_of_day", draftFor(), owner);
    } else {
      useAuthStore.getState().clearAuth();
    }
    await renderApp();
    expect(appListeners.size).toBe(0);
    await reconnect();
    await foreground();
    expect(vehicleInspectionsApi.submitInspection).not.toHaveBeenCalled();
  });

  test("does not run while the DSD feature is off", async () => {
    await saveVehicleChecklistDraft("start_of_day", draftFor(), currentOwner());
    useAuthStore.getState().setFeatureFlags({ dsd: false });
    await renderApp();
    await reconnect();
    expect(appListeners.size).toBe(0);
    expect(vehicleInspectionsApi.submitInspection).not.toHaveBeenCalled();
  });

  test("removes listeners and timers on unmount", async () => {
    const clear = jest.spyOn(global, "clearInterval");
    await saveVehicleChecklistDraft("start_of_day", draftFor(), currentOwner());
    const tree = await renderApp();
    expect(appListeners.size).toBe(1);
    await act(async () => tree.unmount());
    trees = trees.filter((t) => t !== tree);
    expect(appListeners.size).toBe(0);
    expect(clear).toHaveBeenCalled();
    await reconnect();
    expect(vehicleInspectionsApi.submitInspection).not.toHaveBeenCalled();
  });

  test("stops an in-flight upload on sign-out and does not restore the cleared draft", async () => {
    const owner = currentOwner();
    const d = draftFor();
    d.groups.tires_wheels_spare = {
      result: "fail",
      note: "Low rear tire",
      photos: [
        {
          localUri: "file:///data/user/0/app/cache/tire.jpg",
          filename: "tire.jpg",
        },
      ],
    };
    await saveVehicleChecklistDraft("start_of_day", d, owner);
    await renderApp();

    const gate = deferred();
    vehicleInspectionsApi.uploadPhoto.mockImplementationOnce(async () => {
      await gate.promise;
      return {
        ok: true,
        status: 201,
        attachment: {
          storage_key: "late-key",
          content_type: "image/jpeg",
          filename: "tire.jpg",
        },
      };
    });
    await reconnect();
    expect(vehicleInspectionsApi.uploadPhoto).toHaveBeenCalledTimes(1);

    await act(async () => {
      await clearUserDataOnSignOut();
      useAuthStore.getState().clearAuth();
    });
    await flush();
    expect(appListeners.size).toBe(0);

    await act(async () => gate.resolve());
    await flush();
    expect(vehicleInspectionsApi.submitInspection).not.toHaveBeenCalled();
    expect(await loadVehicleChecklistDrafts(owner)).toEqual({});
    await foreground();
    expect(vehicleInspectionsApi.submitInspection).not.toHaveBeenCalled();
  });

  test("stops the previous user's inspection when another user signs in", async () => {
    const ownerA = currentOwner();
    const d = draftFor();
    d.groups.tires_wheels_spare = {
      result: "fail",
      note: "Low rear tire",
      photos: [
        {
          localUri: "file:///data/user/0/app/cache/tire.jpg",
          filename: "tire.jpg",
        },
      ],
    };
    await saveVehicleChecklistDraft("start_of_day", d, ownerA);
    const tree = await renderApp({ home: true });
    expect(text(tree)).toContain("1 inspection waiting to send");

    const gate = deferred();
    vehicleInspectionsApi.uploadPhoto.mockImplementationOnce(async () => {
      await gate.promise;
      return {
        ok: true,
        status: 201,
        attachment: {
          storage_key: "late-key",
          content_type: "image/jpeg",
          filename: "tire.jpg",
        },
      };
    });
    await reconnect();

    await act(async () => signIn(driver("driver-b")));
    await flush();
    await act(async () => gate.resolve());
    await flush();

    expect(vehicleInspectionsApi.submitInspection).not.toHaveBeenCalled();
    expect(text(tree)).not.toContain("waiting to send");
    await foreground();
    expect(vehicleInspectionsApi.submitInspection).not.toHaveBeenCalled();
    expect(appListeners.size).toBe(1);
  });
});
