// Item 80 follow-up: the "Customer on file" address in the Email service report dialog.
// Server resolution (Prism a0cb8755 apps/api/service/email/jobEmails.js:43-53): service location `email` if valid,
// else the account's `primary_contact.email`, else none -> 400 INVALID_REQUEST no_recipient (:37,130).
// GET /v1/jobs/:jobId sends neither today (controller/jobs/jobDetailController.js:51,161-164; contract
// openapi.yaml:4369-4403, additionalProperties: false), so for real jobs the dialog shows no address.
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
import React from "react";
import renderer, { act } from "react-test-renderer";
import { adaptJob, normalizeError } from "../src/api/v1";
import * as v1mod from "../src/api/v1";
import { getRoleCapabilities } from "../src/utils/roleCapabilities";
import {
  customerEmailOnFile,
  describeSendDocumentFailure,
  CUSTOMER_EMAIL_SOURCE_LOCATION as LOC,
  CUSTOMER_EMAIL_SOURCE_ACCOUNT as ACCT,
  SEND_DOCUMENT_MESSAGES as M,
} from "../src/utils/sendDocument";
import { SendDocumentModal } from "../src/components/JobDetail/SendDocumentModal";

const JOB_ID = "64f0c0a1b2c3d4e5f6a7b8c0";
const TECH = getRoleCapabilities("Technician");
const DSD = getRoleCapabilities("DSD Driver");
const ADMIN = getRoleCapabilities("Admin");
const DISPATCH = getRoleCapabilities("Dispatch Manager");

const job = (loc, acct) => ({
  id: JOB_ID,
  status: "completed",
  service_location: { id: "l1", location_name: "Main", ...(loc || {}) },
  account: { id: "a1", name: "Northwind", ...(acct || {}) },
});

// What GET /v1/jobs/:jobId returns today for account / service_location (jobDetailController.js:161-164).
const REAL_DETAIL = {
  id: JOB_ID,
  status: "completed",
  account: { id: "l1", name: "Northwind" },
  service_location: { id: "l1", location_name: "Main", account_id: null, address: "100 Main St", city: "Las Vegas", state: "NV", zip: "89101", notes: "" },
};

describe("customerEmailOnFile: the server's order", () => {
  it("the service location email wins over the account contact", () => {
    expect(customerEmailOnFile(job({ email: "site@example.com" }, { primary_contact: { email: "owner@example.com" } })))
      .toEqual({ email: "site@example.com", source: LOC });
  });
  it("falls back to the account contact when the location has no email", () => {
    expect(customerEmailOnFile(job({}, { primary_contact: { email: "owner@example.com" } }))).toEqual({ email: "owner@example.com", source: ACCT });
    expect(customerEmailOnFile(job({ email: "" }, { primary_contact: { email: "owner@example.com" } }))).toEqual({ email: "owner@example.com", source: ACCT });
    expect(customerEmailOnFile(job({ email: null }, { primary_contact: { email: "owner@example.com" } }))).toEqual({ email: "owner@example.com", source: ACCT });
  });
  it("falls back when the location email is not a valid address (as the server does)", () => {
    expect(customerEmailOnFile(job({ email: "front desk" }, { primary_contact: { email: "owner@example.com" } }))).toEqual({ email: "owner@example.com", source: ACCT });
  });
  it("trims and lower-cases like the server (cleanAddress)", () => {
    expect(customerEmailOnFile(job({ email: "  Site@Example.COM " }))).toEqual({ email: "site@example.com", source: LOC });
  });
  it("nothing when neither is on file or valid", () => {
    expect(customerEmailOnFile(job())).toBeNull();
    expect(customerEmailOnFile(job({ email: "bad" }, { primary_contact: { email: "also bad" } }))).toBeNull();
    expect(customerEmailOnFile(job({ email: 5 }, { primary_contact: "x@y.co" }))).toBeNull();
    for (const j of [null, undefined, "job", 5, {}]) expect(customerEmailOnFile(j)).toBeNull();
  });
  it("never uses other fields (client_email, account.contacts, a top-level email)", () => {
    const j = { ...job(), client_email: "a@b.co", email: "c@d.co", account: { id: "a1", name: "N", contacts: [{ email: "e@f.co" }], email: "g@h.co" } };
    expect(customerEmailOnFile(j)).toBeNull();
  });
  it("today's GET /v1/jobs/:id shape (through adaptJob) carries no address, so nothing is shown", () => {
    expect(customerEmailOnFile(REAL_DETAIL)).toBeNull();
    expect(customerEmailOnFile(adaptJob(REAL_DETAIL))).toBeNull();
  });
});

describe("dialog", () => {
  const render = (el) => { let t; act(() => { t = renderer.create(el); }); return t; };
  const byId = (root, id) => root.findAll((n) => n.props?.testID === id && typeof n.type === "string");
  const press = (root, id) => root.findAll((n) => n.props?.testID === id && typeof n.props.onPress === "function");
  const text = (t) => JSON.stringify(t.toJSON());
  let spy;
  afterEach(() => { if (spy) spy.mockRestore(); spy = null; });

  it("shows the service location email next to Customer on file, labelled", () => {
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB_ID} job={job({ email: "site@example.com" }, { primary_contact: { email: "owner@example.com" } })} caps={ADMIN} role="Admin" />);
    expect(byId(t.root, "send-document-customer-email")).toHaveLength(1);
    expect(text(t)).toContain("site@example.com (service location email)");
    expect(text(t)).not.toContain("owner@example.com");
    act(() => t.unmount());
  });
  it("shows the account contact when the location has none, labelled as such", () => {
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB_ID} job={job({}, { primary_contact: { email: "owner@example.com" } })} caps={DISPATCH} role="Dispatch Manager" />);
    expect(text(t)).toContain("owner@example.com (account contact email)");
    act(() => t.unmount());
  });
  it("shows no address when none is on file (today's real job detail), only how the server picks it", () => {
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB_ID} job={adaptJob(REAL_DETAIL)} caps={TECH} />);
    expect(byId(t.root, "send-document-customer-email")).toHaveLength(0);
    expect(byId(t.root, "send-document-customer-email-unknown")).toHaveLength(1);
    expect(text(t)).not.toMatch(/@/);
    // Send stays enabled: the app cannot see the address, the server may still have one.
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(false);
    act(() => t.unmount());
  });
  it("technician: the shown address is not editable and is never sent as 'to'", async () => {
    spy = jest.spyOn(v1mod.v1, "sendDocument").mockResolvedValue({ ok: true, status: 202, data: { success: true } });
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB_ID} job={job({ email: "site@example.com" })} caps={TECH} />);
    expect(t.root.findAll((n) => typeof n.props?.onChangeText === "function")).toHaveLength(0);
    expect(byId(t.root, "send-document-recipient-custom")).toHaveLength(0);
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toEqual({ documentId: JOB_ID });
    act(() => t.unmount());
  });
  it("office: Customer on file also sends without 'to' (the server resolves it), even when the address is shown", async () => {
    spy = jest.spyOn(v1mod.v1, "sendDocument").mockResolvedValue({ ok: true, status: 202, data: { success: true } });
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB_ID} job={job({ email: "site@example.com" })} caps={ADMIN} />);
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(spy.mock.calls[0][0]).toEqual({ documentId: JOB_ID });
    act(() => t.unmount());
  });

  const NO_RECIPIENT = { ok: false, status: 400, data: normalizeError({ success: false, error: { code: "INVALID_REQUEST", message: "server text", details: [{ code: "no_recipient", path: "to" }] } }) };
  it("after 400 no_recipient, Send is disabled for Customer on file (a retry would get the same 400)", async () => {
    spy = jest.spyOn(v1mod.v1, "sendDocument").mockResolvedValue(NO_RECIPIENT);
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB_ID} job={adaptJob(REAL_DETAIL)} caps={TECH} />);
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(text(t)).toContain(M.noRecipientOnFile);
    expect(text(t)).toContain("No email address is on file for this customer.");
    expect(text(t)).not.toContain("server text");
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(true);
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(spy).toHaveBeenCalledTimes(1);
    act(() => t.unmount());
  });
  it("after 400 no_recipient, an office role can still send to another address", async () => {
    spy = jest.spyOn(v1mod.v1, "sendDocument").mockResolvedValueOnce(NO_RECIPIENT).mockResolvedValueOnce({ ok: true, status: 202, data: { success: true } });
    const t = render(<SendDocumentModal visible onClose={() => {}} jobId={JOB_ID} job={adaptJob(REAL_DETAIL)} caps={DISPATCH} />);
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(true);
    act(() => { press(t.root, "send-document-recipient-custom")[0].props.onPress(); });
    const field = t.root.findAll((n) => n.props?.testID === "send-document-address" && typeof n.props.onChangeText === "function")[0];
    act(() => { field.props.onChangeText("billing@customer.com"); });
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(false);
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(spy.mock.calls[1][0]).toEqual({ documentId: JOB_ID, to: "billing@customer.com" });
    act(() => t.unmount());
  });
  it("closing the dialog clears the no-address state", async () => {
    spy = jest.spyOn(v1mod.v1, "sendDocument").mockResolvedValue(NO_RECIPIENT);
    const onClose = jest.fn();
    const t = render(<SendDocumentModal visible onClose={onClose} jobId={JOB_ID} job={adaptJob(REAL_DETAIL)} caps={TECH} />);
    await act(async () => { press(t.root, "send-document-submit")[0].props.onPress(); });
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(true);
    act(() => { press(t.root, "send-document-close")[0].props.onPress(); });
    expect(onClose).toHaveBeenCalled();
    expect(press(t.root, "send-document-submit")[0].props.disabled).toBe(false);
    act(() => t.unmount());
  });
});

describe("failure flag", () => {
  it("only 400 no_recipient sets noRecipientOnFile", () => {
    const d = (code) => ({ ok: false, status: 400, data: normalizeError({ error: { code: "INVALID_REQUEST", message: "x", details: [{ code, path: "to" }] } }) });
    expect(describeSendDocumentFailure(d("no_recipient")).noRecipientOnFile).toBe(true);
    expect(describeSendDocumentFailure(d("invalid_format")).noRecipientOnFile).toBe(false);
    expect(describeSendDocumentFailure({ ok: false, status: 404, data: {} }).noRecipientOnFile).toBe(false);
  });
});
