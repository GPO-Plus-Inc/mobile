// #48 r3, Security L-2 (send-service-report-48-review.md): the legacy dev-only DocumentShareModal
// (EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES=1) is limited to Admin / Dispatch Manager, shows fixed strings keyed on
// status / error code (never the server's text) and never logs the recipient. Not to be confused with QA's L-2
// (SEND_DOCUMENT_ENABLED unchanged), which send-document-r3.test.js covers.
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
import fs from "fs";
import path from "path";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import { v1, normalizeError } from "../src/api/v1";
import { SEND_DOCUMENT_MESSAGES as M } from "../src/utils/sendDocument";
import { DocumentShareModal } from "../src/components/JobDetail/DocumentShareModal";

const ENV = "EXPO_PUBLIC_ENABLE_MOCK_ONLY_ROUTES";
const LEAK = "leaky-person@example.com";
beforeEach(() => { process.env[ENV] = "1"; });
afterEach(() => { delete process.env[ENV]; jest.restoreAllMocks(); });

const render = (el) => { let t; act(() => { t = renderer.create(el); }); return t; };
const strs = (n) => (typeof n === "string" ? [n] : (n && n.children ? n.children.flatMap(strs) : []));
const pressable = (t, label) => t.root.findAll((n) => typeof n.props.onPress === "function" && strs(n).join("").includes(label))[0];
const el = (role, extra = {}) => <DocumentShareModal visible role={role} onClose={() => {}} documentType="invoice" document={{ id: "i1", invoice_number: "INV-1" }} jobId="j1" {...extra} />;
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

async function sendAs(role, answer, onDocumentShared = jest.fn()) {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
  const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
  const send = jest.spyOn(v1, "sendDocument").mockImplementation(answer);
  const t = render(el(role, { onDocumentShared }));
  act(() => { pressable(t, "Send via Email").props.onPress(); });
  const input = t.root.findAll((n) => typeof n.props.onChangeText === "function" && n.props.keyboardType === "email-address")[0];
  act(() => { input.props.onChangeText(LEAK); });
  await act(async () => { await pressable(t, "Send Invoice").props.onPress(); });
  const logged = [...errSpy.mock.calls, ...logSpy.mock.calls, ...warnSpy.mock.calls].map((c) => c.map(String).join(" ")).join("\n");
  return { alert, send, logged, onDocumentShared };
}

describe("Security L-2: legacy DocumentShareModal role gate", () => {
  test.each(["Admin", "Dispatch Manager"])("%s (may choose the recipient) still gets the dev-only dialog", (role) => {
    expect(JSON.stringify(render(el(role)).toJSON())).toMatch(/Send via Email/);
  });
  test.each(["Technician", "DSD Driver", "Sales Manager", "Billing Manager", "Office Dispatcher", "", undefined, null, "superuser"])(
    "%p gets nothing, even with the mock-routes flag on",
    (role) => { expect(render(el(role)).toJSON()).toBeNull(); },
  );
  test("still hidden for Admin without the mock-routes flag", () => {
    delete process.env[ENV];
    expect(render(el("Admin")).toJSON()).toBeNull();
  });
});

describe("Security L-2: fixed strings, no recipient in logs or callbacks", () => {
  test("a refusal shows the fixed string for its code, never the server's text, and logs nothing", async () => {
    const r = await sendAs("Admin", async () => ({ ok: false, status: 403, data: normalizeError({ success: false, error: { code: "FORBIDDEN", message: "server text " + LEAK } }) }));
    expect(r.send).toHaveBeenCalledTimes(1);
    const [title, msg] = r.alert.mock.calls[0];
    expect(title).toBe("Error");
    expect(msg).toBe(M.forbidden);
    expect(msg).not.toMatch(/server text|leaky/);
    expect(r.logged).toBe("");
    expect(r.onDocumentShared).not.toHaveBeenCalled();
  });
  test("a thrown error shows the generic fixed string and logs nothing", async () => {
    const r = await sendAs("Dispatch Manager", async () => { throw new Error("boom " + LEAK); });
    expect(r.alert.mock.calls[0][1]).toBe(M.server);
    expect(r.logged).toBe("");
  });
  test("success: onDocumentShared never receives the recipient; nothing is logged", async () => {
    const r = await sendAs("Admin", async () => ({ ok: true, status: 202, data: { success: true } }));
    expect(r.onDocumentShared).toHaveBeenCalledWith("invoice", "email", "INV-1");
    expect(JSON.stringify(r.onDocumentShared.mock.calls)).not.toMatch(/leaky|@/);
    expect(r.logged).toBe("");
  });
  test("source: no console calls in the modal; activity log and job screen never write the recipient", () => {
    const modal = read("src/components/JobDetail/DocumentShareModal.jsx");
    expect(modal).not.toMatch(/console\./);
    expect(modal).not.toMatch(/describeFailure\(|error\.message/);
    const log = read("src/hooks/useActivityLog.js");
    const share = log.slice(log.indexOf("const logDocumentShare"), log.indexOf("const logNotification"));
    expect(share).not.toMatch(/recipient/);
    const screen = read("src/app/(tabs)/job/[id].jsx");
    const h = screen.slice(screen.indexOf("const handleDocumentShared"), screen.indexOf("const handleNotificationSent"));
    expect(h).not.toMatch(/recipient/);
    expect(screen).toMatch(/mockOnlyRoutesEnabled\(\) && caps\.sendDocumentCustomAddress \? handleShareServiceReport/);
  });
});
