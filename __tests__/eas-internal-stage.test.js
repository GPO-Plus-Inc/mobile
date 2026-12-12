// Item 91 (Android-only Play internal build): eas.json internal-stage profile.
// Store AAB pointed at the stage API, Play internal track as draft; production untouched.
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const eas = JSON.parse(fs.readFileSync(path.join(ROOT, "eas.json"), "utf8"));
const STAGE = "https://stage-api.prismplus.ai";
const PROD = "https://api.prismplus.ai";

describe("eas.json internal-stage build profile", () => {
  const p = eas.build["internal-stage"];

  it("is a store-distributed AAB with remote credentials and remote versionCode autoIncrement", () => {
    expect(eas.cli.appVersionSource).toBe("remote");
    expect(p).toEqual({
      distribution: "store",
      credentialsSource: "remote",
      autoIncrement: true,
      android: { buildType: "app-bundle" },
      env: {
        SENTRY_DISABLE_AUTO_UPLOAD: "true",
        EXPO_PUBLIC_API_BASE_URL: STAGE,
        EXPO_PUBLIC_API_ENV: "stage",
      },
    });
  });

  // owner/projectId live in app.json (app-json-identity.test.js), never in eas.json.
  it("never sets the stage toggle flag, owner, projectId or any iOS block", () => {
    expect(JSON.stringify(eas)).not.toMatch(/ALLOW_STAGE_TOGGLE|projectId|"owner"/);
    expect(p.ios).toBeUndefined();
    expect(eas.submit["internal-stage"].ios).toBeUndefined();
  });

  it("submit profile goes to the Play internal track as draft, with no key path", () => {
    expect(eas.submit["internal-stage"]).toEqual({
      android: { track: "internal", releaseStatus: "draft" },
    });
  });

  it("leaves production pointed at PROD (only autoIncrement changed to boolean true)", () => {
    expect(eas.build.production).toEqual({
      credentialsSource: "remote",
      autoIncrement: true, // was "versionCode"; eas-cli 28.3.1 requires a boolean
      android: { buildType: "app-bundle" },
      env: { SENTRY_DISABLE_AUTO_UPLOAD: "true", EXPO_PUBLIC_API_BASE_URL: PROD },
    });
    expect(eas.submit.production).toEqual({
      android: { track: "internal", releaseStatus: "draft" },
    });
    expect(eas.build.preview.env.EXPO_PUBLIC_API_BASE_URL).toBe(STAGE);
  });
});

describe("app runtime with the internal-stage env", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    jest.resetModules();
  });

  it("resolves to stage, uses the stage-api origin, and cannot switch to production", () => {
    Object.assign(process.env, eas.build["internal-stage"].env);
    delete process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE;
    jest.isolateModules(() => {
      const env = require("../src/api/environments");
      const { getApiBaseUrl } = require("../src/api/config");
      env.resetApiEnvironmentForTests && env.resetApiEnvironmentForTests();
      expect(env.getApiEnvironment()).toBe("stage");
      expect(getApiBaseUrl()).toBe(STAGE);
      expect(env.isStageToggleAllowed()).toBe(false);
      expect(() => env.setApiEnvironment("production")).toThrow();
      expect(env.getApiEnvironment()).toBe("stage");
    });
  });

  it("EXPO_PUBLIC_API_ENV acts as a guard: a mismatched base URL throws", () => {
    process.env.EXPO_PUBLIC_API_ENV = "stage";
    process.env.EXPO_PUBLIC_API_BASE_URL = PROD;
    jest.isolateModules(() => {
      const env = require("../src/api/environments");
      expect(() => env.getApiEnvironment()).toThrow(/does not match/);
    });
  });
});
