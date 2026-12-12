// #48 r3: QA conditions on dd165bc7. F-1 Sales/Billing send (customer on file only), L-1 Send disabled after
// non-retryable answers, I-1 masked customer email for Technician / DSD Driver, L-2 SEND_DOCUMENT_ENABLED unchanged.
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
import React from "react";
import fs from "fs";
import path from "path";
import renderer, { act } from "react-test-renderer";
import * as v1mod from "../src/api/v1";
import { normalizeError } from "../src/api/v1";
import { getRoleCapabilities, can } from "../src/utils/roleCapabilities";
import {
  RECIPIENT_CUSTOMER,
  RECIPIENT_CUSTOM,
  SEND_DOCUMENT_MESSAGES as M,
  describeSendDocumentFailure,
  maskEmail,
  seesFullCustomerEmail,
  customerEmailForDisplay,
  recipientChoicesFor,
} from "../src/utils/sendDocument";
import { useSendDocument, isBlocked } from "../src/hooks/useSendDocument";
import { SendDocumentModal } from "../src/components/JobDetail/SendDocumentModal";
import { SEND_DOCUMENT_ENABLED } from "../src/utils/featureLocks";

const JOB = "64f0c0a1b2c3d4e5f6a7b8c0";
const ROLES = ["Admin", "Dispatch Manager", "Technician", "DSD Driver", "Sales Manager", "Billing Manager"];
const C = Object.fromEntries(ROLES.map((r) => [r, getRoleCapabilities(r)]));
const answer = (status, error, extra) => ({
  ok: status >= 200 && status < 300,
  status,
  data: normalizeError(status === 202 ? { success: true } : { success: false, error }),
  ...(extra || {}),
});
const completedJob = (email) => ({ id: JOB, status: "completed", service_location: { id: "l1", location_name: "Main", ...(email ? { email } : {}) }, account: { id: "a1", name: "N" } });
const render = (el) => { let t; act(() => { t = renderer.create(el); }); return t; };
const press = (root, id) => root.findAll((n) => n.props?.testID === id && typeof n.props.onPress === "function");
const byId = (root, id) => root.findAll((n) => n.props?.testID === id && typeof n.type === "string");
const text = (t) => JSON.stringify(t.toJSON());

describe("F-1: Sales Manager and Billing Manager send to the customer on file only", () => {
  it("capability matrix", () => {
    for (const r of ["Sales Manager", "Billing Manager", "Technician", "DSD Driver"]) {
      expect(can(r, "sendDocument")).toBe(true);
      expect(can(r, "sendDocumentCustomAddress")).toBe(false);
      expect(recipientChoicesFor(C[r])).toEqual([RECIPIENT_CUSTOMER]);
    }
    for (const r of ["Admin", "Dispatch Manager"]) {
      expect(can(r, "sendDocument")).toBe(true);
      expect(can(r, "sendDocumentCustomAddress")).toBe(true);
      expect(recipientChoicesFor(C[r])).toEqual([RECIPIENT_CUSTOMER, RECIPIENT_CUSTOM]);
    }
    for (const r of ["Office Dispatcher", "dispatcher", "nobody", ""]) expect(can(r, "sendDocument")).toBe(false);
  });
  it("Sales and Billing get no other new action (still view-only + read-only prices)", () => {
    for (const r of ["Sales Manager", "Billing Manager"]) {
      const on = Object.entries(C[r]).filter(([, v]) => v).map(([k]) => k).sort();
      expect(on).toEqual(["sendDocument", "viewJobs", "viewLineItems"]);
    }
  });
  for (const role of ["Sales Manager", "Billing Manager"]) {
    it(role + ": dialog offers only Customer on file and the request has no 'to'", async () => {
      const spy = jest.spyOn(v1mod.v1, "sendDocument").mockResolvedValue(answer(202));
      const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} job={completedJob()} caps={C[role]} role={role} />);
      expect(byId(t.root, "send-document-recipient-customer").length).toBe(1);
      expect(byId(t.root, "send-document-recipient-custom")).toHaveLength(0);
      expect(byId(t.root, "send-document-address")).toHaveLength(0);
      await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0]).toEqual({ documentId: JOB });
      expect("to" in spy.mock.calls[0][0]).toBe(false);
      act(() => t.unmount());
      spy.mockRestore();
    });
    it(role + ": a 403 (route gate, no code) shows the fixed forbidden string and blocks Send", async () => {
      const spy = jest.spyOn(v1mod.v1, "sendDocument").mockResolvedValue({ ok: false, status: 403, data: normalizeError({ success: false, message: "Forbidden RAW" }) });
      const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} job={completedJob()} caps={C[role]} role={role} />);
      await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
      expect(text(t)).toContain(M.forbidden);
      expect(text(t)).not.toContain("RAW");
      expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(true);
      act(() => t.unmount());
      spy.mockRestore();
    });
  }
  it("403 FORBIDDEN and 403 RECIPIENT_OVERRIDE_NOT_ALLOWED map to fixed strings", () => {
    expect(describeSendDocumentFailure(answer(403, { code: "FORBIDDEN", message: "x" })).message).toBe(M.forbidden);
    expect(describeSendDocumentFailure(answer(403, { code: "RECIPIENT_OVERRIDE_NOT_ALLOWED", message: "x" })).message).toBe(M.recipientNotAllowed);
  });
  it("Admin and Dispatch still send to a typed address", async () => {
    for (const role of ["Admin", "Dispatch Manager"]) {
      const spy = jest.spyOn(v1mod.v1, "sendDocument").mockResolvedValue(answer(202));
      const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} job={completedJob()} caps={C[role]} role={role} />);
      act(() => { press(t.root, "send-document-recipient-custom")[0].props.onPress(); });
      const field = t.root.findAll((n) => n.props?.testID === "send-document-address" && typeof n.props.onChangeText === "function")[0];
      act(() => { field.props.onChangeText("Pat@Example.com"); });
      await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
      expect(spy.mock.calls[0][0]).toEqual({ documentId: JOB, to: "pat@example.com" });
      act(() => t.unmount());
      spy.mockRestore();
    }
  });
});

describe("L-1: Send disabled after non-retryable answers", () => {
  const cases = [
    ["404 NOT_FOUND", answer(404, { code: "NOT_FOUND", message: "x" }), "all", M.notFound],
    ["403 FORBIDDEN", answer(403, { code: "FORBIDDEN", message: "x" }), "all", M.forbidden],
    ["403 no code", { ok: false, status: 403, data: normalizeError({ success: false, message: "Forbidden" }) }, "all", M.forbidden],
    ["403 RECIPIENT_OVERRIDE_NOT_ALLOWED", answer(403, { code: "RECIPIENT_OVERRIDE_NOT_ALLOWED", message: "x" }), "request", M.recipientNotAllowed],
    ["409 INTEGRATION_NOT_CONFIGURED", answer(409, { code: "INTEGRATION_NOT_CONFIGURED", message: "x" }), "all", M.notConfigured],
    ["409 INTEGRATION_NOT_CONNECTED", answer(409, { code: "INTEGRATION_NOT_CONNECTED", message: "x" }), "all", M.notConfigured],
    ["409 IDEMPOTENCY_CONFLICT", answer(409, { code: "IDEMPOTENCY_CONFLICT", message: "x" }), "request", M.conflict],
    ["409 other", answer(409, { code: "SOMETHING", message: "x" }), "all", M.server],
    ["429 RATE_LIMITED", answer(429, { code: "RATE_LIMITED", message: "x" }), "all", M.jobLimit],
    ["429 limiter", { ok: false, status: 429, data: normalizeError({ success: false, message: "Too many" }) }, "all", M.userLimit],
    ["400 no_recipient", answer(400, { code: "INVALID_REQUEST", message: "x", details: [{ code: "no_recipient", path: "to" }] }), "request", M.noRecipientOnFile],
  ];
  it.each(cases)("%s blocks (%s scope) with a fixed string", (_n, result, scope, message) => {
    const f = describeSendDocumentFailure(result);
    expect(f.block).toBe(scope);
    expect(f.message).toBe(message);
  });
  it.each([
    ["network", { ok: false, status: 0, data: {} }],
    ["500", answer(500, { code: "X", message: "x" })],
    ["502", answer(502, { code: "INTEGRATION_UPSTREAM_ERROR", message: "x" })],
    ["503", answer(503, { code: "X", message: "x" })],
    ["409 IDEMPOTENCY_IN_PROGRESS", answer(409, { code: "IDEMPOTENCY_IN_PROGRESS", message: "x" })],
    ["400 invalid_format", answer(400, { code: "INVALID_REQUEST", message: "x", details: [{ code: "invalid_format", path: "to" }] })],
  ])("%s stays retryable (no block)", (_n, result) => {
    const f = describeSendDocumentFailure(result);
    expect(f.block).toBe(false);
    expect(f.retryable).toBe(true);
  });
  it("429 carries Retry-After seconds when the client read it", () => {
    expect(describeSendDocumentFailure(answer(429, { code: "RATE_LIMITED", message: "x" }, { retryAfter: 120 })).retryAfter).toBe(120);
    expect(describeSendDocumentFailure(answer(429, { code: "RATE_LIMITED", message: "x" }, { retryAfter: null })).retryAfter).toBeNull();
    expect(describeSendDocumentFailure(answer(404, { code: "NOT_FOUND", message: "x" }, { retryAfter: 5 })).retryAfter).toBeNull();
  });
  it("isBlocked: scope, signature and expiry", () => {
    expect(isBlocked(null, "a", 0)).toBe(false);
    expect(isBlocked({ scope: "all", signature: "a", until: null }, "b", 0)).toBe(true);
    expect(isBlocked({ scope: "all", signature: "a", until: null }, null, 0)).toBe(true);
    expect(isBlocked({ scope: "request", signature: "a", until: null }, "a", 0)).toBe(true);
    expect(isBlocked({ scope: "request", signature: "a", until: null }, "b", 0)).toBe(false);
    expect(isBlocked({ scope: "request", signature: "a", until: null }, null, 0)).toBe(false);
    expect(isBlocked({ scope: "all", signature: "a", until: 1000 }, "a", 999)).toBe(true);
    expect(isBlocked({ scope: "all", signature: "a", until: 1000 }, "a", 1000)).toBe(false);
  });

  function mount(args) {
    const ref = { current: null };
    function H() { ref.current = useSendDocument(args); return null; }
    let t;
    act(() => { t = renderer.create(<H />); });
    return { ref, unmount: () => act(() => t.unmount()) };
  }
  const keys = () => { let n = 0; return () => "k-" + ++n + "-xxxxxx"; };

  it.each(cases.filter((c) => c[2] === "all"))("after %s, repeated taps send nothing until reopened", async (_n, result) => {
    const api = { sendDocument: jest.fn().mockResolvedValueOnce(result).mockResolvedValue(answer(202)) };
    const { ref, unmount } = mount({ jobId: JOB, caps: C.Admin, api, makeKey: keys() });
    await act(async () => { await ref.current.send(); });
    expect(ref.current.blocked).toBe(true);
    for (let i = 0; i < 5; i++) await act(async () => { await ref.current.send(); });
    // even another recipient is refused for an "all" block
    act(() => { ref.current.setMode(RECIPIENT_CUSTOM); ref.current.setAddress("x@y.co"); });
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument).toHaveBeenCalledTimes(1);
    act(() => ref.current.reset()); // dialog closed and reopened
    expect(ref.current.blocked).toBe(false);
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument).toHaveBeenCalledTimes(2);
    unmount();
  });
  it("a 'request' block lifts when the recipient changes", async () => {
    const conflict = answer(409, { code: "IDEMPOTENCY_CONFLICT", message: "x" });
    const api = { sendDocument: jest.fn().mockResolvedValueOnce(conflict).mockResolvedValue(answer(202)) };
    const { ref, unmount } = mount({ jobId: JOB, caps: C["Dispatch Manager"], api, makeKey: keys() });
    act(() => { ref.current.setMode(RECIPIENT_CUSTOM); ref.current.setAddress("a@b.co"); });
    await act(async () => { await ref.current.send(); });
    expect(ref.current.blocked).toBe(true);
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument).toHaveBeenCalledTimes(1);
    act(() => { ref.current.setAddress("c@d.co"); });
    expect(ref.current.blocked).toBe(false);
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument).toHaveBeenCalledTimes(2);
    expect(api.sendDocument.mock.calls[1][0]).toEqual({ documentId: JOB, to: "c@d.co" });
    unmount();
  });
  it("a 'request' block lifts when the job changes", async () => {
    const api = { sendDocument: jest.fn().mockResolvedValueOnce(answer(409, { code: "IDEMPOTENCY_CONFLICT", message: "x" })).mockResolvedValue(answer(202)) };
    const ref = { current: null };
    function H({ jobId }) { ref.current = useSendDocument({ jobId, caps: C.Technician, api, makeKey: keys() }); return null; }
    let t;
    act(() => { t = renderer.create(<H jobId={JOB} />); });
    await act(async () => { await ref.current.send(); });
    expect(ref.current.blocked).toBe(true);
    act(() => { t.update(<H jobId="64f0c0a1b2c3d4e5f6a7b8c1" />); });
    expect(ref.current.blocked).toBe(false);
    act(() => t.unmount());
  });
  it("429 with Retry-After: blocked until the time passes, then Send comes back by itself", async () => {
    jest.useFakeTimers();
    try {
      let clock = 1_000_000;
      const now = () => clock;
      const api = { sendDocument: jest.fn().mockResolvedValueOnce(answer(429, { code: "RATE_LIMITED", message: "x" }, { retryAfter: 60 })).mockResolvedValue(answer(202)) };
      const { ref, unmount } = mount({ jobId: JOB, caps: C.Technician, api, makeKey: keys(), now });
      await act(async () => { await ref.current.send(); });
      expect(ref.current.blocked).toBe(true);
      clock += 30_000;
      await act(async () => { await ref.current.send(); });
      expect(api.sendDocument).toHaveBeenCalledTimes(1);
      clock += 31_000;
      act(() => { jest.advanceTimersByTime(61_000); });
      expect(ref.current.blocked).toBe(false);
      await act(async () => { await ref.current.send(); });
      expect(api.sendDocument).toHaveBeenCalledTimes(2);
      unmount();
    } finally {
      jest.useRealTimers();
    }
  });
  it("429 without Retry-After stays blocked until reopened", async () => {
    const api = { sendDocument: jest.fn().mockResolvedValueOnce({ ok: false, status: 429, data: normalizeError({ success: false, message: "Too many" }) }).mockResolvedValue(answer(202)) };
    const { ref, unmount } = mount({ jobId: JOB, caps: C.Technician, api, makeKey: keys() });
    await act(async () => { await ref.current.send(); });
    expect(ref.current.message).toBe(M.userLimit);
    expect(ref.current.blocked).toBe(true);
    act(() => ref.current.reset());
    expect(ref.current.blocked).toBe(false);
    unmount();
  });
  it("network errors and 5xx keep Send enabled (and reuse the key)", async () => {
    const api = { sendDocument: jest.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(answer(503, { code: "X", message: "x" })).mockResolvedValue(answer(202)) };
    const { ref, unmount } = mount({ jobId: JOB, caps: C.Technician, api, makeKey: keys() });
    await act(async () => { await ref.current.send(); });
    expect(ref.current.blocked).toBe(false);
    await act(async () => { await ref.current.send(); });
    expect(ref.current.blocked).toBe(false);
    await act(async () => { await ref.current.send(); });
    expect(ref.current.status).toBe("sent");
    expect(api.sendDocument.mock.calls.map((c) => c[1].idempotencyKey)).toEqual(["k-1-xxxxxx", "k-1-xxxxxx", "k-1-xxxxxx"]);
    unmount();
  });
  it("UI: the button is disabled after a 404 and enabled again after close + reopen", async () => {
    const spy = jest.spyOn(v1mod.v1, "sendDocument").mockResolvedValue(answer(404, { code: "NOT_FOUND", message: "x" }));
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} job={completedJob()} caps={C.Technician} role="Technician" />);
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(true);
    expect(text(t)).not.toContain("Try again");
    act(() => { press(t.root, "send-document-close")[0].props.onPress(); });
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(false);
    act(() => t.unmount());
    spy.mockRestore();
  });
});

describe("I-1: masked customer email for Technician and DSD Driver", () => {
  it.each([
    ["john@domain.com", "j***@domain.com"],
    ["j@domain.com", "j***@domain.com"],
    ["  Pat.Smith@Sub.Example.CO ", "p***@sub.example.co"],
    ["o'brien@example.com", "o***@example.com"],
  ])("maskEmail(%j) = %j", (v, out) => expect(maskEmail(v)).toBe(out));
  it.each(["", null, undefined, 5, "plain", "@domain.com", "a@b", "a@@b.co", "a@b.co,c@d.co", "<a@b.co>"])("maskEmail(%j) shows nothing raw", (v) => {
    expect(maskEmail(v)).toBeNull();
  });
  it("roles: office sees in full, Technician / DSD / unknown see masked", () => {
    for (const r of ["Admin", "Dispatch Manager", "Sales Manager", "Billing Manager"]) expect(seesFullCustomerEmail(r)).toBe(true);
    for (const r of ["Technician", "DSD Driver", "Office Dispatcher", "", undefined, null, "nobody"]) expect(seesFullCustomerEmail(r)).toBe(false);
  });
  it("customerEmailForDisplay", () => {
    const j = completedJob("john@domain.com");
    expect(customerEmailForDisplay(j, "Technician")).toEqual({ email: "j***@domain.com", source: "service_location", masked: true });
    expect(customerEmailForDisplay(j, "DSD Driver")).toEqual({ email: "j***@domain.com", source: "service_location", masked: true });
    for (const r of ["Admin", "Dispatch Manager", "Sales Manager", "Billing Manager"]) expect(customerEmailForDisplay(j, r)).toEqual({ email: "john@domain.com", source: "service_location", masked: false });
    expect(customerEmailForDisplay(completedJob(), "Admin")).toBeNull();
  });
  it.each(["Technician", "DSD Driver"])("%s: the dialog shows the masked address only; the request has no 'to'", async (role) => {
    const spy = jest.spyOn(v1mod.v1, "sendDocument").mockResolvedValue(answer(202));
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} job={completedJob("john@domain.com")} caps={C[role]} role={role} />);
    expect(text(t)).toContain("j***@domain.com (service location email)");
    expect(text(t)).not.toContain("john@domain.com");
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(spy.mock.calls[0][0]).toEqual({ documentId: JOB });
    act(() => t.unmount());
    spy.mockRestore();
  });
  it.each(["Admin", "Dispatch Manager", "Sales Manager", "Billing Manager"])("%s: the dialog shows the full address", (role) => {
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} job={completedJob("john@domain.com")} caps={C[role]} role={role} />);
    expect(text(t)).toContain("john@domain.com (service location email)");
    act(() => t.unmount());
  });
  it("the job screen passes the signed-in role (not the view-mode switch) to the dialog", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "src/app/(tabs)/job/[id].jsx"), "utf8");
    expect(src).toMatch(/<SendDocumentModal[\s\S]*?role=\{me\?\.role\}/);
  });
});

describe("L-2: SEND_DOCUMENT_ENABLED unchanged", () => {
  it("is still true and still the only switch", () => {
    expect(SEND_DOCUMENT_ENABLED).toBe(true);
    const locks = fs.readFileSync(path.join(__dirname, "..", "src/utils/featureLocks.js"), "utf8");
    expect(locks).toMatch(/export const SEND_DOCUMENT_ENABLED = true;/);
  });
});
