// Security F2: queued ops are bound to {user_id, org_id}; replay drops anything else.
import {
  createOperation,
  processQueue,
  ownerFromProfile,
  ownerMatches,
  OWNER_MISMATCH,
} from "../src/api/offlineQueue";

const A = { user_id: "uA", org_id: "org1" };
const B = { user_id: "uB", org_id: "org1" };
const A_OTHER_ORG = { user_id: "uA", org_id: "org2" };

const deps = { now: () => 1e6, readBlob: async () => ({ size: 10 }), put: async () => ({ ok: true, status: 200 }) };
const mkApi = () => ({
  postLocationBatch: jest.fn(async () => ({ ok: true, status: 200, data: {} })),
  timerAction: jest.fn(async () => ({ ok: true, status: 200, data: {} })),
});
const loc = (owner) => createOperation({ type: "location_update", data: { latitude: 1, longitude: 2, jobId: "j1" } }, 1e6, owner);

let warn;
beforeEach(() => { warn = jest.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => warn.mockRestore());

describe("owner helpers", () => {
  test("ownerFromProfile reads /v1/me and owner shapes; needs a user id", () => {
    expect(ownerFromProfile({ id: 7, organizationId: "o" })).toEqual({ user_id: "7", org_id: "o" });
    expect(ownerFromProfile({ id: "u", organization_id: "o" })).toEqual({ user_id: "u", org_id: "o" });
    expect(ownerFromProfile({ user_id: "u", org_id: "o" })).toEqual({ user_id: "u", org_id: "o" });
    expect(ownerFromProfile({ id: "u" })).toEqual({ user_id: "u", org_id: null });
    for (const bad of [null, undefined, {}, { id: "" }, { organizationId: "o" }, "x", 5]) expect(ownerFromProfile(bad)).toBeNull();
  });
  test("ownerMatches needs both user and org equal", () => {
    expect(ownerMatches(A, A)).toBe(true);
    expect(ownerMatches(A, B)).toBe(false);
    expect(ownerMatches(A, A_OTHER_ORG)).toBe(false);
    expect(ownerMatches(null, A)).toBe(false);
    expect(ownerMatches(A, null)).toBe(false);
    expect(ownerMatches(undefined, undefined)).toBe(false);
  });
});

describe("createOperation binds the owner", () => {
  test("stamps {user_id, org_id}; no owner given means null; callers cannot forge it", () => {
    expect(loc(A).owner).toEqual(A);
    expect(createOperation({ type: "x" }).owner).toBeNull();
    const forged = createOperation({ type: "location_update", data: {}, owner: B }, 1e6, A);
    expect(forged.owner).toEqual(A);
    const forged2 = createOperation({ type: "location_update", data: {}, owner: B }, 1e6);
    expect(forged2.owner).toBeNull();
  });
});

describe("processQueue replay ownership", () => {
  test("replays the current user's ops", async () => {
    const api = mkApi();
    const r = await processQueue({ ops: [loc(A)], api, deps, session: A });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(r.done).toHaveLength(1);
    expect(r.dropped).toHaveLength(0);
  });
  test("user A's ops are dropped, never sent, under user B", async () => {
    const api = mkApi();
    const r = await processQueue({ ops: [loc(A), loc(A)], api, deps, session: B });
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(r.remaining).toEqual([]);
    expect(r.dropped.map((d) => d.reason)).toEqual([OWNER_MISMATCH, OWNER_MISMATCH]);
  });
  test("same user, different org: dropped", async () => {
    const api = mkApi();
    const r = await processQueue({ ops: [loc(A)], api, deps, session: A_OTHER_ORG });
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(r.dropped).toHaveLength(1);
  });
  test("ops with no owner (queued before this change) are treated as mismatched and dropped", async () => {
    const api = mkApi();
    const legacy = { id: "old", type: "location_update", data: { latitude: 1, longitude: 2, jobId: "j1" }, idempotencyKey: "k-legacy-0001" };
    const r = await processQueue({ ops: [legacy, loc(null)], api, deps, session: A });
    expect(api.postLocationBatch).not.toHaveBeenCalled();
    expect(r.dropped.every((d) => d.reason === OWNER_MISMATCH)).toBe(true);
    expect(r.dropped).toHaveLength(2);
  });
  test("a mixed queue replays only the matching ops", async () => {
    const api = mkApi();
    const mine = loc(B);
    const r = await processQueue({ ops: [loc(A), mine, loc(null)], api, deps, session: B });
    expect(api.postLocationBatch).toHaveBeenCalledTimes(1);
    expect(r.done.map((d) => d.op.id)).toEqual([mine.id]);
    expect(r.dropped).toHaveLength(2);
  });
  test("no session (or one without a user id): nothing is sent or dropped, the queue is held", async () => {
    const api = mkApi();
    const ops = [loc(A)];
    for (const session of [null, undefined, {}, { org_id: "org1" }]) {
      const r = await processQueue({ ops, api, deps, session });
      expect(r.held).toBe(true);
      expect(r.remaining).toHaveLength(1);
      expect(r.dropped).toHaveLength(0);
    }
    expect(api.postLocationBatch).not.toHaveBeenCalled();
  });
  test("the drop is logged without ids or data", async () => {
    await processQueue({ ops: [loc(A)], api: mkApi(), deps, session: B });
    const msg = warn.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(msg).toMatch(/dropped 1 queued op/);
    expect(msg).not.toMatch(/uA|uB|org1|latitude|j1/);
  });
});
