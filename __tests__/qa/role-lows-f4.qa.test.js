// QA 0037 (Prism QA & Test): F4 stripping on mobile/role-lows-dec4 @ 214c4f5 (abee956). Differential oracle: Node's WHATWG URL parser.
const STAGE = "https://stage-api.prismplus.ai";
const PAGE = "https://stage.prismplus.ai/tech-app/";
const PROD = new Set(["api.prismplus.ai", "www.api.prismplus.ai"]);
const oracleHost = (u) => { try { return new URL(u, PAGE).hostname.replace(/\.$/, "").toLowerCase(); } catch { return null; } };
const env = () => require("../../src/api/environments");
process.env.EXPO_PUBLIC_API_ENV = "stage";
process.env.EXPO_PUBLIC_API_BASE_URL = STAGE;
process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";

const C0 = Array.from({ length: 0x21 }, (_, i) => String.fromCharCode(i)); // U+0000..U+0020
const BASES = ["https://api.prismplus.ai/v1/jobs", "//api.prismplus.ai/v1/jobs", "https://www.api.prismplus.ai/v1/me", "https:\\\\api.prismplus.ai/v1/jobs", "HTTPS://API.PRISMPLUS.AI/v1/x", "https://api.prismplus.ai./v1/x", "/\\api.prismplus.ai/v1/x"];

describe("stripUrlControls", () => {
  test("strips every leading and trailing C0 control and space (U+0000..U+0020), each alone and combined", () => {
    const { stripUrlControls } = env();
    for (const c of C0) {
      expect(stripUrlControls(`${c}https://a.example/x${c}`)).toBe("https://a.example/x");
      expect(stripUrlControls(`${c}${c}${c}/v1/jobs`)).toBe("/v1/jobs");
    }
    expect(stripUrlControls("\u0001 \t\u001f//api.prismplus.ai/v1 \u0000")).toBe("//api.prismplus.ai/v1");
  });
  test("embedded tab/CR/LF removed (unchanged), backslashes kept, inner spaces and other inner controls kept", () => {
    const { stripUrlControls } = env();
    expect(stripUrlControls("https://a\tb\nc\r.example/x")).toBe("https://abc.example/x");
    expect(stripUrlControls("https:\\\\a.example\\x")).toBe("https:\\\\a.example\\x");
    expect(stripUrlControls("/v1/a b")).toBe("/v1/a b");
    expect(stripUrlControls("/v1/a\u0001b")).toBe("/v1/a\u0001b");
  });
  test("non-strings -> empty string; legitimate URLs unchanged", () => {
    const { stripUrlControls } = env();
    for (const v of [undefined, null, 5, {}, []]) expect(stripUrlControls(v)).toBe("");
    for (const u of ["/v1/jobs?x=1", "https://stage-api.prismplus.ai/v1/me", "file:///a/b.jpg", "data:text/plain,hi", ""]) expect(stripUrlControls(u)).toBe(u);
  });
});

describe("stage mode: the raw fetch wrapper refuses every C0/space-wrapped shape of production (0034 F4 flipped)", () => {
  async function run(urls) {
    const calls = [];
    globalThis.fetch = jest.fn(async (u) => { calls.push(String(u)); return new Response("{}", { status: 200 }); });
    jest.resetModules();
    const e = env();
    e.resetApiEnvironmentForTests();
    e.setApiEnvironment("stage");
    const fetchToWeb = require("../../src/__create/fetch.ts").default;
    const reached = [];
    for (const u of urls) {
      calls.length = 0;
      try { await fetchToWeb(u); } catch { /* refused */ }
      if (calls.some((c) => PROD.has(oracleHost(c)))) reached.push(JSON.stringify(u));
    }
    return reached;
  }
  test("leading, trailing and both sides, every C0 char and space, 7 production shapes", async () => {
    const urls = [];
    for (const b of BASES) for (const c of C0) { urls.push(`${c}${b}`); urls.push(`${b}${c}`); urls.push(`${c}${b}${c}`); }
    expect(urls.length).toBeGreaterThan(600);
    const shapesToProd = urls.filter((u) => PROD.has(oracleHost(u)));
    expect(shapesToProd.length).toBeGreaterThan(300); // the oracle really sees these as production
    expect(await run(urls)).toEqual([]);
  });
  test("legitimate stage and relative calls are still allowed (nothing over-blocked)", async () => {
    const calls = [];
    globalThis.fetch = jest.fn(async (u) => { calls.push(String(u)); return new Response("{}", { status: 200 }); });
    jest.resetModules();
    const e = env();
    e.resetApiEnvironmentForTests();
    e.setApiEnvironment("stage");
    const fetchToWeb = require("../../src/__create/fetch.ts").default;
    await fetchToWeb("https://example.com/asset.png");
    await fetchToWeb(" https://example.com/asset2.png\u0001");
    await fetchToWeb("file:///tmp/x.jpg");
    expect(calls.length).toBe(3);
  });
});
