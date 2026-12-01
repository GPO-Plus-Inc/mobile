/**
 * Stage mode fails closed when stage-api cannot be reached: a clear
 * "Stage server not available" error, and no request to any other origin.
 */
describe("stage server unavailable (fail closed)", () => {
  const realFetch = globalThis.fetch;
  let calls;

  beforeEach(() => {
    calls = [];
    globalThis.fetch = jest.fn(async (url) => {
      calls.push(String(url));
      throw new TypeError("Failed to fetch");
    });
    jest.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function load() {
    process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";
    const { createApiClient, STAGE_SERVER_UNAVAILABLE_MESSAGE } = require("../src/api/client");
    const env = require("../src/api/environments");
    env.resetApiEnvironmentForTests();
    const storage = {
      getAccessToken: async () => null,
      getRefreshToken: async () => null,
      hasRefreshToken: async () => false,
      saveTokenPair: async () => {},
      wipe: async () => {},
    };
    return { client: createApiClient({ storage }), env, STAGE_SERVER_UNAVAILABLE_MESSAGE };
  }

  it("stage sign-in rejects with the Stage server not available message and only targets stage-api", async () => {
    const { client, env, STAGE_SERVER_UNAVAILABLE_MESSAGE } = load();
    env.setApiEnvironment("stage");
    await expect(client.signIn({ email: "a@b.co", password: "x" })).rejects.toThrow(
      /Stage server not available/,
    );
    await expect(client.signIn({ email: "a@b.co", password: "x" })).rejects.toThrow(
      STAGE_SERVER_UNAVAILABLE_MESSAGE,
    );
    expect(calls.length).toBe(2);
    for (const url of calls) {
      expect(url.startsWith("https://stage-api.prismplus.ai/")).toBe(true);
      expect(url).not.toMatch(/\/\/api\.prismplus\.ai/);
    }
  });

  it("production mode keeps the raw network error (unchanged behaviour)", async () => {
    const { client, env } = load();
    env.setApiEnvironment("production");
    await expect(client.signIn({ email: "a@b.co", password: "x" })).rejects.toThrow(
      "Failed to fetch",
    );
    expect(calls.length).toBe(1);
    expect(calls[0].startsWith("https://api.prismplus.ai/")).toBe(true);
  });
});

const { isSameApiOrigin, STAGE_API_ORIGIN } = require("../src/api/environments");

describe("isSameApiOrigin: relative paths (web preview assets)", () => {
  it("treats only /v1 and /api as API-relative, not /tech-app assets", () => {
    expect(isSameApiOrigin("/v1/auth/token", STAGE_API_ORIGIN)).toBe(true);
    expect(isSameApiOrigin("/v1", STAGE_API_ORIGIN)).toBe(true);
    expect(isSameApiOrigin("/api/foo", STAGE_API_ORIGIN)).toBe(true);
    expect(isSameApiOrigin("/api", STAGE_API_ORIGIN)).toBe(true);
    expect(isSameApiOrigin("/tech-app/canvaskit.wasm", STAGE_API_ORIGIN)).toBe(false);
    expect(isSameApiOrigin("/tech-app/index.html", STAGE_API_ORIGIN)).toBe(false);
    expect(isSameApiOrigin("canvaskit.wasm", STAGE_API_ORIGIN)).toBe(false);
  });
});
