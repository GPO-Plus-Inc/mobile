// Opt-in: MOCK_URL=http://127.0.0.1:4010 npx jest __tests__/mock-v126.test.js
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import { createApiClient } from "../src/api/client";
import { createV1Api } from "../src/api/v1";
import { classify } from "../src/api/offlineQueue";

const MOCK = process.env.MOCK_URL;
const run = MOCK ? describe : describe.skip;
const P = (example, code) => ({ headers: { Prefer: [code && `code=${code}`, example && `example=${example}`].filter(Boolean).join(", ") } });

run("v1.2.6 mock smoke", () => {
  it("covers the 1.2.2 - 1.2.6 behaviors", async () => {
    const mem = {};
    const storage = {
      getAccessToken: async () => mem.a ?? null, getRefreshToken: async () => mem.r ?? null,
      saveTokenPair: async ({ accessToken, refreshToken }) => { mem.a = accessToken; mem.r = refreshToken; },
      wipe: async () => { delete mem.a; delete mem.r; }, hasRefreshToken: async () => !!mem.r,
    };
    const client = createApiClient({ storage, getBaseUrl: () => MOCK, fetchImpl: (...a) => fetch(...a) });
    await client.signIn({ email: "tech@example.com", password: "correct-horse-battery" });
    const api = createV1Api((p, i) => client.request(p, i));
    const job = "64f0c0a1b2c3d4e5f6a7b810";
    const out = {};
    const pre = (purpose, contentType = "image/png") => ({ contentType, byteSize: 1000, purpose });

    // 413/415 texts, named and by purpose
    for (const [k, purpose, code, ex] of [
      ["sig413_byPurpose", "signature", 413], ["sig415_byPurpose", "signature", 415],
      ["photo413_byPurpose", "before", 413], ["photo415_byPurpose", "before", 415],
      ["signature_too_large", "signature", null, "signature_too_large"], ["signature_wrong_type", "signature", null, "signature_wrong_type"],
      ["photo_too_large", "before", null, "photo_too_large"], ["photo_wrong_type", "before", null, "photo_wrong_type"],
    ]) {
      const r = await api.presignUpload(job, pre(purpose), P(ex, code));
      out[k] = [r.status, r.data.error, classify(r)];
    }
    // strict 400 envelope
    const bad = await api.call("/v1/location", { method: "POST", body: { latitude: 1, longitude: 2, accuracy: 3, timestamp: new Date().toISOString(), junk: 1 } });
    out.strict400 = [bad.status, bad.data.error, bad.data.errorCode, bad.data.errorDetails, classify(bad)];
    // getJob superset
    const g = await api.getJob(job, P("superset"));
    const gj = await api.call(`/v1/jobs/${job}`, P("superset"));
    out.superset = { status: gj.status, statusVal: gj.data.status, line_items: gj.data.line_items, job_type: gj.data.job_type, actual_start: gj.data.actual_start, hasTimeline: Array.isArray(gj.data.timeline), statusLabel: gj.data.status_label };
    // time-state 409s
    out.time409 = {};
    for (const [ex, action] of [["not_clocked_in", "start_lunch"], ["already_on_break", "start_break"], ["not_on_lunch", "end_lunch"], ["not_on_break", "end_break"], ["time_entry_conflict", "start_break"]]) {
      const r = await api.call({ start_lunch: "/v1/lunch/start", end_lunch: "/v1/lunch/end", start_break: "/v1/break/start", end_break: "/v1/break/end" }[action], { method: "POST", ...P(ex, 409) });
      out.time409[ex] = [r.status, r.data.errorCode, r.data.error, classify(r)];
    }
    // time entries
    const te = await api.getJobTimeEntries(job);
    out.timeEntries = [te.status, te.data.timezone, Array.isArray(te.data.entries)];
    // signature create examples
    const s1 = await api.createSignature(job, { storage_key: "k", signer_name: "Pat" }, P("signature"));
    const s2 = await api.createSignature(job, { storage_key: "k", kind: "proof_of_delivery" }, P("signature_proof_of_delivery"));
    out.sigCreate = [s1.status, s1.data.storage_key === undefined, s2.status, s2.data.kind];
    // attachments list: null urls + exif_stripped
    const at = await api.listAttachments(job);
    out.attachments = [at.status, Object.keys((at.data.attachments || [])[0] || {})];
    console.log("v1.2.6 smoke", JSON.stringify(out, null, 1));
    expect(bad.status).toBe(400);
    expect(g.ok).toBe(true);
  });
});
