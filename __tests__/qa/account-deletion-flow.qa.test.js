// QA (Prism QA & Test) 0024 r3 (1/3) - mobile-6: screen + REAL v1 client + fake fetch.
// r3 keeps every 0024 assertion. Justified edits vs r1: F2/F2b/F3/N3 are plain tests (fixes pass unchanged);
// FLOW 400/403/409 LAST_ADMIN/409 SSO/429 expect clearPw:true (Security S2);
// retry-401 expects refreshes 1 (S1 probe, still no forceSignOut);
// deletion Idempotency-Key is a UUID (S3); contract-key list gained 409-open-jobs/-both/-series.
// Password still never appears in the URL, headers, key, logs, Sentry or storage; 422 still never signs the user out.
// Device checks (Android first, then iOS) are owed to the §3.5 runs. The 409 row tap no longer applies.
process.env.EXPO_PUBLIC_API_BASE_URL = "https://api.example.invalid";
global.fetch = jest.fn();

const mockSecure = new Map();
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async (k) => (mockSecure.has(k) ? mockSecure.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => { mockSecure.set(k, v); }),
  deleteItemAsync: jest.fn(async (k) => { mockSecure.delete(k); }),
}));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), back: jest.fn(), dismissAll: jest.fn() },
  useLocalSearchParams: jest.fn(() => ({})),
}));
const mockSync = { isOnline: true, isSyncing: false, pendingCount: 0, syncError: null, forceSync: jest.fn() };
jest.mock("../../src/hooks/useOfflineSync", () => ({ useOfflineSync: () => mockSync }));
jest.mock("../../src/utils/wipeLocalData", () => ({ wipeLocalData: jest.fn(async () => ({ ok: true, steps: {}, failed: [] })) }));
jest.mock("@sentry/react-native", () => ({
  init: jest.fn(), wrap: jest.fn((C) => C), setUser: jest.fn(), captureException: jest.fn(), captureMessage: jest.fn(),
  addBreadcrumb: jest.fn(), getCurrentScope: jest.fn(() => ({ clearBreadcrumbs: jest.fn() })),
  getIsolationScope: jest.fn(() => ({ clearBreadcrumbs: jest.fn() })),
}));

const crypto = require("crypto");
const contract = require("../../__fixtures__/account-deletion-contract");
const PASSWORD = "Pw&x=1/%20 'q' Zz9!";
const USER = { id: "user-8c1f2a77", email: "tech.person@example.invalid", role: "technician", organization_id: "org-77aa" };

let React, renderer, act, Alert, BackHandler, router, wipeLocalData, useAuthStore, v1mod, clientMod, Sentry, AsyncStorage;
let DeleteAccountScreen, AccountDeletedScreen;
let tree, logs, fetchLog, script, headStatus;

const res = (status, json = {}, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k] ?? null }, text: async () => JSON.stringify(json) });
const hdrs = (h) => { const o = {}; if (h && typeof h.forEach === "function") h.forEach((v, k) => { o[k.toLowerCase()] = v; }); else for (const [k, v] of Object.entries(h || {})) o[k.toLowerCase()] = v; return o; };

function load() {
  jest.resetModules();
  React = require("react");
  renderer = require("react-test-renderer");
  act = renderer.act;
  ({ Alert, BackHandler } = require("react-native"));
  ({ router } = require("expo-router"));
  ({ wipeLocalData } = require("../../src/utils/wipeLocalData"));
  ({ useAuthStore } = require("../../src/utils/auth/store"));
  v1mod = require("../../src/api/v1");
  clientMod = require("../../src/api/client");
  Sentry = require("@sentry/react-native");
  AsyncStorage = require("@react-native-async-storage/async-storage");
  DeleteAccountScreen = require("../../src/app/account/delete").default;
  AccountDeletedScreen = require("../../src/app/account-deleted").default;
}
const posts = () => fetchLog.filter((c) => c.method === "POST" && c.url.endsWith("/v1/me/account-deletion"));
const heads = () => fetchLog.filter((c) => c.method === "HEAD");
const refreshes = () => fetchLog.filter((c) => c.url.includes("/v1/auth/refresh"));
const keyOf = (c) => c.headers["idempotency-key"];

beforeEach(() => {
  jest.useRealTimers();
  global.fetch.mockReset();
  mockSecure.clear();
  mockSecure.set("prism.v1.accessToken", "ACCESS-TOK-1");
  mockSecure.set("prism.v1.refreshToken", "REFRESH-TOK-1");
  fetchLog = []; script = []; headStatus = 200;
  global.fetch.mockImplementation(async (url, init = {}) => {
    const method = init.method || "GET";
    fetchLog.push({ url: String(url), method, headers: hdrs(init.headers), body: init.body });
    if (method === "HEAD") { if (headStatus === "throw") throw new TypeError("Network request failed"); return res(headStatus); }
    if (String(url).includes("/v1/auth/refresh")) return res(401, { error: { code: "UNAUTHENTICATED" } });
    if (String(url).includes("/v1/auth/logout")) return res(200);
    if (String(url).endsWith("/v1/me/account-deletion")) {
      const step = script.shift();
      if (!step) throw new Error("QA: no scripted response left");
      if (step.wait) await step.wait;
      if (step.throw) throw step.throw;
      return step.res;
    }
    throw new Error(`QA: unexpected request ${method} ${url}`);
  });
  load();
  jest.clearAllMocks();
  global.fetch.mockClear();
  Object.assign(mockSync, { isOnline: true, isSyncing: false, pendingCount: 0, syncError: null });
  wipeLocalData.mockResolvedValue({ ok: true, steps: {}, failed: [] });
  useAuthStore.setState({ isReady: true, isAuthenticated: true, user: USER, auth: { user: USER } });
  logs = [];
  for (const m of ["log", "info", "warn", "error", "debug"]) jest.spyOn(console, m).mockImplementation((...a) => logs.push(a));
});
afterEach(() => {
  if (tree) act(() => tree.unmount());
  tree = null;
  jest.restoreAllMocks();
});

const host = (id) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.type === "string")[0];
const comp = (id, prop) => tree.root.findAll((n) => n.props && n.props.testID === id && typeof n.props[prop] === "function")[0];
const exists = (id) => Boolean(host(id));
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const mount = (S) => { act(() => { tree = renderer.create(React.createElement(S || DeleteAccountScreen)); }); };
const type = (id, v) => act(() => { comp(id, "onChangeText").props.onChangeText(v); });
const fill = (pw = PASSWORD, confirm = "DELETE") => { type("delete-account-password", pw); type("delete-account-confirm", confirm); };
const press = async (id) => { await act(async () => { await comp(id, "onPress").props.onPress(); }); await flush(); };
const disabled = (id) => comp(id, "onPress").props.disabled === true;
const text = (n) => { const out = []; const w = (x) => { if (typeof x === "string") out.push(x); else if (x && x.children) x.children.forEach(w); }; w(n); return out.join(""); };
const allText = () => text(tree.toJSON());
const errorText = () => { const n = host("delete-account-error"); return n ? text(n) : null; };
const pwValue = () => comp("delete-account-password", "onChangeText").props.value;

describe("QA 0024 (1) gating: password + exact DELETE; no double submit", () => {
  test("disabled until a password AND exactly DELETE; every near-miss stays disabled and sends nothing", async () => {
    mount();
    expect(disabled("delete-account-submit")).toBe(true);
    type("delete-account-password", PASSWORD);
    expect(disabled("delete-account-submit")).toBe(true); // password only
    for (const bad of ["", "d", "DELET", "DELETEE", "delete", "Delete", "dELETE", " DELETE", "DELETE ", " DELETE ", "DELETE\n", "\tDELETE", "DEL ETE", "DELETE.", "ＤＥＬＥＴＥ", "DELETЕ" /* Cyrillic E */, "DELETE\u200b"]) {
      type("delete-account-confirm", bad);
      expect([bad, disabled("delete-account-submit")]).toEqual([bad, true]);
      await press("delete-account-submit"); // even a forced onPress must not send
    }
    expect(fetchLog).toHaveLength(0);
    type("delete-account-confirm", "DELETE");
    expect(disabled("delete-account-submit")).toBe(false);
    type("delete-account-password", "");
    expect(disabled("delete-account-submit")).toBe(true); // DELETE only
    await press("delete-account-submit");
    expect(fetchLog).toHaveLength(0);
    expect(wipeLocalData).not.toHaveBeenCalled();
  });
  test("password field is secure; confirm field is not autocorrected", () => {
    mount();
    const pw = comp("delete-account-password", "onChangeText").props;
    expect(pw.secureTextEntry).toBe(true);
    expect(pw.autoCorrect).toBe(false);
    expect(pw.autoCapitalize).toBe("none");
  });
  test("rapid taps (5 in the same tick) send exactly one HEAD and one POST, and one wipe", async () => {
    let release; const gate = new Promise((r) => { release = r; });
    script.push({ wait: gate, res: res(200, contract.responses[200]) });
    mount(); fill();
    await act(async () => {
      const onPress = comp("delete-account-submit", "onPress").props.onPress;
      for (let i = 0; i < 5; i++) onPress();
      await Promise.resolve();
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    release();
    await flush(); await flush();
    expect(heads()).toHaveLength(1);
    expect(posts()).toHaveLength(1);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledTimes(1);
  });
  test("while a request is in flight the button is busy/disabled and the inputs are locked", async () => {
    let release; const gate = new Promise((r) => { release = r; });
    script.push({ wait: gate, res: res(200, contract.responses[200]) });
    mount(); fill();
    await act(async () => { comp("delete-account-submit", "onPress").props.onPress(); await new Promise((r) => setTimeout(r, 20)); });
    expect(disabled("delete-account-submit")).toBe(true);
    expect(comp("delete-account-password", "onChangeText").props.editable).toBe(false);
    expect(comp("delete-account-confirm", "onChangeText").props.editable).toBe(false);
    release(); await flush(); await flush();
  });
  test("request shape: POST /v1/me/account-deletion, Bearer, JSON, body is exactly { password, confirm }", async () => {
    script.push({ res: res(200, contract.responses[200]) });
    mount(); fill(); await press("delete-account-submit");
    expect(posts()).toHaveLength(1);
    const p = posts()[0];
    expect(p.url).toBe("https://api.example.invalid" + contract.path);
    expect(p.headers.authorization).toBe("Bearer ACCESS-TOK-1");
    expect(p.headers["content-type"]).toBe("application/json");
    expect(keyOf(p)).toMatch(/^.{8,128}$/);
    expect(Object.keys(JSON.parse(p.body)).sort()).toEqual(["confirm", "password"]);
    expect(JSON.parse(p.body)).toEqual({ password: PASSWORD, confirm: "DELETE" });
  });
});

describe("QA 0024 (2) unsynced work: Upload now first, discard needs a second confirmation", () => {
  beforeEach(() => { mockSync.pendingCount = 3; });
  test("offers Upload now (calls forceSync); Delete stays disabled; discard is a separate button", async () => {
    mount(); fill();
    expect(allText()).toMatch(/3 items haven't uploaded yet/);
    expect(allText()).toMatch(/Upload now/);
    expect(disabled("delete-account-submit")).toBe(true);
    await press("delete-account-upload-now");
    expect(mockSync.forceSync).toHaveBeenCalledTimes(1);
    expect(fetchLog).toHaveLength(0);
    expect(allText()).toMatch(/Discard 3 items and delete/);
  });
  test("discard shows a confirmation naming the count; Go back deletes nothing; confirming sends exactly one request", async () => {
    script.push({ res: res(200, contract.responses[200]) });
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    mount(); fill();
    await press("delete-account-discard");
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = alert.mock.calls[0];
    expect(title).toMatch(/Discard 3 unsent items\?/);
    expect(body).toMatch(/permanently lost/);
    expect(buttons.map((b) => [b.text, b.style])).toEqual([["Go back", "cancel"], ["Discard and delete", "destructive"]]);
    expect(fetchLog).toHaveLength(0); // nothing sent before the second confirmation
    // cancel (Go back has no onPress; also simulate dismissing the dialog): nothing happens
    if (buttons[0].onPress) buttons[0].onPress();
    await flush();
    expect(fetchLog).toHaveLength(0);
    expect(wipeLocalData).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(pwValue()).toBe(PASSWORD); // form is left intact
    // confirm
    await act(async () => { await buttons[1].onPress(); }); await flush();
    expect(posts()).toHaveLength(1);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
  });
  test("discard button is disabled while the form is invalid, offline or syncing; singular wording for 1 item", async () => {
    mount();
    expect(disabled("delete-account-discard")).toBe(true); // empty form
    fill("pw", "delete");
    expect(disabled("delete-account-discard")).toBe(true); // wrong confirm
    fill("pw", "DELETE");
    expect(disabled("delete-account-discard")).toBe(false);
    act(() => tree.unmount()); Object.assign(mockSync, { isSyncing: true }); mount(); fill();
    expect(disabled("delete-account-discard")).toBe(true);
    act(() => tree.unmount()); Object.assign(mockSync, { isSyncing: false, isOnline: false }); mount(); fill();
    expect(disabled("delete-account-discard")).toBe(true);
    act(() => tree.unmount()); Object.assign(mockSync, { isOnline: true, pendingCount: 1 }); mount(); fill();
    expect(allText()).toMatch(/1 item hasn't uploaded yet/);
    expect(allText()).toMatch(/Discard 1 item and delete/);
  });
  test("no unsynced work: no Upload now and no discard button, normal delete works", async () => {
    mockSync.pendingCount = 0;
    script.push({ res: res(200, contract.responses[200]) });
    mount(); fill();
    expect(exists("delete-account-upload-now")).toBe(false);
    expect(exists("delete-account-discard")).toBe(false);
    expect(disabled("delete-account-submit")).toBe(false);
  });
});

// ---- (3) every response code, against the contract fixture
const FLOW = [
  // name, scripted POST, expect
  ["200 deleted", () => res(200, contract.responses[200]), { wiped: true, variant: "deleted", completedAt: contract.responses[200].completed_at }],
  ["200-alt (status/deleted_at)", () => res(200, contract.responses["200-alt"]), { wiped: true, variant: "deleted", completedAt: contract.responses["200-alt"].deleted_at }],
  ["202 deletion_in_progress", () => res(202, contract.responses[202]), { wiped: true, variant: "in_progress" }],
  ["422 REAUTH_FAILED", () => res(422, contract.responses[422]), { wiped: false, err: /password is incorrect/i, clearPw: true, newKey: true }],
  ["400 INVALID_REQUEST", () => res(400, contract.responses[400]), { wiped: false, err: /couldn't delete your account/i, clearPw: true, newKey: true }],
  ["403 SYSTEM_USER", () => res(403, contract.responses[403]), { wiped: false, err: /can't be deleted in the app/i, clearPw: true, newKey: true }],
  ["409 LAST_ADMIN", () => res(409, contract.responses["409-last-admin"]), { wiped: false, err: /only admin/i, clearPw: true, newKey: true }],
  ["409 REAUTH_UNAVAILABLE", () => res(409, contract.responses["409-sso"]), { wiped: false, err: /single sign-on/i, clearPw: true, newKey: true }],
  ["429 rate limited (Retry-After 300)", () => res(429, contract.responses[429], { "Retry-After": "300" }), { wiped: false, err: /Too many attempts.*about 5 min/i, clearPw: true, newKey: true }],
];
describe("QA 0024 (3) each response code against the contract fixture (real client)", () => {
  test.each(FLOW)("%s", async (_n, mk, ex) => {
    script.push({ res: mk() });
    mount(); fill(); await press("delete-account-submit");
    expect(posts()).toHaveLength(1);
    // never signs out on its own, never refreshes, never calls logout
    expect(refreshes()).toHaveLength(0);
    expect(fetchLog.filter((c) => c.url.includes("/v1/auth/logout"))).toHaveLength(0);
    expect(router.replace).not.toHaveBeenCalledWith("/sign-in");
    if (ex.wiped) {
      expect(wipeLocalData).toHaveBeenCalledTimes(1);
      expect(router.replace).toHaveBeenCalledTimes(1);
      const arg = router.replace.mock.calls[0][0];
      expect(arg.pathname).toBe("/account-deleted");
      expect(arg.params.variant).toBe(ex.variant);
      if (ex.completedAt) expect(arg.params.completedAt).toBe(ex.completedAt);
      expect(pwValue()).toBe(""); // password cleared from state on success
    } else {
      expect(wipeLocalData).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalled();
      expect(useAuthStore.getState().isAuthenticated).toBe(true);
      expect(errorText()).toMatch(ex.err);
      if (ex.clearPw) expect(pwValue()).toBe("");
      else expect(pwValue()).toBe(PASSWORD);
      expect(allText()).not.toContain(PASSWORD);
    }
  });
  test("422 never signs out: auth store untouched, password cleared, user can retry with a NEW key", async () => {
    script.push({ res: res(422, contract.responses[422]) }, { res: res(200, contract.responses[200]) });
    mount(); fill(); await press("delete-account-submit");
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(pwValue()).toBe("");
    expect(disabled("delete-account-submit")).toBe(true); // needs the password again
    type("delete-account-password", PASSWORD);
    type("delete-account-confirm", "DELETE");
    await press("delete-account-submit");
    expect(posts()).toHaveLength(2);
    expect(keyOf(posts()[0])).not.toBe(keyOf(posts()[1]));
    expect(heads()).toHaveLength(2); // a real answer was received, so the second try is a fresh attempt (pre-flight runs again)
    expect(router.replace.mock.calls[0][0].params.variant).toBe("deleted");
  });
  test.each(FLOW.filter((f) => !f[2].wiped && f[0] !== "422 REAUTH_FAILED"))("%s: next attempt uses a NEW Idempotency-Key", async (_n, mk) => {
    script.push({ res: mk() }, { res: res(200, contract.responses[200]) });
    mount(); fill(); await press("delete-account-submit");
    fill();
    await press("delete-account-submit");
    expect(posts()).toHaveLength(2);
    expect(keyOf(posts()[0])).not.toBe(keyOf(posts()[1]));
  });
  test("429 shows the wait time; 429 without Retry-After shows no time", async () => {
    script.push({ res: res(429, contract.responses[429]) });
    mount(); fill(); await press("delete-account-submit");
    expect(errorText()).not.toMatch(/about \d+ min/);
  });
  test("5xx: error shown, nothing wiped, retry REUSES the same Idempotency-Key and skips the pre-flight", async () => {
    script.push({ res: res(500, contract.responses[500]) }, { res: res(200, contract.responses[200]) });
    mount(); fill(); await press("delete-account-submit");
    expect(errorText()).toMatch(/try again in a moment/i);
    expect(wipeLocalData).not.toHaveBeenCalled();
    expect(pwValue()).toBe(PASSWORD); // kept so the same request can be retried
    await press("delete-account-submit");
    expect(posts()).toHaveLength(2);
    expect(keyOf(posts()[1])).toBe(keyOf(posts()[0]));
    expect(heads()).toHaveLength(1);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
    expect(router.replace.mock.calls[0][0].params.variant).toBe("deleted");
  });
  test("network error / timeout (no response): retry REUSES the same key", async () => {
    script.push({ throw: new TypeError("Network request failed") }, { throw: new TypeError("Network request failed") }, { res: res(200, contract.responses[200]) });
    mount(); fill(); await press("delete-account-submit");
    expect(errorText()).toMatch(/can't tell if your account was deleted/i);
    expect(wipeLocalData).not.toHaveBeenCalled();
    await press("delete-account-submit");
    await press("delete-account-submit");
    expect(posts()).toHaveLength(3);
    expect(new Set(posts().map(keyOf)).size).toBe(1);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
  });
  test("5xx then 422 on the retry: that was a real answer, so the following attempt gets a NEW key", async () => {
    script.push({ res: res(500, contract.responses[500]) }, { res: res(422, contract.responses[422]) }, { res: res(200, contract.responses[200]) });
    mount(); fill(); await press("delete-account-submit");
    await press("delete-account-submit");
    expect(errorText()).toMatch(/password is incorrect/i);
    fill(); await press("delete-account-submit");
    expect(posts()).toHaveLength(3);
    expect(keyOf(posts()[1])).toBe(keyOf(posts()[0]));
    expect(keyOf(posts()[2])).not.toBe(keyOf(posts()[0]));
  });
  test("401 on a RETRY (after a lost response) = 'probably done': wipes, no refresh, no forced sign-out, honest copy", async () => {
    script.push({ throw: new TypeError("Network request failed") }, { res: res(401, contract.responses[401]) });
    mount(); fill(); await press("delete-account-submit");
    await press("delete-account-submit");
    expect(posts()).toHaveLength(2);
    expect(keyOf(posts()[1])).toBe(keyOf(posts()[0]));
    expect(refreshes()).toHaveLength(1); // S1: one probe refresh that must not force sign-out
    expect(fetchLog.filter((c) => c.url.includes("/v1/auth/logout"))).toHaveLength(0);
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
    expect(router.replace.mock.calls[0][0].params.variant).toBe("probably");
    const { VARIANT_COPY } = require("../../src/app/account-deleted");
    expect(VARIANT_COPY.probably.body).toMatch(/If you can still sign in, the deletion didn't finish/);
    expect(VARIANT_COPY.probably.title).not.toMatch(/has been deleted/);
  });
  test("401 after a 5xx retry is also 'probably done'", async () => {
    script.push({ res: res(503, contract.responses[500]) }, { res: res(401, contract.responses[401]) });
    mount(); fill(); await press("delete-account-submit");
    await press("delete-account-submit");
    expect(router.replace.mock.calls[0][0].params.variant).toBe("probably");
    expect(refreshes()).toHaveLength(1); // S1: one probe refresh, no forced sign-out
  });
  test("401 on the FIRST attempt is NOT 'probably done': normal session-expired path (refresh tried, no wipe, no 'deleted' screen)", async () => {
    script.push({ res: res(401, contract.responses[401]) });
    mount(); fill(); await press("delete-account-submit");
    expect(posts()).toHaveLength(1);
    expect(refreshes().length).toBeGreaterThanOrEqual(1); // normal refresh attempt happened
    expect(wipeLocalData).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: "/account-deleted" }));
    expect(errorText()).toMatch(/session ended/i);
  });
  test("401 after a real answer (422) is not 'probably done' either (the key was dropped, so it is a fresh attempt)", async () => {
    script.push({ res: res(422, contract.responses[422]) }, { res: res(401, contract.responses[401]) });
    mount(); fill(); await press("delete-account-submit");
    fill(); await press("delete-account-submit");
    expect(wipeLocalData).not.toHaveBeenCalled();
    expect(errorText()).toMatch(/session ended/i);
  });
  test.each([["network error", "throw", /offline/i], ["status 0", 0, /offline/i], ["401", 401, /session ended/i], ["503", 503, /try again in a moment/i]])(
    "pre-flight HEAD /v1/me %s: sends NO deletion request and wipes nothing", async (_n, hs, re) => {
      headStatus = hs;
      mount(); fill(); await press("delete-account-submit");
      expect(posts()).toHaveLength(0);
      expect(errorText()).toMatch(re);
      expect(wipeLocalData).not.toHaveBeenCalled();
      expect(router.replace).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: "/account-deleted" }));
    });
  test("garbage 200 body (not JSON) is still treated as deleted (any 2xx)", async () => {
    script.push({ res: { ok: true, status: 200, headers: { get: () => null }, text: async () => "<html>ok</html>" } });
    mount(); fill(); await press("delete-account-submit");
    expect(wipeLocalData).toHaveBeenCalledTimes(1);
    expect(router.replace.mock.calls[0][0].params.variant).toBe("deleted");
  });
});

describe("QA 0024 navigation reset (code-level stand-in for the Android back-button check)", () => {
  test("after success: wipe, then dismissAll, then ONE replace to /account-deleted (never push/back)", async () => {
    script.push({ res: res(200, contract.responses[200]) });
    mount(); fill(); await press("delete-account-submit");
    const order = (m) => m.mock.invocationCallOrder[0];
    expect(order(wipeLocalData)).toBeLessThan(order(router.dismissAll));
    expect(order(router.dismissAll)).toBeLessThan(order(router.replace));
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace.mock.calls[0][0].pathname).toBe("/account-deleted");
    expect(router.push).not.toHaveBeenCalled();
    expect(router.back).not.toHaveBeenCalled();
  });
  test("still replaces when dismissAll throws, and when the wipe reports failed steps (best effort)", async () => {
    router.dismissAll.mockImplementation(() => { throw new Error("no stack"); });
    wipeLocalData.mockResolvedValue({ ok: false, steps: { asyncStorage: "failed" }, failed: ["asyncStorage"] });
    script.push({ res: res(200, contract.responses[200]) });
    mount(); fill(); await press("delete-account-submit");
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(logs.flat().join(" ")).not.toContain(PASSWORD);
  });
  // Info finding N3: wipeLocalData() is written never to reject (each step is try/caught), so this is defence in depth only.
  test("N3: if wipeLocalData() ever REJECTED after a confirmed deletion, the screen would still leave to /account-deleted", async () => {
    wipeLocalData.mockRejectedValue(new Error("unexpected"));
    script.push({ res: res(200, contract.responses[200]) });
    mount(); fill();
    await act(async () => { try { await comp("delete-account-submit", "onPress").props.onPress(); } catch {} });
    await flush();
    expect(router.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: "/account-deleted" }));
  });
  test("hardware back is swallowed while deleting, and always on the account-deleted screen", async () => {
    const handlers = [];
    jest.spyOn(BackHandler, "addEventListener").mockImplementation((e, h) => { handlers.push(h); return { remove: jest.fn() }; });
    let release; const gate = new Promise((r) => { release = r; });
    script.push({ wait: gate, res: res(500, contract.responses[500]) });
    mount(); fill();
    expect(handlers[0]()).toBe(false); // idle: normal back
    await act(async () => { comp("delete-account-submit", "onPress").props.onPress(); await new Promise((r) => setTimeout(r, 20)); });
    expect(handlers[0]()).toBe(true); // in flight: swallowed
    release(); await flush(); await flush();
    expect(handlers[0]()).toBe(false);
    act(() => tree.unmount()); tree = null;
    handlers.length = 0;
    mount(AccountDeletedScreen);
    expect(handlers).toHaveLength(1);
    expect(handlers[0]()).toBe(true);
  });
  test("static: account-deleted has gestureEnabled:false and is not redirected by the auth guard; delete screen is guarded", () => {
    const fs = require("fs"); const path = require("path");
    const layout = fs.readFileSync(path.join(__dirname, "../../src/app/_layout.jsx"), "utf8");
    expect(layout).toMatch(/name="account-deleted"[\s\S]{0,120}gestureEnabled:\s*false/);
    expect(layout).toMatch(/AUTH_SCREENS = new Set\(\[[^\]]*"account-deleted"/);
    const del = fs.readFileSync(path.join(__dirname, "../../src/app/account/delete.jsx"), "utf8");
    expect(del).toMatch(/router\.replace\(\{ pathname: "\/account-deleted"/);
    expect(del).not.toMatch(/router\.push\(\{? ?["']?\/?account-deleted/);
  });
  test("an unauthenticated visitor is sent to sign-in (and a deleted session is not)", () => {
    useAuthStore.setState({ isReady: true, isAuthenticated: false, user: null });
    mount();
    expect(router.replace).toHaveBeenCalledWith("/sign-in");
  });
});

describe("QA 0024 (6) the password never leaks; the key is not derived from the user", () => {
  const forms = (s) => [s, encodeURIComponent(s), Buffer.from(s).toString("base64"), Buffer.from(s).toString("hex"), JSON.stringify(s).slice(1, -1), btoa ? btoa(unescape(encodeURIComponent(s))) : s];
  const hasPw = (hay) => forms(PASSWORD).some((f) => String(hay).includes(f));
  test("full flow (5xx, lost response, then 200): password only in the POST body; nowhere else", async () => {
    script.push({ res: res(500, contract.responses[500]) }, { throw: new TypeError("Network request failed") }, { res: res(200, contract.responses[200]) });
    mount(); fill();
    await press("delete-account-submit"); await press("delete-account-submit"); await press("delete-account-submit");
    expect(posts()).toHaveLength(3);
    for (const c of fetchLog) {
      expect([c.method, c.url, hasPw(c.url)]).toEqual([c.method, c.url, false]);
      expect(hasPw(JSON.stringify(c.headers))).toBe(false);
      if (c.method === "POST") { expect(Object.keys(JSON.parse(c.body)).sort()).toEqual(["confirm", "password"]); expect(JSON.parse(c.body).password).toBe(PASSWORD); }
      else expect(c.body).toBeUndefined();
    }
    for (const p of posts()) expect(hasPw(keyOf(p))).toBe(false);
    expect(hasPw(JSON.stringify(logs.map((a) => a.map((x) => (x instanceof Error ? x.message + x.stack : x)))))).toBe(false);
    for (const fn of Object.values(Sentry)) if (fn && fn.mock) expect(hasPw(JSON.stringify(fn.mock.calls))).toBe(false);
    expect(hasPw(JSON.stringify(useAuthStore.getState()))).toBe(false);
    const keys = await AsyncStorage.getAllKeys();
    expect(hasPw(JSON.stringify(await AsyncStorage.multiGet(keys)))).toBe(false);
    expect(hasPw([...mockSecure.values()].join("|"))).toBe(false);
    expect(hasPw(allText())).toBe(false);
    expect(pwValue()).toBe(""); // cleared after success
  });
  test("failure paths (422, 429, 403, 409, 400, pre-flight) never echo the password to logs, Sentry or the screen", async () => {
    for (const r of [res(422, contract.responses[422]), res(429, contract.responses[429]), res(403, contract.responses[403]), res(409, contract.responses["409-last-admin"]), res(400, contract.responses[400])]) {
      script.push({ res: r });
      mount(); fill(); await press("delete-account-submit");
      act(() => tree.unmount()); tree = null;
    }
    expect(hasPw(JSON.stringify(logs))).toBe(false);
    for (const fn of Object.values(Sentry)) if (fn && fn.mock) expect(hasPw(JSON.stringify(fn.mock.calls))).toBe(false);
  });
  test("Idempotency-Key: random per attempt, 8-128 chars, shape prism-<time>-<random>, not derived from user id or email", async () => {
    const keys = [];
    for (let i = 0; i < 3; i++) {
      script.push({ res: res(422, contract.responses[422]) });
      mount(); fill(); await press("delete-account-submit");
      act(() => tree.unmount()); tree = null;
    }
    keys.push(...posts().map(keyOf));
    const shared = [];
    for (let i = 0; i < 300; i++) shared.push(clientMod.newIdempotencyKey());
    expect(new Set([...keys, ...shared]).size).toBe(keys.length + shared.length);
    const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
    const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");
    const idLocal = USER.email.split("@")[0];
    const needles = [USER.id, USER.id.toLowerCase(), USER.email, idLocal, USER.organization_id, Buffer.from(USER.id).toString("base64"), Buffer.from(USER.email).toString("base64"),
      Buffer.from(USER.id).toString("hex"), sha(USER.id).slice(0, 8), sha(USER.email).slice(0, 8), md5(USER.id).slice(0, 8), md5(USER.email).slice(0, 8), "8c1f2a77"];
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    for (const k of keys) {
      // S3: deletion keys are CSPRNG UUIDs, not the shared prism-<time>-<random> helper
      expect(k).toMatch(uuid);
      expect(k.length).toBeGreaterThanOrEqual(8); expect(k.length).toBeLessThanOrEqual(128);
      for (const n of needles) expect([k, n, k.toLowerCase().includes(String(n).toLowerCase())]).toEqual([k, n, false]);
    }
    for (const k of shared) {
      expect(k).toMatch(/^prism-[0-9a-z]+-[0-9a-z]{8,16}$/);
      expect(k.length).toBeGreaterThanOrEqual(8); expect(k.length).toBeLessThanOrEqual(128);
      for (const n of needles) expect([k, n, k.toLowerCase().includes(String(n).toLowerCase())]).toEqual([k, n, false]);
    }
    // the same user gets different keys every time (not a stable function of the user)
    expect(new Set(posts().map(keyOf)).size).toBe(3);
  });
  test("Sentry scrubber redacts a password field if one ever reached an event or breadcrumb", () => {
    const crash = require("../../src/utils/crashReporting");
    expect(crash.isSensitiveKey("password")).toBe(true);
    const ev = crash.scrubEvent({ message: "x", request: { url: "https://api.example.invalid/v1/me/account-deletion", data: { password: PASSWORD, confirm: "DELETE" } }, extra: { password: PASSWORD, body: JSON.stringify({ password: PASSWORD }) } });
    expect(hasPw(JSON.stringify(ev))).toBe(false);
    const bc = crash.scrubBreadcrumb({ category: "fetch", data: { url: "https://api.example.invalid/v1/me/account-deletion", body: JSON.stringify({ password: PASSWORD, confirm: "DELETE" }), request_body: { password: PASSWORD } } });
    expect(hasPw(JSON.stringify(bc))).toBe(false);
  });
});
