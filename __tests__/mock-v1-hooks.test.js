// Opt-in: MOCK_URL=http://127.0.0.1:4010 npx jest __tests__/mock-v1-hooks.test.js
// Drives the v1 hook layer against the Prism contract mock (validates request bodies).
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

run("v1 hook layer against the mock", () => {
  it("walks the technician critical path", async () => {
    const mem = {};
    const storage = {
      getAccessToken: async () => mem.a ?? null,
      getRefreshToken: async () => mem.r ?? null,
      saveTokenPair: async ({ accessToken, refreshToken }) => { mem.a = accessToken; mem.r = refreshToken; },
      wipe: async () => { delete mem.a; delete mem.r; },
      hasRefreshToken: async () => !!mem.r,
    };
    const client = createApiClient({ storage, getBaseUrl: () => MOCK, fetchImpl: (...a) => fetch(...a) });
    await client.signIn({ email: "tech@example.com", password: "correct-horse-battery" });
    const api = createV1Api((p, i) => client.request(p, i));
    const out = {};
    const step = async (name, p, expectOk = true) => {
      const r = await p;
      out[name] = r.status;
      if (expectOk) expect({ name, status: r.status, err: r.data?.error }).toEqual({ name, status: expect.any(Number), err: undefined });
      expect(r.ok).toBe(expectOk);
      return r;
    };
    const ws = await step("work-sessions", api.getWorkStatus());
    expect(typeof ws.data.isClockedIn).toBe("boolean");
    for (const a of ["clock_in", "start_lunch", "end_lunch", "start_break", "end_break", "clock_out"]) {
      await step(a, api.workAction(a, a === "clock_in" ? { latitude: 36.17, longitude: -115.14, accuracy: 12 } : undefined));
    }
    const jobs = await step("jobs", api.listJobs({ limit: 25, offset: 0, role: "technician" }));
    expect(jobs.data.jobs[0].job_address).toBeTruthy();
    const id = jobs.data.jobs[0].id;
    const detail = await step("job", api.getJob(id));
    expect(detail.data.checklist.items.length).toBeGreaterThan(0);
    await step("job-in-progress", api.updateJobStatus(id, { status: "in_progress", actual_start: new Date().toISOString(), actual_end: null }));
    await step("time-get", api.getTimeTracking(id));
    for (const a of ["start", "pause", "stop"]) await step(`timer-${a}`, api.timerAction(id, a, ""));
    await step("checklist-get", api.getChecklist(id));
    await step("checklist-put", api.putChecklist(id, detail.data.checklist.items.map((i) => ({ ...i, completed: true }))));
    const up = await step("presign", api.presignUpload(id, { contentType: "image/jpeg", byteSize: 1000, purpose: "before" }));
    expect(up.data.upload_url).toBeTruthy();
    await step("attachment", api.createAttachment(id, { file_url: up.data.file_url, caption: "before photo", purpose: "before" }));
    await step("attachments-get", api.listAttachments(id));
    await step("signature", api.createSignature(id, { signature_url: up.data.file_url, signer_name: "Pat Buyer" }));
    await step("signatures-get", api.listSignatures(id));
    await step("line-items", api.listLineItems(id));
    await step("line-barcode", api.createLineItem(id, { barcode: "012345678905", quantity: 1 }));
    await step("line-bulk", api.createLineItemsBulk(id, [{ inventoryItemId: "64f0c0a1b2c3d4e5f6a7b860", quantity: 2, description: "Water" }]));
    await step("line-put", api.updateLineItem(id, { lineItemId: "64f0c0a1b2c3d4e5f6a7b850", quantity: 3, description: "" }));
    await step("line-delete", api.deleteLineItem(id, "64f0c0a1b2c3d4e5f6a7b850"));
    await step("inventory-search", api.searchInventory("water"));
    await step("barcode", api.lookupBarcode("012345678905"));
    await step("complete", api.completeJob(id));
    await step("location", api.postLocation({ latitude: 36.17, longitude: -115.14, accuracy: 12, jobId: id, batteryMode: "balanced", timestamp: new Date().toISOString() }));
    console.log("mock statuses", JSON.stringify(out));
    await client.logout();
  });
});
