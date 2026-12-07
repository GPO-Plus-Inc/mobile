// Security L1 (pr24-r3-review, PM-7 item 6): non-ASCII host look-alikes of the production API.
// Node's URL (and a native IDNA stack) folds these to api.prismplus.ai while react-native-url-polyfill reads
// them literally. In stage mode the host is NFKC-folded and ANY non-ASCII host is refused (unsafe); such a
// host also never matches an API origin, so it can never be sent a Bearer token.
import {
  STAGE_TOGGLE_FLAG,
  STAGE_TOGGLE_FLAG_VALUE,
  assertUrlAllowedForEnvironment,
  hasNonAsciiAuthority,
  hasUnsafeAuthority,
  foldHostLookalikes,
  isSameApiOrigin,
  resetApiEnvironmentForTests,
  setApiEnvironment,
} from "../src/api/environments";

const prevToggle = process.env[STAGE_TOGGLE_FLAG];
beforeEach(() => { process.env[STAGE_TOGGLE_FLAG] = STAGE_TOGGLE_FLAG_VALUE; });
afterEach(() => {
  resetApiEnvironmentForTests();
  if (prevToggle === undefined) delete process.env[STAGE_TOGGLE_FLAG];
  else process.env[STAGE_TOGGLE_FLAG] = prevToggle;
  jest.restoreAllMocks();
});

const STAGE = "https://stage-api.prismplus.ai";
const PROD = "https://api.prismplus.ai";
// The four shapes from the review.
const CASES = {
  "fullwidth full stops (U+FF0E)": "api\uFF0Eprismplus\uFF0Eai",
  "ideographic full stops (U+3002)": "api\u3002prismplus\u3002ai",
  "a fullwidth letter (U+FF41)": "\uFF41pi.prismplus.ai",
  "a soft hyphen (U+00AD) inside the host": "ap\u00ADi.prismplus.ai",
};
const shapes = (host) => [`https://${host}/v1/me`, `//${host}/v1/me`, `HTTPS://${host.toUpperCase?.() === host ? host : host}/v1/me`];

describe.each(Object.entries(CASES))("stage mode: %s", (_name, host) => {
  test("assertUrlAllowedForEnvironment refuses it in every absolute shape", () => {
    setApiEnvironment("stage");
    for (const url of shapes(host)) {
      expect(() => assertUrlAllowedForEnvironment(url)).toThrow(/Stage mode (must not contact production|refuses a host with non-ASCII)/);
    }
  });
  test("it is an unsafe authority and never the API origin (no Bearer token), against stage and production bases", () => {
    for (const url of shapes(host)) {
      expect(hasNonAsciiAuthority(url)).toBe(true);
      expect(hasUnsafeAuthority(url)).toBe(true);
      expect(isSameApiOrigin(url, STAGE)).toBe(false);
      expect(isSameApiOrigin(url, PROD)).toBe(false);
    }
  });
  test("the raw fetch wrapper never reaches the network with it", async () => {
    setApiEnvironment("stage");
    const spy = jest.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
    const fetchToWeb = require("../src/__create/fetch.ts").default;
    let reached = 0;
    for (const url of shapes(host)) {
      try { await fetchToWeb(url); reached += 1; } catch (e) { expect(String(e.message)).toMatch(/Stage mode/); }
    }
    expect(reached).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("controls: nothing legitimate is refused", () => {
  test("NFKC folds fullwidth letters and full stops; a soft hyphen and U+3002 stay non-ASCII", () => {
    expect(foldHostLookalikes("\uFF41pi\uFF0Eprismplus\uFF0Eai")).toBe("api.prismplus.ai");
    expect(/[^\x00-\x7f]/.test(foldHostLookalikes("ap\u00ADi.prismplus.ai"))).toBe(true);
    expect(/[^\x00-\x7f]/.test(foldHostLookalikes("api\u3002prismplus\u3002ai"))).toBe(true);
    expect(foldHostLookalikes(null)).toBe("");
  });
  test("ascii stage host, ascii other hosts (S3 style), relative paths and non-ASCII PATHS or queries pass in stage mode", () => {
    setApiEnvironment("stage");
    for (const url of [
      `${STAGE}/v1/me`,
      "https://bucket.s3.amazonaws.com/key?X-Amz-Signature=abc",
      "/v1/me",
      "file:///data/user/0/app/files/a.jpg",
      `${STAGE}/v1/jobs?q=caf\u00E9`,
      `https://example.com/caf\u00E9/\uFF41`,
    ]) {
      expect(() => assertUrlAllowedForEnvironment(url)).not.toThrow();
    }
    expect(hasNonAsciiAuthority(`${STAGE}/v1/jobs?q=caf\u00E9`)).toBe(false);
    expect(hasUnsafeAuthority(`${STAGE}/v1/jobs`)).toBe(false);
    expect(isSameApiOrigin(`${STAGE}/v1/jobs`, STAGE)).toBe(true);
  });
  test("production mode keeps its guard-free behaviour for the assert (stage-only rule), but still sends no token to a look-alike", () => {
    setApiEnvironment("production");
    for (const host of Object.values(CASES)) {
      expect(() => assertUrlAllowedForEnvironment(`https://${host}/v1/me`)).not.toThrow();
      expect(isSameApiOrigin(`https://${host}/v1/me`, PROD)).toBe(false);
    }
    expect(isSameApiOrigin(`${PROD}/v1/me`, PROD)).toBe(true);
  });
});
