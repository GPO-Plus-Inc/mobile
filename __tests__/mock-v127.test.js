// Opt-in: MOCK_URL=http://127.0.0.1:4010 npx jest __tests__/mock-v127.test.js
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import { createApiClient } from "../src/api/client";
import { createV1Api, describeFailure, adaptDocuments } from "../src/api/v1";
import { openDocumentPdf } from "../src/utils/openPdf";

const MOCK = process.env.MOCK_URL;
const run = MOCK ? describe : describe.skip;
const code = (n) => ({ headers: { Prefer: `code=${n}` } });


const ex = (n, c) => ({ headers: { Prefer: c ? `code=${c}, example=${n}` : `example=${n}` } });
run("v1.2.7 against the mock (locks overridden on)", () => {
  it("smoke", async () => {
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
    const rep = await api.listServiceReports(job);
    out.reports = [rep.status, adaptDocuments({ documents: rep.data.reports }, "report")];
    const inv = await api.listInvoices(job);
    out.invoices = [inv.status, adaptDocuments({ documents: inv.data.invoices }, "invoice")];
    const pdfUrl = (rep.data.reports[0] || {}).pdf_url;
    if (pdfUrl) { const h = await fetch(pdfUrl, { method: "HEAD" }); out.pdfHeadNoBearer = h.status; }
    const opened = [];
    out.openPdf = await openDocumentPdf({ kind: "service-report", id: (rep.data.reports[0] || {}).id, list: () => api.listServiceReports(job), open: async (u) => opened.push(u), probe: async (u) => (await fetch(u, { method: "HEAD" })).status });
    out.openedCount = opened.length;
    const nw1 = await api.notifyOnWay(job, { template_key: "running_late", estimated_arrival: new Date(Date.now() + 20 * 60000).toISOString() }); out.notifyBody = [nw1.status];
    const nw0 = await api.notifyOnWay(job); out.notifyNoBody = [nw0.status];
    const nwBad = await api.call(`/v1/jobs/${job}/notify-on-way`, { method: "POST", body: { template_key: "arrived" } }); out.notifyBadTemplate = [nwBad.status, nwBad.data.error, nwBad.data.errorDetails];
    const nwExtra = await api.call(`/v1/jobs/${job}/notify-on-way`, { method: "POST", body: { message: "hi" } }); out.notifyUnknown = [nwExtra.status, nwExtra.data.errorDetails];
    const sms = await api.call("/v1/send-document", { method: "POST", body: { documentId: "d", channel: "sms" } }); out.sendSms = [sms.status, sms.data.error, sms.data.errorDetails];
    out.errors = {};
    for (const [name, fn] of [
      ["send409_idem", () => api.sendDocument({ documentId: "d" }, code(409))],
      ["send_not_configured", () => api.sendDocument({ documentId: "d" }, ex("integration_not_configured", 409))],
      ["send_not_connected", () => api.sendDocument({ documentId: "d" }, ex("integration_not_connected", 409))],
      ["send502", () => api.sendDocument({ documentId: "d" }, code(502))],
      ["notify_not_configured", () => api.notifyOnWay(job, {}, ex("integration_not_configured", 409))],
      ["notify_not_connected", () => api.notifyOnWay(job, {}, ex("integration_not_connected", 409))],
      ["notify502", () => api.notifyOnWay(job, {}, code(502))],
      ["time_conflict", () => api.call("/v1/break/start", { method: "POST", ...ex("time_entry_conflict", 409) })],
    ]) { const r = await fn(); out.errors[name] = [r.status, r.data.errorCode, r.data.error, describeFailure(r, "x")]; }
    const org = await api.getOrganization(); out.orgTimezone = org.data.timezone;
    const j = await api.getJob(job); out.job = { job_type: j.data.job?.job_type, planogram_id: j.data.job?.planogram_id };
    const pl = await api.getJobPlanogram(job); out.planogram = [pl.status, pl.data.planogram_id, (pl.data.cells || []).map((c) => [c.cell_id, c.status])];
    const nu = await api.call(`/v1/jobs/${job}`, ex("null_url")); out.jobNullUrl = [nu.status, { photos: (nu.data.photos || nu.data.attachments || []).map((a) => a.file_url), sigs: (nu.data.signatures || []).map((a) => a.signature_url) }];
    const at = await api.call(`/v1/jobs/${job}/attachments`, ex("null_url")); out.attachmentsNullUrl = [at.status, JSON.stringify(at.data).slice(0, 300)];
    console.log("v1.2.7 smoke", JSON.stringify(out, null, 1));
    expect(rep.ok && inv.ok && pl.ok && org.ok).toBe(true);
  });
});
