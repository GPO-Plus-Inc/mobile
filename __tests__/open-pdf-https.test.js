// Security #11 (F7): PDF links open only over https:.
import { openDocumentPdf, isSafePdfUrl, linkingOpen, PDF_BAD_LINK } from "../src/utils/openPdf";

// Security L2: pdf_url is pinned to our API host and /v1/documents/pdf/ (see open-pdf-host-pin.test.js).
const prevBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = "https://api.prismplus.ai"; });
afterAll(() => {
  if (prevBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = prevBase;
});
const OK = "https://api.prismplus.ai/v1/documents/pdf/";

const listOf = (url) => async () => ({ ok: true, data: { invoices: [{ id: "i1", pdf_url: url }] } });

describe("isSafePdfUrl", () => {
  test.each([
    `${OK}tok?t=1`,
    `HTTPS://API.prismplus.ai/v1/documents/pdf/a.pdf`,
  ])("allows %s", (u) => expect(isSafePdfUrl(u)).toBe(true));
  test.each([
    "http://s.example.invalid/a.pdf",
    "file:///data/user/0/x/a.pdf",
    "javascript:alert(1)",
    "intent://scan/#Intent;scheme=zxing;end",
    "tel:+15551234567",
    "prismplus://account/delete",
    "//s.example.invalid/a.pdf",
    "/relative/a.pdf",
    "https:///nohost",
    "https://user@evil.test/a.pdf",
    "https://s.example.invalid/a b.pdf",
    " https://s.example.invalid/a.pdf",
    "",
    null,
    undefined,
    42,
  ])("refuses %p", (u) => expect(isSafePdfUrl(u)).toBe(false));
});

describe("openDocumentPdf only opens https", () => {
  test.each(["http://s/a.pdf", "file:///etc/passwd", "javascript:alert(1)", "intent://x#Intent;end"])(
    "refuses %s with a friendly error, never probes or opens",
    async (url) => {
      const open = jest.fn();
      const probe = jest.fn();
      const r = await openDocumentPdf({ kind: "invoice", id: "i1", list: listOf(url), open, probe });
      expect(r).toEqual({ ok: false, error: PDF_BAD_LINK });
      expect(open).not.toHaveBeenCalled();
      expect(probe).not.toHaveBeenCalled();
    }
  );
  test("a refetched link that is not https is refused too", async () => {
    let n = 0;
    const list = async () => ({ ok: true, data: { invoices: [{ id: "i1", pdf_url: n++ === 0 ? `${OK}old` : "http://s/new" }] } });
    const open = jest.fn();
    const r = await openDocumentPdf({ kind: "invoice", id: "i1", list, open, probe: async () => 403 });
    expect(r).toEqual({ ok: false, error: PDF_BAD_LINK });
    expect(open).not.toHaveBeenCalled();
  });
  test("https still opens", async () => {
    const open = jest.fn(async () => {});
    const r = await openDocumentPdf({ kind: "invoice", id: "i1", list: listOf(`${OK}a.pdf`), open });
    expect(r.ok).toBe(true);
    expect(open).toHaveBeenCalledWith(`${OK}a.pdf`);
  });
  test("an open() failure becomes a friendly error, not a throw", async () => {
    const r = await openDocumentPdf({ kind: "invoice", id: "i1", list: listOf(`${OK}a.pdf`), open: async () => { throw new Error("boom"); } });
    expect(r).toEqual({ ok: false, error: "Could not open the PDF." });
  });
});

describe("linkingOpen (defense in depth)", () => {
  test("rejects non-https without calling Linking", async () => {
    const { Linking } = require("react-native");
    const spy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    await expect(linkingOpen("http://s/a.pdf")).rejects.toThrow(PDF_BAD_LINK);
    expect(spy).not.toHaveBeenCalled();
    await linkingOpen(`${OK}a.pdf`);
    expect(spy).toHaveBeenCalledWith(`${OK}a.pdf`);
    spy.mockRestore();
  });
});
