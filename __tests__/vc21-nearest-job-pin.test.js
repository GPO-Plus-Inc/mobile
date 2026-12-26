// vc21 (Bryan, Dec 24): pin & label the driver's nearest OPEN job at the top of the Jobs tab.
// Location privacy: the Jobs tab never asks the OS for location permission.
jest.setTimeout(30000);
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
// Security PR #92 L-1: the Jobs tab reads location only for a clocked-in, GPS-capable user who
// acknowledged the disclosure and is not in privacy mode. The ack lives in SecureStore.
const mockSecure = { store: {} };
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (k in mockSecure.store ? mockSecure.store[k] : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecure.store[k] = v; }),
  deleteItemAsync: jest.fn(async (k) => { delete mockSecure.store[k]; }),
}));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismissTo: jest.fn() },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), navigate: jest.fn() }),
  useLocalSearchParams: () => ({ id: "job-1" }),
  Redirect: () => null,
}));
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });

const mockLoc = {
  permission: "granted",
  lastKnown: null,
  current: null,
  hangCurrent: false,
};
jest.mock("expo-location", () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5 },
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: mockLoc.permission })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  getLastKnownPositionAsync: jest.fn(async () => mockLoc.lastKnown),
  getCurrentPositionAsync: jest.fn(() => (mockLoc.hangCurrent ? new Promise(() => {}) : Promise.resolve(mockLoc.current))),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  startLocationUpdatesAsync: jest.fn(async () => {}),
  stopLocationUpdatesAsync: jest.fn(async () => {}),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
}));

const mockState = { me: null, list: [], clockedIn: true };
jest.mock("../src/api/v1", () => {
  const actual = jest.requireActual("../src/api/v1");
  const request = async (p, init) => {
    const path = String(p).split("?")[0];
    const method = (init && init.method) || "GET";
    let body;
    if (path === "/v1/me") body = mockState.me;
    else if (path === "/v1/jobs" && method === "GET") body = { jobs: mockState.list.map((j) => ({ ...j })), hasMore: false };
    else if (path === "/v1/work-sessions") body = { isClockedIn: mockState.clockedIn, status: mockState.clockedIn ? "clocked_in" : "clocked_out" };
    else body = { items: [], data: [], activities: [], total: 0 };
    const text = JSON.stringify(body);
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text), headers: { get: () => null } };
  };
  return { ...actual, v1: actual.createV1Api(request) };
});

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const Location = require("expo-location");
const {
  extractJobCoordinates,
  haversineMiles,
  formatDistanceMiles,
  nearestBadgeLabel,
  pinNearestOpenJob,
} = require("../src/utils/nearestJob");
const { JobsList } = require("../src/components/JobsScreen/JobsList");
const { adaptJob } = require("../src/api/v1");
const { BLEND } = require("../src/constants/brand");

const textOf = (node) => {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (node.toJSON && node.children === undefined) return textOf(node.toJSON());
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  return textOf(node.children);
};
const flat = (style) => [].concat(style || []).flat(Infinity).reduce((a, s) => Object.assign(a, s || {}), {});
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); };
const badges = (tree) => tree.root.findAll((n) => n.props && n.props.testID === "nearest-job-badge" && typeof n.type === "string");

// Las Vegas area driver.
const DRIVER = { latitude: 36.1699, longitude: -115.1398 };
const job = (id, extra = {}) => ({
  id,
  title: "Job " + id,
  status: "assigned",
  client_name: "Client " + id,
  scheduled_start: "2026-12-26T18:00:00.000Z",
  ...extra,
});
// Distances from DRIVER grow with the latitude offset.
const FAR = job("far", { latitude: 36.2699, longitude: -115.1398 }); // ~6.9 mi
const MID = job("mid", { lat: 36.1999, lng: -115.1398 }); // ~2.1 mi
const NEAR = job("near", { service_location: { lat: 36.1759, lng: -115.1398 } }); // ~0.4 mi
const NOCOORD = job("nocoord", { address: "123 Main St" });

const trees = [];
function renderList(jobs, props = {}) {
  let t;
  act(() => { t = renderer.create(React.createElement(JobsList, { jobs, refreshing: false, onRefresh: () => {}, insets: { bottom: 0 }, ...props })); });
  trees.push(t);
  return t;
}
function cardTitles(tree) {
  // Card titles in render order.
  return tree.root
    .findAll((n) => typeof n.type === "string" && n.props && n.props.onPress === undefined && /^Job [a-z0-9-]+$/.test(textOf(n).trim()) && n.children && n.children.length === 1 && typeof n.children[0] === "string")
    .map((n) => textOf(n).trim());
}
async function openCompleted(tree) {
  const seg = tree.root.findAll((n) => n.props && n.props.testID === "jobs-segment-completed" && typeof n.props.onPress === "function")[0];
  await act(async () => { seg.props.onPress(); });
  await settle(2);
}

afterEach(() => {
  while (trees.length) {
    const t = trees.pop();
    try { act(() => t.unmount()); } catch {}
  }
  mockLoc.permission = "granted";
  mockLoc.lastKnown = null;
  mockLoc.current = null;
  mockLoc.hangCurrent = false;
  mockState.clockedIn = true;
  mockSecure.store = {};
  jest.clearAllMocks();
  const AsyncStorage = require("@react-native-async-storage/async-storage");
  return AsyncStorage.clear();
});

describe("nearestJob helpers", () => {
  it("computes Haversine distance in miles", () => {
    expect(haversineMiles(DRIVER, DRIVER)).toBeCloseTo(0, 6);
    // 1 degree of latitude ~ 69.09 mi
    expect(haversineMiles({ latitude: 0.0001, longitude: 10 }, { latitude: 1.0001, longitude: 10 })).toBeCloseTo(69.09, 0);
    // NYC -> LA ~ 2446 mi
    const d = haversineMiles({ latitude: 40.7128, longitude: -74.006 }, { latitude: 34.0522, longitude: -118.2437 });
    expect(d).toBeGreaterThan(2440);
    expect(d).toBeLessThan(2455);
    expect(haversineMiles(null, DRIVER)).toBeNull();
    expect(haversineMiles(DRIVER, { latitude: NaN, longitude: 1 })).toBeNull();
  });

  it("formats distances", () => {
    expect(formatDistanceMiles(0)).toBe("< 0.1 mi");
    expect(formatDistanceMiles(0.04)).toBe("< 0.1 mi");
    expect(formatDistanceMiles(0.42)).toBe("0.4 mi");
    expect(formatDistanceMiles(1.24)).toBe("1.2 mi");
    expect(formatDistanceMiles(12.4)).toBe("12 mi");
    expect(formatDistanceMiles(null)).toBeNull();
    expect(formatDistanceMiles(NaN)).toBeNull();
    expect(nearestBadgeLabel(0.42)).toBe("Nearest \u00b7 0.4 mi");
    expect(nearestBadgeLabel(null)).toBe("Nearest");
  });

  it("extracts coordinates from every supported shape", () => {
    expect(extractJobCoordinates({ latitude: 36.1, longitude: -115.1 })).toEqual({ latitude: 36.1, longitude: -115.1 });
    expect(extractJobCoordinates({ lat: "36.1", lng: "-115.1" })).toEqual({ latitude: 36.1, longitude: -115.1 });
    expect(extractJobCoordinates({ location: { lat: 36.1, lng: -115.1 } })).toEqual({ latitude: 36.1, longitude: -115.1 });
    expect(extractJobCoordinates({ location: { latitude: 36.1, longitude: -115.1 } })).toEqual({ latitude: 36.1, longitude: -115.1 });
    expect(extractJobCoordinates({ service_location: { lat: 36.1, lng: -115.1 } })).toEqual({ latitude: 36.1, longitude: -115.1 });
    expect(extractJobCoordinates({ serviceLocation: { latitude: 36.1, longitude: -115.1 } })).toEqual({ latitude: 36.1, longitude: -115.1 });
    expect(extractJobCoordinates({ customerLocation: { lat: 36.1, lng: -115.1 } })).toEqual({ latitude: 36.1, longitude: -115.1 });
    // GeoJSON is [lng, lat]
    expect(extractJobCoordinates({ location: { type: "Point", coordinates: [-115.1, 36.1] } })).toEqual({ latitude: 36.1, longitude: -115.1 });
    expect(extractJobCoordinates({ service_location: { geo: { coordinates: [-115.1, 36.1] } } })).toEqual({ latitude: 36.1, longitude: -115.1 });
    expect(extractJobCoordinates({ coordinates: [-115.1, 36.1] })).toEqual({ latitude: 36.1, longitude: -115.1 });
  });

  it("rejects missing, invalid, out-of-range and (0, 0) coordinates", () => {
    expect(extractJobCoordinates(null)).toBeNull();
    expect(extractJobCoordinates({})).toBeNull();
    expect(extractJobCoordinates({ address: "123 Main", city: "Las Vegas" })).toBeNull();
    expect(extractJobCoordinates({ latitude: null, longitude: null })).toBeNull();
    expect(extractJobCoordinates({ latitude: "abc", longitude: -115 })).toBeNull();
    expect(extractJobCoordinates({ latitude: 91, longitude: 10 })).toBeNull();
    expect(extractJobCoordinates({ lat: 10, lng: 181 })).toBeNull();
    expect(extractJobCoordinates({ latitude: 0, longitude: 0 })).toBeNull();
    expect(extractJobCoordinates({ location: { coordinates: [0, 0] } })).toBeNull();
    expect(extractJobCoordinates({ latitude: Infinity, longitude: 10 })).toBeNull();
  });

  it("adaptJob keeps coordinate fields from GET /v1/jobs", () => {
    const a = adaptJob({ id: "x", status: "assigned", service_location: { lat: 36.1, lng: -115.1 } });
    expect(extractJobCoordinates(a)).toEqual({ latitude: 36.1, longitude: -115.1 });
    const b = adaptJob({ id: "y", status: "assigned", latitude: 36.2, longitude: -115.2 });
    expect(extractJobCoordinates(b)).toEqual({ latitude: 36.2, longitude: -115.2 });
  });

  it("pins the nearest open job to index 0 without duplicating it and keeps the rest in order", () => {
    const open = [FAR, NOCOORD, MID, NEAR];
    const r = pinNearestOpenJob(open, DRIVER);
    expect(r.jobs.map((j) => j.id)).toEqual(["near", "far", "nocoord", "mid"]);
    expect(new Set(r.jobs).size).toBe(open.length);
    expect(r.nearestJobId).toBe("near");
    expect(r.nearestDistanceMiles).toBeGreaterThan(0.35);
    expect(r.nearestDistanceMiles).toBeLessThan(0.5);
    expect(open.map((j) => j.id)).toEqual(["far", "nocoord", "mid", "near"]); // input not mutated
  });

  it("breaks ties by earliest original order", () => {
    const a = job("a", { latitude: 36.18, longitude: -115.1398 });
    const b = job("b", { latitude: 36.1598, longitude: -115.1398 });
    const r = pinNearestOpenJob([FAR, a, b], DRIVER);
    expect(r.nearestJobId).toBe("a");
    expect(r.jobs.map((j) => j.id)).toEqual(["a", "far", "b"]);
  });

  it("falls back to the original order when there is no driver position or no job coordinates", () => {
    const open = [FAR, MID, NEAR];
    for (const pos of [null, undefined, {}, { latitude: NaN, longitude: 2 }, { latitude: 0, longitude: 0 }]) {
      const r = pinNearestOpenJob(open, pos);
      expect(r.jobs).toBe(open);
      expect(r.nearestJobId).toBeNull();
    }
    const noCoords = [NOCOORD, job("plain")];
    const r2 = pinNearestOpenJob(noCoords, DRIVER);
    expect(r2.jobs).toBe(noCoords);
    expect(r2.nearestJobId).toBeNull();
    expect(pinNearestOpenJob([], DRIVER).nearestJobId).toBeNull();
  });
});

describe("JobsList nearest badge", () => {
  it("renders the Nearest badge on the pinned Open job only", () => {
    const t = renderList([FAR, NOCOORD, MID, NEAR], { driverLocation: DRIVER });
    expect(cardTitles(t)).toEqual(["Job near", "Job far", "Job nocoord", "Job mid"]);
    const b = badges(t);
    expect(b).toHaveLength(1);
    expect(textOf(b[0])).toContain("Nearest \u00b7 0.4 mi");
    const style = flat(b[0].props.style);
    expect(style.backgroundColor).toBe(BLEND.primaryTint);
    expect(style.borderColor).toBe(BLEND.primaryTintBorder);
    // The badge sits inside the nearest card.
    let card = b[0].parent;
    while (card && typeof card.props?.onPress !== "function") card = card.parent;
    expect(textOf(card)).toContain("Job near");
  });

  it("keeps the Completed subtab in normal order with no Nearest badge", async () => {
    const done = [
      job("done-far", { status: "completed", latitude: 36.2699, longitude: -115.1398 }),
      job("done-near", { status: "completed", latitude: 36.1701, longitude: -115.1398 }),
      job("cancelled-1", { status: "cancelled", latitude: 36.17, longitude: -115.1398 }),
    ];
    const t = renderList([FAR, NEAR, ...done], { driverLocation: DRIVER });
    expect(badges(t)).toHaveLength(1);
    await openCompleted(t);
    expect(cardTitles(t)).toEqual(["Job done-far", "Job done-near", "Job cancelled-1"]);
    expect(badges(t)).toHaveLength(0);
  });

  it("shows no badge and normal order when driverLocation is missing", () => {
    const t = renderList([FAR, MID, NEAR]);
    expect(cardTitles(t)).toEqual(["Job far", "Job mid", "Job near"]);
    expect(badges(t)).toHaveLength(0);
    const t2 = renderList([FAR, MID, NEAR], { driverLocation: null });
    expect(cardTitles(t2)).toEqual(["Job far", "Job mid", "Job near"]);
    expect(badges(t2)).toHaveLength(0);
  });

  it("shows no badge and normal order when no open job has coordinates (today's Stage payload)", () => {
    const t = renderList([NOCOORD, job("plain-2"), job("plain-3")], { driverLocation: DRIVER });
    expect(cardTitles(t)).toEqual(["Job nocoord", "Job plain-2", "Job plain-3"]);
    expect(badges(t)).toHaveLength(0);
  });
});

describe("Jobs tab driver location (read-only, never prompts)", () => {
  function signIn(role = "Technician", id = "u-tech") {
    const { useAuthStore } = require("../src/utils/auth/store");
    mockState.me = { id, role, permissions: [] };
    useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id, role, organizationId: "o1", permissions: [] } });
  }
  function ackDisclosure(id = "u-tech") {
    mockSecure.store["prism.v1.locationDisclosureAck"] = JSON.stringify({ u: id });
  }
  async function renderJobsTab() {
    const QC = require("@tanstack/react-query");
    const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const Screen = require("../src/app/(tabs)/index.jsx").default;
    let t;
    await act(async () => {
      t = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen)));
    });
    trees.push(t);
    await settle(20);
    return { t, client };
  }

  beforeEach(() => {
    signIn();
    ackDisclosure();
    mockState.list = [FAR, MID, NEAR].map((j) => ({ ...j }));
  });

  it("pins the nearest open job when foreground permission is already granted", async () => {
    mockLoc.lastKnown = { coords: { latitude: DRIVER.latitude, longitude: DRIVER.longitude } };
    mockLoc.current = { coords: { latitude: DRIVER.latitude, longitude: DRIVER.longitude } };
    const { t, client } = await renderJobsTab();
    expect(Location.getForegroundPermissionsAsync).toHaveBeenCalled();
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(badges(t)).toHaveLength(1);
    expect(cardTitles(t)[0]).toBe("Job near");
    client.clear();
  });

  it.each(["denied", "undetermined"])("never prompts and keeps normal order when permission is %s", async (status) => {
    mockLoc.permission = status;
    mockLoc.current = { coords: { latitude: DRIVER.latitude, longitude: DRIVER.longitude } };
    const { t, client } = await renderJobsTab();
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.getLastKnownPositionAsync).not.toHaveBeenCalled();
    expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
    expect(badges(t)).toHaveLength(0);
    expect(cardTitles(t)).toEqual(["Job far", "Job mid", "Job near"]);
    client.clear();
  });

  it("falls back cleanly when the position read fails", async () => {
    Location.getLastKnownPositionAsync.mockRejectedValueOnce(new Error("unavailable"));
    Location.getCurrentPositionAsync.mockRejectedValueOnce(new Error("unavailable"));
    const { t, client } = await renderJobsTab();
    expect(badges(t)).toHaveLength(0);
    expect(cardTitles(t)).toEqual(["Job far", "Job mid", "Job near"]);
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    client.clear();
  });

  it("falls back cleanly when the current position times out and nothing was last known", async () => {
    jest.useFakeTimers();
    try {
      mockLoc.hangCurrent = true;
      const QC = require("@tanstack/react-query");
      const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      const Screen = require("../src/app/(tabs)/index.jsx").default;
      let t;
      await act(async () => {
        t = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen)));
      });
      trees.push(t);
      // Let the jobs query and the permission / last-known reads settle under fake timers.
      for (let i = 0; i < 10; i++) await act(async () => { await jest.advanceTimersByTimeAsync(20); });
      expect(Location.getCurrentPositionAsync).toHaveBeenCalled();
      await act(async () => { await jest.advanceTimersByTimeAsync(11000); });
      for (let i = 0; i < 3; i++) await act(async () => { await jest.advanceTimersByTimeAsync(20); });
      expect(badges(t)).toHaveLength(0);
      expect(cardTitles(t)).toEqual(["Job far", "Job mid", "Job near"]);
      expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
      act(() => t.unmount());
      trees.pop();
      client.clear();
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not update state after unmount", async () => {
    let resolveCurrent;
    Location.getCurrentPositionAsync.mockImplementationOnce(() => new Promise((r) => { resolveCurrent = r; }));
    const QC = require("@tanstack/react-query");
    const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const Screen = require("../src/app/(tabs)/index.jsx").default;
    let t;
    await act(async () => {
      t = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen)));
    });
    await settle(4);
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    act(() => t.unmount());
    await act(async () => { resolveCurrent({ coords: { latitude: DRIVER.latitude, longitude: DRIVER.longitude } }); });
    await settle(4);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    client.clear();
  });
});

// Security PR #92 follow-up: L-1 privacy gates, L-2 maxAge, L-3 no overlapping reads, L-4 AppState.
describe("Jobs tab driver location privacy gates (Security PR #92 L-1..L-4)", () => {
  const AsyncStorage = require("@react-native-async-storage/async-storage");
  const { RefreshControl } = require("react-native");
  const pos = () => ({ coords: { latitude: DRIVER.latitude, longitude: DRIVER.longitude } });
  let clients = [];
  function signInAs(role = "Technician", id = "u-tech") {
    const { useAuthStore } = require("../src/utils/auth/store");
    mockState.me = { id, role, permissions: [] };
    useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id, role, organizationId: "o1", permissions: [] } });
  }
  async function renderJobsTab() {
    const QC = require("@tanstack/react-query");
    const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    clients.push(client);
    const Screen = require("../src/app/(tabs)/index.jsx").default;
    let t;
    await act(async () => {
      t = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen)));
    });
    trees.push(t);
    await settle(20);
    return { t, client };
  }
  async function pullToRefresh(t) {
    const rc = t.root.findAllByType(RefreshControl)[0];
    await act(async () => { rc.props.onRefresh(); });
    await settle(20);
  }
  function expectNoLocationRead() {
    expect(Location.getForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(Location.getLastKnownPositionAsync).not.toHaveBeenCalled();
    expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
    expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  }
  function expectNormalOrder(t) {
    expect(badges(t)).toHaveLength(0);
    expect(cardTitles(t)).toEqual(["Job far", "Job mid", "Job near"]);
  }

  beforeEach(() => {
    signInAs();
    mockSecure.store["prism.v1.locationDisclosureAck"] = JSON.stringify({ u: "u-tech" });
    mockState.clockedIn = true;
    mockState.list = [FAR, MID, NEAR].map((j) => ({ ...j }));
    mockLoc.lastKnown = pos();
    mockLoc.current = pos();
  });
  afterEach(() => {
    while (clients.length) clients.pop().clear();
  });

  it("all gates satisfied + permission granted: reads with maxAge 60s and pins the nearest open job", async () => {
    const { t } = await renderJobsTab();
    expect(Location.getLastKnownPositionAsync).toHaveBeenCalledWith({ maxAge: 60000 });
    expect(badges(t)).toHaveLength(1);
    expect(cardTitles(t)[0]).toBe("Job near");
  });

  it("clocked out: no location read, no Nearest badge, normal order", async () => {
    mockState.clockedIn = false;
    const { t } = await renderJobsTab();
    expectNoLocationRead();
    expectNormalOrder(t);
    await pullToRefresh(t);
    expectNoLocationRead();
    expectNormalOrder(t);
  });

  it("privacy mode enabled: no location read, no Nearest badge", async () => {
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ privacyModeEnabled: true }));
    const { t } = await renderJobsTab();
    expectNoLocationRead();
    expectNormalOrder(t);
  });

  it.each(["Dispatch Manager", "Billing Manager", "Sales Manager"])("view-only role %s: no location read, no Nearest badge", async (role) => {
    signInAs(role);
    const { t } = await renderJobsTab();
    expectNoLocationRead();
    expect(badges(t)).toHaveLength(0);
  });

  it("disclosure not acknowledged by this user: no location read, no Nearest badge", async () => {
    mockSecure.store = {};
    const { t } = await renderJobsTab();
    expectNoLocationRead();
    expectNormalOrder(t);
  });

  it("disclosure acknowledged by a different user on a shared phone: no location read", async () => {
    mockSecure.store["prism.v1.locationDisclosureAck"] = JSON.stringify({ u: "someone-else" });
    const { t } = await renderJobsTab();
    expectNoLocationRead();
    expectNormalOrder(t);
  });

  it("clocking out after a fix was loaded clears the position and removes the Nearest badge", async () => {
    const { t, client } = await renderJobsTab();
    expect(badges(t)).toHaveLength(1);
    Location.getLastKnownPositionAsync.mockClear();
    Location.getCurrentPositionAsync.mockClear();
    mockState.clockedIn = false;
    await act(async () => {
      client.setQueryData(["work-status"], { isClockedIn: false, lunchActive: false, breakActive: false, totalSecondsToday: 0, lunchSecondsToday: 0, restSecondsToday: 0, breaksToday: [] });
    });
    await settle(10);
    expect(badges(t)).toHaveLength(0);
    expect(cardTitles(t)).toEqual(["Job far", "Job mid", "Job near"]);
    expect(Location.getLastKnownPositionAsync).not.toHaveBeenCalled();
    expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
  });

  it("enabling privacy mode after a fix was loaded clears the badge on the next refresh", async () => {
    const { t } = await renderJobsTab();
    expect(badges(t)).toHaveLength(1);
    await AsyncStorage.setItem("locationSettings", JSON.stringify({ privacyModeEnabled: true }));
    Location.getLastKnownPositionAsync.mockClear();
    Location.getCurrentPositionAsync.mockClear();
    await pullToRefresh(t);
    expect(Location.getLastKnownPositionAsync).not.toHaveBeenCalled();
    expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
    expectNormalOrder(t);
  });

  it("switching to a user who has not acknowledged the disclosure clears the badge", async () => {
    const { t } = await renderJobsTab();
    expect(badges(t)).toHaveLength(1);
    const { useAuthStore } = require("../src/utils/auth/store");
    Location.getLastKnownPositionAsync.mockClear();
    await act(async () => {
      useAuthStore.setState({ user: { id: "u-second", role: "Technician", organizationId: "o1", permissions: [] } });
    });
    await settle(10);
    expect(Location.getLastKnownPositionAsync).not.toHaveBeenCalled();
    expectNormalOrder(t);
  });

  it("coalesces overlapping refreshes into one follow-up read (no concurrent reads)", async () => {
    const { t } = await renderJobsTab();
    let active = 0;
    let maxActive = 0;
    let calls = 0;
    const resolvers = [];
    Location.getCurrentPositionAsync.mockImplementation(() => {
      calls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise((r) => resolvers.push((v) => { active -= 1; r(v); }));
    });
    const rc = t.root.findAllByType(RefreshControl)[0];
    await act(async () => { rc.props.onRefresh(); });
    await settle(6);
    expect(calls).toBe(1);
    await act(async () => { rc.props.onRefresh(); rc.props.onRefresh(); rc.props.onRefresh(); });
    await settle(6);
    expect(calls).toBe(1); // still waiting on the first read
    await act(async () => { resolvers.shift()(pos()); });
    await settle(6);
    expect(calls).toBe(2); // exactly one coalesced follow-up
    await act(async () => { resolvers.shift()(pos()); });
    await settle(6);
    expect(calls).toBe(2);
    expect(maxActive).toBe(1);
    expect(badges(t)).toHaveLength(1);
  });

  it("unmount during a pending read clears the 10s timeout timer", async () => {
    jest.useFakeTimers();
    const timersAdded = new Set();
    const delays = new Map();
    const cleared = new Set();
    const realSet = global.setTimeout;
    const realClear = global.clearTimeout;
    const hadSet = Object.prototype.hasOwnProperty.call(global, "setTimeout");
    const hadClear = Object.prototype.hasOwnProperty.call(global, "clearTimeout");
    const setSpy = jest.spyOn(global, "setTimeout").mockImplementation((fn, ms, ...a) => { const id = realSet(fn, ms, ...a); timersAdded.add(id); delays.set(id, ms); return id; });
    const clearSpy = jest.spyOn(global, "clearTimeout").mockImplementation((id) => { cleared.add(id); return realClear(id); });
    try {
      mockLoc.hangCurrent = true;
      const QC = require("@tanstack/react-query");
      const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
      clients.push(client);
      const Screen = require("../src/app/(tabs)/index.jsx").default;
      let t;
      await act(async () => {
        t = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen)));
      });
      for (let i = 0; i < 10; i++) await act(async () => { await jest.advanceTimersByTimeAsync(20); });
      expect(Location.getCurrentPositionAsync).toHaveBeenCalled();
      const pendingTimeout = [...timersAdded].find((id) => delays.get(id) === 10000 && !cleared.has(id));
      expect(pendingTimeout).toBeDefined();
      act(() => t.unmount());
      expect(cleared.has(pendingTimeout)).toBe(true);
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
      jest.useRealTimers();
      if (!hadSet || typeof global.setTimeout !== "function") global.setTimeout = realSet;
      if (!hadClear || typeof global.clearTimeout !== "function") global.clearTimeout = realClear;
    }
  });

  it("does not start the current-position read if unmounted during the permission check", async () => {
    let resolvePerm;
    Location.getForegroundPermissionsAsync.mockImplementationOnce(() => new Promise((r) => { resolvePerm = r; }));
    const QC = require("@tanstack/react-query");
    const client = new QC.QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    clients.push(client);
    const Screen = require("../src/app/(tabs)/index.jsx").default;
    let t;
    await act(async () => {
      t = renderer.create(React.createElement(QC.QueryClientProvider, { client }, React.createElement(Screen)));
    });
    await settle(10);
    expect(typeof resolvePerm).toBe("function");
    act(() => t.unmount());
    await act(async () => { resolvePerm({ status: "granted" }); });
    await settle(6);
    expect(Location.getLastKnownPositionAsync).not.toHaveBeenCalled();
    expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
  });

  it("re-checks permission and refreshes when the app returns to the foreground; removes the listener on unmount", async () => {
    const { AppState } = require("react-native");
    const handlers = [];
    const remove = jest.fn();
    const spy = jest.spyOn(AppState, "addEventListener").mockImplementation((evt, cb) => {
      if (evt === "change") handlers.push(cb);
      return { remove };
    });
    try {
      mockLoc.permission = "denied";
      const { t } = await renderJobsTab();
      expect(handlers.length).toBeGreaterThan(0);
      expectNormalOrder(t);
      mockLoc.permission = "granted";
      await act(async () => { handlers.forEach((h) => h("active")); });
      await settle(10);
      expect(badges(t)).toHaveLength(1);
      act(() => t.unmount());
      trees.pop();
      expect(remove).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
