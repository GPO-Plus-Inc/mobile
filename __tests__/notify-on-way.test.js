// "On my way": contract 1.2.7 POST /v1/jobs/{jobId}/notify-on-way (openapi.yaml:3201).
// Strict body { estimated_arrival (ISO with Z or offset, future, < 24 h), template_key
// (on_my_way | running_late) }, Idempotency-Key, 202 { success: true }. 409
// INTEGRATION_NOT_CONFIGURED / INTEGRATION_NOT_CONNECTED, 502 INTEGRATION_UPSTREAM_ERROR.
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () =>
  new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }),
);

jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createV1Api, v1, normalizeError } from "../src/api/v1";
import {
  OnTheWayModal,
  buildNotifyBody,
  nextNotifyAttempt,
  describeNotifyFailure,
} from "../src/components/JobDetail/OnTheWayModal";
import { ActionButtons } from "../src/components/JobDetail/ActionButtons";
import { notifyOnWayEnabled, NOTIFY_ON_WAY_ENABLED } from "../src/utils/featureLocks";
import { classify } from "../src/api/offlineQueue";

const NOT_CONFIGURED = {
  ok: false,
  status: 409,
  data: normalizeError({ error: { code: "INTEGRATION_NOT_CONFIGURED", message: "Email is not set up on the server. Ask an administrator." } }),
};

const render = (el) => { let t; act(() => { t = renderer.create(el); }); return t; };

describe("On my way button", () => {
  const withBtn = (status) =>
    render(<ActionButtons statusActions={[]} job={{ status }} onNotifyOnTheWay={() => {}} />).toJSON();

  it.each(["pending", "assigned", "scheduled"])("shows for %s jobs", (status) => {
    expect(withBtn(status)).not.toBeNull();
  });
  it.each(["in_progress", "completed", "cancelled"])("does not show for %s jobs", (status) => {
    expect(withBtn(status)).toBeNull();
  });
  it("is hidden in a release build, and no env var can turn it back on; the code stays", () => {
    const fs = require("fs");
    const path = require("path");
    expect(NOTIFY_ON_WAY_ENABLED).toBe(false);
    const prevDev = global.__DEV__;
    const prevMock = process.env.EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES;
    const prevNotify = process.env.EXPO_PUBLIC_NOTIFY_ON_WAY;
    try {
      global.__DEV__ = false;
      process.env.EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES = "1";
      process.env.EXPO_PUBLIC_NOTIFY_ON_WAY = "1";
      expect(notifyOnWayEnabled()).toBe(false);
    } finally {
      global.__DEV__ = prevDev;
      if (prevMock === undefined) delete process.env.EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES;
      else process.env.EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES = prevMock;
      if (prevNotify === undefined) delete process.env.EXPO_PUBLIC_NOTIFY_ON_WAY;
      else process.env.EXPO_PUBLIC_NOTIFY_ON_WAY = prevNotify;
    }
    // Dev and jest (__DEV__) still exercise the dialog, with no env var required.
    expect(notifyOnWayEnabled()).toBe(true);
    const locks = fs.readFileSync(path.join(__dirname, "../src/utils/featureLocks.js"), "utf8");
    const job = fs.readFileSync(path.join(__dirname, "../src/app/(tabs)/job/[id].jsx"), "utf8");
    const modal = fs.readFileSync(path.join(__dirname, "../src/components/JobDetail/OnTheWayModal.jsx"), "utf8");
    const buttons = fs.readFileSync(path.join(__dirname, "../src/components/JobDetail/ActionButtons.jsx"), "utf8");
    expect(locks).toMatch(/Bryan, Dec 10, 2026: hidden from the MVP and deferred to version 2/);
    expect(locks).toMatch(/NOTIFY_ON_WAY_ENABLED = false/);
    expect(job).toMatch(/caps\.notifyOnWay && notifyOnWayEnabled\(\)/);
    expect(job).toMatch(/<OnTheWayModal/);
    expect(modal).toMatch(/if \(!visible \|\| !notifyOnWayEnabled\(\)\) return null/);
    expect(modal).toMatch(/v1\.notifyOnWay/);
    expect(buttons).toMatch(/Notify Customer/);
  });
});

describe("request: exactly { estimated_arrival, template_key } through call() with a key", () => {
  function fakeApi() {
    const calls = [];
    const api = createV1Api(async (path, init = {}) => {
      calls.push({ path, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify({ success: true }), { status: 202, headers: { "content-type": "application/json" } });
    });
    return { api, calls };
  }
  it("POSTs the strict body with an Idempotency-Key and drops any other field", async () => {
    const { api, calls } = fakeApi();
    const eta = "2026-12-02T10:00:00.000Z";
    await api.notifyOnWay("j1", { estimated_arrival: eta, template_key: "running_late", message: "x", phone: "1" });
    expect(calls[0]).toMatchObject({ path: "/v1/jobs/j1/notify-on-way", method: "POST", body: { estimated_arrival: eta, template_key: "running_late" } });
    expect(calls[0].headers["Idempotency-Key"]).toBeTruthy();
  });
  it("estimated_arrival is ISO 8601 with Z, in the future, under 24 h; template is on_my_way or running_late", () => {
    const now = Date.UTC(2026, 11, 2, 9, 0, 0);
    const b = buildNotifyBody("on_my_way", "45", now);
    expect(b).toEqual({ template_key: "on_my_way", estimated_arrival: "2026-12-02T09:45:00.000Z" });
    expect(b.estimated_arrival).toMatch(/Z$/);
    expect(Date.parse(b.estimated_arrival) - now).toBeLessThan(24 * 3600 * 1000);
    expect(Object.keys(buildNotifyBody("running_late", "1439", now)).sort()).toEqual(["estimated_arrival", "template_key"]);
    expect(buildNotifyBody("on_my_way", "1440", now)).toEqual({ template_key: "on_my_way" });
    expect(buildNotifyBody("custom", "", now)).toEqual({});
  });
});

describe("Idempotency-Key: one key per logical notification", () => {
  let n = 0;
  const mk = () => `key-${++n}`;
  const T0 = Date.UTC(2026, 11, 2, 9, 0, 0);
  it("a retry of the same choice reuses body and key; a different body gets a new key", () => {
    const a = nextNotifyAttempt(null, "on_my_way", "30", T0, mk);
    const retry = nextNotifyAttempt(a, "on_my_way", "30", T0 + 5000, mk);
    expect(retry).toBe(a);
    expect(retry.key).toBe(a.key);
    const other = nextNotifyAttempt(a, "on_my_way", "45", T0 + 5000, mk);
    expect(other.key).not.toBe(a.key);
    expect(other.body.estimated_arrival).not.toBe(a.body.estimated_arrival);
    const tpl = nextNotifyAttempt(a, "running_late", "30", T0 + 5000, mk);
    expect(tpl.key).not.toBe(a.key);
  });
  it("an ETA that is about to pass is rebuilt with a new key (the server rejects a past ETA)", () => {
    const a = nextNotifyAttempt(null, "on_my_way", "1", T0, mk);
    const later = nextNotifyAttempt(a, "on_my_way", "1", T0 + 45_000, mk);
    expect(later.key).not.toBe(a.key);
    expect(Date.parse(later.body.estimated_arrival)).toBeGreaterThan(T0 + 45_000);
  });
});

describe("describeNotifyFailure", () => {
  it("409 INTEGRATION_NOT_CONFIGURED: clear notice, not retryable, closes the dialog", () => {
    const f = describeNotifyFailure(NOT_CONFIGURED);
    expect(f.message).toMatch(/Customer messaging isn't set up for your company, so the customer wasn't notified/);
    expect(f).toMatchObject({ retryable: false, closeDialog: true });
  });
  it("409 INTEGRATION_NOT_CONNECTED: clear notice, not retryable", () => {
    const f = describeNotifyFailure({ status: 409, data: { errorCode: "INTEGRATION_NOT_CONNECTED" } });
    expect(f.message).toMatch(/wasn't notified/);
    expect(f).toMatchObject({ retryable: false, closeDialog: true });
  });
  it.each([
    [502, "INTEGRATION_UPSTREAM_ERROR", true],
    [429, "TOO_MANY_REQUESTS", true],
    [500, "INTERNAL", true],
    [0, undefined, true],
    [403, "FORBIDDEN", false],
    [404, "NOT_FOUND", false],
    [400, "INVALID_REQUEST", false],
    [409, "IDEMPOTENCY_IN_PROGRESS", true],
    [409, "IDEMPOTENCY_CONFLICT", true],
  ])("%s %s is handled with a message (retryable %s)", (status, code, retryable) => {
    const f = describeNotifyFailure({ status, data: { errorCode: code } });
    expect(f.message).toBeTruthy();
    expect(f.retryable).toBe(retryable);
    expect(f.message).not.toMatch(/smtp|stack|undefined/i);
  });
  it("the 409 is dropped by the offline queue: it is never replayed", () => {
    expect(classify(NOT_CONFIGURED)).toBe("drop");
  });
});

describe("OnTheWayModal send", () => {
  const qc = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let alertSpy;
  let notify;
  let onClose;
  let onSent;
  beforeEach(() => {
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest.spyOn(v1, "getNotificationSettings").mockResolvedValue({ ok: true, data: { onTheWayEnabled: true } });
    onClose = jest.fn();
    onSent = jest.fn();
  });
  afterEach(() => jest.restoreAllMocks());

  async function open() {
    let t;
    await act(async () => {
      t = renderer.create(
        <QueryClientProvider client={qc()}>
          <OnTheWayModal visible onClose={onClose} job={{ id: "j9" }} clientPhone="555" clientName="Pat" onNotificationSent={onSent} />
        </QueryClientProvider>,
      );
    });
    return t;
  }
  const send = async (t) => {
    const btn = t.root.findAll((x) => x.props?.testID === "on-the-way-send" && typeof x.props.onPress === "function")[0];
    await act(async () => { await btn.props.onPress(); });
  };

  it("409 INTEGRATION_NOT_CONFIGURED: shows the notice once, closes the dialog, sends once, no retry, not queued", async () => {
    notify = jest.spyOn(v1, "notifyOnWay").mockResolvedValue(NOT_CONFIGURED);
    const t = await open();
    await send(t);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, message, buttons] = alertSpy.mock.calls[0];
    expect(title).toBe("Customer not notified");
    expect(message).toMatch(/Customer messaging isn't set up for your company, so the customer wasn't notified/);
    expect(onSent).not.toHaveBeenCalled(); // no "sent" activity entry
    act(() => buttons[0].onPress());
    expect(onClose).toHaveBeenCalledTimes(1); // job flow continues
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(notify).toHaveBeenCalledTimes(1); // no retry loop
  });

  it("a 502 keeps the dialog open and the retry reuses the same Idempotency-Key and body", async () => {
    notify = jest
      .spyOn(v1, "notifyOnWay")
      .mockResolvedValueOnce({ ok: false, status: 502, data: { errorCode: "INTEGRATION_UPSTREAM_ERROR" } })
      .mockResolvedValueOnce({ ok: true, status: 202, data: { success: true } });
    const t = await open();
    await send(t);
    expect(onClose).not.toHaveBeenCalled();
    await send(t);
    expect(notify).toHaveBeenCalledTimes(2);
    const [, b1, o1] = notify.mock.calls[0];
    const [, b2, o2] = notify.mock.calls[1];
    expect(o2.idempotencyKey).toBe(o1.idempotencyKey);
    expect(b2).toEqual(b1);
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it("a thrown network error shows a message and does not crash", async () => {
    notify = jest.spyOn(v1, "notifyOnWay").mockRejectedValue(new Error("Network request failed"));
    jest.spyOn(console, "error").mockImplementation(() => {});
    const t = await open();
    await send(t);
    expect(alertSpy.mock.calls[0][0]).toBe("Customer not notified");
    expect(alertSpy.mock.calls[0][1]).toMatch(/connection/);
    expect(onSent).not.toHaveBeenCalled();
  });
});
