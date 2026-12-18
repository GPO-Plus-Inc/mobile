jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-image", () => {
  const React = require("react");
  return { Image: (p) => React.createElement("ExpoImage", p) };
});
jest.mock("lucide-react-native", () => new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
import React from "react";
import renderer, { act } from "react-test-renderer";
import { createV1Api, normalizeError, adaptJob } from "../src/api/v1";
import { classify, createOperation, processQueue } from "../__fixtures__/ownedQueue";
import { parseOrgTimezone } from "../src/api/session";
import { validatePhoto } from "../src/utils/uploadRules";
import MissingImage, { hasImageUrl } from "../src/components/MissingImage";
import { PhotoSection } from "../src/components/JobDetail/PhotoSection";
import { SignatureSection } from "../src/components/JobDetail/SignatureSection";
import { ServiceReportViewer } from "../src/components/JobDetail/ServiceReportViewer";
import { InvoiceViewer } from "../src/components/JobDetail/InvoiceViewer";

function fakeApi(responder = () => ({ json: {} })) {
  const calls = [];
  const request = async (p, init = {}) => {
    calls.push({ path: p, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : undefined });
    const { status = 200, json = {} } = responder(p, init) || {};
    return { ok: status < 300, status, headers: { get: () => null }, text: async () => JSON.stringify(json) };
  };
  return { api: createV1Api(request), calls };
}

describe("v1.2.2 HEIC and integration errors", () => {
  it("HEIC/HEIF are not allowed photo types", () => {
    expect(validatePhoto({ size: 10, contentType: "image/heic" })).toBeTruthy();
    expect(validatePhoto({ size: 10, contentType: "image/heif" })).toBeTruthy();
    expect(validatePhoto({ size: 10, contentType: "image/jpeg" })).toBeNull();
  });
  it("409 NOT_CONFIGURED / NOT_CONNECTED are non-retryable with the message; 502 retries", async () => {
    expect(classify({ ok: false, status: 409 })).toBe("drop");
    expect(classify({ ok: false, status: 502 })).toBe("retry");
    const { api } = fakeApi(() => ({ status: 409, json: { error: { code: "NOT_CONFIGURED", message: "Email is not set up for this organization." } } }));
    const r = await api.call("/v1/send-document", { method: "POST", body: {} });
    expect(r.data.error).toBe("Email is not set up for this organization.");
    expect(r.data.errorCode).toBe("NOT_CONFIGURED");
    const op = createOperation({ type: "activity_log", data: { jobId: "j1", activityType: "note", description: "d" } }, 1e6);
    const run = async (status, code) => {
      const { api: a } = fakeApi(() => ({ status, json: { error: { code, message: "m" } } }));
      return processQueue({ ops: [op], api: a, deps: { now: () => 1e6 } });
    };
    expect((await run(409, "NOT_CONNECTED")).dropped).toHaveLength(1);
    expect((await run(502, "UPSTREAM_ERROR")).remaining).toHaveLength(1);
  });
});

describe("v1.2.3 413/415 by purpose", () => {
  it.each([
    [413, "Signatures must be 1 MB or smaller."],
    [415, "Signatures must be PNG."],
    [413, "Photos must be 15 MB or smaller."],
    [415, "Use a JPEG, PNG, or WebP image."],
  ])("presign %i shows the server text: %s", async (status, message) => {
    const { api } = fakeApi(() => ({ status, json: { error: { code: "X", message } } }));
    const up = await api.uploadJobFile("j1", { blob: { size: 10 }, contentType: "image/png", purpose: "signature" }, jest.fn());
    // r3: a refused presign now carries its HTTP status (signature sync M-3).
    expect(up).toEqual({ ok: false, status, error: message });
    expect(classify({ ok: false, status })).toBe("drop");
  });
  it("Attachment.exif_stripped passes through getJob", async () => {
    const { api } = fakeApi(() => ({ json: { id: "j1", attachments: [{ id: "a", file_url: "u", exif_stripped: true }] } }));
    const r = await api.getJob("j1");
    expect(r.data.attachments[0].exif_stripped).toBe(true);
  });
});

describe("v1.2.4 time state and time entries", () => {
  it.each(["NOT_CLOCKED_IN", "ALREADY_ON_BREAK", "NOT_ON_LUNCH", "NOT_ON_BREAK", "TIME_ENTRY_CONFLICT"])("lunch/break 409 %s shows the message and is dropped", async (code) => {
    const { api } = fakeApi(() => ({ status: 409, json: { error: { code, message: `msg ${code}` }, success: false, code, message: "top" } }));
    for (const action of ["start_lunch", "end_lunch", "start_break", "end_break"]) {
      const r = await api.workAction(action);
      expect(r.status).toBe(409);
      expect(r.data.error).toBe(`msg ${code}`);
      expect(r.data.errorCode).toBe(code);
      expect(classify(r)).toBe("drop");
    }
  });
  it("time-entries reads build the routes", async () => {
    const { api, calls } = fakeApi(() => ({ json: { timezone: "America/Los_Angeles", entries: [], days: [] } }));
    await api.getJobTimeEntries("j 1");
    await api.getJobTimeEntries("j1", { from: "2026-11-15", to: "2026-11-21" });
    await api.getUserTimeEntries("u1", { from: "2026-11-15" });
    expect(calls.map((c) => c.path)).toEqual([
      "/v1/jobs/j%201/time-entries",
      "/v1/jobs/j1/time-entries?from=2026-11-15&to=2026-11-21",
      "/v1/users/u1/time-entries?from=2026-11-15",
    ]);
  });
  it("organization.timezone defaults to Los Angeles when unset or invalid", () => {
    expect(parseOrgTimezone({ organization: { timezone: "America/New_York" } })).toBe("America/New_York");
    expect(parseOrgTimezone({ organization: {} })).toBe("America/Los_Angeles");
    expect(parseOrgTimezone({ organization: { timezone: "Not/AZone" } })).toBe("America/Los_Angeles");
  });
});

describe("v1.2.5 getJob superset", () => {
  const superset = {
    id: "j1", title: "T", status: "in_progress", status_label: "In Progress", priority: "High", job_type: "service",
    scheduled_start: "2026-11-21T10:00:00Z", actual_start: null, actual_end: null, description: "", notes: "",
    address: "1 A St", city: "LV", state: "NV", account: { id: "a1", name: "Acme", contacts: [] },
    service_location: { id: "s1", location_name: "Main", address: "1 A St", city: "LV", state: "NV", notes: "gate" },
    proof: { photo_count: 1, missing: ["signature"], ready_to_complete: false },
    checklist: [{ id: "c1", type: "task", title: "x", required: true, is_completed: false }],
    line_items: [], attachments: [{ id: "a", file_url: null, file_type: "image", caption: "", purpose: "before" }],
    signature: { id: "s", signature_url: null, signer_name: "P", signed_at: "2026-11-21T11:00:00Z" },
    activity: [], timeline: [{ id: "e1", type: "status", at: "x", actor: { id: "u", name: "N" }, data: {} }], timeline_complete: false,
    client: { id: "a1", name: "Acme" }, assigned_technician: { id: "u", name: "N" },
  };
  it("maps the base fields, keeps extras, tolerates null actual_start and null urls", async () => {
    const { api } = fakeApi(() => ({ json: superset }));
    const r = await api.getJob("j1");
    expect(r.data.job.status).toBe("in_progress");
    expect(r.data.job.actual_start).toBeNull();
    expect(r.data.job.client_name).toBe("Acme");
    expect(r.data.job.access_notes).toBe("gate");
    expect(r.data.timeline).toHaveLength(1);
    expect(r.data.timelineComplete).toBe(false);
    expect(r.data.statusLabel).toBe("In Progress");
    expect(r.data.lineItems).toEqual([]);
    expect(r.data.checklist.items[0].completed).toBe(false);
    expect(r.data.attachments[0].file_url).toBeNull();
    expect(r.data.signatures[0].signature_url).toBeNull();
  });
  it("an older job without extras or actual_start still adapts", () => {
    const j = adaptJob({ id: "j", status: "pending", scheduled_start: "x" });
    expect(j.actual_start).toBeNull();
    expect(j.client_name).toBeNull();
  });
});

describe("v1.2.6 error envelope", () => {
  const env = { error: { code: "INVALID_REQUEST", message: "Unknown field: junk", details: [{ code: "unknown_field", path: "junk" }] }, success: false };
  it("parses the envelope and ignores the repeated top-level fields", () => {
    const n = normalizeError(env);
    expect(n.error).toBe("Unknown field: junk");
    expect(n.errorCode).toBe("INVALID_REQUEST");
    expect(n.errorDetails).toEqual([{ code: "unknown_field", path: "junk" }]);
  });
  it("still understands a string error and the older {success:false,message,errors}", () => {
    expect(normalizeError({ error: "boom" }).error).toBe("boom");
    const old = normalizeError({ success: false, message: "Bad body", errors: [{ path: "a" }] });
    expect(old.error).toBe("Bad body");
    expect(old.errorDetails).toEqual([{ path: "a" }]);
  });
  it("a 400 through the client surfaces the message and is a non-retryable drop", async () => {
    const { api } = fakeApi(() => ({ status: 400, json: env }));
    const r = await api.call("/v1/location", { method: "POST", body: {} });
    expect(r.data.error).toBe("Unknown field: junk");
    expect(classify(r)).toBe("drop");
  });
  it("create responses without storage_key are fine; the presign key is what is sent", async () => {
    const { api, calls } = fakeApi((p) =>
      p.endsWith("/uploads")
        ? { status: 201, json: { upload_url: "https://s/p", method: "PUT", headers: {}, file_url: "https://s/f.png", storage_key: "org/k.png", expires_in: 300 } }
        : { status: 201, json: { id: "s1", signature_url: "https://s/f.png", signer_name: "P", signed_at: "t" } },
    );
    const up = await api.uploadJobFile("j1", { blob: { size: 5 }, contentType: "image/png", purpose: "signature" }, async () => ({ ok: true, status: 200 }));
    const res = await api.createSignature("j1", { storage_key: up.storageKey, signer_name: "P" });
    expect(res.ok).toBe(true);
    expect(res.data.storage_key).toBeUndefined();
    expect(calls.at(-1).body).toEqual({ storage_key: "org/k.png", signer_name: "P" });
  });
});

describe("null file_url / signature_url placeholders", () => {
  const find = (tree, id) => tree.root.findAll((n) => n.props?.testID === id && typeof n.type === "string");
  const images = (tree) => tree.root.findAll((n) => n.type === "ExpoImage");
  const render = (el) => { let t; act(() => { t = renderer.create(el); }); return t; };
  it("hasImageUrl", () => {
    expect([null, undefined, "", "  "].map(hasImageUrl)).toEqual([false, false, false, false]);
    expect(hasImageUrl("https://x/y.jpg")).toBe(true);
    expect(render(<MissingImage testID="m" />).toJSON()).toBeTruthy();
  });
  it("photos grid shows a placeholder for a null file_url and an Image for a good one", () => {
    const t = render(<PhotoSection beforePhotos={[{ id: "1", file_url: null }, { id: "2", file_url: "https://x/a.jpg" }]} afterPhotos={[]} takePicture={() => {}} uploadingPhoto={false} />);
    expect(find(t, "photo-missing")).toHaveLength(1);
    expect(images(t)).toHaveLength(1);
  });
  it("SignatureSection notes an unavailable signature image", () => {
    const t = render(<SignatureSection signatures={[{ id: "s", signer_name: "P", signed_at: "2026-11-21T11:00:00Z", signature_url: null }]} onGetSignature={() => {}} />);
    expect(find(t, "signature-missing").length).toBeGreaterThan(0);
  });
  it.each([
    ["ServiceReportViewer", (sig) => <ServiceReportViewer visible onClose={() => {}} serviceReport={{ id: "r", created_at: "2026-11-21T10:00:00Z", signatures: [sig], line_items: [], items: [] }} companyInfo={{}} />],
    ["InvoiceViewer", (sig) => <InvoiceViewer visible onClose={() => {}} invoice={{ id: "i", created_at: "2026-11-21T10:00:00Z", signatures: [sig], line_items: [], items: [], status: "draft" }} companyInfo={{}} />],
  ])("%s does not crash on a null signature_url and shows no Image", (_n, make) => {
    const sig = { id: "s", signer_name: "P", signed_at: "2026-11-21T11:00:00Z", signature_url: null };
    const t = render(make(sig));
    expect(images(t)).toHaveLength(0);
    expect(t.root.findAll((n) => n.props?.accessibilityLabel === "Signature image unavailable").length).toBeGreaterThan(0);
    const ok = render(make({ ...sig, signature_url: "https://x/s.png" }));
    expect(images(ok)).toHaveLength(1);
  });
});
