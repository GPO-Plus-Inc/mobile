// QA (Prism QA & Test) - Sentry init gating, using the REAL @sentry/react-native SDK.
// Network is a jest fetch mock; the DSN is a fake loopback DSN (port 9, discard). Never a real DSN.
// Real SDK, with init/wrap wrapped in jest.fn so calls can be asserted (exports are non-configurable).
jest.mock("@sentry/react-native", () => {
  const actual = jest.requireActual("@sentry/react-native");
  return { ...actual, init: jest.fn((o) => actual.init(o)), wrap: jest.fn((c) => actual.wrap(c)) };
});
const FAKE_DSN = "http://publickey@127.0.0.1:9/1";
const ORIGINAL_ENV = { ...process.env };
let sent;

function freshModules() {
  let m, Sentry;
  jest.isolateModules(() => {
    Sentry = require("@sentry/react-native");
    m = require("../../src/utils/crashReporting");
  });
  return { m, Sentry };
}

beforeEach(() => {
  sent = [];
  global.fetch = jest.fn(async (url, init) => {
    sent.push({ url: String(url), body: init && init.body });
    return { status: 200, headers: { get: () => null } };
  });
});

afterEach(async () => {
  process.env = { ...ORIGINAL_ENV };
});

describe("QA (a) no DSN", () => {
  test("init never called, wrap not applied, no client, zero network", async () => {
    delete process.env.EXPO_PUBLIC_SENTRY_DSN;
    const { m, Sentry } = freshModules();
    const initSpy = Sentry.init;
    const wrapSpy = Sentry.wrap;
    expect(m.initCrashReporting()).toBe(false);
    expect(initSpy).not.toHaveBeenCalled();
    const C = () => null;
    expect(m.wrapRoot(C)).toBe(C);
    expect(wrapSpy).not.toHaveBeenCalled();
    expect(Sentry.getClient()).toBeUndefined();
    m.setCrashUser({ id: "u1", organization_id: "o1", email: "x@example.com" });
    Sentry.captureException(new Error("should go nowhere"));
    await Sentry.flush(200);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test("empty-string DSN (as in .env.example) is treated as unset", () => {
    process.env.EXPO_PUBLIC_SENTRY_DSN = "";
    const { m, Sentry } = freshModules();
    const initSpy = Sentry.init;
    expect(m.initCrashReporting()).toBe(false);
    expect(initSpy).not.toHaveBeenCalled();
  });
});

describe("QA (b) fake DSN set", () => {
  let m, Sentry;
  beforeAll(() => {});
  afterEach(async () => {
    if (Sentry && Sentry.getClient()) await Sentry.close(500);
  });

  test("init options: no PII, no traces, no screenshots/view hierarchy", () => {
    process.env.EXPO_PUBLIC_SENTRY_DSN = FAKE_DSN;
    process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT = "preview";
    ({ m, Sentry } = freshModules());
    const initSpy = Sentry.init;
    expect(m.initCrashReporting()).toBe(true);
    expect(initSpy).toHaveBeenCalledTimes(1);
    const passed = initSpy.mock.calls[0][0];
    expect(passed.sendDefaultPii).toBe(false);
    expect(passed.attachScreenshot).toBe(false);
    expect(passed.attachViewHierarchy).toBe(false);
    expect(passed.tracesSampleRate ?? 0).toBe(0);
    expect(passed.replaysSessionSampleRate ?? 0).toBe(0);
    expect(passed.replaysOnErrorSampleRate ?? 0).toBe(0);
    expect(passed.beforeSendTransaction({ type: "transaction" })).toBeNull();
    const opts = Sentry.getClient().getOptions();
    expect(opts.sendDefaultPii).toBe(false);
    const names = opts.integrations.map((i) => i.name);
    expect(names).not.toContain("Screenshot");
    expect(names).not.toContain("ViewHierarchy");
  });

  // Claim: "no replay". Explicit replay rates of 0 still make the SDK install MobileReplay
  // (node_modules/@sentry/react-native/dist/js/integrations/default.js: hasReplayOptions = typeof rate === 'number').
  // Known defect D2: flip to test() when fixed.
  test("[D2] no session-replay integration installed", () => {
    process.env.EXPO_PUBLIC_SENTRY_DSN = FAKE_DSN;
    ({ m, Sentry } = freshModules());
    m.initCrashReporting();
    const names = Sentry.getClient().getOptions().integrations.map((i) => i.name);
    expect(names).not.toContain("MobileReplay");
  });

  test("end to end: adversarial error leaves the device scrubbed (envelope inspected)", async () => {
    process.env.EXPO_PUBLIC_SENTRY_DSN = FAKE_DSN;
    process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT = "preview";
    ({ m, Sentry } = freshModules());
    m.initCrashReporting();
    const SECRET = "qaFAKEtoken0123456789abcdef";
    const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJxYSJ9.qaFAKEsigQAfakeSIG";
    m.setCrashUser({ id: "u-42", organization_id: "org-7", email: "tech@example.com", name: "Jane Tech" });
    Sentry.addBreadcrumb({
      category: "fetch",
      type: "http",
      data: { url: `https://uploads.example.com/org/1/job/2/a.jpg?X-Amz-Signature=${SECRET}`, method: "PUT", status_code: 403, body: SECRET },
    });
    Sentry.addBreadcrumb({ category: "console", message: `login ok for tech@example.com Bearer ${SECRET}` });
    Sentry.setExtra("headers", { Authorization: `Bearer ${SECRET}`, "Idempotency-Key": SECRET });
    Sentry.setContext("profile", { email: "tech@example.com", phone: "+1 (555) 010-4477" });
    Sentry.captureException(new Error(`upload failed ${JWT} https://api.example.com/v1/documents/pdf/${SECRET} call 555-010-4477`));
    await Sentry.flush(2000);
    expect(sent.length).toBeGreaterThan(0);
    for (const s of sent) expect(s.url.startsWith("http://127.0.0.1:9/")).toBe(true);
    const all = sent.map((s) => String(s.body)).join("\n");
    expect(all).toContain("upload failed");
    for (const bad of [SECRET, JWT, "tech@example.com", "Jane Tech", "010-4477", "X-Amz-Signature"]) {
      expect(all).not.toContain(bad);
    }
    const eventLine = all.split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .find((o) => o && o.exception);
    expect(eventLine).toBeTruthy();
    expect(eventLine.user).toEqual({ id: "u-42", org_id: "org-7" });
  });
});
