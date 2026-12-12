// QA F-1 on Prism API #112: GET /v1/jobs/:id now sends service_location.email and account.primary_contact.email,
// masked server-side ("j***@domain") for Technician and DSD Driver. adaptJob reads them (location first), the
// app's own I-1 masking keeps an already-masked value as it is, and office roles see the value as sent.
// Also pins the payroll retention wording (4 years, aligned with web, API and the policy).
import { adaptJob } from "../src/api/v1";
import { customerEmailOnFile, customerEmailForDisplay, maskEmail, isMaskedEmail } from "../src/utils/sendDocument";
import { ACCOUNT_DELETION_RETENTION } from "../src/constants/accountDeletion";

const detail = (loc = {}, account = {}) => ({
  id: "j1",
  status: "completed",
  account: { id: "a1", name: "Acme", ...account },
  service_location: { id: "l1", location_name: "Main", address: "1 Main St", ...loc },
});
const OFFICE = ["Admin", "Dispatch Manager", "Sales Manager", "Billing Manager"];
const FIELD = ["Technician", "DSD Driver"];

describe("adaptJob client_email (API #112)", () => {
  it("prefers service_location.email", () => {
    const j = adaptJob(detail({ email: "site@acme.com" }, { primary_contact: { email: "owner@acme.com" }, contacts: [{ email: "old@acme.com" }] }));
    expect(j.client_email).toBe("site@acme.com");
  });
  it("falls back to account.primary_contact.email", () => {
    expect(adaptJob(detail({ email: null }, { primary_contact: { email: "owner@acme.com" } })).client_email).toBe("owner@acme.com");
    expect(adaptJob(detail({ email: "  " }, { primary_contact: { email: "owner@acme.com" } })).client_email).toBe("owner@acme.com");
    expect(adaptJob(detail({}, { primary_contact: { email: "owner@acme.com" } })).client_email).toBe("owner@acme.com");
  });
  it("keeps account.contacts[0].email only as the last fallback", () => {
    expect(adaptJob(detail({}, { contacts: [{ email: "old@acme.com" }] })).client_email).toBe("old@acme.com");
    expect(adaptJob(detail({}, { primary_contact: { email: "owner@acme.com" }, contacts: [{ email: "old@acme.com" }] })).client_email).toBe("owner@acme.com");
  });
  it("both missing: null, and no email line for any role", () => {
    const j = adaptJob(detail({ email: null }, { primary_contact: { email: null } }));
    expect(j.client_email).toBeNull();
    expect(customerEmailOnFile(j)).toBeNull();
    for (const r of [...OFFICE, ...FIELD]) expect(customerEmailForDisplay(j, r)).toBeNull();
    expect(adaptJob(detail()).client_email).toBeNull();
  });
  it("keeps the nested objects so the send dialog reads the same server fields", () => {
    const j = adaptJob(detail({ email: "site@acme.com" }, { primary_contact: { email: "owner@acme.com" } }));
    expect(j.service_location.email).toBe("site@acme.com");
    expect(j.account.primary_contact.email).toBe("owner@acme.com");
  });
});

describe("already-masked values (Technician / DSD Driver)", () => {
  it("a server-masked value passes through adaptJob unchanged", () => {
    expect(adaptJob(detail({ email: "s***@acme.com" })).client_email).toBe("s***@acme.com");
  });
  it("the app's masking does not mangle it", () => {
    expect(isMaskedEmail("j***@acme.com")).toBe(true);
    expect(isMaskedEmail("jane@acme.com")).toBe(false);
    expect(maskEmail("j***@acme.com")).toBe("j***@acme.com");
    expect(maskEmail("J***@ACME.com")).toBe("j***@acme.com");
    expect(maskEmail(maskEmail("jane@acme.com"))).toBe("j***@acme.com");
  });
  it("field roles see the masked value once, flagged as masked", () => {
    const j = adaptJob(detail({ email: "s***@acme.com" }, { primary_contact: { email: "j***@acme.com" } }));
    for (const r of FIELD) {
      expect(customerEmailForDisplay(j, r)).toEqual({ email: "s***@acme.com", source: "service_location", masked: true });
    }
  });
  it("fallback to a masked primary contact for field roles", () => {
    const j = adaptJob(detail({ email: null }, { primary_contact: { email: "j***@acme.com" } }));
    expect(customerEmailForDisplay(j, "Technician")).toEqual({ email: "j***@acme.com", source: "account_contact", masked: true });
  });
  it("a full address that reaches a field role is still masked by the app", () => {
    const j = adaptJob(detail({ email: "site@acme.com" }));
    expect(customerEmailForDisplay(j, "DSD Driver")).toEqual({ email: "s***@acme.com", source: "service_location", masked: true });
  });
  it("a non-BMP first character is kept whole", () => {
    expect(maskEmail("\u{1F600}x@acme.com")).toBe("\u{1F600}***@acme.com");
  });
});

describe("office roles see the value as sent", () => {
  it("full address, not masked", () => {
    const j = adaptJob(detail({ email: "site@acme.com" }, { primary_contact: { email: "owner@acme.com" } }));
    for (const r of OFFICE) {
      expect(customerEmailForDisplay(j, r)).toEqual({ email: "site@acme.com", source: "service_location", masked: false });
    }
  });
  it("fallback to the primary contact, in full", () => {
    const j = adaptJob(detail({}, { primary_contact: { email: "owner@acme.com" } }));
    for (const r of OFFICE) expect(customerEmailForDisplay(j, r).email).toBe("owner@acme.com");
  });
});

describe("payroll retention wording", () => {
  it("is 4 years (web, API and policy)", () => {
    expect(ACCOUNT_DELETION_RETENTION.payrollTimeRecords.period).toBe("4 years");
    expect(JSON.stringify(ACCOUNT_DELETION_RETENTION)).not.toMatch(/3 to 4/);
  });
});
