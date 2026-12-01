// Opt-in: MOCK_URL=http://127.0.0.1:4010 npx jest __tests__/mock-v128.test.js
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import { createApiClient } from "../src/api/client";
import { createV1Api } from "../src/api/v1";

const MOCK = process.env.MOCK_URL;
const run = MOCK ? describe : describe.skip;
const code = (n) => ({ headers: { Prefer: `code=${n}` } });



const ex = (n, c) => ({ headers: { Prefer: `code=${c}, example=${n}` } });
run("v1.2.8 planogram cell update against the mock", () => {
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
    const g = await api.getJobPlanogram(job); out.get = [g.status, (g.data.cells || []).map((c) => [c.cell_id, c.status, c.note])];
    const k = "smoke-key-12345678";
    const a = await api.updatePlanogramCell(job, "r0c0", { status: "done", note: "Restocked" }, { idempotencyKey: k }); out.put = [a.status, a.data];
    const b = await api.updatePlanogramCell(job, "r0c0", { status: "done", note: "Restocked" }, { idempotencyKey: k }); out.replaySameKey = [b.status, JSON.stringify(b.data) === JSON.stringify(a.data)];
    const noNote = await api.updatePlanogramCell(job, "r0c1", { status: "issue" }); out.noNote = [noNote.status];
    const c409 = await api.updatePlanogramCell(job, "r0c0", { status: "issue" }, { idempotencyKey: k, ...ex("idempotency_conflict", 409) }); out.conflict = [c409.status, c409.data.errorCode, c409.data.error];
    const done = await api.updatePlanogramCell(job, "r0c0", { status: "done" }, ex("job_completed", 409)); out.jobCompleted = [done.status, done.data.errorCode, done.data.error];
    const nf = await api.updatePlanogramCell(job, "r9c9", { status: "done" }, { headers: { Prefer: "code=404" } }); out.notFound = [nf.status, nf.data.error];
    const f403 = await api.updatePlanogramCell(job, "r0c0", { status: "done" }, { headers: { Prefer: "code=403" } }); out.forbidden = [f403.status, f403.data.error];
    const badStatus = await api.call(`/v1/jobs/${job}/planogram/cells/r0c0`, { method: "PUT", body: { status: "bogus" } }); out.badStatus = [badStatus.status, badStatus.data.errorDetails];
    const longNote = await api.call(`/v1/jobs/${job}/planogram/cells/r0c0`, { method: "PUT", body: { status: "done", note: "x".repeat(501) } }); out.noteTooLong = [longNote.status, longNote.data.errorDetails];
    const unk = await api.call(`/v1/jobs/${job}/planogram/cells/r0c0`, { method: "PUT", body: { status: "done", foo: 1 } }); out.unknownField = [unk.status, unk.data.errorDetails];
    const miss = await client.request(`/v1/jobs/${job}/planogram/cells/r0c0`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "done" }) }); out.rawNoKey = [miss.status];
    console.log("v1.2.8 smoke", JSON.stringify(out, null, 1));
    expect(a.ok && g.ok).toBe(true);
  });
});
