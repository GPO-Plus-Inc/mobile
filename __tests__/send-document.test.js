// Item 80: email a completed job's service report, POST /v1/send-document (contract 1.2.7, Prism main a0cb8755).
// Server facts pinned here (Prism apps/api): config/routePermissions.js:196 (job.update OR job.update.assigned),
// controller/documents/sendDocumentController.js:72 (assigned-only caller + "to" -> 403 RECIPIENT_OVERRIDE_NOT_ALLOWED),
// validation/schemas.js:110 (strict { documentId, channel: "email", to? }), Idempotency-Key required,
// service/email/jobEmails.js (400 no_recipient / invalid_format, 409 INTEGRATION_NOT_CONFIGURED, 429 RATE_LIMITED, 502),
// middleware/rateLimits.js:136 (20 / 15 min per user), config/rolePermissions.js (seed role keys).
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
import { createV1Api, normalizeError } from "../src/api/v1";
import { CAPABILITY_KEYS, ROLE_CAPABILITIES, getRoleCapabilities, can } from "../src/utils/roleCapabilities";
import {
  RECIPIENT_CUSTOMER,
  RECIPIENT_CUSTOM,
  SEND_DOCUMENT_MESSAGES as M,
  buildSendDocumentRequest,
  canOfferSendDocument,
  describeSendDocumentFailure,
  isValidRecipientEmail,
  jobHasSendableDocument,
  nextSendAttempt,
  normalizeRecipient,
  recipientChoicesFor,
} from "../src/utils/sendDocument";
import { useSendDocument } from "../src/hooks/useSendDocument";
import { SendDocumentSection } from "../src/components/JobDetail/SendDocumentSection";
import { SendDocumentModal } from "../src/components/JobDetail/SendDocumentModal";
import { SEND_DOCUMENT_ENABLED } from "../src/utils/featureLocks";

const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const JOB = "64f0c0a1b2c3d4e5f6a7b8c0";
const TECH = getRoleCapabilities("Technician");
const DSD = getRoleCapabilities("DSD Driver");
const ADMIN = getRoleCapabilities("Admin");
const DISPATCH = getRoleCapabilities("Dispatch Manager");
const BILLING = getRoleCapabilities("Billing Manager");
const SALES = getRoleCapabilities("Sales Manager");

// An API answer, as call() returns it (normalizeError flattens the envelope).
const answer = (status, error, headers) => ({
  ok: status >= 200 && status < 300,
  status,
  data: normalizeError(status === 202 ? { success: true } : { success: false, error }),
  ...(headers || {}),
});

describe("role gating (matches the API's route permissions)", () => {
  // From Prism apps/api/config/rolePermissions.js: who holds which job-update key.
  const SEED = {
    Admin: ["job.update", "job.update.assigned"], // ADMIN = every key
    Technician: ["job.update.assigned"],
    "DSD Driver": ["job.update.assigned"],
    "Dispatch Manager": ["job.update"],
    "Billing Manager": [],
    "Sales Manager": [],
  };
  // QA F-1 / Bryan, Dec 12 8:38 AM: Sales and Billing may send, customer on file only. On Prism a0cb8755 their seed
  // has no job.update key (the route still 403s them until the API grants it); the app follows Bryan's ruling.
  const RULING_CUSTOMER_ONLY = new Set(["Billing Manager", "Sales Manager"]);
  const routeAllowsOnly = (keys) => keys.includes("job.update") || keys.includes("job.update.assigned"); // routePermissions.js:196
  const officeScope = (keys) => keys.includes("job.update"); // sendDocumentController.js:72: assignedOnly = no full key

  for (const [role, keys] of Object.entries(SEED)) {
    it(role + ": sendDocument is on if the route lets the role in, or by Bryan's Dec 12 ruling (Sales, Billing)", () => {
      expect(can(role, "sendDocument")).toBe(routeAllowsOnly(keys) || RULING_CUSTOMER_ONLY.has(role));
    });
    it(role + ": sendDocumentCustomAddress is on only for office scope (full job.update)", () => {
      expect(can(role, "sendDocumentCustomAddress")).toBe(officeScope(keys));
    });
  }

  it("capabilities by role", () => {
    expect(TECH.sendDocument).toBe(true);
    expect(DSD.sendDocument).toBe(true);
    expect(ADMIN.sendDocument && ADMIN.sendDocumentCustomAddress).toBe(true);
    expect(DISPATCH.sendDocument && DISPATCH.sendDocumentCustomAddress).toBe(true);
    expect(TECH.sendDocumentCustomAddress).toBe(false);
    expect(DSD.sendDocumentCustomAddress).toBe(false);
    for (const caps of [BILLING, SALES]) {
      expect(caps.sendDocument).toBe(true); // QA F-1: customer on file only
      expect(caps.sendDocumentCustomAddress).toBe(false);
    }
  });
  it("unknown or empty roles can do neither", () => {
    for (const role of ["", null, undefined, "Office Dispatcher", "nobody"]) {
      expect(can(role, "sendDocument")).toBe(false);
      expect(can(role, "sendDocumentCustomAddress")).toBe(false);
    }
  });
  it("a custom address always implies sendDocument (no role can pick a recipient but not send)", () => {
    for (const caps of Object.values(ROLE_CAPABILITIES)) {
      if (caps.sendDocumentCustomAddress) expect(caps.sendDocument).toBe(true);
    }
  });
  it("both keys are in CAPABILITY_KEYS", () => {
    expect(CAPABILITY_KEYS).toEqual(expect.arrayContaining(["sendDocument", "sendDocumentCustomAddress"]));
  });
  it("recipient choices: technicians and drivers get only the customer on file", () => {
    expect(recipientChoicesFor(TECH)).toEqual([RECIPIENT_CUSTOMER]);
    expect(recipientChoicesFor(DSD)).toEqual([RECIPIENT_CUSTOMER]);
    expect(recipientChoicesFor(ADMIN)).toEqual([RECIPIENT_CUSTOMER, RECIPIENT_CUSTOM]);
    expect(recipientChoicesFor(DISPATCH)).toEqual([RECIPIENT_CUSTOMER, RECIPIENT_CUSTOM]);
    expect(recipientChoicesFor(undefined)).toEqual([RECIPIENT_CUSTOMER]);
  });
  it("the action is offered only on a completed job", () => {
    for (const s of ["Completed", "completed", " COMPLETED "]) expect(canOfferSendDocument(TECH, { status: s })).toBe(true);
    for (const s of ["pending", "assigned", "in_progress", "cancelled", "", undefined, null, 5]) expect(canOfferSendDocument(TECH, { status: s })).toBe(false);
    expect(canOfferSendDocument(BILLING, { status: "completed" })).toBe(true);
    expect(canOfferSendDocument(SALES, { status: "completed" })).toBe(true);
    expect(canOfferSendDocument(BILLING, { status: "in_progress" })).toBe(false);
    expect(canOfferSendDocument(TECH, null)).toBe(false);
    expect(jobHasSendableDocument(undefined)).toBe(false);
  });
});

describe("request shape", () => {
  const BODY_KEYS = (b) => Object.keys(b).sort();
  it("customer on file: { documentId, channel: 'email' } and nothing else", () => {
    for (const caps of [TECH, DSD, ADMIN, DISPATCH]) {
      const r = buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOMER, address: "ignored@example.com", caps });
      expect(r.ok).toBe(true);
      expect(r.body).toEqual({ documentId: JOB }); // channel is added by v1.sendDocument
      expect("to" in r.body).toBe(false);
    }
  });
  it("custom address (office only): trimmed and lower-cased 'to'", () => {
    for (const caps of [ADMIN, DISPATCH]) {
      const r = buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOM, address: "  Pat.Smith@Example.COM ", caps });
      expect(r).toMatchObject({ ok: true, body: { documentId: JOB, to: "pat.smith@example.com" } });
      expect(BODY_KEYS(r.body)).toEqual(["documentId", "to"]);
    }
  });
  it("a technician or driver can NEVER produce a body with 'to'", () => {
    for (const caps of [TECH, DSD]) {
      for (const address of ["pat@example.com", "", "a@b.co,c@d.co"]) {
        const r = buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOM, address, caps });
        expect(r).toEqual({ ok: false, error: "custom_not_allowed" });
      }
    }
  });
  it("Billing and Sales build a customer-on-file request only, never with 'to' (QA F-1)", () => {
    for (const caps of [BILLING, SALES]) {
      expect(buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOMER, address: "x@y.co", caps })).toMatchObject({ ok: true, body: { documentId: JOB } });
      expect("to" in buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOMER, caps }).body).toBe(false);
      expect(buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOM, address: "x@y.co", caps })).toEqual({ ok: false, error: "custom_not_allowed" });
    }
  });
  it("unknown roles cannot build a request at all", () => {
    for (const caps of [getRoleCapabilities("nobody"), getRoleCapabilities("Office Dispatcher"), undefined, null]) {
      expect(buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOMER, caps })).toEqual({ ok: false, error: "not_allowed" });
    }
  });
  it("needs a job id", () => {
    for (const jobId of [undefined, null, "", "   "]) {
      expect(buildSendDocumentRequest({ jobId, mode: RECIPIENT_CUSTOMER, caps: ADMIN })).toEqual({ ok: false, error: "no_document" });
    }
  });
  it("custom mode needs a valid address", () => {
    expect(buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOM, address: "   ", caps: ADMIN })).toEqual({ ok: false, error: "recipient_required" });
    expect(buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOM, address: "not-an-email", caps: ADMIN })).toEqual({ ok: false, error: "recipient_invalid" });
  });
  it("signature changes with job, mode and address (so the idempotency key does)", () => {
    const sig = (o) => buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOMER, caps: ADMIN, ...o }).signature;
    expect(sig({})).toBe(sig({}));
    expect(sig({})).not.toBe(sig({ jobId: "64f0c0a1b2c3d4e5f6a7b8c1" }));
    expect(sig({})).not.toBe(sig({ mode: RECIPIENT_CUSTOM, address: "a@b.co" }));
    expect(sig({ mode: RECIPIENT_CUSTOM, address: "a@b.co" })).not.toBe(sig({ mode: RECIPIENT_CUSTOM, address: "c@d.co" }));
    expect(sig({ mode: RECIPIENT_CUSTOM, address: "A@B.co " })).toBe(sig({ mode: RECIPIENT_CUSTOM, address: "a@b.co" }));
  });

  describe("on the wire through call()", () => {
    function fakeApi(status = 202, body = { success: true }) {
      const calls = [];
      const api = createV1Api(async (p, init = {}) => {
        calls.push({ path: p, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
        return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      });
      return { api, calls };
    }
    it("POST /v1/send-document, strict body, the caller's Idempotency-Key", async () => {
      const { api, calls } = fakeApi();
      const req = buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOM, address: "Pat@Example.com", caps: ADMIN });
      const r = await api.sendDocument(req.body, { idempotencyKey: "send-doc-key-0001" });
      expect(r.status).toBe(202);
      expect(calls).toHaveLength(1);
      expect(calls[0].path).toBe("/v1/send-document");
      expect(calls[0].method).toBe("POST");
      expect(calls[0].body).toEqual({ documentId: JOB, channel: "email", to: "pat@example.com" });
      expect(calls[0].headers["Idempotency-Key"]).toBe("send-doc-key-0001");
    });
    it("a technician's request has no 'to' on the wire", async () => {
      const { api, calls } = fakeApi();
      const req = buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOM, address: "x@y.co", caps: TECH });
      expect(req.ok).toBe(false);
      const ok = buildSendDocumentRequest({ jobId: JOB, mode: RECIPIENT_CUSTOMER, caps: TECH });
      await api.sendDocument(ok.body, { idempotencyKey: "send-doc-key-0002" });
      expect(calls[0].body).toEqual({ documentId: JOB, channel: "email" });
      expect(Object.keys(calls[0].body).sort()).toEqual(["channel", "documentId"]);
    });
    it("still sends an Idempotency-Key (8-128 chars) when the caller gives none", async () => {
      const { api, calls } = fakeApi();
      await api.sendDocument({ documentId: JOB });
      expect(calls[0].headers["Idempotency-Key"]).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    });
  });
});

describe("email validation", () => {
  it.each(["pat@example.com", "Pat.Smith+jobs@Sub.Example.co", "a@b.co", "o'brien@example.com", "x_y-z@my-host.example.org", "  pat@example.com  "])(
    "accepts %s",
    (v) => expect(isValidRecipientEmail(v)).toBe(true),
  );
  it.each([
    "", "   ", null, undefined, 5, {}, ["a@b.co"],
    "plain", "@example.com", "pat@", "pat@example", "pat@@example.com", "pat@exa mple.com", "pat smith@example.com",
    "a@b.co,c@d.co", "a@b.co;c@d.co", "a@b.co c@d.co", "<a@b.co>", "Pat <a@b.co>", "a@b..co", ".a@b.co", "a.@b.co", "a..b@b.co",
    "pat@-example.com", "pat@example-.com", "pat@example.c_m", "\"pat\"@example.com", "pat@[127.0.0.1]",
  ])("rejects %j", (v) => expect(isValidRecipientEmail(v)).toBe(false));
  it("rejects over 254 characters", () => {
    const long = "a".repeat(60) + "@" + ("b".repeat(60) + ".").repeat(3) + "com";
    expect(long.length).toBeLessThan(254);
    expect(isValidRecipientEmail(long)).toBe(true);
    expect(isValidRecipientEmail("a".repeat(64) + "@" + ("b".repeat(60) + ".").repeat(4) + "com")).toBe(false);
    expect(isValidRecipientEmail("a".repeat(65) + "@example.com")).toBe(false);
  });
  it("normalizes", () => {
    expect(normalizeRecipient("  A@B.CO ")).toBe("a@b.co");
    expect(normalizeRecipient(undefined)).toBe("");
  });
});

describe("error mapping: fixed strings keyed on status and code, never the server's text", () => {
  const SERVER_TEXT = "SERVER-TEXT-MUST-NOT-APPEAR";
  const detail = (code, p = "to") => [{ code, path: p }];
  const cases = [
    ["network (status 0)", { ok: false, status: 0, data: {} }, M.network, { retryable: true, sameKey: true }],
    ["401", answer(401, { code: "UNAUTHENTICATED", message: SERVER_TEXT }), M.session, { retryable: false }],
    ["403 RECIPIENT_OVERRIDE_NOT_ALLOWED", answer(403, { code: "RECIPIENT_OVERRIDE_NOT_ALLOWED", message: SERVER_TEXT, details: detail("recipient_override_not_allowed") }), M.recipientNotAllowed, { retryable: true, recipientNotAllowed: true }],
    ["403 FORBIDDEN", answer(403, { code: "FORBIDDEN", message: SERVER_TEXT }), M.forbidden, { retryable: false, recipientNotAllowed: false }],
    ["403 without a code (route gate)", { ok: false, status: 403, data: normalizeError({ success: false, message: SERVER_TEXT }) }, M.forbidden, {}],
    ["404", answer(404, { code: "NOT_FOUND", message: SERVER_TEXT }), M.notFound, { retryable: false }],
    ["400 no_recipient", answer(400, { code: "INVALID_REQUEST", message: SERVER_TEXT, details: detail("no_recipient") }), M.noRecipientOnFile, { retryable: false }],
    ["400 invalid_format", answer(400, { code: "INVALID_REQUEST", message: SERVER_TEXT, details: detail("invalid_format") }), M.invalidRecipient, { retryable: true }],
    ["400 other", answer(400, { code: "INVALID_REQUEST", message: SERVER_TEXT, details: detail("unknown_field", "cc") }), M.invalidRequest, { retryable: true }],
    ["409 INTEGRATION_NOT_CONFIGURED", answer(409, { code: "INTEGRATION_NOT_CONFIGURED", message: SERVER_TEXT }), M.notConfigured, { retryable: false }],
    ["409 INTEGRATION_NOT_CONNECTED", answer(409, { code: "INTEGRATION_NOT_CONNECTED", message: SERVER_TEXT }), M.notConfigured, { retryable: false }],
    ["409 IDEMPOTENCY_IN_PROGRESS", answer(409, { code: "IDEMPOTENCY_IN_PROGRESS", message: SERVER_TEXT }), M.inProgress, { retryable: true, sameKey: true }],
    ["409 IDEMPOTENCY_CONFLICT", answer(409, { code: "IDEMPOTENCY_CONFLICT", message: SERVER_TEXT }), M.conflict, { retryable: false, sameKey: false, block: "request" }], // QA L-1
    ["422 VALIDATION_ERROR (missing key)", answer(422, { code: "VALIDATION_ERROR", message: SERVER_TEXT }), M.server, { retryable: true, sameKey: false }],
    ["429 RATE_LIMITED (per job, 5 an hour)", answer(429, { code: "RATE_LIMITED", message: SERVER_TEXT }), M.jobLimit, { retryable: false }],
    ["429 per-user limiter (no code)", { ok: false, status: 429, data: normalizeError({ success: false, message: "Too many requests. Please try again later." }) }, M.userLimit, { retryable: false }],
    ["502 INTEGRATION_UPSTREAM_ERROR", answer(502, { code: "INTEGRATION_UPSTREAM_ERROR", message: SERVER_TEXT }), M.upstream, { retryable: true, sameKey: true }],
    ["500", answer(500, { code: "INTERNAL", message: SERVER_TEXT }), M.server, { retryable: true, sameKey: true }],
    ["503", answer(503, { code: "UNAVAILABLE", message: SERVER_TEXT }), M.server, { retryable: true, sameKey: true }],
    ["unexpected 418", answer(418, { code: "TEAPOT", message: SERVER_TEXT }), M.server, { retryable: true }],
  ];
  it.each(cases)("%s", (_name, result, message, extra) => {
    const f = describeSendDocumentFailure(result);
    expect(f.message).toBe(message);
    expect(f).toMatchObject(extra);
    expect(f.message).not.toContain(SERVER_TEXT);
  });
  it("no mapped message ever contains a server string, an address or HTML", () => {
    for (const v of Object.values(M)) expect(v).toMatch(/^[A-Z][^<>@]+[.]$/);
  });
  it("a missing result maps to the network message", () => {
    expect(describeSendDocumentFailure(undefined).message).toBe(M.network);
  });
  it("idempotency attempts: same request keeps its key only when the first try may have gone through", () => {
    let n = 0;
    const make = () => "key-" + ++n;
    const a = nextSendAttempt(null, "sig1", make);
    expect(a.key).toBe("key-1");
    expect(nextSendAttempt({ ...a, keep: false }, "sig1", make).key).toBe("key-2");
    const kept = nextSendAttempt({ ...a, keep: true }, "sig1", make);
    expect(kept.key).toBe("key-1");
    expect(nextSendAttempt({ ...a, keep: true }, "sig2", make).key).toBe("key-3");
  });
});

describe("useSendDocument", () => {
  function mount(args) {
    const ref = { current: null };
    function Harness() {
      ref.current = useSendDocument(args);
      return null;
    }
    let t;
    act(() => { t = renderer.create(<Harness />); });
    return { ref, unmount: () => act(() => t.unmount()) };
  }
  const deferred = () => {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
  };
  const keyMaker = () => { let n = 0; return () => "test-key-" + ++n + "-xxxx"; };

  it("sends once for the customer on file and ends 'sent'; later taps do nothing", async () => {
    const api = { sendDocument: jest.fn(async () => answer(202)) };
    const { ref } = mount({ jobId: JOB, caps: TECH, api, makeKey: keyMaker() });
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument).toHaveBeenCalledTimes(1);
    expect(api.sendDocument).toHaveBeenCalledWith({ documentId: JOB }, { idempotencyKey: "test-key-1-xxxx" });
    expect(ref.current.status).toBe("sent");
    expect(ref.current.message).toBe(M.successCustomer);
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument).toHaveBeenCalledTimes(1); // double-send guard after success
  });

  it("double tap in the same frame sends once", async () => {
    const d = deferred();
    const api = { sendDocument: jest.fn(() => d.promise) };
    const { ref } = mount({ jobId: JOB, caps: ADMIN, api, makeKey: keyMaker() });
    let first, second;
    await act(async () => {
      first = ref.current.send();
      second = ref.current.send();
      await Promise.resolve();
    });
    expect(ref.current.status).toBe("sending");
    expect(api.sendDocument).toHaveBeenCalledTimes(1);
    await act(async () => { d.resolve(answer(202)); await first; await second; });
    expect((await second).skipped).toBe(true);
    expect(ref.current.status).toBe("sent");
  });

  it("mode and address cannot change while a send is out", async () => {
    const d = deferred();
    const api = { sendDocument: jest.fn(() => d.promise) };
    const { ref } = mount({ jobId: JOB, caps: ADMIN, api, makeKey: keyMaker() });
    act(() => { ref.current.setMode(RECIPIENT_CUSTOM); ref.current.setAddress("a@b.co"); });
    let p;
    await act(async () => { p = ref.current.send(); await Promise.resolve(); });
    act(() => { ref.current.setAddress("other@b.co"); ref.current.setMode(RECIPIENT_CUSTOMER); });
    expect(ref.current.address).toBe("a@b.co");
    expect(ref.current.mode).toBe(RECIPIENT_CUSTOM);
    await act(async () => { d.resolve(answer(202)); await p; });
    expect(api.sendDocument.mock.calls[0][0]).toEqual({ documentId: JOB, to: "a@b.co" });
  });

  it("technician: setMode(custom) is clamped to the customer on file and the request has no 'to'", async () => {
    const api = { sendDocument: jest.fn(async () => answer(202)) };
    const { ref } = mount({ jobId: JOB, caps: TECH, api, makeKey: keyMaker() });
    act(() => { ref.current.setMode(RECIPIENT_CUSTOM); ref.current.setAddress("evil@example.com"); });
    expect(ref.current.mode).toBe(RECIPIENT_CUSTOMER);
    expect(ref.current.choices).toEqual([RECIPIENT_CUSTOMER]);
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument.mock.calls[0][0]).toEqual({ documentId: JOB });
    expect("to" in api.sendDocument.mock.calls[0][0]).toBe(false);
  });

  it("Billing and Sales send to the customer on file, never with 'to', even if asked for a custom address (QA F-1)", async () => {
    for (const caps of [BILLING, SALES]) {
      const api = { sendDocument: jest.fn(async () => answer(202)) };
      const { ref, unmount } = mount({ jobId: JOB, caps, api, makeKey: keyMaker() });
      act(() => { ref.current.setMode(RECIPIENT_CUSTOM); ref.current.setAddress("evil@example.com"); });
      expect(ref.current.mode).toBe(RECIPIENT_CUSTOMER);
      await act(async () => { await ref.current.send(); });
      expect(api.sendDocument).toHaveBeenCalledTimes(1);
      expect(api.sendDocument.mock.calls[0][0]).toEqual({ documentId: JOB });
      expect(ref.current.status).toBe("sent");
      unmount();
    }
  });

  it("office: custom address is validated before any request", async () => {
    const api = { sendDocument: jest.fn(async () => answer(202)) };
    const { ref } = mount({ jobId: JOB, caps: DISPATCH, api, makeKey: keyMaker() });
    act(() => { ref.current.setMode(RECIPIENT_CUSTOM); });
    await act(async () => { await ref.current.send(); });
    expect(ref.current.message).toBe(M.recipient_required);
    act(() => { ref.current.setAddress("not an email"); });
    await act(async () => { await ref.current.send(); });
    expect(ref.current.message).toBe(M.recipient_invalid);
    expect(api.sendDocument).not.toHaveBeenCalled();
    act(() => { ref.current.setAddress(" Billing@Customer.COM "); });
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument).toHaveBeenCalledWith({ documentId: JOB, to: "billing@customer.com" }, { idempotencyKey: "test-key-1-xxxx" });
    expect(ref.current.message).toBe(M.success);
  });

  it("offline: nothing is sent or queued", async () => {
    const api = { sendDocument: jest.fn() };
    const { ref } = mount({ jobId: JOB, caps: ADMIN, isOnline: false, api });
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument).not.toHaveBeenCalled();
    expect(ref.current.status).toBe("error");
    expect(ref.current.message).toBe(M.offline);
  });

  it("a timeout or network error retries with the SAME key; a refusal gets a NEW key", async () => {
    const api = {
      sendDocument: jest.fn()
        .mockRejectedValueOnce(new Error("aborted")) // may have gone through
        .mockResolvedValueOnce(answer(502, { code: "INTEGRATION_UPSTREAM_ERROR", message: "x" })) // may have gone through
        .mockResolvedValueOnce(answer(404, { code: "NOT_FOUND", message: "x" })) // definite refusal
        .mockResolvedValueOnce(answer(202)),
    };
    const { ref } = mount({ jobId: JOB, caps: TECH, api, makeKey: keyMaker() });
    const keys = () => api.sendDocument.mock.calls.map((c) => c[1].idempotencyKey);
    await act(async () => { await ref.current.send(); });
    expect(ref.current.message).toBe(M.network);
    await act(async () => { await ref.current.send(); });
    expect(ref.current.message).toBe(M.upstream);
    await act(async () => { await ref.current.send(); });
    expect(ref.current.message).toBe(M.notFound);
    // QA L-1: a 404 blocks Send until the dialog is reopened.
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument).toHaveBeenCalledTimes(3);
    act(() => ref.current.reset());
    await act(async () => { await ref.current.send(); });
    expect(ref.current.status).toBe("sent");
    expect(keys()).toEqual(["test-key-1-xxxx", "test-key-1-xxxx", "test-key-1-xxxx", "test-key-2-xxxx"]);
  });

  it("changing the recipient after a failure uses a new key (a key is never reused for another body)", async () => {
    const api = {
      sendDocument: jest.fn()
        .mockResolvedValueOnce(answer(0 + 502, { code: "INTEGRATION_UPSTREAM_ERROR", message: "x" }))
        .mockResolvedValueOnce(answer(202)),
    };
    const { ref } = mount({ jobId: JOB, caps: ADMIN, api, makeKey: keyMaker() });
    act(() => { ref.current.setMode(RECIPIENT_CUSTOM); ref.current.setAddress("a@b.co"); });
    await act(async () => { await ref.current.send(); });
    act(() => { ref.current.setAddress("c@d.co"); });
    expect(ref.current.status).toBe("idle");
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument.mock.calls.map((c) => c[1].idempotencyKey)).toEqual(["test-key-1-xxxx", "test-key-2-xxxx"]);
  });

  it("403 RECIPIENT_OVERRIDE_NOT_ALLOWED falls back to the customer on file", async () => {
    const api = { sendDocument: jest.fn(async () => answer(403, { code: "RECIPIENT_OVERRIDE_NOT_ALLOWED", message: "x", details: [{ code: "recipient_override_not_allowed", path: "to" }] })) };
    // The app thinks this role is office (stale role), the API says it is not.
    const { ref } = mount({ jobId: JOB, caps: ADMIN, api, makeKey: keyMaker() });
    act(() => { ref.current.setMode(RECIPIENT_CUSTOM); ref.current.setAddress("a@b.co"); });
    await act(async () => { await ref.current.send(); });
    expect(ref.current.message).toBe(M.recipientNotAllowed);
    expect(ref.current.mode).toBe(RECIPIENT_CUSTOMER);
    expect(ref.current.address).toBe("");
  });

  it("success with success:false in a 2xx body is treated as a failure", async () => {
    const api = { sendDocument: jest.fn(async () => ({ ok: true, status: 202, data: { success: false } })) };
    const { ref } = mount({ jobId: JOB, caps: ADMIN, api, makeKey: keyMaker() });
    await act(async () => { await ref.current.send(); });
    expect(ref.current.status).toBe("error");
  });

  it("reset() clears a finished send so the dialog can be used again, but not while sending", async () => {
    const d = deferred();
    const api = { sendDocument: jest.fn(() => d.promise) };
    const { ref } = mount({ jobId: JOB, caps: ADMIN, api, makeKey: keyMaker() });
    let p;
    await act(async () => { p = ref.current.send(); await Promise.resolve(); });
    act(() => ref.current.reset());
    expect(ref.current.status).toBe("sending");
    await act(async () => { d.resolve(answer(202)); await p; });
    expect(ref.current.status).toBe("sent");
    act(() => ref.current.reset());
    expect(ref.current.status).toBe("idle");
    api.sendDocument.mockResolvedValueOnce(answer(202));
    await act(async () => { await ref.current.send(); });
    expect(api.sendDocument).toHaveBeenCalledTimes(2);
    expect(api.sendDocument.mock.calls[1][1].idempotencyKey).toBe("test-key-2-xxxx");
  });
});

describe("UI", () => {
  const press = (root, id) => root.findAll((n) => n.props?.testID === id && typeof n.props.onPress === "function");
  const byId = (root, id) => root.findAll((n) => n.props?.testID === id);
  const textOf = (node) => JSON.stringify(node.toJSON());
  const render = (el) => { let t; act(() => { t = renderer.create(el); }); return t; };

  it("the section shows only for a role that can send, on a completed job", () => {
    const shown = (caps, status) => {
      const t = render(<SendDocumentSection caps={caps} job={{ status }} onPress={() => {}} />);
      const out = t.toJSON() !== null;
      act(() => t.unmount());
      return out;
    };
    expect(shown(TECH, "completed")).toBe(true);
    expect(shown(DSD, "completed")).toBe(true);
    expect(shown(ADMIN, "completed")).toBe(true);
    expect(shown(DISPATCH, "completed")).toBe(true);
    expect(shown(BILLING, "completed")).toBe(true); // QA F-1
    expect(shown(SALES, "completed")).toBe(true);
    expect(shown(BILLING, "in_progress")).toBe(false);
    expect(shown(TECH, "in_progress")).toBe(false);
    expect(shown(TECH, "pending")).toBe(false);
  });

  it("technician dialog: customer on file only, no address field, no way to type a recipient", async () => {
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} caps={TECH} isOnline />);
    expect(byId(t.root, "send-document-recipient-customer").length).toBeGreaterThan(0);
    expect(byId(t.root, "send-document-recipient-custom")).toHaveLength(0);
    expect(byId(t.root, "send-document-address")).toHaveLength(0);
    act(() => t.unmount());
  });

  it("office dialog: another address is offered, shows the field, and the Send button waits for an address", async () => {
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} caps={DISPATCH} isOnline />);
    expect(byId(t.root, "send-document-address")).toHaveLength(0);
    act(() => { press(t.root, "send-document-recipient-custom")[0].props.onPress(); });
    const field = byId(t.root, "send-document-address").find((n) => typeof n.props.onChangeText === "function");
    expect(field.props.keyboardType).toBe("email-address");
    expect(field.props.autoCapitalize).toBe("none");
    const submit = () => press(t.root, "send-document-submit")[0];
    expect(submit().props.disabled).toBe(true);
    act(() => { field.props.onChangeText("pat@example.com"); });
    expect(submit().props.disabled).toBe(false);
    act(() => t.unmount());
  });

  it("tapping Send calls the API once, shows a fixed success text, and locks the button", async () => {
    const calls = [];
    const orig = require("../src/api/v1").v1.sendDocument;
    require("../src/api/v1").v1.sendDocument = jest.fn(async (...a) => { calls.push(a); return answer(202); });
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} caps={TECH} isOnline />);
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toEqual({ documentId: JOB });
    expect(byId(t.root, "send-document-success").length).toBeGreaterThan(0);
    expect(textOf(t)).toContain(M.successCustomer);
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(true);
    act(() => t.unmount());
    require("../src/api/v1").v1.sendDocument = orig;
  });

  it("a server error shows only the fixed string, never the server's message", async () => {
    const orig = require("../src/api/v1").v1.sendDocument;
    require("../src/api/v1").v1.sendDocument = jest.fn(async () => answer(409, { code: "INTEGRATION_NOT_CONFIGURED", message: "LEAKY server text with owner@secret.example" }));
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} caps={ADMIN} isOnline />);
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(textOf(t)).toContain(M.notConfigured);
    expect(textOf(t)).not.toContain("LEAKY");
    expect(textOf(t)).not.toContain("secret.example");
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(true); // QA L-1: 409 not configured blocks Send
    act(() => t.unmount());
    require("../src/api/v1").v1.sendDocument = orig;
  });

  it("offline: the dialog says so and Send is disabled", () => {
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB} caps={ADMIN} isOnline={false} />);
    expect(byId(t.root, "send-document-offline").length).toBeGreaterThan(0);
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(true);
    act(() => t.unmount());
  });

  it("the dialog renders nothing when not visible", () => {
    const t = render(<SendDocumentModal visible={false} onClose={() => {}} jobId={JOB} caps={ADMIN} />);
    expect(t.toJSON()).toBeNull();
    act(() => t.unmount());
  });
});

describe("wiring and scope", () => {
  it("the job screen offers the action from the capability matrix, not from the raw role string", () => {
    const job = read("src/app/(tabs)/job/[id].jsx");
    expect(job).toMatch(/<SendDocumentSection\s+caps=\{caps\}\s+job=\{job\}/);
    expect(job).toMatch(/<SendDocumentModal[\s\S]*?caps=\{caps\}[\s\S]*?isOnline=\{isOnline\}/);
    expect(job).toMatch(/SEND_DOCUMENT_ENABLED &&/);
  });
  it("On my way is untouched: still gated by caps.notifyOnWay && notifyOnWayEnabled()", () => {
    const job = read("src/app/(tabs)/job/[id].jsx");
    expect(job).toMatch(/caps\.notifyOnWay && notifyOnWayEnabled\(\)/);
    expect(job).toMatch(/<OnTheWayModal/);
  });
  it("the new files make no raw fetch, show no server message, and do not touch Zoho or photoUrl", () => {
    for (const f of ["src/utils/sendDocument.js", "src/hooks/useSendDocument.js", "src/components/JobDetail/SendDocumentModal.jsx", "src/components/JobDetail/SendDocumentSection.jsx"]) {
      const src = read(f);
      expect(src).not.toMatch(/\bfetch\(/);
      expect(src).not.toMatch(/zoho|photoUrl|photo_url/i);
      expect(src).not.toMatch(/data\??\.error\b/);
    }
  });
  it("the feature switch is on (the route is served) and does not enable the PDF or mock-only paths", () => {
    expect(SEND_DOCUMENT_ENABLED).toBe(true);
    const locks = require("../src/utils/featureLocks");
    expect(locks.PDF_DOWNLOAD_ENABLED).toBe(false);
    expect(locks.MOCK_ONLY_ROUTES_ENABLED).toBe(false);
    expect(locks.SMS_DOCUMENT_SHARE_ENABLED).toBe(false);
  });
});
