// Opt-in: MOCK_URL=http://127.0.0.1:4010 npx jest __tests__/mock-offline.test.js
// Runs the offline replay and the v1.1 shapes against the Prism contract mock.
jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import { createApiClient } from "../src/api/client";
import { createV1Api } from "../src/api/v1";
import { createOperation, processQueue } from "../__fixtures__/ownedQueue";

const MOCK = process.env.MOCK_URL;
const run = MOCK ? describe : describe.skip;

run("offline sync against the v1.1 mock", () => {
  it("replays every queued type, twice, with stable keys", async () => {
    const mem = {};
    const storage = {
      getAccessToken: async () => mem.a ?? null,
      getRefreshToken: async () => mem.r ?? null,
      saveTokenPair: async ({ accessToken, refreshToken }) => { mem.a = accessToken; mem.r = refreshToken; },
      wipe: async () => { delete mem.a; delete mem.r; },
      hasRefreshToken: async () => !!mem.r,
    };
    const client = createApiClient({ storage, getBaseUrl: () => MOCK, fetchImpl: (...a) => fetch(...a) });
    const session = await client.signIn({ email: "tech@example.com", password: "correct-horse-battery" });
    expect(session.profile.organizationId).toBeTruthy();
    const api = createV1Api((p, i) => client.request(p, i));
    const job = "64f0c0a1b2c3d4e5f6a7b810";

    const probe = await api.headMe();
    expect(probe.status).toBe(204);

    const ops = [
      createOperation({ type: "location_update", data: { latitude: 36.17, longitude: -115.14, accuracy: 12, jobId: job, batteryMode: "balanced", timestamp: new Date().toISOString() } }),
      createOperation({ type: "time_tracking", data: { jobId: job, action: "start", notes: "" } }),
      createOperation({ type: "activity_log", data: { jobId: job, activityType: "note", description: "Gate locked", metadata: {}, durationSeconds: 0, locationData: {} } }),
      createOperation({ type: "photo_upload", data: { jobId: job, uri: "file:///a.jpg", caption: "before photo", purpose: "before" } }),
      createOperation({ type: "signature_upload", data: { jobId: job, dataUrl: "data:image/png;base64,AA", signer_name: "Pat Buyer" } }),
      createOperation({ type: "api_call", endpoint: `/v1/jobs/${job}/service-report`, data: { note: "x" } }),
      createOperation({ type: "api_call", endpoint: `/v1/jobs/${job}/invoice`, data: {} }),
    ];
    const deps = {
      now: () => Date.now(),
      readBlob: async () => ({ size: 4096 }),
      put: async () => ({ ok: true, status: 200 }),
    };
    const first = await processQueue({ ops, api, deps });
    console.log("replay", JSON.stringify({ done: first.done.length, dropped: first.dropped.map((d) => [d.op.type, d.reason]), remaining: first.remaining.length }));
    expect(first.dropped).toEqual([]);
    expect(first.remaining).toEqual([]);
    expect(first.done).toHaveLength(ops.length);
    // Replaying the same items (same keys) is accepted again.
    const again = await processQueue({ ops, api, deps });
    expect(again.dropped).toEqual([]);

    // v1.1 shapes
    const stopNothing = await api.timerAction(job, "stop", "", { headers: { Prefer: "example=stop_nothing_open" } });
    expect(stopNothing.data).toMatchObject({ success: true, nothingToStop: true });
    const stopped = await api.timerAction(job, "stop", "", { headers: { Prefer: "example=stopped" } });
    expect(stopped.data).toMatchObject({ success: true, nothingToStop: false });
    expect(stopped.data.totalDuration).toBeGreaterThanOrEqual(0);

    const settings = await api.getUserSettings();
    expect(typeof settings.data.settings.showBreakHistory).toBe("boolean");
    expect((await api.patchUserSettings({ showBreakHistory: true })).ok).toBe(true);

    const act = await api.listActivity(job, { limit: 20, offset: 0 });
    expect(act.ok).toBe(true);
    expect(act.data.activities[0].timestamp_occurred).toBeTruthy();
    expect(typeof act.data.hasMore).toBe("boolean");

    const jobs = await api.listJobs({ limit: 25, offset: 0 });
    expect(jobs.data.jobs[0]).toHaveProperty("client_name");
    const bc = await api.lookupBarcode("012345678905");
    expect(bc.data.item).toHaveProperty("quantity_on_hand");
    console.log("job summary keys", Object.keys(jobs.data.jobs[0]).join(","), "qty", bc.data.item.quantity_on_hand);

    const me = await api.call("/v1/me");
    expect(me.data.organization_id).toBeTruthy();
    await client.logout();
  });
});
