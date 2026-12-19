// PM-39 (QA #211 L-1): the job timeline reads GET /v1/jobs/:jobId/activity-log (newest first, limit=100)
// so posted technician notes stay visible after a refresh. The job detail timeline stays the fallback.
jest.mock("lucide-react-native", () => {
  const React = require("react");
  return new Proxy({}, { get: () => () => React.createElement("Icon") });
});
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

const React = require("react");
const renderer = require("react-test-renderer");
const { Alert } = require("react-native");
const { timelineFromJobDetail } = require("../src/utils/jobTimeline");

const flush = async (n = 12) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

// Job detail (GET /v1/jobs/:id): events only, posted notes hidden by the API (jobDetailController).
const DETAIL_ACTIVITY = [
  { id: "act_2", activityType: "status_changed", description: "Status changed to In Progress", at: "2026-12-18T19:42:30.000Z", actor_name: "QA Technician" },
  { id: "job_1_created", activityType: "created", description: "Job created", at: "2026-12-18T18:00:00.000Z", actor_name: "" },
];
const detailTimeline = () => timelineFromJobDetail({ activity: DETAIL_ACTIVITY });

// GET /v1/jobs/:jobId/activity-log: events plus posted notes, newest first.
const LOG = [
  { id: "n2", activityType: "note", description: "Second note: filter replaced", at: "2026-12-18T20:05:00.000Z", actor_name: "QA Technician" },
  { id: "act_2", activityType: "status_changed", description: "Status changed to In Progress", at: "2026-12-18T19:42:30.000Z", actor_name: "QA Technician" },
  { id: "n1", activityType: "note", description: "First note: customer asked for receipt", at: "2026-12-18T19:50:00.000Z", actor_name: "QA Technician" },
  { id: "job_1_created", activityType: "created", description: "Job created", at: "2026-12-18T18:00:00.000Z", actor_name: "" },
];
// Put n1 after act_2 on purpose above? Keep server order authoritative: server returns newest first.
const LOG_NEWEST_FIRST = [LOG[0], LOG[2], LOG[1], LOG[3]];

const okLog = (activities, total = activities.length) => ({
  ok: true,
  status: 200,
  data: { activities: activities.map((a) => ({ ...a, activity_type: a.activityType, timestamp_occurred: a.at, user_name: a.actor_name })), totalCount: total, hasMore: false },
});

let listSpy;
let createSpy;
let alertSpy;
let errSpy;
beforeEach(() => {
  const { v1 } = require("../src/api/v1");
  listSpy = jest.spyOn(v1, "listActivity").mockResolvedValue(okLog(LOG_NEWEST_FIRST));
  createSpy = jest.spyOn(v1, "createActivity");
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  listSpy.mockRestore();
  createSpy.mockRestore();
  alertSpy.mockRestore();
  errSpy.mockRestore();
});

function mount(props = {}, jobId = "j1") {
  const { useActivityLog } = require("../src/hooks/useActivityLog");
  const ref = {};
  function H(p) { ref.v = useActivityLog(p.jobId, { timeline: p.timeline, loading: p.loading, onRefresh: p.onRefresh, detailUpdatedAt: p.detailUpdatedAt }); return null; }
  let tree;
  const all = { jobId, timeline: detailTimeline(), ...props };
  return {
    ref,
    async start() { await renderer.act(async () => { tree = renderer.create(React.createElement(H, all)); await flush(); }); return this; },
    async update(next) { await renderer.act(async () => { tree.update(React.createElement(H, { ...all, ...next })); await flush(); }); return this; },
    async run(fn) { await renderer.act(async () => { await fn(ref.v); await flush(); }); return this; },
    unmount() { renderer.act(() => tree.unmount()); },
  };
}

describe("PM-39: timeline reads GET /v1/jobs/:jobId/activity-log", () => {
  it("calls listActivity for the job with limit=100 and offset=0", async () => {
    const h = await mount().start();
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(listSpy).toHaveBeenCalledWith("j1", { limit: 100, offset: 0 });
    h.unmount();
  });

  it("v1.listActivity requests /v1/jobs/:jobId/activity-log?limit=100&offset=0", async () => {
    listSpy.mockRestore();
    const { createV1Api } = require("../src/api/v1");
    const calls = [];
    const api = createV1Api(async (p) => {
      calls.push(p);
      return { ok: true, status: 200, text: async () => JSON.stringify({ activities: LOG_NEWEST_FIRST, total: 4 }) };
    });
    const r = await api.listActivity("j1", { limit: 100, offset: 0 });
    expect(calls).toEqual(["/v1/jobs/j1/activity-log?limit=100&offset=0"]);
    expect(r.data.activities.map((a) => a.id)).toEqual(["n2", "n1", "act_2", "job_1_created"]);
    listSpy = jest.spyOn(require("../src/api/v1").v1, "listActivity").mockResolvedValue(okLog(LOG_NEWEST_FIRST));
  });

  it("shows the activity-log entries, including posted notes, in the timeline item shape", async () => {
    const h = await mount().start();
    expect(h.ref.v.activities.map((a) => a.id)).toEqual(["n2", "n1", "act_2", "job_1_created"]);
    expect(h.ref.v.activities[0]).toMatchObject({
      activity_description: "Second note: filter replaced",
      timestamp_occurred: "2026-12-18T20:05:00.000Z",
      user_name: "QA Technician",
    });
    expect(h.ref.v.activities[2].activity_type).toBe("job_status_changed");
    expect(h.ref.v.totalCount).toBe(4);
    h.unmount();
  });
});

describe("PM-39: posted technician notes persist after refresh", () => {
  it("a note posted on this screen is still shown after refresh (detail timeline hides notes)", async () => {
    createSpy.mockResolvedValue({ ok: true, status: 201, data: { success: true, activity: { id: "n3", activityType: "note", description: "Third note", at: "2026-12-18T20:10:00.000Z", actor_name: "QA Technician" } } });
    const h = await mount().start();
    const withNote = [{ id: "n3", activityType: "note", description: "Third note", at: "2026-12-18T20:10:00.000Z", actor_name: "QA Technician" }, ...LOG_NEWEST_FIRST];
    listSpy.mockResolvedValue(okLog(withNote));
    let posted;
    await h.run(async (v) => { posted = await v.logActivity("note", "Third note"); });
    expect(posted).toBe(true);
    expect(h.ref.v.activities[0]).toMatchObject({ id: "n3", activity_description: "Third note" });
    expect(h.ref.v.activities.filter((a) => a.id === "n3")).toHaveLength(1);

    // Refresh: the job detail is re-read (still without notes) and the activity log is re-read.
    const onRefresh = jest.fn(async () => {});
    await h.update({ onRefresh });
    await h.run((v) => v.refreshActivities());
    await h.update({ onRefresh, timeline: detailTimeline() });
    expect(onRefresh).toHaveBeenCalled();
    const ids = h.ref.v.activities.map((a) => a.id);
    expect(ids[0]).toBe("n3");
    expect(ids).toEqual(expect.arrayContaining(["n1", "n2"]));
    expect(new Set(ids).size).toBe(ids.length);
    h.unmount();
  });

  it("reopening the job (fresh mount, fresh detail read) still shows notes posted earlier", async () => {
    const first = await mount().start();
    first.unmount();
    const again = await mount({ timeline: detailTimeline() }).start();
    expect(again.ref.v.activities.map((a) => a.activity_description)).toEqual(
      expect.arrayContaining(["First note: customer asked for receipt", "Second note: filter replaced"]),
    );
    expect(listSpy).toHaveBeenCalledTimes(2);
    again.unmount();
  });

  it("pull-to-refresh (job detail re-read: new detailLastUpdated) re-reads the activity log", async () => {
    const h = await mount({ detailUpdatedAt: new Date("2026-12-18T20:00:00Z") }).start();
    expect(listSpy).toHaveBeenCalledTimes(1);
    await h.update({ detailUpdatedAt: new Date("2026-12-18T20:30:00Z"), timeline: detailTimeline() });
    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(listSpy).toHaveBeenLastCalledWith("j1", { limit: 100, offset: 0 });
    h.unmount();
  });

  it("a detail entry newer than the last activity-log read (e.g. a status change) stays visible on top", async () => {
    const h = await mount().start();
    const newer = timelineFromJobDetail({ activity: [
      { id: "act_9", activityType: "status_changed", description: "Status changed to Completed", at: "2026-12-18T21:00:00.000Z", actor_name: "QA Technician" },
      ...DETAIL_ACTIVITY,
    ] });
    listSpy.mockImplementation(() => new Promise(() => {})); // log re-read still pending
    await h.update({ timeline: newer });
    expect(h.ref.v.activities.map((a) => a.id)).toEqual(["act_9", "n2", "n1", "act_2", "job_1_created"]);
    h.unmount();
  });
});

describe("PM-39: ordering, empty and error handling", () => {
  it("keeps the server's newest-first order", async () => {
    const h = await mount().start();
    const times = h.ref.v.activities.map((a) => new Date(a.timestamp_occurred).getTime());
    expect(times).toEqual([...times].sort((a, b) => b - a));
    h.unmount();
  });

  it("an empty activity log falls back to the job detail timeline", async () => {
    listSpy.mockResolvedValue(okLog([]));
    const h = await mount().start();
    expect(h.ref.v.activities.map((a) => a.id)).toEqual(["act_2", "job_1_created"]);
    expect(h.ref.v.loading).toBe(false);
    h.unmount();
  });

  it("empty log and empty detail give the quiet empty state", async () => {
    listSpy.mockResolvedValue(okLog([]));
    const h = await mount({ timeline: [] }).start();
    expect(h.ref.v.activities).toEqual([]);
    expect(h.ref.v.totalCount).toBe(0);
    expect(h.ref.v.loading).toBe(false);
    expect(alertSpy).not.toHaveBeenCalled();
    h.unmount();
  });

  it.each([
    ["404 on an older server", { ok: false, status: 404, data: { error: { message: "Cannot GET /v1/jobs/j1/activity-log" } } }],
    ["offline / network error", { ok: false, status: 0, network: true, data: null }],
    ["500", { ok: false, status: 500, data: { error: "raw server text" } }],
    ["malformed body", { ok: true, status: 200, data: { activities: "nope" } }],
  ])("%s falls back to the detail timeline without an alert or raw server message", async (_name, response) => {
    listSpy.mockResolvedValue(response);
    const h = await mount().start();
    expect(h.ref.v.activities.map((a) => a.id)).toEqual(["act_2", "job_1_created"]);
    expect(alertSpy).not.toHaveBeenCalled();
    for (const call of errSpy.mock.calls) expect(JSON.stringify(call)).not.toMatch(/Cannot GET|raw server text/);
    h.unmount();
  });

  it("a thrown error falls back quietly and logs a fixed string", async () => {
    listSpy.mockRejectedValue(new Error("secret server detail"));
    const h = await mount().start();
    expect(h.ref.v.activities.map((a) => a.id)).toEqual(["act_2", "job_1_created"]);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledWith("Error loading activity timeline");
    for (const call of errSpy.mock.calls) expect(JSON.stringify(call)).not.toMatch(/secret server detail/);
    h.unmount();
  });

  it("a failed refresh keeps the notes already loaded from the activity log", async () => {
    const h = await mount().start();
    listSpy.mockResolvedValue({ ok: false, status: 0, network: true, data: null });
    await h.run((v) => v.refreshActivities());
    expect(h.ref.v.activities.map((a) => a.id)).toEqual(["n2", "n1", "act_2", "job_1_created"]);
    h.unmount();
  });

  it("a failed post returns false and logs a fixed string", async () => {
    createSpy.mockResolvedValue({ ok: false, status: 400, data: { error: { message: "raw validation text" } } });
    const h = await mount().start();
    let ok;
    await h.run(async (v) => { ok = await v.logActivity("note", "x"); });
    expect(ok).toBe(false);
    expect(errSpy).toHaveBeenCalledWith("Error logging activity");
    for (const call of errSpy.mock.calls) expect(JSON.stringify(call)).not.toMatch(/raw validation text/);
    h.unmount();
  });

  it("a late response for a previous job does not replace the current job's timeline", async () => {
    let resolveFirst;
    listSpy.mockImplementationOnce(() => new Promise((res) => { resolveFirst = res; }));
    const h = await mount().start();
    listSpy.mockResolvedValue(okLog([{ id: "j2_note", activityType: "note", description: "Job 2 note", at: "2026-12-18T20:00:00.000Z", actor_name: "T" }]));
    await h.update({ jobId: "j2", timeline: [] });
    await renderer.act(async () => { resolveFirst(okLog(LOG_NEWEST_FIRST)); await flush(); });
    expect(h.ref.v.activities.map((a) => a.id)).toEqual(["j2_note"]);
    h.unmount();
  });
});

describe("PM-39: a caller passing a fresh timeline array every render does not loop", () => {
  it("reads the activity log once", async () => {
    const { useActivityLog } = require("../src/hooks/useActivityLog");
    const ref = {};
    function H() { ref.v = useActivityLog("j1", { timeline: [] }); return null; }
    let tree;
    await renderer.act(async () => { tree = renderer.create(React.createElement(H)); await flush(); });
    await renderer.act(async () => { tree.update(React.createElement(H)); await flush(); });
    await renderer.act(async () => { tree.update(React.createElement(H)); await flush(); });
    expect(listSpy).toHaveBeenCalledTimes(1);
    renderer.act(() => tree.unmount());
  });

  it("job screen passes detailLastUpdated to the hook", () => {
    const fs = require("fs");
    const path = require("path");
    const screen = fs.readFileSync(path.join(__dirname, "../src/app/(tabs)/job/[id].jsx"), "utf8");
    expect(screen).toMatch(/detailUpdatedAt: detailLastUpdated/);
  });
});
