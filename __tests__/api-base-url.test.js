// Security F5: resolveApiUrl never doubles /v1, whatever the configured base looks like.
// Client-side hardening only (eas.json / docs / env values are handled on the integration branch).
const { normalizeApiBaseUrl, resolveApiUrl } = require("@/api/config");

describe("resolveApiUrl strips a trailing /v1 or slash from the base (F5)", () => {
  test.each([
    ["https://api.prismplus.ai", "https://api.prismplus.ai/v1/me"],
    ["https://api.prismplus.ai/", "https://api.prismplus.ai/v1/me"],
    ["https://api.prismplus.ai/v1", "https://api.prismplus.ai/v1/me"],
    ["https://api.prismplus.ai/v1/", "https://api.prismplus.ai/v1/me"],
    ["https://api.prismplus.ai//v1//", "https://api.prismplus.ai/v1/me"],
    ["https://stage.prismplus.ai/api/v1", "https://stage.prismplus.ai/api/v1/me"],
    ["https://stage.prismplus.ai/api", "https://stage.prismplus.ai/api/v1/me"],
    ["https://api.prismplus.ai/v10", "https://api.prismplus.ai/v10/v1/me"],
  ])("base %s -> %s", (base, out) => {
    expect(resolveApiUrl("/v1/me", base)).toBe(out);
    expect(resolveApiUrl("v1/me", base)).toBe(out);
    expect(resolveApiUrl("/v1/me", base)).not.toMatch(/\/v1\/v1\//);
  });

  test("an empty path returns the normalized base", () => {
    expect(resolveApiUrl("", "https://api.prismplus.ai/v1/")).toBe("https://api.prismplus.ai");
  });

  test("the host is never mistaken for a /v1 segment", () => {
    expect(resolveApiUrl("/v1/me", "https://v1")).toBe("https://v1/v1/me");
  });

  test("absolute URLs still pass through untouched", () => {
    expect(resolveApiUrl("https://x.test/v1/v1", "https://api.prismplus.ai/v1")).toBe("https://x.test/v1/v1");
  });

  test("with no base argument, EXPO_PUBLIC_API_BASE_URL ending in /v1 does not double", () => {
    const prev = process.env.EXPO_PUBLIC_API_BASE_URL;
    process.env.EXPO_PUBLIC_API_BASE_URL = "https://api.prismplus.ai/v1";
    try {
      expect(resolveApiUrl("/v1/me")).toBe("https://api.prismplus.ai/v1/me");
    } finally {
      if (prev === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
      else process.env.EXPO_PUBLIC_API_BASE_URL = prev;
    }
  });

  test("eas.json preview and production bases resolve to a single /v1", () => {
    const eas = require("../eas.json");
    for (const p of ["preview", "production"]) {
      const base = eas.build[p].env.EXPO_PUBLIC_API_BASE_URL;
      const url = resolveApiUrl("/v1/me", base);
      expect(url.endsWith("/v1/me")).toBe(true);
      expect(url).not.toMatch(/\/v1\/v1\//);
    }
  });

  test("HTTPS is still required by normalizeApiBaseUrl (unchanged)", () => {
    expect(() => normalizeApiBaseUrl("http://api.prismplus.ai/v1")).toThrow(/HTTPS/);
  });
});
