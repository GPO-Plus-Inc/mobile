// QA follow-up for mobile #53 (head 2148c468): pins the five mutants the PR's own tests let survive.
// Test-side only. Mocks only; no network.
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import * as SecureStore from "expo-secure-store";
import { adaptJob } from "../../src/api/v1";
import { canOfferSendDocument } from "../../src/utils/sendDocument";
import { getRoleCapabilities } from "../../src/utils/roleCapabilities";
import { saveLocationDisclosureAck, LOCATION_DISCLOSURE_ACK_KEY } from "../../src/utils/locationDisclosureAck";

describe("QA mobile #53 gaps", () => {
  it("S12: the send action is not offered to a role without sendDocument, even on a completed job", () => {
    for (const r of ["Admin", "Dispatch Manager", "Technician", "DSD Driver", "Billing Manager", "Sales Manager"]) {
      expect(canOfferSendDocument(getRoleCapabilities(r), { status: "completed" })).toBe(true);
    }
    for (const r of ["Unknown Role", "", undefined, null]) {
      expect(getRoleCapabilities(r).sendDocument).not.toBe(true);
      expect(canOfferSendDocument(getRoleCapabilities(r), { status: "completed" })).toBe(false);
    }
    expect(canOfferSendDocument(null, { status: "completed" })).toBe(false);
    expect(canOfferSendDocument({ sendDocument: false }, { status: "completed" })).toBe(false);
  });
  it("E5: the legacy flat client_email is still used when no nested email exists, before contacts[0]", () => {
    const j = adaptJob({ id: "j", client_email: "flat@acme.com", account: { contacts: [{ email: "old@acme.com" }] }, service_location: {} });
    expect(j.client_email).toBe("flat@acme.com");
  });
  it("E9: a non-string email value is ignored, never passed through (no crash on a masked or odd value)", () => {
    const j = adaptJob({ id: "j", client_email: { x: 1 }, account: { primary_contact: { email: 42 }, contacts: [{ email: ["a"] }] }, service_location: { email: false } });
    expect(j.client_email).toBeNull();
    expect(adaptJob({ id: "j", service_location: { email: 7 }, account: { primary_contact: { email: "o@acme.com" } } }).client_email).toBe("o@acme.com");
  });
  it("E8: the value is returned exactly as sent (not trimmed or lowercased)", () => {
    expect(adaptJob({ id: "j", service_location: { email: "S***@Acme.com" }, account: {} }).client_email).toBe("S***@Acme.com");
  });
  it("L10: the ack is stored with WHEN_UNLOCKED_THIS_DEVICE_ONLY under the pinned key, holding only the user id", async () => {
    expect(await saveLocationDisclosureAck("u1")).toBe(true);
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
      LOCATION_DISCLOSURE_ACK_KEY,
      JSON.stringify({ u: "u1" }),
      { keychainAccessible: "WHEN_UNLOCKED_THIS_DEVICE_ONLY" },
    );
    expect(LOCATION_DISCLOSURE_ACK_KEY).toBe("prism.v1.locationDisclosureAck");
  });
  it("L12: a SecureStore write failure never throws out of saveLocationDisclosureAck", async () => {
    SecureStore.setItemAsync.mockRejectedValueOnce(new Error("keystore locked"));
    await expect(saveLocationDisclosureAck("u1")).resolves.toBe(false);
  });
});
