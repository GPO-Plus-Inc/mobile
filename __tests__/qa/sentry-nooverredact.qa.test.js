// QA (Prism QA & Test) run 2 - fix1 must not strip debugging fields or ordinary messages.
jest.mock("@sentry/react-native", () => {
  const actual = jest.requireActual("@sentry/react-native");
  return { ...actual, init: jest.fn((o) => actual.init(o)), wrap: jest.fn((c) => actual.wrap(c)) };
});
let m;
beforeAll(() => { jest.isolateModules(() => { m = require("../../src/utils/crashReporting"); }); });

describe("QA run2: debug fields kept", () => {
  test("stack frames, mechanism type, release/dist, os/app/runtime/device model kept", () => {
    const ev = {
      release: "com.prismplus.tech@1.4.0+12", dist: "12", environment: "preview", platform: "javascript",
      exception: { values: [{ type: "TypeError", value: "undefined is not an object (evaluating 'job.address.street')",
        mechanism: { type: "onerror", handled: false },
        stacktrace: { frames: [{ filename: "app:///index.android.bundle", abs_path: "app:///index.android.bundle", function: "JobScreen", module: "src/app/job", lineno: 120, colno: 7, in_app: true }] } }] },
      contexts: {
        os: { name: "Android", version: "14", build: "UP1A" },
        app: { app_name: "PRISM+ Tech", app_identifier: "com.prismplus.tech", app_version: "1.4.0", app_build: "12" },
        runtime: { name: "hermes", version: "0.12" },
        device: { model: "Pixel 8", family: "Pixel", manufacturer: "Google", name: "Jane's Pixel" },
      },
      tags: { "event.origin": "javascript", "event.environment": "react-native", hermes: "true" },
    };
    const out = m.scrubEvent(JSON.parse(JSON.stringify(ev)));
    const ex = out.exception.values[0];
    expect(out.release).toBe(ev.release);
    expect(out.dist).toBe("12");
    expect(ex.type).toBe("TypeError");
    expect(ex.value).toBe(ev.exception.values[0].value);
    expect(ex.mechanism).toEqual({ type: "onerror", handled: false });
    expect(ex.stacktrace.frames[0]).toEqual(ev.exception.values[0].stacktrace.frames[0]);
    expect(out.contexts.os).toEqual(ev.contexts.os);
    expect(out.contexts.app).toEqual(ev.contexts.app);
    expect(out.contexts.runtime).toEqual(ev.contexts.runtime);
    expect(out.contexts.device).toEqual({ model: "Pixel 8", family: "Pixel", manufacturer: "Google" });
    expect(out.tags).toEqual(ev.tags);
  });

  test("ordinary error messages unchanged by D3/KV rules", () => {
    const msgs = [
      "Failed to load profile (500)",
      "Network request failed",
      "Auth response was missing tokens",
      "Cannot read property 'name' of undefined",
      "Request failed with status code 422: COMPLETION_REQUIRED",
      '{"status":422,"code":"STORAGE_KEY_OUT_OF_SCOPE","message":"Storage key outside job scope"}',
      "Invariant Violation: Text strings must be rendered within a <Text> component.",
      "Your session expired, please sign in again",
      "Job 64f1c2 not found",
    ];
    for (const s of msgs) expect(m.scrubString(s)).toBe(s);
  });

  // Observation (pre-existing BEARER_RE, not fix1): client.js L168 message loses its verb.
  // R2-2 fixed: BEARER_RE now needs a 16+ char credential-like value.
  test("[R2-2] 'Token refresh failed (401)' is kept; real credentials still filtered", () => {
    expect(m.scrubString("Token refresh failed (401)")).toBe("Token refresh failed (401)");
    expect(m.scrubString("Bearer abcdEFGH1234ijklMNOP5678")).toBe("Bearer [Filtered]");
  });

  test("breadcrumbs: navigation route names and touch component names", () => {
    const nav = m.scrubBreadcrumb({ category: "navigation", data: { from: "JobList", to: "JobDetail" } });
    expect(nav.data).toEqual({ from: "JobList", to: "JobDetail" });
    const touch = m.scrubBreadcrumb({ category: "touch", type: "user", message: "Touch event within element: CompleteButton",
      data: { path: [{ name: "TouchableOpacity", label: "complete-job", file: "JobScreen.jsx" }] } });
    expect(touch.message).toBe("Touch event within element: CompleteButton");
    expect(touch.data.path[0].label).toBe("complete-job");
    expect(touch.data.path[0].file).toBe("JobScreen.jsx");
  });

  // Known Low defect R2-1 (debug loss, not privacy): the "name$" key pattern filters the
  // component display name in Sentry touch breadcrumbs (touchevents.js data.path[].name).
  // Flip to test() when fixed.
  test("[R2-1] touch breadcrumb path[].name (component name) kept", () => {
    const touch = m.scrubBreadcrumb({ category: "touch", data: { path: [{ name: "TouchableOpacity", label: "complete-job" }] } });
    expect(touch.data.path[0].name).toBe("TouchableOpacity");
  });
});
