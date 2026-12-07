// Security Info (#36 review): opening a PDF makes NO request before handing the signed link to the system.
// The old HEAD probe went through the app fetch wrapper (which attaches the Bearer to first-party /v1 URLs)
// and could burn one of the link's 5 uses. The probe is dropped.
import * as openPdf from "../src/utils/openPdf";
import { PDF_DOWNLOAD_ENABLED } from "../src/utils/featureLocks";

const fs = require("fs");
const path = require("path");
const PROD = "https://api.prismplus.ai";
const URL1 = `${PROD}/v1/documents/pdf/tok`;
const prevBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = PROD; });
afterAll(() => { if (prevBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = prevBase; });
afterEach(() => jest.restoreAllMocks());

const list = async () => ({ ok: true, data: { reports: [{ id: "r1", pdf_url: URL1 }] } });

test("openDocumentPdf: only list() and open(url) happen; no fetch of any kind, no Authorization anywhere", async () => {
  const fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("", { status: 200 }));
  const open = jest.fn(async () => {});
  const r = await openPdf.openDocumentPdf({ kind: "service-report", id: "r1", list, open });
  expect(r).toEqual({ ok: true });
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(URL1);
  expect(open.mock.calls[0]).toHaveLength(1);
  expect(fetchSpy).not.toHaveBeenCalled();
});

test("a probe dep is ignored even if a caller still passes one (nothing can send a request first)", async () => {
  const probe = jest.fn(async () => 403);
  const open = jest.fn(async () => {});
  await openPdf.openDocumentPdf({ kind: "service-report", id: "r1", list, open, probe });
  expect(probe).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledWith(URL1);
});

test("the HEAD probe helper is gone and no source file uses it", () => {
  expect(openPdf.headProbe).toBeUndefined();
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  const files = walk(path.join(__dirname, "..", "src")).filter((f) => /\.(js|jsx|ts|tsx)$/.test(f));
  const offenders = files.filter((f) => /headProbe|probe:\s*headProbe/.test(fs.readFileSync(f, "utf8")));
  expect(offenders).toEqual([]);
});

test("PDF_DOWNLOAD_ENABLED stays false", () => {
  expect(PDF_DOWNLOAD_ENABLED).toBe(false);
});
