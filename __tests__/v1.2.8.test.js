jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));
import { createV1Api } from "../src/api/v1";
import { classify, createOperation, processQueue, executeOperation } from "../__fixtures__/ownedQueue";

function fakeApi(responder = () => ({ json: {} })) {
  const calls = [];
  const request = async (p, init = {}) => {
    calls.push({ path: p, method: init.method || "GET", headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined });
    const r = responder(p, init, calls.length) || {};
    if (r.throw) throw new Error("network");
    const { status = 200, json = {} } = r;
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}
const err = (status, code, message) => ({ status, json: { error: { code, message } } });

describe("updatePlanogramCell", () => {
  it("PUTs the strict body with the caller's Idempotency-Key", async () => {
    const { api, calls } = fakeApi(() => ({ json: { cell_id: "r0c1", status: "done" } }));
    const r = await api.updatePlanogramCell("j1", "r0c1", { status: "done", note: "ok", extra: 1 }, { idempotencyKey: "key-12345678" });
    expect(r.ok).toBe(true);
    expect(calls[0]).toMatchObject({ path: "/v1/jobs/j1/planogram/cells/r0c1", method: "PUT", body: { status: "done", note: "ok" } });
    expect(calls[0].headers["Idempotency-Key"]).toBe("key-12345678");
  });
  it("leaves note out when not given, and always sends a key", async () => {
    const { api, calls } = fakeApi();
    await api.updatePlanogramCell("j1", "r2c3", { status: "issue" });
    expect(calls[0].body).toEqual({ status: "issue" });
    expect(calls[0].headers["Idempotency-Key"]).toBeTruthy();
  });
  it("refuses a bad cell id without a request", async () => {
    const { api, calls } = fakeApi();
    expect((await api.updatePlanogramCell("j1", "../x", { status: "done" })).status).toBe(422);
    expect(calls).toHaveLength(0);
  });
});

describe("offline queue: planogram_cell", () => {
  const op = (o = {}) => createOperation({ type: "planogram_cell", data: { jobId: "j1", cellId: "r0c0", status: "done" }, idempotencyKey: "stable-key-1", ...o });
  const deps = { now: () => 1000 };
  it.each([[403], [404], [409], [422]])("%i is dropped", (st) => expect(classify({ ok: false, status: st })).toBe("drop"));
  it.each([[500], [503], [429]])("%i retries", (st) => expect(classify({ ok: false, status: st })).toBe("retry"));
  it("replays a case edit with the original case, layout and visit generation", async () => {
    const { api, calls } = fakeApi();
    const caseId = "a".repeat(24);
    const planogramId = "b".repeat(24);
    const cellId = caseId + "_" + planogramId + "g3_r2c5";
    await executeOperation(op({ data: { jobId: "j1", cellId, status: "done" } }), api, deps);
    expect(calls[0].path).toBe("/v1/jobs/j1/planogram/cells/r2c5");
    expect(calls[0].body).toEqual({ caseId, planogramId, generation: 3, status: "done" });
    expect(calls[0].headers["Idempotency-Key"]).toBe("stable-key-1");
  });
  it("replays with the stored key and the strict body", async () => {
    const { api, calls } = fakeApi();
    await executeOperation(op({ data: { jobId: "j1", cellId: "r0c0", status: "done", note: "n" } }), api, deps);
    expect(calls[0].headers["Idempotency-Key"]).toBe("stable-key-1");
    expect(calls[0].body).toEqual({ status: "done", note: "n" });
  });
  it("a network error retries with the same key; 409 JOB_COMPLETED is dropped", async () => {
    let n = 0;
    const { api } = fakeApi(() => (++n === 1 ? { throw: true } : err(409, "JOB_COMPLETED", "Job is completed")));
    const first = await processQueue({ ops: [op()], api, deps });
    expect(first.remaining).toHaveLength(1);
    expect(first.remaining[0].idempotencyKey).toBe("stable-key-1");
    const second = await processQueue({ ops: [{ ...first.remaining[0], nextAttemptAt: 0 }], api, deps });
    expect(second.dropped[0]).toMatchObject({ reason: "JOB_COMPLETED", status: 409 });
  });
  it("later updates to the same job wait behind a retrying one, in order", async () => {
    const seen = [];
    const { api } = fakeApi((p, init) => { seen.push(JSON.parse(init.body).status); return err(503, "X", "down"); });
    const a = op({ idempotencyKey: "k-aaaaaaaa", data: { jobId: "j1", cellId: "r0c0", status: "done" } });
    const b = op({ idempotencyKey: "k-bbbbbbbb", data: { jobId: "j1", cellId: "r0c0", status: "issue" } });
    const r = await processQueue({ ops: [a, b], api, deps });
    expect(seen).toEqual(["done"]); // b not attempted
    expect(r.remaining.map((o) => o.idempotencyKey)).toEqual(["k-aaaaaaaa", "k-bbbbbbbb"]);
  });
});

describe("submitCellUpdate and canEditPlanogram", () => {
  const { submitCellUpdate, canEditPlanogram } = require("../src/components/JobDetail/PlanogramSection");
  const cell = { cell_id: "r0c0", status: "pending" };
  it("view-only callers and completed jobs cannot edit", () => {
    expect(canEditPlanogram(["job.update.assigned"], { status: "in_progress" })).toBe(true);
    expect(canEditPlanogram(["job.update"], { status: "pending" })).toBe(true);
    expect(canEditPlanogram(["job.read"], { status: "pending" })).toBe(false);
    expect(canEditPlanogram(undefined, { status: "pending" })).toBe(false);
    expect(canEditPlanogram(["job.update"], { status: "completed" })).toBe(false);
  });
  it("online: sends once with the key, omits an unchanged note", async () => {
    const api = { updatePlanogramCell: jest.fn(async () => ({ ok: true, status: 200, data: { cell_id: "r0c0", status: "done" } })) };
    const queue = jest.fn();
    const r = await submitCellUpdate({ jobId: "j1", cell, status: "done", isOnline: true, queue, key: "k1", api });
    expect(r.state).toBe("saved");
    expect(api.updatePlanogramCell).toHaveBeenCalledWith("j1", "r0c0", { status: "done" }, { idempotencyKey: "k1" });
    expect(queue).not.toHaveBeenCalled();
  });
  it("offline, or a cell with a queued change, queues with the same key (order kept)", async () => {
    const api = { updatePlanogramCell: jest.fn() };
    const queue = jest.fn(async () => {});
    expect((await submitCellUpdate({ jobId: "j1", cell, status: "done", note: "x", isOnline: false, queue, key: "k2", api })).state).toBe("queued");
    expect((await submitCellUpdate({ jobId: "j1", cell, status: "issue", isOnline: true, hasQueued: true, queue, key: "k3", api })).state).toBe("queued");
    expect(queue.mock.calls[0]).toEqual([{ jobId: "j1", cellId: "r0c0", status: "done", note: "x" }, "k2"]);
    expect(queue.mock.calls[1][1]).toBe("k3");
    expect(api.updatePlanogramCell).not.toHaveBeenCalled();
  });
  it("5xx and network errors queue with the same key; 409/403/404/422 give an error message", async () => {
    for (const st of [0, 500, 503, 429]) {
      const queue = jest.fn(async () => {});
      const api = { updatePlanogramCell: async () => ({ ok: false, status: st, data: {} }) };
      expect((await submitCellUpdate({ jobId: "j", cell, status: "done", isOnline: true, queue, key: "kk", api })).state).toBe("queued");
      expect(queue.mock.calls[0][1]).toBe("kk");
    }
    for (const st of [403, 404, 409, 422]) {
      const queue = jest.fn();
      const api = { updatePlanogramCell: async () => ({ ok: false, status: st, data: { error: `server says ${st}` } }) };
      expect(await submitCellUpdate({ jobId: "j", cell, status: "done", isOnline: true, queue, key: "kk", api })).toMatchObject({ state: "error", message: `server says ${st}` });
      expect(queue).not.toHaveBeenCalled();
    }
  });
});

describe("timeline", () => {
  it("planogram_cell events have a label", () => {
    const { useActivityLog } = require("../src/hooks/useActivityLog");
    const fs = require("fs");
    expect(fs.readFileSync(require("path").join(__dirname, "../src/hooks/useActivityLog.js"), "utf8")).toMatch(/planogram_cell:[\s\S]*Planogram Cell Updated/);
    expect(typeof useActivityLog).toBe("function");
  });
});

describe("grid UI (lock overridden on)", () => {
  const mount = async ({ canEdit = true, isOnline = true, job = { id: "j1", status: "in_progress", planogram_id: "p1" }, update, queue = jest.fn(async () => {}) } = {}) => {
    jest.resetModules();
    jest.doMock("../src/utils/featureLocks", () => ({ ...jest.requireActual("../src/utils/featureLocks"), PLANOGRAM_GRID_ENABLED: true }));
    const R = require("react");
    const T = require("react-test-renderer");
    const { Alert } = require("react-native");
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const { QueryClient: QC, QueryClientProvider: QP } = require("@tanstack/react-query");
    const { v1 } = require("../src/api/v1");
    require("../src/utils/viewMode").useViewMode.setState({ role: "dsd" });
    const cells = [
      { cell_id: "r0c0", row: 0, col: 0, product_name: "Chips", status: "pending", note: "Back shelf", updated_at: null },
      { cell_id: "r0c1", row: 0, col: 1, product_name: "Soda", status: "done", updated_at: null },
    ];
    jest.spyOn(v1, "getJobPlanogram").mockResolvedValue({ ok: true, status: 200, data: { planogram_id: "p1", cells } });
    const put = jest.spyOn(v1, "updatePlanogramCell").mockImplementation(update || (async () => ({ ok: true, status: 200, data: {} })));
    const PS = require("../src/components/JobDetail/PlanogramSection").default;
    let t;
    await T.act(async () => { t = T.create(R.createElement(QP, { client: new QC({ defaultOptions: { queries: { retry: false } } }) }, R.createElement(PS, { job, canEdit, isOnline, queueCellUpdate: queue }))); });
    await T.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const byId = (id) => t.root.findAll((n) => n.props?.testID === id && typeof n.type !== "string" ? false : n.props?.testID === id);
    const press = async (id) => { const n = t.root.findAll((x) => x.props?.testID === id && typeof x.props.onPress === "function")[0]; await T.act(async () => { await n.props.onPress(); }); };
    const text = () => JSON.stringify(t.toJSON());
    return { t, T, put, queue, alert, press, text, byId };
  };
  afterEach(() => { jest.dontMock("../src/utils/featureLocks"); jest.restoreAllMocks(); });

  it("shows the note in the grid", async () => {
    const { text } = await mount();
    expect(text()).toMatch(/Back shelf/);
  });
  it("tap a cell, set Done with a note: optimistic, one PUT with a fresh key", async () => {
    let release; const gate = new Promise((r) => (release = r));
    const { press, put, text, t, T } = await mount({ update: async () => { await gate; return { ok: true, status: 200, data: {} }; } });
    await press("planogram-cell-r0c0");
    const note = t.root.findAll((n) => n.props?.testID === "planogram-note")[0];
    expect(note.props.maxLength).toBe(500);
    await T.act(async () => note.props.onChangeText("Restocked"));
    expect(text()).toMatch(/"9","\/","500"/);
    const doneBtn = t.root.findAll((x) => x.props?.testID === "planogram-set-done" && typeof x.props.onPress === "function")[0];
    let pending;
    await T.act(async () => { pending = doneBtn.props.onPress(); });
    expect(text()).toMatch(/Restocked/); // optimistic, request still pending
    expect(put).toHaveBeenCalledTimes(1);
    const [jobId, cellId, fields, opts] = put.mock.calls[0];
    expect([jobId, cellId, fields]).toEqual(["j1", "r0c0", { status: "done", note: "Restocked" }]);
    expect(opts.idempotencyKey).toBeTruthy();
    await T.act(async () => { release(); await pending; });
  });
  it("on a server error it rolls back and shows the server message", async () => {
    const { press, text, alert } = await mount({ update: async () => ({ ok: false, status: 409, data: { error: "This job is completed." } }) });
    await press("planogram-cell-r0c0");
    await press("planogram-set-issue");
    expect(alert).toHaveBeenCalledWith("Planogram", "This job is completed.");
    expect(text()).not.toMatch(/"Issue"/);
    expect(text()).toMatch(/Back shelf/);
  });
  it("offline: queues with a stable key and says it will upload when online", async () => {
    const { press, put, queue, text } = await mount({ isOnline: false });
    await press("planogram-cell-r0c0");
    await press("planogram-set-done");
    expect(put).not.toHaveBeenCalled();
    expect(queue).toHaveBeenCalledTimes(1);
    expect(queue.mock.calls[0][0]).toEqual({ jobId: "j1", cellId: "r0c0", status: "done" });
    expect(queue.mock.calls[0][1]).toBeTruthy();
    expect(text()).toMatch(/will upload when online/);
  });
  it("a retry of the same change after a 503 reuses the key", async () => {
    const queue = jest.fn(async () => {});
    const { press, put } = await mount({ queue, update: async () => ({ ok: false, status: 503, data: {} }) });
    await press("planogram-cell-r0c0"); await press("planogram-set-done");
    await press("planogram-cell-r0c0"); await press("planogram-set-done");
    // second attempt goes straight to the queue (cell has a queued change) with the same key
    expect(queue.mock.calls[0][1]).toBe(put.mock.calls[0][3].idempotencyKey);
    expect(queue.mock.calls[1][1]).toBe(queue.mock.calls[0][1]);
  });
  it("no editing UI when view-only or the job is completed", async () => {
    for (const o of [{ canEdit: false }, { job: { id: "j1", status: "completed", planogram_id: "p1" } }]) {
      const { t } = await mount(o);
      const touchable = t.root.findAll((n) => /^planogram-cell-/.test(n.props?.testID || "") && typeof n.props.onPress === "function");
      expect(touchable).toHaveLength(0);
    }
  });
});
