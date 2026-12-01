// Opt-in: MOCK_URL=http://127.0.0.1:4010 npx jest __tests__/mock-remaining.test.js
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import { createApiClient } from "../src/api/client";
import { createV1Api, describeFailure } from "../src/api/v1";

const MOCK = process.env.MOCK_URL;
const run = MOCK ? describe : describe.skip;
const code = (n) => ({ headers: { Prefer: `code=${n}` } });

run("rewired calls against the v1.2.6 mock", () => {
  it("every rewired route answers with the documented shape", async () => {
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
    const rep = await api.listServiceReports(job); out.reports = [rep.status, rep.data.reports];
    const inv = await api.listInvoices(job); out.invoices = [inv.status, inv.data.invoices];
    const svc = await api.listServices(); out.services = [svc.status, (svc.data.services || []).length, Object.keys((svc.data.services || [])[0] || {})];
    const ns = await api.getNotificationSettings(); out.notifSettings = [ns.status, ns.data];
    const nw = await api.notifyOnWay(job); out.notifyOnWay = [nw.status, nw.data];
    const org = await api.getOrganization(); out.organization = [org.status, Object.keys(org.data)];
    const sd = await api.sendDocument({ documentId: "64f0c0a1b2c3d4e5f6a7b8c0", to: "pat@example.com" }); out.sendDocument = [sd.status, sd.data];
    const cl = await api.getClient("64f0c0a1b2c3d4e5f6a7b820"); out.client = [cl.status, Object.keys(cl.data)];
    const pg = await api.getPlanogram("64f0c0a1b2c3d4e5f6a7b8d0"); out.planogram = [pg.status, Object.keys(pg.data)];
    const pp = await api.getPlanogramProgress(job); out.progress = [pp.status, pp.data];
    const ps = await api.savePlanogramProgress(job, { planogramId: "64f0c0a1b2c3d4e5f6a7b8d0", completed: true }); out.saveProgress = [ps.status, ps.data];
    // strict body: unknown field is a 400 envelope
    const bad = await api.call("/v1/send-document", { method: "POST", body: { documentId: "d", channel: "sms" } }); out.sendDocumentSms = [bad.status, bad.data.error, bad.data.errorCode];
    const bad2 = await api.call("/v1/send-document", { method: "POST", body: { documentId: "d", channel: "email", method: "email" } }); out.sendDocumentExtra = [bad2.status, bad2.data.error];
    // error codes the mock can serve
    out.errors = {};
    for (const [name, fn, c] of [["send409", () => api.sendDocument({ documentId: "d" }, code(409)), 409], ["send502", () => api.sendDocument({ documentId: "d" }, code(502)), 502], ["notify409", () => api.notifyOnWay(job, code(409)), 409], ["notify502", () => api.notifyOnWay(job, code(502)), 502]]) {
      const r = await fn(); out.errors[name] = [r.status, r.data.errorCode, r.data.error, describeFailure(r, "x")];
    }
    console.log("remaining-rewire smoke", JSON.stringify(out, null, 1));
    expect(rep.ok && inv.ok && svc.ok && ns.ok && nw.ok && org.ok && sd.ok && cl.ok && pg.ok && pp.ok && ps.ok).toBe(true);
  });
});
