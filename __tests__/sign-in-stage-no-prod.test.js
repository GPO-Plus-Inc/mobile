// QA stage pass B8: in a stage build the login screen never selects or
// points at Production, and environment resolution stays on stage-api.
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

import React from "react";
import renderer, { act } from "react-test-renderer";
import { Platform } from "react-native";
import SignInScreen from "../src/app/sign-in";
import { getApiBaseUrl, resolveApiUrl } from "../src/api/config";
import {
  getApiEnvironment,
  resetApiEnvironmentForTests,
  setApiEnvironment,
} from "../src/api/environments";

const PROD = "https://api.prismplus.ai";
const STAGE = "https://stage-api.prismplus.ai";
const ENV_KEYS = ["EXPO_PUBLIC_API_BASE_URL", "EXPO_PUBLIC_API_ENV", "EXPO_PUBLIC_ALLOW_STAGE_TOGGLE"];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const prevWindow = global.window;
const prevOS = Platform.OS;

function setOS(os) {
  Object.defineProperty(Platform, "OS", { configurable: true, get: () => os });
}

function setStageBuild({ host, flag, base = STAGE, apiEnv = "stage", os = "web" }) {
  resetApiEnvironmentForTests();
  process.env.EXPO_PUBLIC_API_BASE_URL = base;
  if (apiEnv) process.env.EXPO_PUBLIC_API_ENV = apiEnv;
  else delete process.env.EXPO_PUBLIC_API_ENV;
  if (flag) process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE = "1";
  else delete process.env.EXPO_PUBLIC_ALLOW_STAGE_TOGGLE;
  if (host) global.window = { location: { hostname: host } };
  else delete global.window;
  setOS(os);
}

const render = async () => {
  let t;
  await act(async () => { t = renderer.create(<SignInScreen />); });
  return t;
};
// Visible text, with each Text node's string children joined.
const text = (t) => {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== "object") return;
    const kids = n.children || [];
    if (n.type === "Text") out.push(kids.filter((c) => typeof c === "string").join(""));
    kids.forEach(walk);
  };
  walk(t.toJSON());
  return out.join("\n");
};
const pressLabel = async (t, label) => {
  const target = t.root.findAll(
    (n) => typeof n.props?.onPress === "function" && n.findAll((c) => c.children?.includes?.(label)).length,
  )[0];
  await act(async () => { target.props.onPress(); });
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

describe("B8: a stage build's login screen never selects or points at Production", () => {
  test("stage web preview (stage.prismplus.ai, toggle flag on): tapping Production is refused and the screen stays on stage-api", async () => {
    setStageBuild({ host: "stage.prismplus.ai", flag: true });
    const t = await render();
    expect(text(t)).toContain("Stage account uses https://stage-api.prismplus.ai");
    await pressLabel(t, "Production account");
    expect(text(t)).toContain("API environment is locked to stage");
    expect(text(t)).toContain("Stage account uses https://stage-api.prismplus.ai");
    expectStageOnly();
    act(() => t.unmount());
  });

  test("stage web preview with a production base URL baked by mistake still resolves stage only", async () => {
    setStageBuild({ host: "stage.prismplus.ai", flag: true, base: PROD, apiEnv: null });
    const t = await render();
    expect(text(t)).toContain("Stage account uses https://stage-api.prismplus.ai");
    await pressLabel(t, "Production account");
    expect(text(t)).toContain("API environment is locked to stage");
    expectStageOnly();
    act(() => t.unmount());
  });

  test("stage web build on stage.prismplus.ai without the toggle flag shows no environment toggle", async () => {
    setStageBuild({ host: "stage.prismplus.ai", flag: false });
    const t = await render();
    expect(text(t)).not.toContain("Production account");
    expect(text(t).split("\n")).not.toContain("Stage account");
    expectStageOnly();
    expect(() => setApiEnvironment("production")).toThrow(/locked to stage/);
    expectStageOnly();
    act(() => t.unmount());
  });

  test("native stage (preview) build: no toggle, and a runtime switch to Production is refused", async () => {
    setStageBuild({ host: null, flag: false, apiEnv: null, os: "android" });
    const t = await render();
    expect(text(t)).not.toContain("Production account");
    expectStageOnly();
    expect(() => setApiEnvironment("production")).toThrow(/EXPO_PUBLIC_ALLOW_STAGE_TOGGLE=1/);
    expectStageOnly();
    act(() => t.unmount());
  });
});
