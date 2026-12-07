// QA gate for mobile PR #40 (stage blocker B8) @ dcc50421. Test-side only; builder tests untouched.
// Pins: which browser hostnames lock the API environment to stage (WHATWG-parsed
// shapes incl. uppercase, port, userinfo, and the FQDN trailing dot that the real
// stage nginx serves); look-alikes never lock and never reach production on a stage
// build; toggle visibility per state; the lock beats a prior runtime "production";
// env is in-memory only (no storage / query / deep-link / dev-menu path); native
// preview and production builds keep their behaviour.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "x",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-router", () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false } }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("@/api", () => ({
  apiClient: {
    logout: jest.fn(async () => {}),
    signIn: jest.fn(async () => ({ profile: { id: "u1" }, flags: {} })),
    subscribeForcedSignOut: () => () => {},
    loadSession: jest.fn(),
  },
  isAuthRequiredError: () => false,
  tokenStorage: { hasRefreshToken: jest.fn(async () => false) },
}));

import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Platform } from "react-native";
import SignInScreen from "../../src/app/sign-in";
import { getApiBaseUrl, resolveApiUrl } from "../../src/api/config";
import {
  getApiEnvironment,
  getLockedApiEnvironment,
  isApiEnvironmentLocked,
  resetApiEnvironmentForTests,
  setApiEnvironment,
} from "../../src/api/environments";

const ROOT = path.join(__dirname, "../..");
const PROD = "https://api.prismplus.ai";
const STAGE = "https://stage-api.prismplus.ai";
const ENV_KEYS = ["EXPO_PUBLIC_API_BASE_URL", "EXPO_PUBLIC_API_ENV", "EXPO_PUBLIC_ALLOW_STAGE_TOGGLE"];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const prevWindow = global.window;
const prevOS = Platform.OS;

function setOS(os) {
  Object.defineProperty(Platform, "OS", { configurable: true, get: () => os });
}
// hostname exactly as a browser exposes it (WHATWG URL parsing)
const hostOf = (href) => new URL(href).hostname;

function build({ href = null, flag = false, base = STAGE, apiEnv = null, os = "web" }) {
  resetApiEnvironmentForTests();
  process.env.EXPO_PUBLIC_API_BASE_URL = base;
  if (apiEnv) process.env.EXPO_PUBLIC_API_ENV = apiEnv;
  else delete process.env.EXPO_PUBLIC_API_ENV;
  if (flag) process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";
  else delete process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE;
  if (href) global.window = { location: { hostname: hostOf(href), href } };
  else delete global.window;
  setOS(os);
}

const render = async () => {
  let t;
  await act(async () => { t = renderer.create(<SignInScreen />); });
  return t;
};
const texts = (t) => {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    const kids = n.children || [];
    if (n.type === "Text") out.push(kids.filter((c) => typeof c === "string").join(""));
    kids.forEach(walk);
  };
  walk(t.toJSON());
  return out;
};
const toggleShown = (t) => {
  const x = texts(t);
  return x.includes("Production account") || x.includes("Stage account");
};
const expectStageOnly = () => {
  expect(getApiEnvironment()).toBe("stage");
  expect(getApiBaseUrl()).toBe(STAGE);
  expect(resolveApiUrl("/v1/auth/token")).toBe(`${STAGE}/v1/auth/token`);
  expect(() => resolveApiUrl(`${PROD}/v1/auth/token`)).toThrow(/must not contact production/);
};

afterEach(() => {
  resetApiEnvironmentForTests();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  if (prevWindow === undefined) delete global.window;
  else global.window = prevWindow;
  setOS(prevOS);
});

// Every browser URL shape that reaches the real stage web server.
const STAGE_HREFS = [
  "https://stage.prismplus.ai/tech-app/",
  "https://STAGE.PrismPlus.AI/tech-app/",
  "https://stage.prismplus.ai:443/tech-app/",
  "https://stage.prismplus.ai:8443/tech-app/",
  "https://qa:x@stage.prismplus.ai/tech-app/",
  "https://stage.prismplus.ai./tech-app/", // FQDN form; live stage serves it (200, valid TLS)
  "https://Stage.Prismplus.Ai./tech-app-phone.html?path=%2Ftech-app%2F",
];
const LOOKALIKE_HREFS = [
  "https://x.stage.prismplus.ai/tech-app/",
  "https://stage.prismplus.ai.evil.com/tech-app/",
  "https://evilstage.prismplus.ai/tech-app/",
  "https://stage-prismplus.ai/tech-app/",
  "https://stage.prismplus.ai@evil.com/tech-app/",
  "https://prismplus.ai/tech-app/",
];

describe("QA B8: host lock", () => {
  for (const href of STAGE_HREFS) {
    test(`locks to stage on ${href}`, async () => {
      build({ href, flag: true, base: PROD });
      expect(getLockedApiEnvironment()).toBe("stage");
      expect(isApiEnvironmentLocked()).toBe(true);
      expectStageOnly();
      expect(() => setApiEnvironment("production")).toThrow(/locked to stage/);
      expectStageOnly();
      const t = await render();
      expect(toggleShown(t)).toBe(false);
      expect(texts(t).join("\n")).toContain("Stage account uses https://stage-api.prismplus.ai");
      act(() => t.unmount());
    });
  }

  for (const href of LOOKALIKE_HREFS) {
    test(`look-alike ${href} never locks and a stage build without the flag stays on stage`, () => {
      build({ href, flag: false });
      expect(getLockedApiEnvironment()).toBeNull();
      expectStageOnly();
      expect(() => setApiEnvironment("production")).toThrow(/EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1/);
      expectStageOnly();
    });
  }

  test("a runtime 'production' chosen before the lock applies is overridden by the stage host", () => {
    build({ href: "http://localhost:8081/", flag: true });
    setApiEnvironment("production");
    expect(getApiEnvironment()).toBe("production");
    global.window = { location: { hostname: "stage.prismplus.ai" } };
    expectStageOnly();
  });
});

describe("QA B8: toggle visibility per state", () => {
  const cases = [
    ["web, flag on, stage host", { href: "https://stage.prismplus.ai/tech-app/", flag: true }, false],
    ["web, flag on, stage host FQDN dot", { href: "https://stage.prismplus.ai./tech-app/", flag: true }, false],
    ["web, flag off, stage host", { href: "https://stage.prismplus.ai/tech-app/", flag: false }, false],
    ["web, flag off, localhost", { href: "http://localhost:8081/", flag: false }, false],
    ["android, flag on, no window", { flag: true, os: "android" }, false],
    ["ios, flag on, no window", { flag: true, os: "ios" }, false],
    ["web PROD build, no flag", { href: "https://app.example/", base: PROD, flag: false }, false],
    // RESIDUAL 2 (documented): an unlocked host with the flag baked keeps the local QA toggle.
    ["web, flag on, localhost (RESIDUAL 2)", { href: "http://localhost:8081/", flag: true }, true],
  ];
  for (const [name, cfg, shown] of cases) {
    test(`${name}: toggle ${shown ? "shown" : "hidden"}`, async () => {
      build(cfg);
      const t = await render();
      expect(toggleShown(t)).toBe(shown);
      act(() => t.unmount());
    });
  }
});

describe("QA B8: native and production builds keep their behaviour", () => {
  test("native preview (eas preview: stage-api, no flag): stage, cannot switch either way", () => {
    build({ os: "android" });
    expectStageOnly();
    expect(() => setApiEnvironment("production")).toThrow();
    expect(() => setApiEnvironment("stage")).toThrow();
    expectStageOnly();
  });
  test("native/web production build (eas production: api.prismplus.ai): production, never stage", () => {
    for (const os of ["ios", "android", "web"]) {
      build({ os, base: PROD, href: os === "web" ? "https://app.example/" : null });
      expect(getApiEnvironment()).toBe("production");
      expect(getApiBaseUrl()).toBe(PROD);
      expect(() => setApiEnvironment("stage")).toThrow();
      expect(getApiEnvironment()).toBe("production");
    }
  });
  test("eas.json: preview -> stage-api, production -> api, flag never set", () => {
    const eas = JSON.parse(fs.readFileSync(path.join(ROOT, "eas.json"), "utf8"));
    expect(eas.build.preview.env.EXPO_PUBLIC_API_BASE_URL).toBe(STAGE);
    expect(eas.build.production.env.EXPO_PUBLIC_API_BASE_URL).toBe(PROD);
    expect(JSON.stringify(eas)).not.toMatch(/ALLOW_STAGE_TOGGLE/);
  });
});

describe("QA B8: no persisted / URL / dev-menu path selects an environment", () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
  test("a fresh module load (no reset helper) on a stage build starts on stage, not a restored 'production'", () => {
    build({ os: "android" });
    jest.isolateModules(() => {
      const env = require("../../src/api/environments");
      expect(env.getApiEnvironment()).toBe("stage");
      expect(env.getLockedApiEnvironment()).toBeNull();
    });
    build({ href: "https://stage.prismplus.ai/tech-app/", flag: true });
    jest.isolateModules(() => {
      const env = require("../../src/api/environments");
      expect(env.getApiEnvironment()).toBe("stage");
    });
    build({ href: "http://localhost:8081/", flag: true });
    jest.isolateModules(() => {
      const env = require("../../src/api/environments");
      expect(env.getApiEnvironment()).toBe("stage");
    });
  });
  test("environments.js keeps the selection in memory only and reads no URL params", () => {
    const src = read("src/api/environments.js");
    expect(src).not.toMatch(/AsyncStorage|localStorage|sessionStorage|SecureStore|getItem|setItem/);
    expect(src).not.toMatch(/location\.(search|hash|href|pathname)|URLSearchParams|searchParams|DevSettings/);
    expect(src).toMatch(/let runtimeOverride = null;/);
  });
  test("setApiEnvironment is called only from the sign-in toggle handler", () => {
    const hits = [];
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const q = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== "__tests__" && e.name !== "node_modules") walk(q); }
        else if (/\.(js|jsx|ts|tsx)$/.test(e.name) && /setApiEnvironment\(/.test(fs.readFileSync(q, "utf8"))) hits.push(path.relative(ROOT, q));
      }
    })(path.join(ROOT, "src"));
    expect(hits.sort()).toEqual(["src/api/environments.js", "src/app/sign-in.jsx"]);
    const signIn = read("src/app/sign-in.jsx");
    expect(signIn.match(/setApiEnvironment\(/g)).toHaveLength(1);
    expect(signIn).toMatch(/setApiEnvironment\(env\);/);
    expect(signIn).not.toMatch(/useLocalSearchParams|useGlobalSearchParams|AsyncStorage|localStorage/);
  });
});
