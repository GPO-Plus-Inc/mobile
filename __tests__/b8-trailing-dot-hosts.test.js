// QA #40 F1 follow-through: every hostname comparison treats the FQDN
// trailing dot (and case) as the same host, so "stage.prismplus.ai." locks
// to stage and "api.prismplus.ai.." is still production in stage mode.
import {
  assertUrlAllowedForEnvironment,
  environmentForOrigin,
  getLockedApiEnvironment,
  isProductionApiHost,
  isSameApiOrigin,
  isStageApiHost,
  normalizeHostname,
} from "../src/api/environments";
import { isSameApiHost } from "../src/api/uploadPut";

const STAGE = "https://stage-api.prismplus.ai";
const prevWindow = global.window;
afterEach(() => {
  if (prevWindow === undefined) delete global.window;
  else global.window = prevWindow;
});

describe("F1: trailing-dot and case normalization of hostnames", () => {
  test("normalizeHostname lowercases and strips every trailing dot, nothing else", () => {
    expect(normalizeHostname("Stage.PrismPlus.AI.")).toBe("stage.prismplus.ai");
    expect(normalizeHostname("stage.prismplus.ai..")).toBe("stage.prismplus.ai");
    expect(normalizeHostname("stage.prismplus.ai.evil.com")).toBe("stage.prismplus.ai.evil.com");
    expect(normalizeHostname(".stage.prismplus.ai")).toBe(".stage.prismplus.ai");
    expect(normalizeHostname(undefined)).toBe("");
  });

  test("host lock: one or more trailing dots on stage.prismplus.ai lock to stage; look-alikes do not", () => {
    for (const host of ["stage.prismplus.ai.", "STAGE.prismplus.ai..", "stage.prismplus.ai"]) {
      global.window = { location: { hostname: host } };
      expect(getLockedApiEnvironment()).toBe("stage");
    }
    for (const host of ["stage.prismplus.ai.evil.com.", "x.stage.prismplus.ai.", "stage.prismplus.a.", "."]) {
      global.window = { location: { hostname: host } };
      expect(getLockedApiEnvironment()).toBeNull();
    }
  });

  test("stage mode rejects production with one or more trailing dots", () => {
    for (const url of [
      "https://api.prismplus.ai./v1/me",
      "https://api.prismplus.ai../v1/me",
      "https://API.PrismPlus.AI.../v1/me",
      "https://www.api.prismplus.ai../v1/me",
    ]) {
      expect(isProductionApiHost(url)).toBe(true);
      expect(() => assertUrlAllowedForEnvironment(url, "stage")).toThrow(/must not contact production/);
    }
    expect(isProductionApiHost("https://api.prismplus.ai.evil.com/")).toBe(false);
  });

  test("stage API host and same-origin checks accept the trailing-dot form only for the same host", () => {
    expect(isStageApiHost("https://stage-api.prismplus.ai../v1/me")).toBe(true);
    expect(isSameApiOrigin("https://stage-api.prismplus.ai../v1/me", STAGE)).toBe(true);
    expect(isSameApiOrigin("https://stage-api.prismplus.ai.evil.com/v1/me", STAGE)).toBe(false);
    expect(isSameApiHost("https://stage-api.prismplus.ai.evil.com./v1/uploads/x", STAGE)).toBe(false);
    expect(() => assertUrlAllowedForEnvironment("http://stage-api.prismplus.ai../v1/me", "stage")).toThrow(/non-https/);
  });

  test("environmentForOrigin recognizes named origins with a trailing dot", () => {
    expect(environmentForOrigin("https://api.prismplus.ai./")).toBe("production");
    expect(environmentForOrigin("https://STAGE-API.prismplus.ai../v1")).toBe("stage");
    expect(environmentForOrigin("https://api.prismplus.ai.evil.com")).toBeNull();
  });
});
