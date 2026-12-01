// QA (Prism QA & Test) - CrashTestPanel gating driven by the real env vars / __DEV__ (default props).
jest.mock("@sentry/react-native", () => ({ init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), nativeCrash: jest.fn() }));
const React = require("react");
const renderer = require("react-test-renderer");
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_DEV = global.__DEV__;

function renderPanel({ dev, flag, environment }) {
  global.__DEV__ = dev;
  delete process.env.EXPO_PUBLIC_ENABLE_CRASH_TEST;
  delete process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT;
  if (flag !== undefined) process.env.EXPO_PUBLIC_ENABLE_CRASH_TEST = flag;
  if (environment !== undefined) process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT = environment;
  let Panel;
  jest.isolateModules(() => { Panel = require("../../src/components/CrashTestPanel").CrashTestPanel; });
  let tree;
  renderer.act(() => { tree = renderer.create(React.createElement(Panel)); });
  const shown = tree.root.findAll((n) => n.props && n.props.testID === "crash-test-panel").length > 0;
  renderer.act(() => tree.unmount());
  return shown;
}

afterEach(() => { process.env = { ...ORIGINAL_ENV }; global.__DEV__ = ORIGINAL_DEV; });

describe("QA (d) CrashTestPanel gating", () => {
  test("hidden: release (__DEV__ false), flag unset, env unset (defaults to production)", () => {
    expect(renderPanel({ dev: false })).toBe(false);
  });
  test("hidden: release, flag unset, env preview", () => {
    expect(renderPanel({ dev: false, environment: "preview" })).toBe(false);
  });
  test("hidden: production even with flag=1 (explicit env)", () => {
    expect(renderPanel({ dev: false, flag: "1", environment: "production" })).toBe(false);
  });
  test("hidden: production even with flag=1 (env unset -> production default)", () => {
    expect(renderPanel({ dev: false, flag: "1" })).toBe(false);
  });
  test("hidden: flag values other than '1' (true/yes/0) do not enable it", () => {
    for (const flag of ["true", "yes", "0", ""]) expect(renderPanel({ dev: false, flag, environment: "preview" })).toBe(false);
  });
  test("shown: __DEV__ true", () => {
    expect(renderPanel({ dev: true })).toBe(true);
  });
  test("shown: flag=1 in non-production (preview / development)", () => {
    expect(renderPanel({ dev: false, flag: "1", environment: "preview" })).toBe(true);
    expect(renderPanel({ dev: false, flag: "1", environment: "development" })).toBe(true);
  });
  // Known defect D7: flip to test() when fixed.
  test("[D7] hidden: mis-cased production env value with flag=1 (Production / PRODUCTION)", () => {
    expect([renderPanel({ dev: false, flag: "1", environment: "Production" }), renderPanel({ dev: false, flag: "1", environment: "PRODUCTION" })]).toEqual([false, false]);
  });
  test("settings screen mounts the panel (import + element present in source)", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../../src/app/(tabs)/settings.jsx"), "utf8");
    expect(src).toMatch(/import \{ CrashTestPanel \} from "@\/components\/CrashTestPanel"/);
    expect(src).toMatch(/<CrashTestPanel \/>/);
  });
});
