// QA (Prism QA & Test) 0024 r3 (2/3) - mobile-6: wipeLocalData + clearOfflineData, REAL modules.
// r3: F2/F2b/F3 and N3 are plain tests; assertion bodies unchanged from r1.
process.env.EXPO_PUBLIC_SENTRY_DSN = "http://publickey@127.0.0.1:9/1"; // fake, never contacted (SDK mocked)
global.fetch = jest.fn();

const mockSecure = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockSecure.has(k) ? mockSecure.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecure.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecure.delete(k); }),
}));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-location", () => ({
  hasStartedLocationUpdatesAsync: jest.fn(async () => true),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///data/user/0/app/cache/",
  documentDirectory: "file:///data/user/0/app/files/",
  deleteAsync: jest.fn(async () => {}),
}));
const mockScope = { clearBreadcrumbs: jest.fn() };
jest.mock("@sentry/react-native", () => ({
  init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(),
  getCurrentScope: jest.fn(() => mockScope), getIsolationScope: jest.fn(() => mockScope),
}));

const SecureStore = require("expo-secure-store");
const AsyncStorage = require("@react-native-async-storage/async-storage");
const SecureStoreMod = require("expo-secure-store");
const Location = require("expo-location");
const FileSystem = require("expo-file-system/legacy");
const Sentry = require("@sentry/react-native");
const { tokenStorage, ACCESS_KEY, REFRESH_KEY } = require("../../src/api/tokenStorage");
const { apiClient } = require("../../src/api");
const { queryClient } = require("../../src/utils/queryClient");
const { useAuthStore } = require("../../src/utils/auth/store");
const crash = require("../../src/utils/crashReporting");
const { wipeLocalData, collectQueuedFileUris, WIPE_STEPS } = require("../../src/utils/wipeLocalData");
const { clearOfflineStorage, isOfflineStorageKey, OFFLINE_STORAGE_KEYS, CACHED_DATA_PREFIX } = require("../../src/api/offlineStorage");
const { BACKGROUND_LOCATION_TASK } = require("../../src/constants/location");

const CACHE = "file:///data/user/0/app/cache/";
const DOCS = "file:///data/user/0/app/files/";
const QUEUE = [
  { id: "1", type: "photo_upload", data: { jobId: "j", uri: `${CACHE}ImageManipulator/a.jpg` } },
  { id: "2", type: "photo_upload", data: { jobId: "j", uri: `${DOCS}photos/b.jpg` } },
  { id: "3", type: "photo_upload", data: { jobId: "j", uri: "content://media/external/images/1" } },
  { id: "4", type: "photo_upload", data: { jobId: "j", uri: "file:///storage/emulated/0/DCIM/Camera/mine.jpg" } },
  { id: "5", type: "photo_upload", data: { jobId: "j", uri: "file:///data/user/0/other.app/cache/x.jpg" } },
  { id: "6", type: "photo_upload", data: { jobId: "j", uri: "file:///data/user/0/app/cache-evil/x.jpg" } },
  { id: "7", type: "photo_upload", data: { jobId: "j", uri: "https://cdn.example.invalid/x.jpg" } },
  { id: "8", type: "signature_upload", data: { jobId: "j", dataUrl: "data:image/png;base64,AAAA" } },
  { id: "9", type: "api_call", endpoint: "/v1/x", data: {} },
];
const FOREIGN = { someOtherLibKey: "x", hasSeenOnboarding: "1", "jobs:v2:u1:technician:today": "{}", locationSettings: "{}", "branding:v1": "{}", OFFLINE_MODE: "1", showBreakHistory: "1" };

async function seed() {
  mockSecure.clear();
  mockSecure.set(ACCESS_KEY, "ACCESS-TOK"); mockSecure.set(REFRESH_KEY, "REFRESH-TOK");
  await AsyncStorage.clear();
  await AsyncStorage.multiSet([
    [OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS, JSON.stringify(QUEUE)],
    [OFFLINE_STORAGE_KEYS.LAST_SYNC_TIME, "t"],
    [`${CACHED_DATA_PREFIX}jobs`, "{}"], [`${CACHED_DATA_PREFIX}inventory:v2`, "{}"],
    ...Object.entries(FOREIGN),
  ]);
  queryClient.setQueryData(["jobs"], [{ id: 1 }]);
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1" }, auth: { user: { id: "u1" } } });
}
// What the wipe achieved, observed at the OS level.
async function effects() {
  return {
    backgroundLocation: Location.stopLocationUpdatesAsync.mock.calls.some((c) => c[0] === BACKGROUND_LOCATION_TASK),
    queuedFiles: FileSystem.deleteAsync.mock.calls.length > 0,
    secureStoreTokens: !mockSecure.has(ACCESS_KEY) && !mockSecure.has(REFRESH_KEY),
    apiSession: wipeSessionSpy.mock.calls.length > 0,
    asyncStorage: (await AsyncStorage.getAllKeys()).length === 0,
    queryCache: queryClient.getQueryCache().getAll().length === 0,
    authStore: useAuthStore.getState().isAuthenticated === false && useAuthStore.getState().user === null,
    sentryUser: Sentry.setUser.mock.calls.some((c) => c[0] === null),
    sentryBreadcrumbs: mockScope.clearBreadcrumbs.mock.calls.length > 0,
  };
}
let wipeSessionSpy;
let origClearAuth;
beforeAll(() => { crash.initCrashReporting(); origClearAuth = useAuthStore.getState().clearAuth; });
beforeEach(async () => {
  jest.clearAllMocks();
  Location.hasStartedLocationUpdatesAsync.mockResolvedValue(true);
  Location.stopLocationUpdatesAsync.mockResolvedValue();
  FileSystem.deleteAsync.mockResolvedValue();
  SecureStore.deleteItemAsync.mockImplementation(async (k) => { mockSecure.delete(k); });
  Sentry.setUser.mockImplementation(() => {});
  Sentry.getCurrentScope.mockImplementation(() => mockScope);
  useAuthStore.setState({ clearAuth: origClearAuth });
  await seed();
  wipeSessionSpy = jest.spyOn(apiClient, "wipeSession");
});
afterEach(() => { jest.restoreAllMocks(); queryClient.clear(); });

describe("QA 0024 (4) wipeLocalData clears everything, observed at the OS level", () => {
  test("SDK is enabled (DSN set) so the Sentry steps are real", () => {
    expect(crash.isCrashReportingEnabled()).toBe(true);
  });
  test("tokens (SecureStore), AsyncStorage (ALL keys incl. foreign), query cache, auth store, Sentry user+breadcrumbs, location task", async () => {
    const r = await wipeLocalData();
    expect(r).toMatchObject({ ok: true, failed: [] });
    expect(Object.values(await effects()).every(Boolean)).toBe(true);
    expect([...new Set(SecureStore.deleteItemAsync.mock.calls.map((c) => c[0]))].sort()).toEqual(
      // secfix F6: the full wipe deletes BOTH environments' token pairs (production legacy keys + stage suffix).
      // mobile #51 Security L-1: the wipe also deletes the per-user location disclosure acknowledgement.
      // PR #76 (#64 N-B): the status-queue wipe also deletes the queue index and its backup copy.
      [
        ACCESS_KEY, REFRESH_KEY, `${ACCESS_KEY}.stage`, `${REFRESH_KEY}.stage`, "prism.v1.locationDisclosureAck",
        "prism_status_queue_index", "prism_status_queue_index_bak",
        // vc19 startup fix: the full wipe also deletes the cached startup profile of both environments.
        "prism.v1.cachedProfile", "prism.v1.cachedProfile.stage",
      ].sort(),
    );
    expect(Location.stopLocationUpdatesAsync).toHaveBeenCalledWith("background-location-task");
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    expect(Sentry.setUser).toHaveBeenCalledWith(null);
    const s = useAuthStore.getState();
    expect([s.isAuthenticated, s.user, s.auth]).toEqual([false, null, null]);
  });
  test("the wipe makes NO network call (no logout; the server already revoked the sessions)", async () => {
    await wipeLocalData();
    expect(global.fetch).not.toHaveBeenCalled();
  });
  test("after the wipe the api client is signed out (a protected call is refused locally)", async () => {
    await wipeLocalData();
    await expect(apiClient.request("/v1/me")).rejects.toThrow();
    expect(global.fetch).not.toHaveBeenCalled();
  });
  test("idempotent: a second wipe on an already-empty device succeeds", async () => {
    await wipeLocalData();
    await expect(wipeLocalData()).resolves.toMatchObject({ ok: true, failed: [] });
  });
  test("no running location task: stop is skipped, still ok", async () => {
    Location.hasStartedLocationUpdatesAsync.mockResolvedValue(false);
    const r = await wipeLocalData();
    expect(Location.stopLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
  });
  test("Sentry user is cleared to null (never a replacement identity)", async () => {
    await wipeLocalData();
    for (const c of Sentry.setUser.mock.calls) expect(c[0]).toBeNull();
  });
});

describe("QA 0024 (4) only the app's own files are deleted, and nothing outside it", () => {
  test("deleteAsync is called only for file:// URIs under cacheDirectory/documentDirectory, with idempotent:true", async () => {
    await wipeLocalData();
    const deleted = FileSystem.deleteAsync.mock.calls.map((c) => c[0]).sort();
    // + signatures cache folder (Security L-1, signature sync r2).
    expect(deleted).toEqual([`${CACHE}ImageManipulator/a.jpg`, `${DOCS}photos/b.jpg`, `${CACHE}signatures/`].sort());
    for (const c of FileSystem.deleteAsync.mock.calls) expect(c[1]).toEqual({ idempotent: true });
    for (const bad of ["content://", "/storage/emulated/0", "other.app", "cache-evil", "https:", "data:"]) expect(deleted.join("|")).not.toContain(bad);
  });
  test("sibling-prefix directories and foreign roots are not matched (trailing-slash roots)", () => {
    const ops = [`${CACHE.slice(0, -1)}-evil/x`, `${CACHE.slice(0, -1)}X/x`, "file:///data/user/0/app/cach/x", "file:///data/user/0/app2/cache/x"].map((uri) => ({ data: { uri } }));
    expect(collectQueuedFileUris(ops, [CACHE, DOCS])).toEqual([]);
  });
  test("junk queue shapes never throw", () => {
    for (const q of [null, undefined, "x", 5, {}, [null, 1, "s", { data: null }, { data: { uri: 5 } }, { data: { uri: {} } }]]) expect(collectQueuedFileUris(q, [CACHE])).toEqual([]);
  });
  // Low finding F2: the check is a plain startsWith on the root, so a '..' segment or the root itself match.
  test("F2: a queued URI with a '..' path segment must not be deleted (it resolves outside the app dir)", () => {
    expect(collectQueuedFileUris([{ data: { uri: `${CACHE}../../../../../storage/emulated/0/DCIM/mine.jpg` } }], [CACHE])).toEqual([]);
  });
  test("F2b: a queued URI equal to the directory itself must not be deleted (it would remove the whole directory)", () => {
    expect(collectQueuedFileUris([{ data: { uri: CACHE } }, { data: { uri: DOCS } }], [CACHE, DOCS])).toEqual([]);
  });
});

describe("QA 0024 (4) best effort: one step failing never stops the rest", () => {
  const INJECT = {
    backgroundLocation: () => Location.hasStartedLocationUpdatesAsync.mockRejectedValue(new Error("no task manager")),
    queuedFiles: () => FileSystem.deleteAsync.mockRejectedValue(new Error("EBUSY")),
    secureStoreTokens: () => { jest.spyOn(tokenStorage, "wipe").mockRejectedValue(new Error("keystore locked")); },
    apiSession: () => { wipeSessionSpy.mockRejectedValue(new Error("x")); },
    asyncStorage: () => { AsyncStorage.clear.mockRejectedValueOnce(new Error("db locked")); AsyncStorage.getAllKeys.mockRejectedValueOnce(new Error("db locked")); },
    queryCache: () => { jest.spyOn(queryClient, "clear").mockImplementation(() => { throw new Error("x"); }); },
    authStore: () => { useAuthStore.setState({ clearAuth: () => { throw new Error("x"); } }); },
    sentryUser: () => { Sentry.setUser.mockImplementationOnce(() => { throw new Error("x"); }); },
    sentryBreadcrumbs: () => { Sentry.getCurrentScope.mockImplementationOnce(() => { throw new Error("x"); }); },
  };
  test("the injection table covers exactly the 9 steps", () => {
    expect(Object.keys(INJECT).sort()).toEqual(WIPE_STEPS.map(([n]) => n).sort());
  });
  test.each(Object.keys(INJECT))("only %s fails: it is reported, and every OTHER step still took effect", async (step) => {
    INJECT[step]();
    // observe effects that do not depend on the injected spy
    let r;
    await expect((async () => { r = await wipeLocalData(); })()).resolves.toBeUndefined();
    expect(r.ok).toBe(false);
    // apiClient.wipeSession() calls the same tokenStorage.wipe(), so a token-store failure is seen by both steps (a deliberate second attempt).
    const expectedFailed = step === "secureStoreTokens" ? ["secureStoreTokens", "apiSession"] : [step];
    expect(r.failed).toEqual(expectedFailed);
    expect(r.steps[step]).toBe("failed");
    for (const [name] of WIPE_STEPS) if (!expectedFailed.includes(name)) expect([name, r.steps[name]]).toEqual([name, "ok"]);
    const e = await effects().catch(() => ({}));
    for (const k of ["backgroundLocation", "queuedFiles", "queryCache", "sentryUser", "sentryBreadcrumbs", "asyncStorage", "authStore"]) {
      if (k === step) continue;
      // observable only where the injection did not replace the observed function
      if (k === "sentryUser" && step === "sentryUser") continue;
      expect([k, e[k]]).toEqual([k, true]);
    }
  });
  test("AsyncStorage.clear failing alone falls back to per-key removal and the step is ok", async () => {
    AsyncStorage.clear.mockRejectedValueOnce(new Error("db locked"));
    const r = await wipeLocalData();
    expect(r.steps.asyncStorage).toBe("ok");
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });
  test("one unreadable file does not stop the others; a corrupt queue does not block the storage wipe", async () => {
    FileSystem.deleteAsync.mockRejectedValueOnce(new Error("EBUSY"));
    let r = await wipeLocalData();
    // +1: the signatures cache folder (Security L-1, signature sync r2).
    expect(FileSystem.deleteAsync).toHaveBeenCalledTimes(3);
    expect(r.failed).toEqual(["queuedFiles"]);
    await seed(); await AsyncStorage.setItem(OFFLINE_STORAGE_KEYS.PENDING_OPERATIONS, "{not json");
    r = await wipeLocalData();
    expect(r.failed).toEqual(["queuedFiles"]);
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
  });
  test("every step failing at once still resolves (never rejects)", async () => {
    for (const f of Object.values(INJECT)) f();
    await expect(wipeLocalData()).resolves.toMatchObject({ ok: false });
  });
  // Low finding F3: tokenStorage.wipe() deletes the access token, then the refresh token, with no try/catch between them.
  test("F3: if deleting the ACCESS token fails, the REFRESH token is still removed", async () => {
    SecureStore.deleteItemAsync.mockImplementation(async (k) => { if (k === ACCESS_KEY) throw new Error("keystore locked"); mockSecure.delete(k); });
    await wipeLocalData();
    expect(mockSecure.has(REFRESH_KEY)).toBe(false);
  });
});

describe("QA 0024 (5) clearOfflineData / clearOfflineStorage", () => {
  const CACHED = ["offlineSync_cachedData_jobs", "offlineSync_cachedData_inventory:v2", "offlineSync_cachedData_a_b_c", "offlineSync_cachedData_", "offlineSync_cachedData_zoho_id"];
  const BASE = ["offlineSync_pendingOperations", "offlineSync_lastSyncTime", "offlineSync_cachedData"];
  const KEEP = [...Object.keys(FOREIGN), "offlineSyncOther", "offlineSync_cachedDataX", "xofflineSync_cachedData_1", "OFFLINESYNC_CACHEDDATA_1", "offline_cachedData_1"];
  test("removes the queue, last-sync, the legacy base key and EVERY offlineSync_cachedData_* key; leaves unrelated keys alone", async () => {
    await AsyncStorage.clear();
    await AsyncStorage.multiSet([...BASE, ...CACHED, ...KEEP].map((k) => [k, "v"]));
    const removed = await clearOfflineStorage();
    expect(removed.sort()).toEqual([...BASE, ...CACHED].sort());
    expect((await AsyncStorage.getAllKeys()).sort()).toEqual([...KEEP].sort());
  });
  test("isOfflineStorageKey: exact base keys and the cachedData_ prefix only; non-strings are false", () => {
    for (const k of [...BASE, ...CACHED]) expect(isOfflineStorageKey(k)).toBe(true);
    for (const k of [...KEEP, null, undefined, 5, {}, ""]) expect(isOfflineStorageKey(k)).toBe(false);
    expect(CACHED_DATA_PREFIX).toBe("offlineSync_cachedData_");
  });
  test("empty storage: no multiRemove call, returns []; storage errors propagate to the caller (hook catches)", async () => {
    await AsyncStorage.clear();
    const spy = AsyncStorage.multiRemove; spy.mockClear();
    expect(await clearOfflineStorage()).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    AsyncStorage.getAllKeys.mockRejectedValueOnce(new Error("db"));
    await expect(clearOfflineStorage()).rejects.toThrow("db");
  });
  test("storage with null keys list is handled", async () => {
    const fake = { getAllKeys: async () => null, multiRemove: jest.fn() };
    expect(await clearOfflineStorage(fake)).toEqual([]);
    expect(fake.multiRemove).not.toHaveBeenCalled();
  });
  test("the hook's clearOfflineData goes through it (source) and the old exact-key list is gone", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../../src/hooks/useOfflineSync.js"), "utf8");
    expect(src).toMatch(/await clearOfflineStorage\(\)/);
    expect(src).not.toMatch(/multiRemove\(Object\.values\(STORAGE_KEYS\)\)/);
    expect(src).toMatch(/offlineSync_|OFFLINE_STORAGE_KEYS/);
  });
});
