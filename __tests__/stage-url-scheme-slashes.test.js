// Security L1 (#36 review): `https:/host` and `https:host` (fewer than two slashes) are read by WHATWG parsers as
// host `host`. Anything matching ^https?:[\/]* is absolute and must run through the host check, in the client
// helpers and in the raw fetch wrapper.
import {
  STAGE_TOGGLE_FLAG,
  STAGE_TOGGLE_FLAG_VALUE,
  assertUrlAllowedForEnvironment,
  hasNonAsciiAuthority,
  hasUnsafeAuthority,
  isAbsoluteHttpUrl,
  isProductionApiHost,
  isSameApiOrigin,
  rawAuthority,
  resetApiEnvironmentForTests,
  setApiEnvironment,
} from "../src/api/environments";
import { resolveApiUrl } from "../src/api/config";

// The wrapper binds the platform fetch when it is first loaded, so the mock is installed before that.
const prevFetch = globalThis.fetch;
const networkFetch = jest.fn(async () => new Response("{}"));
let fetchToWeb;
beforeAll(() => {
  globalThis.fetch = networkFetch;
  fetchToWeb = require("../src/__create/fetch.ts").default;
});
afterAll(() => { globalThis.fetch = prevFetch; });

const prevToggle = process.env[STAGE_TOGGLE_FLAG];
beforeEach(() => { process.env[STAGE_TOGGLE_FLAG] = STAGE_TOGGLE_FLAG_VALUE; networkFetch.mockClear(); });
afterEach(() => {
  resetApiEnvironmentForTests();
  if (prevToggle === undefined) delete process.env[STAGE_TOGGLE_FLAG];
  else process.env[STAGE_TOGGLE_FLAG] = prevToggle;
  jest.restoreAllMocks();
});

const STAGE = "https://stage-api.prismplus.ai";
const PROD = "https://api.prismplus.ai";
const FULLWIDTH = "api\uFF0Eprismplus.ai";
const SCHEMES = ["https:/", "https:", "https:///", "HTTPS:/", "http:/", "http:", "https:\\", "https:/\\", "https:\\/"];
const prodShapes = SCHEMES.map((s) => `${s}api.prismplus.ai/v1/me`);
const lookalikeShapes = SCHEMES.map((s) => `${s}${FULLWIDTH}/v1/me`);

describe("classification of scheme-with-few-slashes shapes", () => {
  test("isAbsoluteHttpUrl: ^https?:[\\/]* and 2+ slashes are absolute; relative paths are not", () => {
    for (const url of [...prodShapes, ...lookalikeShapes, "//host/x", "///host/x", "https:host", " \thttps:/host"]) {
      expect(isAbsoluteHttpUrl(url)).toBe(true);
    }
    for (const url of ["/v1/me", "v1/me", "/", "", "ftp://host/x", "file:///a.jpg", "httpsfoo/x", "/https:/x", "https/x"]) {
      expect(isAbsoluteHttpUrl(url)).toBe(false);
    }
  });
  test("rawAuthority reads the host after the scheme and any slashes", () => {
    expect(rawAuthority("https:/api.prismplus.ai/v1/me")).toBe("api.prismplus.ai");
    expect(rawAuthority("https:api.prismplus.ai/v1/me")).toBe("api.prismplus.ai");
    expect(rawAuthority("https:///api.prismplus.ai/v1/me")).toBe("api.prismplus.ai");
    expect(rawAuthority("///api.prismplus.ai/v1/me")).toBe("api.prismplus.ai");
    expect(rawAuthority("/v1/me")).toBeNull();
    expect(hasNonAsciiAuthority(`https:/${FULLWIDTH}/v1/me`)).toBe(true);
    expect(hasUnsafeAuthority(`https:${FULLWIDTH}/v1/me`)).toBe(true);
    expect(hasUnsafeAuthority("https:/user@api.prismplus.ai/v1/me")).toBe(true);
    expect(hasUnsafeAuthority(`${STAGE}/v1/me`)).toBe(false);
  });
  test("isProductionApiHost sees the production host through every shape", () => {
    for (const url of prodShapes) expect(isProductionApiHost(url)).toBe(true);
  });
});

describe("stage mode refuses them", () => {
  test("assertUrlAllowedForEnvironment refuses production and non-ASCII hosts in every scheme shape", () => {
    setApiEnvironment("stage");
    for (const url of prodShapes) {
      expect(() => assertUrlAllowedForEnvironment(url)).toThrow(/Stage mode must not contact production/);
    }
    for (const url of lookalikeShapes) {
      expect(() => assertUrlAllowedForEnvironment(url)).toThrow(/Stage mode (must not contact production|refuses a host with non-ASCII)/);
    }
  });
  test("resolveApiUrl refuses them and never joins them onto the API origin", () => {
    setApiEnvironment("stage");
    for (const url of [...prodShapes, ...lookalikeShapes]) {
      expect(() => resolveApiUrl(url)).toThrow(/Stage mode/);
    }
  });
  test("the raw fetch wrapper never reaches the network with them", async () => {
    setApiEnvironment("stage");
    let reached = 0;
    for (const url of [...prodShapes, ...lookalikeShapes]) {
      try { await fetchToWeb(url); reached += 1; } catch (e) { expect(String(e.message)).toMatch(/Stage mode/); }
    }
    expect(reached).toBe(0);
    expect(networkFetch).not.toHaveBeenCalled();
  });
  test("no Bearer: none of these shapes is the stage or production API origin when the host is a look-alike", () => {
    for (const url of lookalikeShapes) {
      expect(isSameApiOrigin(url, STAGE)).toBe(false);
      expect(isSameApiOrigin(url, PROD)).toBe(false);
    }
    expect(isSameApiOrigin("https:/api.prismplus.ai/v1/me", STAGE)).toBe(false);
  });
});

describe("controls: legitimate URLs still pass in stage mode", () => {
  test("stage host, other ascii hosts, relative paths, file URIs", async () => {
    setApiEnvironment("stage");
    for (const url of [
      `${STAGE}/v1/me`, "https:/bucket.s3.amazonaws.com/key?X=1", "https:bucket.s3.amazonaws.com/key",
      "/v1/me", "file:///data/user/0/app/files/a.jpg", "https://example.com/caf\u00E9/\uFF41",
    ]) {
      expect(() => assertUrlAllowedForEnvironment(url)).not.toThrow();
    }
    expect(isSameApiOrigin(`${STAGE}/v1/me`, STAGE)).toBe(true);
    expect(isSameApiOrigin("https:/stage-api.prismplus.ai/v1/me", STAGE)).toBe(true);
    await fetchToWeb("https://example.com/x");
    await fetchToWeb("https:/example.com/y");
    expect(networkFetch).toHaveBeenCalledTimes(2);
  });
  test("production mode keeps the stage-only rule", () => {
    setApiEnvironment("production");
    for (const url of prodShapes) expect(() => assertUrlAllowedForEnvironment(url)).not.toThrow();
  });
});
