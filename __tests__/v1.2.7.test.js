jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createV1Api, normalizeError, describeFailure, adaptDocuments, adaptJob } from "../src/api/v1";
import { classify, createOperation, processQueue } from "../__fixtures__/ownedQueue";
import * as locks from "../src/utils/featureLocks";
import { openDocumentPdf } from "../src/utils/openPdf";

const ENV = "EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES";
afterEach(() => { delete process.env[ENV]; jest.restoreAllMocks(); });

function fakeApi(responder = () => ({ json: {} })) {
  const calls = [];
  const request = async (p, init = {}) => {
    calls.push({ path: p, method: init.method || "GET", headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined });
    const { status = 200, json = {} } = responder(p, init) || {};
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}
const render = (el) => { let t; act(() => { t = renderer.create(el); }); return t; };
const texts = (t) => JSON.stringify(t.toJSON());
const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe("locks", () => {
  it("defaults: everything off; flips are one-line constants", () => {
    expect([locks.SALES_TAB_ENABLED, locks.SMS_DOCUMENT_SHARE_ENABLED, locks.EQUIPMENT_AI_ENABLED, locks.PLANOGRAM_GRID_ENABLED, locks.PDF_DOWNLOAD_ENABLED, locks.MOCK_ONLY_ROUTES_ENABLED, locks.NOTIFY_ON_WAY_ENABLED]).toEqual([false, false, false, false, false, false, false]);
    expect(locks.mockOnlyRoutesEnabled()).toBe(false);
  });
  it("notify-on-way is off in a release build; an env var cannot turn it on", () => {
    expect(locks.NOTIFY_ON_WAY_ENABLED).toBe(false);
    const prev = global.__DEV__;
    process.env[ENV] = "1";
    process.env.EXPO_PUBLIC_NOTIFY_ON_WAY = "1";
    global.__DEV__ = false;
    try { expect(locks.notifyOnWayEnabled()).toBe(false); }
    finally {
      global.__DEV__ = prev;
      delete process.env.EXPO_PUBLIC_NOTIFY_ON_WAY;
    }
  });
  it("mock-only routes turn on only through the env override, in dev/jest", () => {
    process.env[ENV] = "1";
    expect(locks.mockOnlyRoutesEnabled()).toBe(true);
    process.env[ENV] = "0";
    expect(locks.mockOnlyRoutesEnabled()).toBe(false);
  });
  it("the env override is ignored in a release build (__DEV__ false)", () => {
    process.env[ENV] = "1";
    const prev = global.__DEV__;
    global.__DEV__ = false;
    try { expect(locks.mockOnlyRoutesEnabled()).toBe(false); } finally { global.__DEV__ = prev; }
  });
});

describe("400 details accept unknown_field and unrecognized_keys", () => {
  it.each(["unknown_field", "unrecognized_keys"])("%s", (code) => {
    const n = normalizeError({ error: { code: "INVALID_REQUEST", message: "Unknown field: junk", details: [{ code, path: ["junk"] }] } });
    expect(n.error).toBe("Unknown field: junk");
    expect(n.errorDetails).toEqual([{ code: "unknown_field", path: "junk" }]);
  });
  it("a string path stays a string", () => {
    expect(normalizeError({ error: { code: "INVALID_REQUEST", message: "m", details: [{ code: "invalid_value", path: "channel" }] } }).errorDetails[0]).toEqual({ code: "invalid_value", path: "channel" });
  });
});

describe("time-entry conflict reworded", () => {
  it("is still a non-retryable drop with the new message shown", async () => {
    const msg = "Your time entry changed. Refresh and check your status.";
    const { api } = fakeApi(() => ({ status: 409, json: { error: { code: "TIME_ENTRY_CONFLICT", message: msg } } }));
    const r = await api.workAction("start_break");
    expect(r.data.error).toBe(msg);
    expect(classify(r)).toBe("drop");
  });
});

describe("integration errors (INTEGRATION_ prefixed codes)", () => {
  it.each(["INTEGRATION_NOT_CONFIGURED", "INTEGRATION_NOT_CONNECTED", "NOT_CONFIGURED", "NOT_CONNECTED"])("409 %s shows the message, no retry", async (code) => {
    const { api } = fakeApi(() => ({ status: 409, json: { error: { code, message: `m ${code}` } } }));
    const r = await api.sendDocument({ documentId: "d", to: "a@b.co" });
    expect(describeFailure(r)).toEqual({ message: `m ${code}`, retryable: false });
    expect(classify(r)).toBe("drop");
  });
  it("502 INTEGRATION_UPSTREAM_ERROR is retryable and friendly", async () => {
    const { api } = fakeApi(() => ({ status: 502, json: { error: { code: "INTEGRATION_UPSTREAM_ERROR", message: "raw upstream text" } } }));
    const f = describeFailure(await api.notifyOnWay("j"), "notifications");
    expect(f.retryable).toBe(true);
    expect(f.message).not.toMatch(/raw upstream/);
  });
  it("send-document channel sms is a 400 envelope the user can read", async () => {
    const { api } = fakeApi(() => ({ status: 400, json: { error: { code: "INVALID_REQUEST", message: "Invalid value for channel", details: [{ code: "invalid_value", path: "channel" }] } } }));
    const r = await api.call("/v1/send-document", { method: "POST", body: { documentId: "d", channel: "sms" } });
    expect(describeFailure(r).message).toBe("Invalid value for channel");
    expect(classify(r)).toBe("drop");
  });
});

describe("notify-on-way body", () => {
  it("sends only estimated_arrival and template_key (snake_case); no body when empty", async () => {
    const { api, calls } = fakeApi();
    await api.notifyOnWay("j1", { estimated_arrival: "2026-11-21T20:00:00.000Z", template_key: "running_late", customMessage: "x", templateKey: "y" });
    await api.notifyOnWay("j1");
    expect(calls[0].body).toEqual({ estimated_arrival: "2026-11-21T20:00:00.000Z", template_key: "running_late" });
    expect(calls[1].body).toBeUndefined();
    for (const c of calls) expect(c.headers["Idempotency-Key"]).toBeTruthy();
  });
  it("buildNotifyBody maps the modal choice to the spec", () => {
    const { buildNotifyBody, TEMPLATES } = require("../src/components/JobDetail/OnTheWayModal");
    expect(TEMPLATES.map((t) => t.key)).toEqual(["on_my_way", "running_late"]);
    expect(buildNotifyBody("on_my_way", "15", Date.UTC(2026, 10, 21, 12, 0, 0))).toEqual({ template_key: "on_my_way", estimated_arrival: "2026-11-21T12:15:00.000Z" });
    expect(buildNotifyBody("running_late", "")).toEqual({ template_key: "running_late" });
    expect(buildNotifyBody("arrived", "5000")).toEqual({});
  });
  it("dev/jest still sends the template and ETA, with no custom-text box; a release build renders nothing", async () => {
    const { OnTheWayModal } = require("../src/components/JobDetail/OnTheWayModal");
    const { v1 } = require("../src/api/v1");
    jest.spyOn(v1, "getNotificationSettings").mockResolvedValue({ ok: true, data: { onTheWayEnabled: true } });
    const notify = jest.spyOn(v1, "notifyOnWay").mockResolvedValue({ ok: true, status: 202, data: { success: true } });
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const el = (
      <QueryClientProvider client={qc()}>
        <OnTheWayModal visible onClose={() => {}} job={{ id: "j9", job_address: "1 A St" }} clientPhone="555" clientName="Pat" />
      </QueryClientProvider>
    );
    let t;
    await act(async () => { t = renderer.create(el); });
    const s = texts(t);
    expect(s).toMatch(/Custom text isn't supported/);
    expect(s).not.toMatch(/Custom Message/);
    const input = t.root.findAll((n) => n.props?.keyboardType === "number-pad")[0];
    act(() => input.props.onChangeText("20"));
    const sendBtn = t.root.findAll((n) => n.props?.testID === "on-the-way-send" && typeof n.props.onPress === "function")[0];
    await act(async () => { await sendBtn.props.onPress(); });
    expect(notify).toHaveBeenCalledTimes(1);
    const [jobId, body, opts] = notify.mock.calls[0];
    expect(jobId).toBe("j9");
    expect(body.template_key).toBe("on_my_way");
    expect(Date.parse(body.estimated_arrival)).toBeGreaterThan(Date.now());
    expect(opts.idempotencyKey).toBeTruthy();
    const prev = global.__DEV__;
    global.__DEV__ = false;
    try {
      let hidden;
      await act(async () => { hidden = renderer.create(el); });
      expect(hidden.toJSON()).toBeNull();
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      global.__DEV__ = prev;
    }
  });
});

describe("document lists with real number, date, total and pdf_url", () => {
  const list = { documents: [
    { id: "64f0aaaaaaaaaaaaaaaaab12", status: "ready", number: "INV-1042", created_at: "2026-11-18T18:05:00Z", total: { amount: "1250.00", currency: "USD" }, pdf_url: "https://x/pdf?t=1" },
    { id: "64f0aaaaaaaaaaaaaaaaab13", status: "ready", number: null, created_at: "2026-11-18T18:05:00Z", total: null, pdf_url: null },
  ] };
  it("uses real values; the id-derived number only when number is null", () => {
    const [a, b] = adaptDocuments(list, "invoice");
    expect(a).toMatchObject({ invoice_number: "INV-1042", created_at: "2026-11-18T18:05:00Z", total: 1250, currency: "USD", pdf_url: "https://x/pdf?t=1" });
    expect(b).toMatchObject({ invoice_number: "INV-AAAB13", total: null, pdf_url: null });
    expect(adaptDocuments({ documents: [{ id: "abc123", status: "s", number: "SR-2031", created_at: "t", total: null, pdf_url: null }] }, "report")[0].report_number).toBe("SR-2031");
  });
});

describe("openDocumentPdf", () => {
  // Security L2: only our API host under /v1/documents/pdf/ is opened.
  const prevBase = process.env.EXPO_PUBLIC_API_BASE_URL;
  beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = "https://api.prismplus.ai"; });
  afterAll(() => { if (prevBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = prevBase; });
  const OK = "https://api.prismplus.ai/v1/documents/pdf/";
  const mkList = (urls) => { let i = 0; const fn = jest.fn(async () => ({ ok: true, data: { invoices: [{ id: "i1", pdf_url: urls[Math.min(i++, urls.length - 1)] }] } })); return fn; };
  it("reads the list fresh and opens pdf_url with no headers", async () => {
    const list = mkList([`${OK}a?t=1`]); const open = jest.fn(async () => {});
    const r = await openDocumentPdf({ kind: "invoice", id: "i1", list, open });
    expect(r).toEqual({ ok: true });
    expect(list).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(`${OK}a?t=1`);
    expect(open.mock.calls[0]).toHaveLength(1);
  });
  it("makes no pre-open request and does not refetch: the list is read once and the link is opened as is", async () => {
    const list = mkList([`${OK}old`, `${OK}new`]); const open = jest.fn(async () => {});
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("", { status: 403 }));
    const r = await openDocumentPdf({ kind: "invoice", id: "i1", list, open, probe: jest.fn(async () => 403) });
    expect(r).toEqual({ ok: true });
    expect(list).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(`${OK}old`);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
  it("null pdf_url, unknown doc and a failed list give a message and never open", async () => {
    const open = jest.fn();
    expect((await openDocumentPdf({ kind: "invoice", id: "i1", list: mkList([null]), open })).error).toMatch(/isn't ready/);
    expect((await openDocumentPdf({ kind: "invoice", id: "zzz", list: mkList(["u"]), open })).error).toMatch(/not found/i);
    expect((await openDocumentPdf({ kind: "invoice", id: "i1", list: async () => ({ ok: false, data: { error: "boom" } }), open })).error).toBe("boom");
    expect(open).not.toHaveBeenCalled();
  });
});

describe("job_type and planogram_id on the job", () => {
  it("keeps the stored job_type (never assumes service) and planogram_id", async () => {
    expect(adaptJob({ id: "j", job_type: "delivery", planogram_id: "p1" })).toMatchObject({ job_type: "delivery", planogram_id: "p1" });
    expect(adaptJob({ id: "j" })).toMatchObject({ job_type: null, planogram_id: null });
    const { api } = fakeApi(() => ({ json: { id: "j1", job_type: "delivery", planogram_id: null, status: "pending" } }));
    const r = await api.getJob("j1");
    expect(r.data.job.job_type).toBe("delivery");
  });
});

describe("mock-only routes gating", () => {
  it("useJobReports makes no call by default, and loads the service reports when overridden on", async () => {
    const { v1 } = require("../src/api/v1");
    const rep = jest.spyOn(v1, "listServiceReports").mockResolvedValue({ ok: true, data: { reports: [{ id: "r" }] } });
    const { useJobReports } = require("../src/hooks/useJobReports");
    const run = async () => { const ref = {}; function H() { ref.v = useJobReports("j1"); return null; } await act(async () => { renderer.create(<H />); }); return ref.v; };
    expect((await run()).serviceReports).toEqual([]);
    expect(rep).not.toHaveBeenCalled();
    process.env[ENV] = "1";
    const on = await run();
    expect(rep).toHaveBeenCalledWith("j1");
    expect(on.serviceReports).toEqual([{ id: "r" }]);
  });
  it("DocumentShareModal is hidden by default; when on it offers Email only (SMS and PDF locks off)", () => {
    const { DocumentShareModal } = require("../src/components/JobDetail/DocumentShareModal");
    const el = <DocumentShareModal visible role="Admin" onClose={() => {}} documentType="invoice" document={{ id: "i1", invoice_number: "INV-1" }} jobId="j1" />;
    expect(texts(render(el))).toBe("null");
    process.env[ENV] = "1";
    const s = texts(render(el));
    expect(s).toMatch(/Send via Email/);
    expect(s).not.toMatch(/Send via SMS/);
    expect(s).not.toMatch(/Download PDF/);
  });
  it("ActionButtons shows no on-the-way button without a handler", () => {
    const { ActionButtons } = require("../src/components/JobDetail/ActionButtons");
    const none = render(<ActionButtons statusActions={[]} job={{ status: "pending" }} />);
    expect(none.toJSON()).toBeNull();
    const withIt = render(<ActionButtons statusActions={[]} job={{ status: "pending" }} onNotifyOnTheWay={() => {}} />);
    expect(withIt.toJSON()).not.toBeNull();
  });
});
