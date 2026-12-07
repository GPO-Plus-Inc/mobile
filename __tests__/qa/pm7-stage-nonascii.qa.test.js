// QA gate for PM-7 item 6 (Security L1, PR #36): extra look-alike shapes beyond the builder's four, driven through the REAL
// assertUrlAllowedForEnvironment, isSameApiOrigin (the Bearer-token gate) and the raw fetch wrapper in stage mode.
// Stage mode must never be able to reach production (api.prismplus.ai) and never send a token to a look-alike.
import {
  STAGE_TOGGLE_FLAG,
  STAGE_TOGGLE_FLAG_VALUE,
  assertUrlAllowedForEnvironment,
  hasNonAsciiAuthority,
  isSameApiOrigin,
  resetApiEnvironmentForTests,
  setApiEnvironment,
} from "../../src/api/environments";

const prevToggle = process.env[STAGE_TOGGLE_FLAG];
beforeEach(() => { process.env[STAGE_TOGGLE_FLAG] = STAGE_TOGGLE_FLAG_VALUE; setApiEnvironment("stage"); });
afterEach(() => {
  resetApiEnvironmentForTests();
  if (prevToggle === undefined) delete process.env[STAGE_TOGGLE_FLAG]; else process.env[STAGE_TOGGLE_FLAG] = prevToggle;
  jest.restoreAllMocks();
});

const STAGE = "https://stage-api.prismplus.ai";
const PROD = "https://api.prismplus.ai";
// Hosts that a native IDNA / WHATWG stack resolves to production but a literal reader does not.
const LOOKALIKES = {
  "trailing ideographic full stop (U+3002)": "api.prismplus.ai\u3002",
  "trailing fullwidth full stop (U+FF0E)": "api.prismplus.ai\uFF0E",
  "zero-width space (U+200B) inside the host": "api.prismplus\u200B.ai",
  "soft hyphen (U+00AD) at the end": "api.prismplus.ai\u00AD",
  "fullwidth 'ａｐｉ' in a protocol-relative url with a port": "\uFF41\uFF50\uFF49.prismplus.ai:443",
  "non-ASCII user-info in front of the production host": "u\uFF20api.prismplus.ai",
  "percent-encoded dots": "api%2Eprismplus%2Eai",
  "percent-encoded first letter": "%61pi.prismplus.ai",
};

describe.each(Object.entries(LOOKALIKES))("stage mode refuses %s", (_n, host) => {
  const urls = [`https://${host}/v1/me`, `//${host}/v1/me`, `https://${host}\\@x/v1/me`];
  test("assertUrlAllowedForEnvironment throws, the host is never the API origin (no Bearer), against stage and production bases", () => {
    for (const url of urls) {
      expect(() => assertUrlAllowedForEnvironment(url)).toThrow(/Stage mode/);
      expect(isSameApiOrigin(url, STAGE)).toBe(false);
      // A percent-encoded host really IS the production host (WHATWG decodes it), so same-origin with a production base is correct there;
      // the stage-mode guard (the assert above and the stage base) is what refuses it. Non-ASCII look-alikes are never any API origin.
      if (!host.includes("%")) expect(isSameApiOrigin(url, PROD)).toBe(false);
    }
  });
  test("the raw fetch wrapper never reaches the network", async () => {
    const spy = jest.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
    const fetchToWeb = require("../../src/__create/fetch.ts").default;
    for (const url of urls) await expect(fetchToWeb(url)).rejects.toThrow(/Stage mode/);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("controls: legitimate URLs are not refused by the non-ASCII rule", () => {
  test("ASCII punycode hosts, non-ASCII only in the path, query or fragment, and the stage host itself", () => {
    for (const url of [`${STAGE}/v1/jobs`, `${STAGE}/caf\u00E9?q=\u00E9#\u00E9`, "https://xn--caf-dma.example.com/x", "https://example.com/\u3002", "/v1/me"]) {
      expect(() => assertUrlAllowedForEnvironment(url)).not.toThrow();
    }
    expect(hasNonAsciiAuthority(`${STAGE}/caf\u00E9`)).toBe(false);
    expect(hasNonAsciiAuthority("https://xn--caf-dma.example.com/x")).toBe(false);
    expect(hasNonAsciiAuthority("https://caf\u00E9.example.com/x")).toBe(true);
  });
});
