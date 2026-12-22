// vc17 (Bryan): maximize usable space on the job detail screen while a job is being worked.
//  - After Start Job (in progress, or paused mid-job) the top PRISM+ tab bar is hidden on job/[id];
//    before Start and once completed / cancelled, and on every other tab, it stays visible.
//  - JobHeader applies the status-bar top inset exactly once, and only while that top bar is hidden.
//  - The clipped client-name subtitle under the job title is removed; the title can wrap to 2 lines.
//  - Current Time / JOB TIME collapse into one compact horizontal strip.
//  - The sticky CTA bar no longer repeats the bottom inset the tab bar already applies.
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 48, bottom: 48, left: 0, right: 0 }),
}));
jest.mock("expo-router", () => ({ router: { back: jest.fn(), replace: jest.fn(), push: jest.fn() } }));
jest.mock("lucide-react-native", () => {
  const R = require("react");
  return new Proxy({}, { get: () => () => R.createElement("Icon") });
});
jest.mock("../src/utils/useBranding", () => ({ __esModule: true, default: () => ({ accent: "#123456", header: null }) }));

const fs = require("fs");
const path = require("path");
const React = require("react");
const renderer = require("react-test-renderer");
const { act } = renderer;
const { JobHeader } = require("../src/components/JobDetail/JobHeader");
const { ActionButtons } = require("../src/components/JobDetail/ActionButtons");
const store = require("../src/utils/workingJobHeader");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const flat = (style) => [].concat(style || []).flat(Infinity).reduce((a, s) => Object.assign(a, s || {}), {});

let tree;
function mount(el) {
  act(() => {
    tree = renderer.create(el);
  });
  return tree.toJSON();
}
afterEach(() => {
  if (tree) {
    act(() => tree.unmount());
    tree = null;
  }
  store.resetWorkingJobHeaderHidden();
});

const job = { title: "QA DSD Prism Test Job 23 - 2026-12-21", client_name: "QA DSD Client" };
const header = (props = {}) =>
  React.createElement(JobHeader, { job, formattedTime: "3:57", isTimerActive: false, currentTime: new Date(2026, 11, 21, 18, 32), ...props });
const byId = (id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string");

describe("isWorkingJob: Start Job is the trigger", () => {
  const { isWorkingJob } = store;
  test("before Start Job the job is not being worked", () => {
    for (const status of ["pending", "assigned", "scheduled", "Assigned"]) {
      expect(isWorkingJob({ status, actual_start: null })).toBe(false);
      expect(isWorkingJob({ status })).toBe(false);
    }
  });
  test("in progress is being worked", () => {
    expect(isWorkingJob({ status: "in_progress", actual_start: "2026-12-21T20:00:00Z" })).toBe(true);
    expect(isWorkingJob({ status: "IN_PROGRESS" })).toBe(true);
  });
  test("paused mid-job (Pause sends scheduled; API maps it to assigned) is still being worked", () => {
    for (const status of ["scheduled", "assigned", "paused"]) {
      expect(isWorkingJob({ status, actual_start: "2026-12-21T20:00:00Z" })).toBe(true);
    }
  });
  test("completed / cancelled are not being worked, even with a start time", () => {
    expect(isWorkingJob({ status: "completed", actual_start: "2026-12-21T20:00:00Z" })).toBe(false);
    expect(isWorkingJob({ status: "cancelled", actual_start: "2026-12-21T20:00:00Z" })).toBe(false);
    expect(isWorkingJob(null)).toBe(false);
    expect(isWorkingJob(undefined)).toBe(false);
  });
});

describe("top PRISM+ bar visibility on job/[id]", () => {
  test("tabs layout: job/[id] headerShown follows the working-job flag (default visible)", () => {
    const layout = read("src/app/(tabs)/_layout.jsx");
    const block = layout.slice(layout.indexOf('name="job/[id]"'));
    const opts = block.slice(0, block.indexOf("</Tabs.Screen>"));
    expect(opts).toMatch(/headerShown: !workingJobHeaderHidden,/);
    expect(layout).toMatch(/headerShown: true,/);
    // No other tab screen hides its header.
    expect(layout.match(/headerShown: false/g)).toBeNull();
    store.resetWorkingJobHeaderHidden();
    expect(store.getWorkingJobHeaderHidden()).toBe(false);
  });

  test("store publishes and resets the hidden flag", () => {
    expect(store.getWorkingJobHeaderHidden()).toBe(false);
    store.setWorkingJobHeaderHidden(true);
    expect(store.getWorkingJobHeaderHidden()).toBe(true);
    store.resetWorkingJobHeaderHidden();
    expect(store.getWorkingJobHeaderHidden()).toBe(false);
  });

  test("job screen drives the flag from the job state and resets it on blur / unmount", () => {
    const src = read("src/app/(tabs)/job/[id].jsx");
    expect(src).toMatch(/const workingJob = isWorkingJob\(job\);/);
    expect(src).toMatch(/setWorkingJobHeaderHidden\(workingJob && screenFocused\);/);
    expect(src).toMatch(/return \(\) => resetWorkingJobHeaderHidden\(\);/);
    expect(src).toMatch(/navigation\.addListener\("blur"/);
    expect(src).toMatch(/topHeaderHidden=\{workingJob\}/);
  });
});

describe("JobHeader top spacing in both states", () => {
  test("top PRISM+ bar visible (scheduled / completed): no status-bar inset, compact padding", () => {
    const s = flat(mount(header()).props.style);
    expect(s.paddingTop).toBeGreaterThanOrEqual(4);
    expect(s.paddingTop).toBeLessThanOrEqual(8);
  });

  test("top PRISM+ bar hidden (in progress / paused): exactly one status-bar inset", () => {
    const s = flat(mount(header({ topHeaderHidden: true })).props.style);
    expect(s.paddingTop).toBeGreaterThanOrEqual(48);
    expect(s.paddingTop).toBeLessThanOrEqual(48 + 6);
  });

  test("back button + full job title share one row; back target is at least 44px", () => {
    const root = mount(header({ topHeaderHidden: true }));
    const row = byId("job-header-title-row")[0];
    expect(flat(row.props.style).flexDirection).toBe("row");
    const back = byId("job-header-back")[0];
    const bs = flat(back.props.style);
    expect(bs.width).toBeGreaterThanOrEqual(44);
    expect(bs.height).toBeGreaterThanOrEqual(44);
    const title = byId("job-header-title")[0];
    expect(title.children.join("")).toBe(job.title);
    expect(root).toBeTruthy();
  });
});

describe("JobHeader text is never clipped", () => {
  test("the clipped client-name subtitle is gone from the header", () => {
    mount(header());
    const texts = tree.root.findAll((n) => n.type === "Text").map((n) => n.children.join(""));
    expect(texts).not.toContain(job.client_name);
    expect(read("src/components/JobDetail/JobHeader.jsx")).not.toMatch(/client_name/);
  });

  test("title wraps to at most 2 lines with a line height that fits the font, no fixed height or clipping", () => {
    mount(header());
    const title = byId("job-header-title")[0];
    expect(title.props.numberOfLines).toBe(2);
    const s = flat(title.props.style);
    expect(s.lineHeight).toBeGreaterThanOrEqual(s.fontSize * 1.3);
    expect(s.height).toBeUndefined();
    expect(s.maxHeight).toBeUndefined();
    const src = read("src/components/JobDetail/JobHeader.jsx");
    expect(src).not.toMatch(/overflow:\s*["']hidden["']/);
    expect(src).not.toMatch(/marginTop:\s*-/);
  });

  test("every header text has no fixed height", () => {
    mount(header({ topHeaderHidden: true }));
    for (const t of tree.root.findAll((n) => n.type === "Text")) {
      const s = flat(t.props.style);
      expect(s.height).toBeUndefined();
      expect(s.maxHeight).toBeUndefined();
      if (s.lineHeight != null) expect(s.lineHeight).toBeGreaterThanOrEqual(s.fontSize * 1.2);
    }
  });
});

describe("compact single-row timer strip", () => {
  test("JOB TIME, status badge and current time sit in one horizontal strip", () => {
    mount(header());
    const strip = byId("job-header-timer-strip")[0];
    const s = flat(strip.props.style);
    expect(s.flexDirection).toBe("row");
    expect(s.marginTop).toBeLessThanOrEqual(6);
    expect(byId("job-header-job-time")[0].children.join("")).toBe("3:57");
    expect(byId("job-header-status")[0].children.join("")).toBe("Paused");
    expect(byId("job-header-current-time")[0].children.join("")).toMatch(/6:32/);
    const texts = tree.root.findAll((n) => n.type === "Text").map((n) => n.children.join(""));
    expect(texts).not.toContain("Current Time");
    expect(texts.join(" ")).not.toMatch(/GPS tracking and activity logging/);
  });

  test("live state shows LIVE", () => {
    mount(header({ isTimerActive: true }));
    expect(byId("job-header-status")[0].children.join("")).toBe("Live");
  });

  test("header is two compact rows: title row + timer strip", () => {
    const root = mount(header());
    const views = root.children.filter((c) => c && c.type === "View");
    expect(views.map((v) => v.props.testID)).toEqual(["job-header-title-row", "job-header-timer-strip"]);
  });
});

describe("sticky CTA bar above the bottom tab bar", () => {
  const icon = () => null;
  const states = {
    scheduled: [{ label: "Start Job", action: jest.fn(), color: "#287A71", icon }],
    in_progress: [
      { label: "Complete Job", action: jest.fn(), color: "#287A71", icon },
      { label: "Pause Job", action: jest.fn(), color: "#F59E0B", icon },
    ],
    paused: [{ label: "Start Job", action: jest.fn(), color: "#287A71", icon }],
    completed: [{ label: "Restart Job", action: jest.fn(), color: "#287A71", icon }],
  };

  for (const [status, actions] of Object.entries(states)) {
    test(status + ": no repeated bottom inset, slim padding, buttons >= 44px", () => {
      const root = mount(React.createElement(ActionButtons, { statusActions: actions, updating: false, job: { status } }));
      const s = flat(root.props.style);
      expect(s.paddingBottom).toBeLessThanOrEqual(8);
      expect(s.paddingBottom).toBeGreaterThanOrEqual(6);
      expect(s.paddingTop).toBeLessThanOrEqual(8);
      expect(s.paddingTop).toBeGreaterThanOrEqual(6);
      const buttons = tree.root.findAll((n) => typeof n.type !== "string" && typeof n.props?.onPress === "function" && n.props.disabled !== undefined && flat(n.props.style).flex === 1);
      expect(buttons.length).toBeGreaterThanOrEqual(actions.length);
      for (const b of buttons) {
        const bs = flat(b.props.style);
        // paddingVertical 12 * 2 + 16px label line (>= 20) >= 44.
        expect((bs.paddingVertical || 0) * 2 + 20).toBeGreaterThanOrEqual(44);
      }
    });
  }

  test("ActionButtons and the job scroll no longer read the bottom inset", () => {
    const code = (p) => read(p).replace(/\/\/.*$/gm, "");
    expect(code("src/components/JobDetail/ActionButtons.jsx")).not.toMatch(/insets\.bottom|useSafeAreaInsets/);
    expect(code("src/app/(tabs)/job/[id].jsx")).not.toMatch(/insets\.bottom|useSafeAreaInsets/);
    // The tab bar still owns the system navigation inset.
    expect(read("src/app/(tabs)/_layout.jsx")).toMatch(/height: TAB_BAR_CONTENT_HEIGHT \+ insets\.bottom/);
  });
});
