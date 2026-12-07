// PM-7 items 8 and 9: the app no longer calls routes the API does not serve (API contract 1.2.9+):
//   GET/POST /v1/jobs/:id/time-tracking
//   POST /v1/jobs/:id/service-report, POST /v1/jobs/:id/invoice, GET /v1/jobs/:id/invoices
//   GET /v1/invoices/:id/pdf, GET /v1/service-reports/:id/pdf
// Service reports still come from GET /v1/jobs/:id/service-reports (signed pdf_url). Queued ops left by an
// older build for the retired routes are dropped unsent. The job timer is local-only.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createV1Api, v1 } from "../src/api/v1";
import { useJobReports } from "../src/hooks/useJobReports";
import { useOfflineSync } from "../src/hooks/useOfflineSync";
import { createOperation as createOwnedOp } from "../src/api/offlineQueue";
import { createOperation, processQueue, RETIRED_ROUTE, isRetiredOp, dropRetiredOps } from "../__fixtures__/ownedQueue";
import { jobElapsedSeconds, formatElapsed, useTimeTracking } from "../src/hooks/useTimeTracking";
import { countUnsyncedChanges } from "../src/utils/unsyncedChanges";
import { InventorySection } from "../src/components/JobDetail/InventorySection";

const ENV = "EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES";
const RETIRED_PATH = /\/time-tracking|\/service-report$|\/invoices?$|\/invoices\/[^/]+\/pdf|\/service-reports\/[^/]+\/pdf/;
afterEach(() => { delete process.env[ENV]; jest.restoreAllMocks(); jest.useRealTimers(); });

function fakeApi(responder = () => ({ json: {} })) {
  const calls = [];
  const request = async (p, init = {}) => {
    calls.push({ path: p, method: init.method || "GET" });
    const { status = 200, json = {} } = responder(p, init) || {};
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}

describe("the v1 client has no call for a retired route", () => {
  test("getTimeTracking, timerAction, listInvoices, createDocument and pdfPath are gone", () => {
    const { api } = fakeApi();
    for (const name of ["getTimeTracking", "timerAction", "listInvoices", "createDocument", "pdfPath"]) {
      expect(api[name]).toBeUndefined();
    }
  });
  test("service reports are still read from GET /v1/jobs/:id/service-reports, with the signed pdf_url", async () => {
    const { api, calls } = fakeApi(() => ({ json: { documents: [{ id: "j1", status: "ready", number: "SR-0001A", pdf_url: "https://api.example/v1/documents/pdf/tok", total: null }] } }));
    const r = await api.listServiceReports("j1");
    expect(calls).toEqual([{ path: "/v1/jobs/j1/service-reports", method: "GET" }]);
    expect(r.data.reports[0]).toMatchObject({ id: "j1", report_number: "SR-0001A", pdf_url: "https://api.example/v1/documents/pdf/tok" });
  });
  test("no source file builds a request path for a retired route", () => {
    const SRC = path.join(__dirname, "..", "src");
    const files = [];
    (function walk(d) {
      for (const n of fs.readdirSync(d)) {
        const p = path.join(d, n);
        if (fs.statSync(p).isDirectory()) { if (n !== "legacy") walk(p); } else if (/\.(js|jsx|ts|tsx)$/.test(n)) files.push(p);
      }
    })(SRC);
    const offenders = [];
    for (const f of files) {
      const code = fs.readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join("\n");
      // a template or string literal that ends in one of the retired path shapes
      if (/[`"'][^`"'\n]*\/(time-tracking|invoices?)[`"']/.test(code) || /[`"'][^`"'\n]*\/jobs\/[^`"'\n]*\/service-report[`"']/.test(code) || /[`"'][^`"'\n]*\/(invoices|service-reports)\/[^`"'\n]*\/pdf[`"']/.test(code)) {
        offenders.push(path.relative(SRC, f));
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("local-only job timer (item 8)", () => {
  const T0 = "2026-12-07T10:00:00.000Z";
  const t0 = Date.parse(T0);
  test("running job: elapsed since actual_start; completed: the fixed duration; paused, pending or no start: 0", () => {
    expect(jobElapsedSeconds({ status: "in_progress", actual_start: T0 }, t0 + 125_000)).toBe(125);
    expect(jobElapsedSeconds({ status: "completed", actual_start: T0, actual_end: "2026-12-07T11:30:05.000Z" }, t0 + 9e9)).toBe(5405);
    expect(jobElapsedSeconds({ status: "paused", actual_start: T0 }, t0 + 5000)).toBe(0);
    expect(jobElapsedSeconds({ status: "pending" }, t0)).toBe(0);
    expect(jobElapsedSeconds({ status: "in_progress" }, t0)).toBe(0);
    expect(jobElapsedSeconds({ status: "in_progress", actual_start: "garbage" }, t0)).toBe(0);
    expect(jobElapsedSeconds(null, t0)).toBe(0);
    expect(jobElapsedSeconds({ status: "completed", actual_start: T0, actual_end: null }, t0)).toBe(0);
    expect(jobElapsedSeconds({ status: "in_progress", actual_start: "2026-12-07T10:05:00.000Z" }, t0)).toBe(0); // clock skew never negative
  });
  test("formatElapsed", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(65)).toBe("1:05");
    expect(formatElapsed(3725)).toBe("1:02:05");
    expect(formatElapsed(-4)).toBe("0:00");
    expect(formatElapsed("x")).toBe("0:00");
  });
  test("the hook ticks locally, never touches the network, and its timer actions are harmless no-ops", async () => {
    jest.useFakeTimers();
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
    jest.setSystemTime(new Date("2026-12-07T10:00:30.000Z"));
    let api;
    function P({ job }) { api = useTimeTracking(job); return null; }
    let tree;
    await act(async () => { tree = renderer.create(<P job={{ id: "j1", status: "in_progress", actual_start: T0 }} />); });
    expect(api.isActive).toBe(true);
    expect(api.formattedTime).toBe("0:30");
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(api.formattedTime).toBe("0:35");
    await act(async () => { await api.startTimer("n"); await api.stopTimer("n"); await api.pauseTimer("n"); await api.refreshData(); });
    expect(fetchSpy).not.toHaveBeenCalled();
    await act(async () => { tree.update(<P job={{ id: "j1", status: "completed", actual_start: T0, actual_end: "2026-12-07T10:01:00.000Z" }} />); });
    expect(api.isActive).toBe(false);
    expect(api.formattedTime).toBe("1:00");
    await act(async () => { tree.unmount(); });
  });
});

describe("queued ops for retired routes are dropped safely (items 8 and 9)", () => {
  const clock = 1_760_000_000_000;
  const retired = () => [
    createOperation({ type: "time_tracking", data: { jobId: "j1", action: "start" } }, clock),
    createOperation({ type: "api_call", endpoint: "/v1/jobs/j1/service-report", data: { note: "x" } }, clock),
    createOperation({ type: "api_call", endpoint: "/api/jobs/j1/invoice", data: {} }, clock),
  ];
  test("isRetiredOp / dropRetiredOps", () => {
    const ops = [...retired(), createOperation({ type: "checklist_update", data: { jobId: "j1", items: [] } }, clock)];
    expect(ops.map(isRetiredOp)).toEqual([true, true, true, false]);
    const { kept, retired: n } = dropRetiredOps(ops);
    expect(n).toBe(3);
    expect(kept.map((o) => o.type)).toEqual(["checklist_update"]);
    expect(dropRetiredOps(null)).toEqual({ kept: [], retired: 0 });
  });
  test("processQueue drops them unsent (reason retired_route), never retries, and still replays the valid op", async () => {
    const { api, calls } = fakeApi(() => ({ status: 200, json: { items: [] } }));
    const good = createOperation({ type: "checklist_update", data: { jobId: "j1", items: [{ id: "i1", completed: true }] } }, clock);
    const r = await processQueue({ ops: [...retired(), good], api, deps: { now: () => clock } });
    expect(r.dropped.map((d) => d.reason)).toEqual([RETIRED_ROUTE, RETIRED_ROUTE, RETIRED_ROUTE]);
    expect(r.remaining).toEqual([]);
    expect(r.done).toHaveLength(1);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["PUT /v1/jobs/j1/checklist"]);
    expect(calls.some((c) => RETIRED_PATH.test(c.path))).toBe(false);
  });
  test("the server is never reached for a queue of only retired ops", async () => {
    const { api, calls } = fakeApi();
    const r = await processQueue({ ops: retired(), api, deps: { now: () => clock } });
    expect(calls).toEqual([]);
    expect(r.dropped).toHaveLength(3);
    expect(r.signedOut).toBe(false);
  });
  test("they are not 'unsynced changes' for the sign-out warning", async () => {
    await AsyncStorage.clear();
    await AsyncStorage.setItem("offlineSync_pendingOperations", JSON.stringify(retired()));
    expect(await countUnsyncedChanges()).toBe(0);
    await AsyncStorage.setItem("offlineSync_pendingOperations", JSON.stringify([...retired(), createOperation({ type: "activity_log", data: { jobId: "j1" } }, clock)]));
    expect(await countUnsyncedChanges()).toBe(1);
  });
});

describe("useOfflineSync purges retired ops from storage on load", () => {
  test("stored time_tracking / api_call ops are removed; the rest is kept; no request is made", async () => {
    const spy = jest.spyOn(v1, "headMe").mockResolvedValue({ status: 0 });
    const calls = [];
    for (const m of ["getTimeTracking", "timerAction", "listInvoices", "createDocument"]) expect(v1[m]).toBeUndefined();
    const Async = AsyncStorage;
    await Async.clear();
    const mk = createOwnedOp;
    const owner = { user_id: "u1", org_id: "o1" };
    const keep = mk({ type: "checklist_update", data: { jobId: "j1", items: [] } }, 1e6, owner);
    await Async.setItem("offlineSync_pendingOperations", JSON.stringify([
      mk({ type: "time_tracking", data: { jobId: "j1", action: "start" } }, 1e6, owner),
      keep,
      mk({ type: "api_call", endpoint: "/v1/jobs/j1/invoice", data: {} }, 1e6, owner),
    ]));
    let ref;
    function H() { ref = useOfflineSync(); return null; }
    let tree;
    await act(async () => { tree = renderer.create(<H />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const stored = JSON.parse(await Async.getItem("offlineSync_pendingOperations"));
    expect(stored.map((o) => o.type)).toEqual(["checklist_update"]);
    expect(ref.pendingCount).toBe(1);
    expect(ref.queueTimeTrackingUpdate).toBeUndefined();
    expect(ref.queueAPICall).toBeUndefined();
    expect(calls).toEqual([]);
    await act(async () => { tree.unmount(); });
    spy.mockRestore();
  });
});

describe("job screen UI (item 9)", () => {
  const texts = (t) => JSON.stringify(t.toJSON());
  const render = (el) => { let t; act(() => { t = renderer.create(el); }); return t; };
  test("no Service Report / Create Invoice buttons, with or without line items", () => {
    const items = [{ id: "l1", name: "Filter", quantity: 1, unit_price: 5, total: 5 }];
    for (const lineItems of [[], items]) {
      const s = texts(render(<InventorySection lineItems={lineItems} />));
      expect(s).not.toMatch(/Create Invoice/);
      expect(s).not.toMatch(/Creating\.\.\./);
      expect(s).not.toMatch(/"Service Report"/);
      expect(s).not.toMatch(/service-report-list/);
    }
  });
  test("a service report from the list shows as a row that opens the signed link (no invoice section ever)", () => {
    const onView = jest.fn();
    const t = render(<InventorySection lineItems={[]} serviceReports={[{ id: "j1", report_number: "SR-0001A", created_at: "2026-12-01T00:00:00Z", pdf_url: "https://x.example/v1/documents/pdf/t" }]} onViewServiceReport={onView} invoices={[{ id: "i1", invoice_number: "INV-1" }]} />);
    expect(texts(t)).toMatch(/SR-0001A/);
    expect(texts(t)).not.toMatch(/INV-1/);
    const row = t.root.findAll((n) => n.props?.testID === "service-report-j1" && typeof n.props.onPress === "function")[0];
    row.props.onPress();
    expect(onView).toHaveBeenCalledWith(expect.objectContaining({ id: "j1", pdf_url: "https://x.example/v1/documents/pdf/t" }));
  });
  test("the job screen source no longer creates documents or imports the invoice / report viewers, and opens the signed pdf_url", () => {
    const src = fs.readFileSync(path.join(__dirname, "../src/app/(tabs)/job/[id].jsx"), "utf8");
    expect(src).not.toMatch(/createDocument|listInvoices|InvoiceViewer|ServiceReportViewer|queueAPICall|queueTimeTrackingUpdate/);
    expect(src).toMatch(/openDocumentPdf\(\{\s*kind: "service-report"/);
    expect(src).toMatch(/v1\.listServiceReports\(id\)/);
  });
  test("useJobReports reads only the service-report list, and only where it can be shown", async () => {
    const rep = jest.spyOn(v1, "listServiceReports").mockResolvedValue({ ok: true, data: { reports: [{ id: "r" }] } });
    const run = async () => { const ref = {}; function H() { ref.v = useJobReports("j1"); return null; } await act(async () => { renderer.create(<H />); }); return ref.v; };
    expect((await run()).serviceReports).toEqual([]);
    expect(rep).not.toHaveBeenCalled();
    process.env[ENV] = "1";
    const on = await run();
    expect(rep).toHaveBeenCalledTimes(1);
    expect(on.serviceReports).toEqual([{ id: "r" }]);
    expect(on.invoices).toBeUndefined();
  });
});
