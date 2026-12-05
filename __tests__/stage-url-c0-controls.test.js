// QA F4 (pinned in QA 0034 as a known gap): the raw fetch wrapper must classify a URL the way the WHATWG
// parser will, which strips leading and trailing C0 controls and spaces (U+0000-U+0020) before parsing.
import {
  STAGE_TOGGLE_FLAG,
  STAGE_TOGGLE_FLAG_VALUE,
  assertUrlAllowedForEnvironment,
  hasUnsafeAuthority,
  isProductionApiHost,
  resetApiEnvironmentForTests,
  setApiEnvironment,
  stripUrlControls,
} from "../src/api/environments";

const prevToggle = process.env[STAGE_TOGGLE_FLAG];
const C0 = Array.from({ length: 0x21 }, (_, i) => String.fromCharCode(i));
const BODIES = ["https://api.prismplus.ai/v1/me", "//api.prismplus.ai/v1/me", "HTTPS://API.PRISMPLUS.AI/v1/me"];
const SHAPES = [];
for (const c of C0) for (const b of BODIES) { SHAPES.push(c + b); SHAPES.push(c + c + b + c); }

beforeEach(() => {
  process.env[STAGE_TOGGLE_FLAG] = STAGE_TOGGLE_FLAG_VALUE;
});
afterEach(() => {
  resetApiEnvironmentForTests();
  if (prevToggle === undefined) delete process.env[STAGE_TOGGLE_FLAG];
  else process.env[STAGE_TOGGLE_FLAG] = prevToggle;
  jest.restoreAllMocks();
});

describe("stripUrlControls (QA F4)", () => {
  test("strips every leading and trailing U+0000-U+0020, like the URL parser", () => {
    for (const c of C0) {
      expect(stripUrlControls(`${c}${c}//api.prismplus.ai/x${c}`)).toBe("//api.prismplus.ai/x");
    }
  });
  test("the parser agrees: each stripped shape parses to the production host", () => {
    for (const s of SHAPES) {
      expect(new URL(s, "https://stage.prismplus.ai").host.toLowerCase()).toBe("api.prismplus.ai");
    }
  });
  test("embedded tab/CR/LF are still removed anywhere, and other inner controls are kept", () => {
    expect(stripUrlControls("ht\ttps://api.pri\nsm\rplus.ai/v1")).toBe("https://api.prismplus.ai/v1");
    expect(stripUrlControls("https://a\u0001b/")).toBe("https://a\u0001b/");
  });
  test("backslashes are untouched: backslash authority still refused, backslash-disguised host still production", () => {
    expect(stripUrlControls("\u0001https:\\\\api.prismplus.ai\\v1")).toBe("https:\\\\api.prismplus.ai\\v1");
    expect(hasUnsafeAuthority("\u0001https://api.prismplus.ai\\@evil.example/v1")).toBe(true);
    expect(isProductionApiHost("\u0001https:\\\\api.prismplus.ai\\v1")).toBe(true);
  });
  test("non-strings give an empty string", () => {
    for (const v of [null, undefined, 1, {}]) expect(stripUrlControls(v)).toBe("");
  });
});

describe("raw fetch wrapper in stage mode (QA F4)", () => {
  test("every leading/trailing-C0 production shape is classified as production and refused", async () => {
    setApiEnvironment("stage");
    for (const s of SHAPES) {
      expect(isProductionApiHost(stripUrlControls(s))).toBe(true);
      expect(() => assertUrlAllowedForEnvironment(stripUrlControls(s))).toThrow(/must not contact production/);
    }
    const spy = jest.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
    const fetchToWeb = require("../src/__create/fetch.ts").default;
    let reached = 0;
    for (const s of SHAPES) {
      try { await fetchToWeb(s); reached += 1; } catch (e) { expect(String(e.message)).toMatch(/must not contact production/); }
    }
    expect(reached).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });
});
