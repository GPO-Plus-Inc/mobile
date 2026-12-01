jest.mock("@sentry/react-native", () => ({
  init: jest.fn(),
  wrap: jest.fn((C) => C),
  setUser: jest.fn(),
  nativeCrash: jest.fn(),
}));

const ORIGINAL_ENV = { ...process.env };

function load() {
  let mod;
  jest.isolateModules(() => {
    mod = require("../src/utils/crashReporting");
  });
  return mod;
}

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  jest.clearAllMocks();
});

describe("init", () => {
  test("no-op without a DSN", () => {
    delete process.env.EXPO_PUBLIC_SENTRY_DSN;
    const Sentry = require("@sentry/react-native");
    const m = load();
    expect(m.initCrashReporting()).toBe(false);
    expect(Sentry.init).not.toHaveBeenCalled();
    expect(m.isCrashReportingEnabled()).toBe(false);
    const C = () => null;
    expect(m.wrapRoot(C)).toBe(C);
    expect(Sentry.wrap).not.toHaveBeenCalled();
    m.setCrashUser({ id: "u1" });
    expect(Sentry.setUser).not.toHaveBeenCalled();
  });

  test("blank DSN is treated as unset", () => {
    process.env.EXPO_PUBLIC_SENTRY_DSN = "   ";
    const Sentry = require("@sentry/react-native");
    expect(load().initCrashReporting()).toBe(false);
    expect(Sentry.init).not.toHaveBeenCalled();
  });

  test("with a DSN: privacy-safe options and scrubbers", () => {
    process.env.EXPO_PUBLIC_SENTRY_DSN = "https://public@example.invalid/1";
    process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT = "preview";
    const Sentry = require("@sentry/react-native");
    const m = load();
    expect(m.initCrashReporting()).toBe(true);
    expect(m.initCrashReporting()).toBe(true);
    expect(Sentry.init).toHaveBeenCalledTimes(1);
    const opts = Sentry.init.mock.calls[0][0];
    expect(opts.environment).toBe("preview");
    expect(opts.sendDefaultPii).toBe(false);
    expect(opts).not.toHaveProperty("tracesSampleRate");
    expect(opts).not.toHaveProperty("replaysSessionSampleRate");
    expect(opts).not.toHaveProperty("replaysOnErrorSampleRate");
    expect(opts.enableAutoPerformanceTracing).toBe(false);
    expect(opts.integrations([{ name: "MobileReplay" }, { name: "Breadcrumbs" }])).toEqual([{ name: "Breadcrumbs" }]);
    expect(typeof opts.beforeSend).toBe("function");
    expect(typeof opts.beforeBreadcrumb).toBe("function");
    m.setCrashUser({ id: 7, email: "a@b.co", name: "Bryan", organization_id: 3 });
    expect(Sentry.setUser).toHaveBeenCalledWith({ id: "7", org_id: "3" });
  });
});

describe("scrubber", () => {
  const m = load();
  const secret = "s3cr3tT0kenValue123";

  test("strings: bearer, JWT, email, phone, pdf token, signed query", () => {
    const out = m.scrubString(
      `Bearer ${secret} eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl bob@example.com (555) 123-4567 ` +
        `https://api.example.invalid/v1/documents/pdf/${secret} ` +
        `https://bucket.example.invalid/up/photo.jpg?X-Amz-Signature=${secret}&X-Amz-Credential=x`
    );
    expect(out).not.toContain(secret);
    expect(out).not.toContain("eyJhbGciOi");
    expect(out).not.toContain("bob@example.com");
    expect(out).not.toContain("123-4567");
    expect(out).toContain("/v1/documents/pdf/[Filtered]");
    expect(out).toContain("https://bucket.example.invalid/up/photo.jpg");
  });

  test("event: request headers/body/cookies, tokens, signed URLs, user PII", () => {
    const event = {
      message: `refresh failed refresh_token=${secret}`,
      request: {
        url: `https://api.example.invalid/v1/jobs/1?token=${secret}`,
        headers: { Authorization: `Bearer ${secret}`, "Idempotency-Key": secret },
        cookies: { sid: secret },
        data: { password: secret },
        query_string: `token=${secret}`,
      },
      exception: { values: [{ type: "Error", value: `401 for jane@example.com Bearer ${secret}` }] },
      extra: {
        access_token: secret,
        refreshToken: secret,
        "idempotency-key": secret,
        pdf_url: "https://x.invalid/a.pdf",
        file_url: "https://x.invalid/a.jpg",
        signature_url: "https://x.invalid/s.png",
        upload_url: "https://x.invalid/put",
        nested: { headers: { authorization: `Bearer ${secret}`, cookie: secret }, phone: "5551234567" },
        response_body: { secret },
      },
      contexts: { response: { data: secret }, device: { name: "Bryan's iPhone", model: "x" }, os: { name: "iOS" } },
      user: { id: "u1", email: "jane@example.com", username: "jane", ip_address: "1.2.3.4", org_id: "o1" },
      breadcrumbs: [
        { category: "fetch", data: { url: `https://x.invalid/v1/documents/pdf/${secret}?e=1`, request_body: secret } },
      ],
    };
    const out = m.scrubEvent(event);
    const json = JSON.stringify(out);
    expect(json).not.toContain(secret);
    expect(json).not.toContain("example.com");
    expect(json).not.toContain("5551234567");
    expect(json).not.toContain("x.invalid/a.pdf");
    expect(json).not.toContain("Bryan");
    expect(out.request.headers).toBeUndefined();
    expect(out.request.data).toBeUndefined();
    expect(out.request.cookies).toBeUndefined();
    expect(out.request.query_string).toBeUndefined();
    expect(out.request.url).toBe("https://api.example.invalid/v1/jobs/1");
    expect(out.extra.response_body).toBeUndefined();
    expect(out.contexts.response).toBeUndefined();
    expect(out.contexts.os.name).toBe("iOS");
    expect(out.user).toEqual({ id: "u1", org_id: "o1" });
    expect(out.breadcrumbs[0].data.url).toBe("https://x.invalid/v1/documents/pdf/[Filtered]");
    expect(out.breadcrumbs[0].data.request_body).toBeUndefined();
  });

  test("breadcrumb: message and data scrubbed, bodies removed", () => {
    const out = m.scrubBreadcrumb({
      message: `POST with Bearer ${secret}`,
      data: { method: "POST", status_code: 401, body: secret, "Idempotency-Key": secret },
    });
    expect(JSON.stringify(out)).not.toContain(secret);
    expect(out.data.status_code).toBe(401);
    expect(out.data.body).toBeUndefined();
  });
});

describe("scrubber fix1 regressions", () => {
  const m = load();
  test("stack frames keep filename/function, vars scrubbed; threads scrubbed", () => {
    const out = m.scrubEvent({
      exception: { values: [{ type: "Error", value: "x", mechanism: { type: "generic", data: { token: "t0k" } },
        stacktrace: { frames: [{ filename: "app:///index.bundle", function: "f", lineno: 3, vars: { email: "a@b.co" } }] } }] },
      threads: { values: [{ id: 1, stacktrace: { frames: [{ filename: "x.js", vars: { password: "pw" } }] } }] },
    });
    const f = out.exception.values[0].stacktrace.frames[0];
    expect(f.filename).toBe("app:///index.bundle");
    expect(f.function).toBe("f");
    expect(JSON.stringify(out)).not.toMatch(/t0k|a@b\.co|"pw"/);
  });
  test("JSON and header-style secrets in text", () => {
    const out = m.scrubString('{"password":"pw1","access_token":"at1"} Idempotency-Key: ik1; Cookie: sid=c1');
    expect(out).not.toMatch(/pw1|at1|ik1|c1/);
  });
  test("environment is normalized", () => {
    process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT = " Production ";
    expect(load().getSentryEnvironment()).toBe("production");
  });
});

describe("crash test panel", () => {
  test("hidden by default (non-dev, no flag)", () => {
    const m = load();
    expect(m.isCrashTestEnabled({ dev: false, flag: undefined, environment: "production" })).toBe(false);
    expect(m.isCrashTestEnabled({ dev: false, flag: undefined, environment: "preview" })).toBe(false);
  });

  test("flag never enables it in production", () => {
    const m = load();
    expect(m.isCrashTestEnabled({ dev: false, flag: "1", environment: "production" })).toBe(false);
    expect(m.isCrashTestEnabled({ dev: false, flag: "1", environment: "preview" })).toBe(true);
    expect(m.isCrashTestEnabled({ dev: true, flag: undefined, environment: "development" })).toBe(true);
  });

  test("panel renders nothing when disabled, buttons when enabled", () => {
    const React = require("react");
    const renderer = require("react-test-renderer");
    const { CrashTestPanel } = require("../src/components/CrashTestPanel");
    let tree;
    renderer.act(() => {
      tree = renderer.create(React.createElement(CrashTestPanel, { enabled: false }));
    });
    expect(tree.toJSON()).toBeNull();
    renderer.act(() => {
      tree.update(React.createElement(CrashTestPanel, { enabled: true }));
    });
    expect(tree.root.findAllByProps({ testID: "crash-test-js" }).length).toBeGreaterThan(0);
  });

  test("JS test crash throws", () => {
    expect(() => load().triggerJsTestCrash()).toThrow(/crash test/);
  });
});
