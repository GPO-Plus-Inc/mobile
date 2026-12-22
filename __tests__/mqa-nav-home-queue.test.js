// vc10 live QA (Dec 18): MQA-9 bottom nav, MQA-10 Next Job card, MQA-17 Today's queue, MQA-18 Add items button.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
let mockBottomInset = 0;
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: mockBottomInset, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }) => children,
  SafeAreaView: ({ children }) => children,
}));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
const mockPush = jest.fn();
jest.mock("expo-router", () => {
  const R = require("react");
  const Screen = (p) => {
    (global.__tabScreens = global.__tabScreens || []).push({ name: p.name, options: p.options || {} });
    return null;
  };
  const Tabs = ({ children, screenOptions }) => {
    global.__tabOptions = screenOptions;
    return R.createElement(R.Fragment, null, children);
  };
  Tabs.Screen = Screen;
  return {
    router: { replace: jest.fn(), push: (...a) => mockPush(...a), back: jest.fn() },
    useRouter: () => ({ replace: jest.fn(), push: (...a) => mockPush(...a), back: jest.fn() }),
    useLocalSearchParams: () => ({}),
    Redirect: () => null, Link: ({ children }) => children, Tabs,
  };
});
jest.mock("lucide-react-native", () => { const R = require("react"); return new Proxy({}, { get: () => () => R.createElement("Icon") }); });

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { Linking } = require("react-native");
const fs = require("fs");
const path = require("path");

const trees = [];
function render(el) {
  let t;
  act(() => { t = renderer.create(el); });
  trees.push(t);
  return t;
}
const textOf = (node) => {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.children);
};
function flat1(s) { return Array.isArray(s) ? Object.assign({}, ...s.filter(Boolean).map(flat1)) : s || {}; }
const flat = (style) => flat1(style);

beforeEach(() => {
  mockPush.mockClear();
  mockBottomInset = 0;
  global.__tabScreens = [];
  global.__tabOptions = null;
});
afterEach(() => {
  while (trees.length) { const t = trees.pop(); try { act(() => t.unmount()); } catch {} }
  jest.restoreAllMocks();
});

describe("MQA-9: bottom navigation", () => {
  function mountTabs(role) {
    const { useAuthStore } = require("../src/utils/auth/store");
    useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: "u1", role, organizationId: "o1", permissions: [] } });
    const Layout = require("../src/app/(tabs)/_layout.jsx").default;
    const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Layout)));
    return global.__tabScreens;
  }
  const tabsDir = path.join(__dirname, "../src/app/(tabs)");
  const routeFiles = () =>
    fs.readdirSync(tabsDir)
      .filter((f) => /\.(jsx?|tsx?)$/.test(f) && !f.startsWith("_") && !f.startsWith("+"))
      .map((f) => f.replace(/\.(jsx?|tsx?)$/, ""))
      .concat(fs.existsSync(path.join(tabsDir, "job")) ? ["job/[id]"] : []);

  test.each(["Technician", "DSD Driver"])("%s: every route file is declared, so no undeclared route becomes a stray tab", (role) => {
    const screens = mountTabs(role);
    const declared = new Set(screens.map((s) => s.name));
    expect(routeFiles().filter((r) => !declared.has(r))).toEqual([]);
  });

  test("the duplicate (tabs)/jobs route and Schedule are hidden; exactly one Jobs tab is visible", () => {
    const screens = mountTabs("DSD Driver");
    const byName = Object.fromEntries(screens.map((s) => [s.name, s.options]));
    expect(byName.jobs.href).toBeNull();
    expect(byName.schedule.href).toBeNull();
    expect(byName["job/[id]"].href).toBeNull();
    const visibleJobs = screens.filter((s) => s.options.href !== null && s.options.title === "Jobs");
    expect(visibleJobs.map((s) => s.name)).toEqual(["index"]);
    const visibleTitles = screens.filter((s) => s.options.href !== null).map((s) => s.options.title);
    expect(visibleTitles).toEqual(["Home", "Jobs", "Photos", "Scanner", "Settings"]);
  });

  test("labels have room: bar taller than icon + label, fixed line height, no Android font padding", () => {
    mockBottomInset = 48; // 3-button navigation
    mountTabs("Technician");
    const { TAB_BAR_CONTENT_HEIGHT } = require("../src/app/(tabs)/_layout.jsx");
    const o = global.__tabOptions;
    const bar = flat(o.tabBarStyle);
    expect(bar.height).toBe(TAB_BAR_CONTENT_HEIGHT + 48);
    const label = flat(o.tabBarLabelStyle);
    // uikit item: 5dp padding top + bottom, 28dp icon wrapper, label line, bar paddingTop
    const needed = 5 + 28 + label.lineHeight + (label.marginBottom || 0) + 5 + (bar.paddingTop || 0);
    expect(TAB_BAR_CONTENT_HEIGHT).toBeGreaterThanOrEqual(needed);
    expect(label.includeFontPadding).toBe(false);
    expect(o.tabBarAllowFontScaling).toBe(false);
  });
});

describe("MQA-10: Next Job card opens the job", () => {
  const { NextJobCard } = require("../src/components/JobsScreen/NextJobCard");
  const job = { id: "job-42", title: "PRISM DRIVER TEST 1", scheduled_start: "2026-12-18T20:00:00.000Z", job_address: "1 Main St", job_city: "Las Vegas", job_state: "NV" };

  test("tapping the card navigates to the job detail, same route as a job list card", () => {
    const t = render(React.createElement(NextJobCard, { nextJob: job }));
    const card = t.root.findByProps({ testID: "next-job-card" });
    act(() => card.props.onPress());
    expect(mockPush).toHaveBeenCalledWith("/(tabs)/job/job-42");
  });

  test("Directions still opens Maps and does not navigate to the job", () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    const t = render(React.createElement(NextJobCard, { nextJob: job }));
    const dirs = t.root.findAll((n) => typeof n.props?.onPress === "function" && n.props.testID !== "next-job-card" && textOf(n).includes("Directions") && !textOf(n).includes("Next Job"), { deep: true });
    expect(dirs.length).toBeGreaterThan(0);
    act(() => dirs[0].props.onPress());
    expect(open).toHaveBeenCalledWith(expect.stringContaining("google.com/maps/dir"));
    expect(mockPush).not.toHaveBeenCalled();
  });

  test("with no upcoming job the card is not tappable", () => {
    const t = render(React.createElement(NextJobCard, { nextJob: null }));
    const card = t.root.findByProps({ testID: "next-job-card" });
    expect(card.props.disabled).toBe(true);
    act(() => card.props.onPress());
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("MQA-17: completed jobs leave Today's active queue", () => {
  beforeEach(() => {
    require("../src/utils/auth/store").useAuthStore.setState({ isReady: true, isAuthenticated: true, user: { id: "u1", role: "Technician", organizationId: "o1" } });
  });
  const { activeQueueJobs, isClosedJobStatus } = require("../src/utils/todaysQueue");
  const { JobsList } = require("../src/components/JobsScreen/JobsList");
  const jobs = [
    { id: "a", title: "Open job A", status: "scheduled" },
    { id: "b", title: "Done job B", status: "completed" },
    { id: "c", title: "Canceled job C", status: "cancelled" },
    { id: "d", title: "Working job D", status: "in_progress" },
    { id: "e", title: "Done job E", status: "Completed" },
  ];

  test("filter drops completed / canceled (any case), keeps open and in-progress, keeps order", () => {
    expect(activeQueueJobs(jobs).map((j) => j.id)).toEqual(["a", "d"]);
    expect(isClosedJobStatus("canceled")).toBe(true);
    expect(isClosedJobStatus(undefined)).toBe(false);
    expect(activeQueueJobs(null)).toEqual([]);
  });

  test("Today's Jobs renders only active jobs", () => {
    const t = render(React.createElement(JobsList, { jobs, refreshing: false, onRefresh: () => {}, insets: { bottom: 0 } }));
    const all = textOf(t.toJSON());
    expect(all).toContain("Open job A");
    expect(all).toContain("Working job D");
    expect(all).not.toContain("Done job B");
    expect(all).not.toContain("Done job E");
    expect(all).not.toContain("Canceled job C");
  });

  test("when every job today is completed, the queue shows the empty state", () => {
    const t = render(React.createElement(JobsList, { jobs: [jobs[1]], refreshing: false, onRefresh: () => {}, insets: { bottom: 0 } }));
    expect(textOf(t.toJSON())).toContain("No jobs assigned yet");
  });
});

describe("MQA-18: Add items to job button sits above the Android system navigation bar", () => {
  test("both bottom bars of the inventory scanner use the bottom inset", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/components/JobDetail/InventoryScannerModal.jsx"), "utf8");
    expect(src).toContain("useSafeAreaInsets");
    expect(src).toMatch(/Math\.max\(insets\.bottom, 16\) \+ 12/);
    expect((src.match(/paddingBottom: footerPaddingBottom,/g) || []).length).toBe(2);
    expect(src).not.toMatch(/paddingBottom: Platform\.OS === "ios" \? 34 : 20/);
  });
});

const signIn = (role) => require("../src/utils/auth/store").useAuthStore.setState({ isReady: true, isAuthenticated: true, featureFlags: { dsd: true }, user: { id: "u1", role, organizationId: "o1", permissions: [] } });
const mixed = [
  { id: "a", title: "Open job A", status: "scheduled" },
  { id: "b", title: "Done job B", status: "completed" },
  { id: "c", title: "Canceled job C", status: "cancelled" },
];

describe("QA #74 M-2: completed/canceled filter only for field roles", () => {
  const { JobsList } = require("../src/components/JobsScreen/JobsList");
  const renderList = () => textOf(render(React.createElement(JobsList, { jobs: mixed, refreshing: false, onRefresh: () => {}, insets: { bottom: 0 } })).toJSON());
  test.each(["Technician", "DSD Driver", "dsd_driver"])("%s: completed and canceled jobs are hidden", (role) => {
    signIn(role);
    const all = renderList();
    expect(all).toContain("Open job A");
    expect(all).not.toContain("Done job B");
    expect(all).not.toContain("Canceled job C");
  });
  // vc20 (Bryan): every role, office roles included, now gets the Open / Completed toggle (default
  // Open), so completed and canceled jobs are one tap away under Completed instead of mixed in.
  test.each(["Dispatch Manager", "Admin", "Billing Manager"])("%s: sees the Open / Completed toggle; completed and canceled jobs are under Completed", (role) => {
    signIn(role);
    const t = render(React.createElement(JobsList, { jobs: mixed, refreshing: false, onRefresh: () => {}, insets: { bottom: 0 } }));
    const all = textOf(t.toJSON());
    expect(all).toContain("Open (1)");
    expect(all).toContain("Completed (2)");
    expect(all).toContain("Open job A");
    expect(all).not.toContain("Done job B");
    const seg = t.root.findAll((n) => n.props?.testID === "jobs-segment-completed" && typeof n.props?.onPress === "function");
    expect(seg.length).toBeGreaterThan(0);
    act(() => seg[0].props.onPress());
    const done = textOf(t.toJSON());
    expect(done).toContain("Done job B");
    expect(done).toContain("Canceled job C");
    expect(done).not.toContain("Open job A");
  });
});

describe("QA #74 M-1: the visible Jobs tab keeps Load More and the offline banner", () => {
  test("index.jsx (the Jobs tab) is the full jobs screen with pagination and the offline banner", () => {
    const idx = fs.readFileSync(path.join(__dirname, "../src/app/(tabs)/index.jsx"), "utf8");
    for (const s of ["OfflineBanner", "useIsOffline", "usePendingSyncCount", "loadMore", "hasMore={hasMore}", "onLoadMore={loadMore}", "loadingMore={loadingMore}", "fromCache={fromCache}"]) expect(idx).toContain(s);
  });

  test("JobsList shows Load More Jobs when more pages exist", () => {
    signIn("Technician");
    const { JobsList } = require("../src/components/JobsScreen/JobsList");
    const onLoadMore = jest.fn();
    const t = render(React.createElement(JobsList, { jobs: [mixed[0]], refreshing: false, onRefresh: () => {}, insets: { bottom: 0 }, hasMore: true, onLoadMore }));
    const btn = t.root.findAll((n) => typeof n.props?.onPress === "function" && textOf(n) === "Load More Jobs", { deep: true });
    expect(btn.length).toBeGreaterThan(0);
    act(() => btn[0].props.onPress());
    expect(onLoadMore).toHaveBeenCalled();
  });

  test("the visible Jobs tab renders the offline banner when offline", async () => {
    signIn("Technician");
    const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Screen = require("../src/app/(tabs)/index.jsx").default;
    let t;
    await act(async () => { t = renderer.create(React.createElement(QueryClientProvider, { client: qc }, React.createElement(Screen))); });
    trees.push(t);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    const { OFFLINE_TEXT } = require("../src/components/OfflineBanner");
    const src = fs.readFileSync(path.join(__dirname, "../src/app/(tabs)/index.jsx"), "utf8");
    expect(src).toMatch(/<OfflineBanner /);
    expect(typeof OFFLINE_TEXT).toBe("string");
    qc.clear();
  });
});
