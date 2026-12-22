// vc16: compact active job screen layout. Less vertical whitespace in the header, a sleeker
// current-time / job-time panel, and a shorter action bar under Complete Job / Pause Job, while the
// safe-area top and bottom insets are kept and action buttons stay comfortable tap targets.
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 37, bottom: 24, left: 0, right: 0 }),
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
const { JobInfo } = require("../src/components/JobDetail/JobInfo");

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
});

const job = { title: "Restock cooler", client_name: "Northwind Foods" };

describe("JobHeader compact layout", () => {
  // vc17: the top inset moved to "only while the top PRISM+ bar is hidden" (job being worked);
  // see __tests__/vc17-job-detail-layout-gaps.test.js for both states.
  test("adds no top inset while the top PRISM+ bar is visible and trims the extra space above the job title", () => {
    const root = mount(React.createElement(JobHeader, { job, formattedTime: "12:34", isTimerActive: true, currentTime: new Date() }));
    const s = flat(root.props.style);
    expect(s.paddingTop).toBeLessThanOrEqual(8);
    const hidden = mount(React.createElement(JobHeader, { job, formattedTime: "12:34", isTimerActive: true, currentTime: new Date(), topHeaderHidden: true }));
    expect(flat(hidden.props.style).paddingTop).toBe(37 + 4);
    expect(s.paddingBottom).toBeLessThanOrEqual(8);
    const titleRow = root.children.find((c) => c.type === "View" && flat(c.props.style).flexDirection === "row");
    expect(flat(titleRow.props.style).marginTop ?? 0).toBeLessThanOrEqual(6);
  });

  test("current-time / job-time panel is compact", () => {
    const root = mount(React.createElement(JobHeader, { job, formattedTime: "12:34", isTimerActive: true, currentTime: new Date() }));
    const panel = root.children.filter((c) => c.type === "View").pop();
    const s = flat(panel.props.style);
    expect(s.marginTop).toBeLessThanOrEqual(8);
    expect(s.paddingVertical ?? s.padding).toBeLessThanOrEqual(8);
    // vc17: the two-row Current Time / JOB TIME panel is now one horizontal strip.
    expect(s.flexDirection).toBe("row");
    expect(s.paddingVertical).toBeLessThanOrEqual(6);
    const texts = tree.root.findAll((n) => n.type === "Text").map((n) => n.children.join(""));
    expect(texts).not.toContain("Current Time");
    const timerText = tree.root.findAll((n) => n.type === "Text").find((n) => n.children.join("") === "12:34");
    const ts = flat(timerText.props.style);
    expect(ts.fontSize).toBeLessThanOrEqual(20);
    expect(ts.fontVariant).toEqual(["tabular-nums"]);
  });

  test("back button keeps a comfortable touch area", () => {
    mount(React.createElement(JobHeader, { job, formattedTime: "0:00", isTimerActive: false, currentTime: new Date() }));
    const back = tree.root.findAll((n) => typeof n.props?.onPress === "function")[0];
    expect(back).toBeTruthy();
    const src = read("src/components/JobDetail/JobHeader.jsx");
    // The back control itself (24px icon) is unchanged by the spacing pass.
    expect(src).toMatch(/<ArrowLeft size=\{24\}/);
  });
});

describe("ActionButtons compact footer", () => {
  const actions = [
    { label: "Pause Job", action: jest.fn(), color: "#F59E0B", icon: () => null },
    { label: "Complete Job", action: jest.fn(), color: "#287A71", icon: () => null },
  ];

  // vc17: the bottom tab bar already includes the Android navigation inset, so the CTA bar no
  // longer adds insets.bottom (it left a large white band above the tab bar).
  test("trims padding above and below the buttons and does not repeat the tab bar's bottom inset", () => {
    const root = mount(React.createElement(ActionButtons, { statusActions: actions, updating: false, job: { status: "in_progress" } }));
    const s = flat(root.props.style);
    expect(s.paddingTop).toBeLessThanOrEqual(8);
    expect(s.paddingBottom).toBe(8);
    expect(s.bottom).toBe(0);
  });

  test("Complete Job / Pause Job stay at least 44px tall", () => {
    mount(React.createElement(ActionButtons, { statusActions: actions, updating: false, job: { status: "in_progress" } }));
    const buttons = tree.root.findAll((n) => typeof n.props?.onPress === "function" && n.props.disabled !== undefined && typeof n.type !== "string");
    const hosts = tree.root.findAll((n) => typeof n.type === "string" && typeof n.props?.onPress === "function");
    expect(buttons.length + hosts.length).toBeGreaterThan(0);
    const targets = hosts.length ? hosts : buttons;
    for (const b of targets) {
      const s = flat(b.props.style);
      // paddingVertical 12 top + 12 bottom + 16px label line (>= 20) >= 44.
      expect((s.paddingVertical || 0) * 2 + 20).toBeGreaterThanOrEqual(44);
    }
  });

  test("scroll content bottom padding matches the shorter action bar without the bottom inset", () => {
    const src = read("src/app/(tabs)/job/[id].jsx");
    expect(src).toMatch(/paddingBottom: 72,/);
    expect(src).not.toMatch(/paddingBottom: insets\.bottom/);
  });
});

describe("JobInfo card", () => {
  test("slightly tighter padding and gap", () => {
    const root = mount(React.createElement(JobInfo, { job: { ...job, job_address: "1 Main St" } }));
    const s = flat(root.props.style);
    expect(s.padding).toBe(12);
    expect(s.marginBottom).toBe(12);
  });
});
