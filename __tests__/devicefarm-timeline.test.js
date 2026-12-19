// Device Farm vc7 fix (item 1): the activity timeline is read from GET /v1/jobs/:id (activity / timeline).
// PM-39: the hook now also reads GET /v1/jobs/:id/activity-log (served since API #211) for posted notes. No error pop-up; no data shows a quiet empty state.
jest.mock("lucide-react-native", () => {
  const React = require("react");
  return new Proxy({}, { get: () => () => React.createElement("Icon") });
});
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

const React = require("react");
const fs = require("fs");
const path = require("path");
const renderer = require("react-test-renderer");
const { Alert } = require("react-native");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const { timelineFromJobDetail } = require("../src/utils/jobTimeline");

const flush = async (n = 10) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

const ACTIVITY = [
  { id: "act_2", activityType: "status_changed", description: "Status changed to In Progress", at: "2026-12-14T19:42:30.000Z", actor_name: "QA Technician" },
  { id: "photo_1", activityType: "photo_uploaded", description: "Photo uploaded", at: "2026-12-14T19:44:02.000Z", actor_name: "QA Technician" },
  { id: "job_1_created", activityType: "created", description: "Job created", at: "2026-12-14T18:00:00.000Z", actor_name: "" },
];
const TIMELINE = [
  { id: "act_2", type: "status_changed", at: "2026-12-14T19:42:30.000Z", actor: { id: "u", name: "QA Technician" }, data: { from: "Pending", to: "In Progress" } },
  { id: "sig_1", type: "signature_captured", at: "2026-12-14T19:45:00.000Z", actor: { id: "u", name: "QA Technician" }, data: { signer_name: "C" } },
];

describe("timeline mapping from the job detail response", () => {
  it("maps the mobile activity list (activityType, description, at, actor_name)", () => {
    const items = timelineFromJobDetail({ activity: ACTIVITY, timeline: TIMELINE });
    expect(items.map((i) => i.id)).toEqual(["act_2", "photo_1", "job_1_created"]);
    expect(items[0]).toMatchObject({
      activity_type: "job_status_changed",
      activity_description: "Status changed to In Progress",
      timestamp_occurred: "2026-12-14T19:42:30.000Z",
      user_name: "QA Technician",
    });
    expect(items[1].activity_type).toBe("photo_captured");
  });

  it("falls back to the web timeline list when activity is absent", () => {
    const items = timelineFromJobDetail({ timeline: TIMELINE });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ activity_type: "job_status_changed", activity_description: "Status changed to In Progress", user_name: "QA Technician" });
    expect(items[1]).toMatchObject({ activity_type: "signature_captured", activity_description: "Signature captured" });
  });

  it("missing, empty or malformed data gives an empty list, never an error", () => {
    for (const d of [undefined, null, {}, { timeline: null }, { activity: "x", timeline: 3 }, []]) {
      expect(timelineFromJobDetail(d)).toEqual([]);
    }
    expect(timelineFromJobDetail({ activity: [null, 4] })).toEqual([]);
  });
});

describe("GET /v1/jobs/:id keeps the activity list", () => {
  it("adapts activity and timeline from the detail response", async () => {
    const { createV1Api } = require("../src/api/v1");
    const calls = [];
    const api = createV1Api(async (p) => {
      calls.push(p);
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: "j1", status: "pending", activity: ACTIVITY, timeline: TIMELINE }) };
    });
    const r = await api.getJob("j1");
    expect(r.ok).toBe(true);
    expect(r.data.activity).toHaveLength(3);
    expect(r.data.activity[0].activity_type).toBe("status_changed");
    expect(r.data.timeline).toHaveLength(2);
    expect(calls).toEqual(["/v1/jobs/j1"]);
  });
});

describe("useActivityLog reads the activity-log route (PM-39, QA #211 L-1; was: vc7 stopped calling it while it 404ed)", () => {
  it("reads GET activity-log with limit=100, falls back to the passed timeline when it fails, and never alerts", async () => {
    const { v1 } = require("../src/api/v1");
    const list = jest.spyOn(v1, "listActivity").mockResolvedValue({ ok: false, status: 404, data: {} });
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const { useActivityLog } = require("../src/hooks/useActivityLog");
    const entries = timelineFromJobDetail({ activity: ACTIVITY });
    const ref = {};
    function H({ t }) { ref.v = useActivityLog("j1", { timeline: t }); return null; }
    let tree;
    await renderer.act(async () => { tree = renderer.create(React.createElement(H, { t: entries })); await flush(); });
    expect(ref.v.activities.map((a) => a.id)).toEqual(["act_2", "photo_1", "job_1_created"]);
    expect(ref.v.totalCount).toBe(3);
    expect(ref.v.loading).toBe(false);
    expect(list).toHaveBeenCalledWith("j1", { limit: 100, offset: 0 });
    expect(alert).not.toHaveBeenCalled();
    await renderer.act(async () => { tree.update(React.createElement(H, { t: [] })); await flush(); });
    expect(ref.v.activities).toEqual([]);
    expect(alert).not.toHaveBeenCalled();
    renderer.act(() => tree.unmount());
    list.mockRestore();
    alert.mockRestore();
  });

  it("source: activity-log GET, no Alert in the hook; the job screen still feeds it the detail timeline as fallback", () => {
    const hook = read("src/hooks/useActivityLog.js");
    expect(hook).toMatch(/listActivity/);
    expect(hook).not.toMatch(/Alert/);
    expect(hook).not.toMatch(/Failed to load activity timeline/);
    const screen = read("src/app/(tabs)/job/[id].jsx");
    expect(screen).toMatch(/timeline: jobTimeline/);
    expect(screen).toMatch(/useActivityLog\(id, \{/);
    const detail = read("src/hooks/useJobDetail.js");
    expect(detail).toMatch(/setTimeline\(timelineFromJobDetail\(data\)\)/);
  });
});

describe("ActivityTimeline empty state", () => {
  it("shows the quiet 'No activities yet' state when there is no timeline data", async () => {
    const { ActivityTimeline } = require("../src/components/JobDetail/ActivityTimeline");
    const { v1 } = require("../src/api/v1");
    const list = jest.spyOn(v1, "listActivity").mockResolvedValue({ ok: true, status: 200, data: { activities: [], totalCount: 0 } });
    const { useActivityLog } = require("../src/hooks/useActivityLog");
    const ref = {};
    function H() { ref.v = useActivityLog("j1", { timeline: [] }); return null; }
    let h;
    await renderer.act(async () => { h = renderer.create(React.createElement(H)); await flush(); });
    let tree;
    renderer.act(() => {
      tree = renderer.create(
        React.createElement(ActivityTimeline, {
          activities: ref.v.activities,
          loading: ref.v.loading,
          totalCount: ref.v.totalCount,
          formatActivityTime: ref.v.formatActivityTime,
          getActivityDisplay: ref.v.getActivityDisplay,
        }),
      );
    });
    const toggles = tree.root.findAll((n) => n.props && typeof n.props.onPress === "function");
    renderer.act(() => toggles[0].props.onPress());
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain("No activities yet");
    expect(text).not.toMatch(/Failed|Error/);
    renderer.act(() => { tree.unmount(); h.unmount(); });
    list.mockRestore();
  });
});
