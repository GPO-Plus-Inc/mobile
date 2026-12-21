// vc16: real-time 1-second "Hours Today", "Lunch" and "Break" counters on the clock-in / clock-out (Home) card.
// Minimal navigation object provided through React Navigation's NavigationContext.
let mockNavigation;
function makeNavigation() {
  const listeners = { focus: new Set(), blur: new Set() };
  return {
    focused: true,
    listeners,
    isFocused() { return this.focused; },
    addListener(type, cb) { listeners[type]?.add(cb); return () => listeners[type]?.delete(cb); },
    emit(type) { this.focused = type === "focus"; listeners[type]?.forEach((cb) => cb({ type })); },
    count() { return listeners.focus.size + listeners.blur.size; },
  };
}
jest.mock("lucide-react-native", () => {
  const R = require("react");
  return new Proxy({}, { get: () => () => R.createElement("Icon") });
});

const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { AppState } = require("react-native");
const {
  liveHoursWorkedSeconds,
  liveBreakSeconds,
  formatLiveDuration,
  liveLunchSeconds,
  activeBreakStartedAtMs,
} = require("../src/utils/liveWorkTimers");
const { DashboardCard } = require("../src/components/JobsScreen/DashboardCard");

const T0 = Date.parse("2026-12-21T18:00:00.000Z");

const session = (over = {}) => ({
  isClockedIn: true,
  lunchActive: false,
  breakActive: false,
  totalSecondsToday: 3720, // 1h 02m 00s
  lunchSecondsToday: 0,
  restSecondsToday: 65, // 1m 05s
  breaksToday: [],
  ...over,
});

const mutation = () => ({ mutate: jest.fn(), isPending: false, isLoading: false, isError: false });

let tree;
let appStateHandlers;
let removeSpy;

let liveIntervals;
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(T0);
  // Track only the 1 s live-ticker intervals (other timers, e.g. font loading, are unrelated).
  // Wrap the (fake) timers installed above so scheduling still goes through them.
  liveIntervals = new Set();
  const fakeSet = global.setInterval;
  const fakeClear = global.clearInterval;
  jest.spyOn(global, "setInterval").mockImplementation((fn, ms, ...rest) => {
    const id = fakeSet(fn, ms, ...rest);
    if (ms === 1000) liveIntervals.add(id);
    return id;
  });
  jest.spyOn(global, "clearInterval").mockImplementation((id) => {
    liveIntervals.delete(id);
    return fakeClear(id);
  });
  appStateHandlers = [];
  mockNavigation = makeNavigation();
  removeSpy = jest.fn();
  jest.spyOn(AppState, "addEventListener").mockImplementation((type, handler) => {
    appStateHandlers.push(handler);
    return { remove: removeSpy };
  });
});
afterEach(() => {
  if (tree) {
    act(() => tree.unmount());
    tree = null;
  }
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const { NavigationContext } = require("@react-navigation/core");
const withNav = (el) => React.createElement(NavigationContext.Provider, { value: mockNavigation }, el);

function renderCard(props = {}) {
  const s = props.workSession === undefined ? session() : props.workSession;
  const el = React.createElement(DashboardCard, {
    isClockedIn: !!s?.isClockedIn,
    timeToday: "SERVER-HOURS",
    lunchToday: "0m",
    restToday: "SERVER-BREAK",
    jobsCount: 1,
    lunchActive: !!s?.lunchActive,
    breakActive: !!s?.breakActive,
    clockMutation: mutation(),
    lunchMutation: mutation(),
    breakMutation: mutation(),
    workSession: s,
    workSessionFetchedAt: props.fetchedAt === undefined ? T0 : props.fetchedAt,
  });
  act(() => {
    tree = renderer.create(withNav(el));
  });
  return el;
}

function updateCard(el, props) {
  act(() => {
    tree.update(withNav(React.cloneElement(el, props)));
  });
}

// Read the value Text right after a label Text ("Hours Today", "Lunch", "Break").
function valueAfter(label) {
  const texts = tree.root.findAll((n) => n.type === "Text");
  const textOf = (n) => n.children.filter((c) => typeof c === "string").join("");
  const i = texts.findIndex((n) => textOf(n) === label);
  return { text: textOf(texts[i + 1]), node: texts[i + 1] };
}
const hours = () => valueAfter("Hours Today").text;
const brk = () => valueAfter("Break").text;

function advance(seconds) {
  act(() => {
    jest.advanceTimersByTime(seconds * 1000);
  });
}
function setAppState(next) {
  act(() => {
    appStateHandlers.forEach((h) => h(next));
  });
}

describe("live timer math", () => {
  test("hours advance every second while clocked in and not on break/lunch", () => {
    const s = session();
    expect(liveHoursWorkedSeconds(s, T0, T0)).toBe(3720);
    expect(liveHoursWorkedSeconds(s, T0, T0 + 1000)).toBe(3721);
    expect(liveHoursWorkedSeconds(s, T0, T0 + 14_999)).toBe(3734);
  });

  test("hours pause while on break or lunch, and when clocked out", () => {
    expect(liveHoursWorkedSeconds(session({ breakActive: true }), T0, T0 + 30_000)).toBe(3720);
    expect(liveHoursWorkedSeconds(session({ lunchActive: true }), T0, T0 + 30_000)).toBe(3720);
    expect(liveHoursWorkedSeconds(session({ isClockedIn: false }), T0, T0 + 30_000)).toBe(3720);
  });

  test("break advances every second only while a break is active", () => {
    const on = session({ breakActive: true });
    expect(liveBreakSeconds(on, T0, T0)).toBe(65);
    expect(liveBreakSeconds(on, T0, T0 + 3000)).toBe(68);
    expect(liveBreakSeconds(session(), T0, T0 + 3000)).toBe(65);
  });


  test("lunch advances every second only while lunch is active; hours pause on lunch", () => {
    const on = session({ lunchActive: true, lunchSecondsToday: 120 });
    expect(liveLunchSeconds(on, T0, T0)).toBe(120);
    expect(liveLunchSeconds(on, T0, T0 + 4000)).toBe(124);
    expect(liveLunchSeconds(session({ lunchSecondsToday: 120 }), T0, T0 + 4000)).toBe(120);
    expect(liveHoursWorkedSeconds(on, T0, T0 + 4000)).toBe(3720);
  });

  test("a 15 s server refresh re-anchors without jumping backwards", () => {
    const s = session();
    const local = liveHoursWorkedSeconds(s, T0, T0 + 15_000);
    const refreshed = session({ totalSecondsToday: 3735 });
    expect(liveHoursWorkedSeconds(refreshed, T0 + 15_000, T0 + 15_000)).toBe(local);
  });

  test("format keeps seconds visible and zero-padded", () => {
    expect(formatLiveDuration(0)).toBe("0s");
    expect(formatLiveDuration(62)).toBe("1m 02s");
    expect(formatLiveDuration(63)).toBe("1m 03s");
    expect(formatLiveDuration(3725)).toBe("1h 02m 05s");
    expect(formatLiveDuration(-1)).toBe("\u2014");
  });

  test("reads the open break started_at from breaksToday", () => {
    const s = session({
      breakActive: true,
      breaksToday: [
        { kind: "break", started_at: "2026-12-21T17:00:00.000Z", ended_at: "2026-12-21T17:05:00.000Z" },
        { kind: "break", started_at: "2026-12-21T17:58:55.000Z", ended_at: null },
      ],
    });
    expect(activeBreakStartedAtMs(s)).toBe(Date.parse("2026-12-21T17:58:55.000Z"));
  });
});

describe("DashboardCard live counters", () => {
  test("Hours Today ticks every second while clocked in, with tabular numerals", () => {
    renderCard();
    expect(hours()).toBe("1h 02m 00s");
    advance(1);
    expect(hours()).toBe("1h 02m 01s");
    advance(1);
    expect(hours()).toBe("1h 02m 02s");
    advance(3);
    expect(hours()).toBe("1h 02m 05s");
    // Break is not active, so it stays at the server total.
    expect(brk()).toBe("1m 05s");
    const flat = [].concat(valueAfter("Hours Today").node.props.style).reduce((a, s) => Object.assign(a, s || {}), {});
    expect(flat.fontVariant).toEqual(["tabular-nums"]);
  });

  test("on break: Break ticks every second in sync, Hours Today pauses at the break start", () => {
    renderCard({ workSession: session({ breakActive: true }) });
    expect(hours()).toBe("1h 02m 00s");
    expect(brk()).toBe("1m 05s");
    advance(1);
    expect(brk()).toBe("1m 06s");
    expect(hours()).toBe("1h 02m 00s");
    advance(9);
    expect(brk()).toBe("1m 15s");
    expect(hours()).toBe("1h 02m 00s");
    const flat = [].concat(valueAfter("Break").node.props.style).reduce((a, s) => Object.assign(a, s || {}), {});
    expect(flat.fontVariant).toEqual(["tabular-nums"]);
  });

  test("ending the break resumes Hours Today from the refreshed server total", () => {
    const el = renderCard({ workSession: session({ breakActive: true }) });
    advance(10);
    expect(brk()).toBe("1m 15s");
    jest.setSystemTime(T0 + 10_000);
    updateCard(el, {
      workSession: session({ breakActive: false, restSecondsToday: 75 }),
      workSessionFetchedAt: T0 + 10_000,
      breakActive: false,
    });
    expect(brk()).toBe("1m 15s");
    advance(2);
    expect(hours()).toBe("1h 02m 02s");
    expect(brk()).toBe("1m 15s");
  });


  test("on lunch: Lunch ticks every second with tabular numerals, Hours Today pauses", () => {
    renderCard({ workSession: session({ lunchActive: true, lunchSecondsToday: 120 }) });
    const lunch = () => valueAfter("Lunch").text;
    expect(lunch()).toBe("2m 00s");
    advance(1);
    expect(lunch()).toBe("2m 01s");
    advance(4);
    expect(lunch()).toBe("2m 05s");
    expect(hours()).toBe("1h 02m 00s");
    expect(brk()).toBe("1m 05s");
    const flat = [].concat(valueAfter("Lunch").node.props.style).reduce((a, s) => Object.assign(a, s || {}), {});
    expect(flat.fontVariant).toEqual(["tabular-nums"]);
  });

  test("lunch counter pauses in the background and re-syncs on foreground", () => {
    renderCard({ workSession: session({ lunchActive: true, lunchSecondsToday: 120 }) });
    const lunch = () => valueAfter("Lunch").text;
    setAppState("background");
    jest.setSystemTime(T0 + 30_000);
    expect(lunch()).toBe("2m 00s");
    setAppState("active");
    expect(lunch()).toBe("2m 30s");
    advance(1);
    expect(lunch()).toBe("2m 31s");
  });

  test("falls back to the server-formatted strings before the session loads", () => {
    renderCard({ workSession: null, fetchedAt: 0 });
    expect(hours()).toBe("SERVER-HOURS");
    expect(brk()).toBe("SERVER-BREAK");
  });

  test("pauses in the background and re-syncs immediately on foreground", () => {
    renderCard();
    advance(2);
    expect(hours()).toBe("1h 02m 02s");
    setAppState("background");
    expect(liveIntervals.size).toBe(0);
    // Time passes in the background without ticks.
    jest.setSystemTime(T0 + 62_000);
    advance(5);
    expect(hours()).toBe("1h 02m 02s");
    setAppState("active");
    expect(hours()).toBe("1h 03m 07s");
    advance(1);
    expect(hours()).toBe("1h 03m 08s");
  });

  test("pauses when the screen loses focus and re-syncs when focused again", () => {
    renderCard();
    advance(1);
    expect(hours()).toBe("1h 02m 01s");
    act(() => {
      mockNavigation.emit("blur");
    });
    expect(liveIntervals.size).toBe(0);
    jest.setSystemTime(T0 + 31_000);
    advance(3);
    expect(hours()).toBe("1h 02m 01s");
    act(() => {
      mockNavigation.emit("focus");
    });
    expect(hours()).toBe("1h 02m 34s");
  });

  test("cleans up the interval and AppState listener on unmount", () => {
    renderCard();
    expect(liveIntervals.size).toBe(1);
    act(() => tree.unmount());
    tree = null;
    expect(liveIntervals.size).toBe(0);
    expect(removeSpy).toHaveBeenCalled();
    expect(mockNavigation.count()).toBe(0);
  });
});
