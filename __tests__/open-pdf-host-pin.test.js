// Security L2 (#36 review): pdf_url is accepted only for our API host (https) under /v1/documents/pdf/.
import { openDocumentPdf, isSafePdfUrl, linkingOpen, PDF_BAD_LINK } from "../src/utils/openPdf";
import {
  STAGE_TOGGLE_FLAG,
  STAGE_TOGGLE_FLAG_VALUE,
  resetApiEnvironmentForTests,
  setApiEnvironment,
} from "../src/api/environments";

const PROD = "https://api.prismplus.ai";
const STAGE = "https://stage-api.prismplus.ai";
const P = "/v1/documents/pdf/";
const prevToggle = process.env[STAGE_TOGGLE_FLAG];
afterEach(() => {
  resetApiEnvironmentForTests();
  if (prevToggle === undefined) delete process.env[STAGE_TOGGLE_FLAG];
  else process.env[STAGE_TOGGLE_FLAG] = prevToggle;
  jest.restoreAllMocks();
});

describe("isSafePdfUrl(url, base)", () => {
  test.each([
    `${PROD}${P}tok123`,
    `${PROD}${P}tok123?download=1`,
    `${PROD}${P}Ab-_.9~%41`,
    `HTTPS://API.PRISMPLUS.AI${P}tok`,
  ])("accepts %s for the production base", (u) => expect(isSafePdfUrl(u, PROD)).toBe(true));

  test.each([
    ["another https host", `https://evil.example${P}tok`],
    ["a sibling subdomain", `https://stage-api.prismplus.ai${P}tok`],
    ["a suffix trick", `https://api.prismplus.ai.evil.example${P}tok`],
    ["userinfo", `https://api.prismplus.ai@evil.example${P}tok`],
    ["userinfo for our host", `https://evil@api.prismplus.ai${P}tok`],
    ["a port", `https://api.prismplus.ai:8443${P}tok`],
    ["an explicit :443", `https://api.prismplus.ai:443${P}tok`],
    ["a trailing-dot host", `https://api.prismplus.ai.${P}tok`],
    ["a fullwidth-dot look-alike", `https://api\uFF0Eprismplus\uFF0Eai${P}tok`],
    ["a soft hyphen in the host", `https://ap\u00ADi.prismplus.ai${P}tok`],
    ["http", `http://api.prismplus.ai${P}tok`],
    ["protocol-relative", `//api.prismplus.ai${P}tok`],
    ["a relative path", `${P}tok`],
    ["another path", `${PROD}/v1/jobs/j1`],
    ["the path prefix with no token", `${PROD}${P}`],
    ["a path that only starts the same", `${PROD}/v1/documents/pdfx/tok`],
    ["an upper-case path", `${PROD}/V1/documents/pdf/tok`],
    ["a dot-segment", `${PROD}${P}../jobs`],
    ["a dot-dot token", `${PROD}${P}..`],
    ["an encoded slash", `${PROD}${P}a%2Fb`],
    ["an encoded dot-dot", `${PROD}${P}%2e%2e`],
    ["a second segment", `${PROD}${P}tok/extra`],
    ["a path traversal out of the prefix", `${PROD}/v1/jobs/../documents/pdf/tok`],
    ["a backslash", `${PROD}${P}a\\b`],
    ["a backslash host", `https://api.prismplus.ai\\@evil.example${P}tok`],
    ["a fragment", `${PROD}${P}tok#x`],
    ["a space", `${PROD}${P}to k`],
    ["a leading space", ` ${PROD}${P}tok`],
    ["a control character", `${PROD}${P}tok\u0001`],
    ["a non-ASCII path", `${PROD}${P}t\u00E9k`],
    ["file:", "file:///data/user/0/x/a.pdf"],
    ["javascript:", "javascript:alert(1)"],
    ["intent:", "intent://scan/#Intent;scheme=zxing;end"],
    ["empty", ""],
    ["null", null],
    ["a number", 42],
  ])("refuses %s", (_n, u) => expect(isSafePdfUrl(u, PROD)).toBe(false));

  test("pins to the base it is given: stage vs production", () => {
    expect(isSafePdfUrl(`${STAGE}${P}t`, STAGE)).toBe(true);
    expect(isSafePdfUrl(`${PROD}${P}t`, STAGE)).toBe(false);
    expect(isSafePdfUrl(`${STAGE}${P}t`, PROD)).toBe(false);
  });
  test("a base with a path prefix pins the path under it; a trailing /v1 on the base is not doubled", () => {
    expect(isSafePdfUrl(`https://h.example/api${P}t`, "https://h.example/api")).toBe(true);
    expect(isSafePdfUrl(`https://h.example${P}t`, "https://h.example/api")).toBe(false);
    expect(isSafePdfUrl(`https://h.example${P}t`, "https://h.example/v1")).toBe(true);
  });
  test("an http (dev loopback) or missing base never accepts a link", () => {
    expect(isSafePdfUrl("https://localhost:8080/v1/documents/pdf/t", "http://localhost:8080")).toBe(false);
    expect(isSafePdfUrl(`${PROD}${P}t`, "")).toBe(false);
    expect(isSafePdfUrl(`${PROD}${P}t`, null)).toBe(false);
  });
});

describe("default base is the ACTIVE API environment", () => {
  test("production and stage", () => {
    process.env[STAGE_TOGGLE_FLAG] = STAGE_TOGGLE_FLAG_VALUE;
    setApiEnvironment("production");
    expect(isSafePdfUrl(`${PROD}${P}t`)).toBe(true);
    expect(isSafePdfUrl(`${STAGE}${P}t`)).toBe(false);
    expect(isSafePdfUrl(`https://evil.example${P}t`)).toBe(false);
    resetApiEnvironmentForTests();
    setApiEnvironment("stage");
    expect(isSafePdfUrl(`${STAGE}${P}t`)).toBe(true);
    expect(isSafePdfUrl(`${PROD}${P}t`)).toBe(false);
  });
  test("with no API base configured the link is refused (fail closed)", () => {
    const prev = process.env.EXPO_PUBLIC_API_BASE_URL;
    delete process.env.EXPO_PUBLIC_API_BASE_URL;
    resetApiEnvironmentForTests();
    try {
      expect(isSafePdfUrl(`${PROD}${P}t`)).toBe(false);
    } finally {
      if (prev !== undefined) process.env.EXPO_PUBLIC_API_BASE_URL = prev;
    }
  });
});

describe("openDocumentPdf and linkingOpen refuse a foreign pdf_url", () => {
  const listOf = (url) => async () => ({ ok: true, data: { reports: [{ id: "r1", pdf_url: url }] } });
  beforeEach(() => { process.env[STAGE_TOGGLE_FLAG] = STAGE_TOGGLE_FLAG_VALUE; setApiEnvironment("production"); });

  test.each([
    "https://evil.example/v1/documents/pdf/tok",
    "https://s3.amazonaws.com/bucket/a.pdf",
    `${PROD}/v1/jobs/j1`,
    `https://api\uFF0Eprismplus\uFF0Eai${P}tok`,
  ])("openDocumentPdf refuses %s and never opens it", async (url) => {
    const open = jest.fn();
    const r = await openDocumentPdf({ kind: "service-report", id: "r1", list: listOf(url), open });
    expect(r).toEqual({ ok: false, error: PDF_BAD_LINK });
    expect(open).not.toHaveBeenCalled();
  });
  test("our own signed link opens", async () => {
    const open = jest.fn(async () => {});
    const r = await openDocumentPdf({ kind: "service-report", id: "r1", list: listOf(`${PROD}${P}tok`), open });
    expect(r.ok).toBe(true);
    expect(open).toHaveBeenCalledWith(`${PROD}${P}tok`);
  });
  test("linkingOpen is a second gate: a foreign link never reaches Linking", async () => {
    const { Linking } = require("react-native");
    const spy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    await expect(linkingOpen("https://evil.example/v1/documents/pdf/tok")).rejects.toThrow(PDF_BAD_LINK);
    expect(spy).not.toHaveBeenCalled();
    await linkingOpen(`${PROD}${P}tok`);
    expect(spy).toHaveBeenCalledWith(`${PROD}${P}tok`);
  });
});
