jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));

import {
  createV1Api,
  checklistBody,
  adaptChecklist,
  adaptChecklistItem,
  isChecklistWriteConflict,
  checklistConflictMessage,
  putChecklistAndRecover,
} from "../src/api/v1";
import { checkChecklistComplete } from "../src/utils/jobStatusActions";
import {
  createOperation,
  processQueue,
  coalesceChecklistOps,
} from "../src/api/offlineQueue";

function fakeRequest(responder) {
  const calls = [];
  const request = async (path, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({
      path,
      method: init.method || "GET",
      headers: init.headers || {},
      body,
    });
    const { status = 200, json = {} } = responder(path, init, body, calls.length) || {};
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (status === 204 ? "" : JSON.stringify(json)),
    };
  };
  return { request, calls, api: createV1Api(request) };
}

const ITEM_TRUE = {
  id: "64f0c0a1b2c3d4e5f6a7b830",
  type: "item",
  title: "Take before photo",
  required: true,
  is_completed: false,
};
const PUT = "/v1/jobs/j1/checklist";
const isChecklistPut = (path) => /\/v1\/jobs\/[^/]+\/checklist$/.test(path);

describe("wf-6 v2 checklist: id and required round-trip", () => {
  it("echoes each item id exactly as received (_id alias becomes id)", () => {
    const body = checklistBody([
      { _id: "64f0c0a1b2c3d4e5f6a7b830", type: "item", title: "A", required: true, completed: false },
      { id: "64f0c0a1b2c3d4e5f6a7b831", type: "item", title: "B", required: false, completed: true },
    ]);
    expect(body.items.map((i) => i.id)).toEqual([
      "64f0c0a1b2c3d4e5f6a7b830",
      "64f0c0a1b2c3d4e5f6a7b831",
    ]);
    expect(body.items.every((i) => i._id === undefined)).toBe(true);
  });

  it("echoes a positional D6 id verbatim without assuming ObjectId format", () => {
    const positional = "ci0_deadbeef";
    const body = checklistBody([
      { id: positional, type: "item", title: "A", required: true, completed: false },
    ]);
    expect(body.items[0].id).toBe(positional);
  });

  it("echoes required exactly for true, false, and missing (no coercion)", () => {
    const body = checklistBody([
      { id: "a", type: "item", title: "req", required: true, completed: false },
      { id: "b", type: "item", title: "opt", required: false, completed: false },
      { id: "c", type: "item", title: "legacy", completed: true },
    ]);
    expect(body.items[0].required).toBe(true);
    expect(body.items[1].required).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(body.items[2], "required")).toBe(false);
  });

  it("does not coerce a missing or truthy-looking required flag", () => {
    const missing = checklistBody([{ id: "a", type: "item", title: "T", completed: false }]);
    expect(missing.items[0].required).toBeUndefined();

    const coercedWouldBeTrue = checklistBody([
      { id: "a", type: "item", title: "T", required: "yes", completed: false },
    ]);
    expect(Object.prototype.hasOwnProperty.call(coercedWouldBeTrue.items[0], "required")).toBe(false);

    const zero = checklistBody([{ id: "a", type: "item", title: "T", required: 0, completed: false }]);
    expect(Object.prototype.hasOwnProperty.call(zero.items[0], "required")).toBe(false);
  });

  it("never sends required:false on a new item (no id)", () => {
    const body = checklistBody([
      { type: "item", title: "Brand new", required: false, completed: false },
    ]);
    expect(body.items[0].id).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(body.items[0], "required")).toBe(false);
  });

  it("does send required:true on a new item if that is what was given", () => {
    const body = checklistBody([{ type: "item", title: "New required", required: true, completed: false }]);
    expect(body.items[0].required).toBe(true);
    expect(body.items[0].id).toBeUndefined();
  });

  it("adaptChecklist preserves id/_id, does not invent required, and maps both completion fields", () => {
    const adapted = adaptChecklist({
      items: [
        { _id: "a", type: "item", title: "Done", required: false, isCompleted: true },
        { id: "b", type: "item", title: "Open", is_completed: false },
        { id: "ci2_abcd1234", type: "item", title: "Positional", required: true, is_completed: true },
      ],
    });
    expect(adapted.items[0]).toMatchObject({
      _id: "a",
      id: "a",
      required: false,
      completed: true,
    });
    expect(adapted.items[1]).toMatchObject({ _id: "b", id: "b", completed: false });
    expect(Object.prototype.hasOwnProperty.call(adapted.items[1], "required")).toBe(false);
    expect(adapted.items[2].id).toBe("ci2_abcd1234");
    expect(adaptChecklistItem({ required: undefined, isCompleted: false }).required).toBeUndefined();
  });

  it("PUT /v1/jobs/:id/checklist sends items with id/is_completed and an Idempotency-Key", async () => {
    const { api, calls } = fakeRequest((path) => {
      expect(path).toBe(PUT);
      return {
        json: {
          items: [{ ...ITEM_TRUE, is_completed: true }],
        },
      };
    });
    const r = await api.putChecklist("j1", [
      { id: ITEM_TRUE.id, type: "item", title: ITEM_TRUE.title, required: true, completed: true },
    ]);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].body).toEqual({
      items: [
        {
          id: ITEM_TRUE.id,
          type: "item",
          title: ITEM_TRUE.title,
          required: true,
          is_completed: true,
        },
      ],
    });
    expect(calls[0].body.items[0].isCompleted).toBeUndefined();
    expect(calls[0].headers["Idempotency-Key"]).toBeTruthy();
    expect(r.ok).toBe(true);
    expect(r.data.items[0]).toMatchObject({
      id: ITEM_TRUE.id,
      completed: true,
      required: true,
    });
  });

  it("getJob adapts both an OpenAPI is_completed list and a job-document _id list", async () => {
    const { api } = fakeRequest(() => ({
      json: {
        id: "j1",
        checklist: [
          { _id: "a", type: "item", title: "A", required: false, isCompleted: true },
          { id: "ci1_abcd1234", type: "item", title: "B", is_completed: false },
        ],
      },
    }));
    const { data } = await api.getJob("j1");
    expect(data.checklist.items[0]).toMatchObject({ _id: "a", required: false, completed: true });
    expect(data.checklist.items[1]).toMatchObject({ id: "ci1_abcd1234", completed: false });
    expect(data.checklist.items[1].required).toBeUndefined();
  });
});

describe("wf-6 v2 checklist: optional and section items do not block completion", () => {
  it("skips required === false items and sections, and treats missing required as gating", () => {
    expect(checkChecklistComplete({ items: [] })).toBe(true);
    expect(
      checkChecklistComplete({
        items: [
          { type: "section", title: "Prep", required: false, completed: false },
          { type: "item", title: "Optional photo", required: false, completed: false },
          { type: "item", title: "Required sign", required: true, completed: true },
        ],
      }),
    ).toBe(true);
    expect(
      checkChecklistComplete({
        items: [
          { type: "item", title: "Optional", required: false, completed: false },
          { type: "item", title: "Required", required: true, completed: false },
        ],
      }),
    ).toBe(false);
    expect(
      checkChecklistComplete({
        items: [{ type: "item", title: "Legacy no flag", completed: false }],
      }),
    ).toBe(false);
    expect(
      checkChecklistComplete({
        items: [
          { type: "section", title: "Only a heading", required: false, completed: false },
          { type: "item", title: "All optional", required: false, completed: false },
        ],
      }),
    ).toBe(true);
    expect(
      checkChecklistComplete({
        items: [{ type: "item", title: "String false", required: "false", completed: false }],
      }),
    ).toBe(false);
  });

  it("treats re-completing an already completed job as success (API D7)", async () => {
    const { api, calls } = fakeRequest(() => ({
      status: 200,
      json: { id: "j1", status: "completed" },
    }));
    const r = await api.completeJob("j1");
    expect(calls[0]).toMatchObject({ path: "/v1/jobs/j1/complete", method: "POST" });
    expect(calls[0].headers["Idempotency-Key"]).toBeTruthy();
    expect(r.ok).toBe(true);
    expect(r.status).toBe(200);
  });
});

describe("wf-6 v2 checklist: 400 and 409 handling", () => {
  const immutable = {
    status: 400,
    json: {
      success: false,
      error: {
        code: "CHECKLIST_REQUIRED_IMMUTABLE",
        message: "Checklist item required flags can't be changed here",
        details: [{ index: 0, code: "required_immutable" }],
      },
    },
  };
  const jobConflict = {
    status: 409,
    json: {
      success: false,
      error: { code: "JOB_CONFLICT", message: "The job changed since it was read; reload and retry" },
    },
  };
  const checklistChanged = {
    status: 409,
    json: {
      success: false,
      error: { code: "CHECKLIST_CHANGED", message: "The checklist changed since it was read; reload and retry" },
    },
  };

  it("classifies CHECKLIST_REQUIRED_IMMUTABLE, JOB_CONFLICT and CHECKLIST_CHANGED as write conflicts", () => {
    expect(
      isChecklistWriteConflict({
        ok: false,
        status: 400,
        data: { errorCode: "CHECKLIST_REQUIRED_IMMUTABLE" },
      }),
    ).toBe(true);
    expect(
      isChecklistWriteConflict({ ok: false, status: 409, data: { errorCode: "JOB_CONFLICT" } }),
    ).toBe(true);
    expect(
      isChecklistWriteConflict({ ok: false, status: 409, data: { errorCode: "CHECKLIST_CHANGED" } }),
    ).toBe(true);
    expect(
      isChecklistWriteConflict({
        ok: false,
        status: 409,
        data: { errorCode: "COMPLETION_CONFLICT" },
      }),
    ).toBe(true);
    expect(
      isChecklistWriteConflict({ ok: false, status: 400, data: { errorCode: "INVALID_CHECKLIST" } }),
    ).toBe(false);
    expect(isChecklistWriteConflict({ ok: true, status: 200, data: {} })).toBe(false);
  });

  it("refetches the checklist on 400 CHECKLIST_REQUIRED_IMMUTABLE and does not retry the write", async () => {
    const { api, calls } = fakeRequest((path) => {
      if (isChecklistPut(path)) return immutable;
      return {
        json: {
          id: "j1",
          checklist: [{ ...ITEM_TRUE, required: true, is_completed: false }],
        },
      };
    });
    const { result, conflict: hit, refreshed } = await putChecklistAndRecover(api, "j1", [
      { ...ITEM_TRUE, required: false, completed: true },
    ]);
    expect(hit).toBe(true);
    expect(result.status).toBe(400);
    expect(result.data.errorCode).toBe("CHECKLIST_REQUIRED_IMMUTABLE");
    expect(result.data.errorDetails[0].code).toBe("required_immutable");
    expect(refreshed.ok).toBe(true);
    expect(refreshed.data.checklist.items[0].required).toBe(true);
    expect(calls.filter((c) => c.path === PUT)).toHaveLength(1);
    expect(calls.filter((c) => c.path === "/v1/jobs/j1")).toHaveLength(1);
    expect(checklistConflictMessage(result)).toMatch(/didn't match the server/i);
  });

  it("refetches the checklist on 409 JOB_CONFLICT and does not retry the write", async () => {
    const { api, calls } = fakeRequest((path) => {
      if (isChecklistPut(path)) return jobConflict;
      return {
        json: {
          id: "j1",
          checklist: [{ ...ITEM_TRUE, is_completed: true }],
        },
      };
    });
    const { result, conflict: hit, refreshed } = await putChecklistAndRecover(api, "j1", [
      { ...ITEM_TRUE, completed: false },
    ]);
    expect(hit).toBe(true);
    expect(result.status).toBe(409);
    expect(result.data.errorCode).toBe("JOB_CONFLICT");
    expect(refreshed.data.checklist.items[0].completed).toBe(true);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    expect(checklistConflictMessage(result)).toMatch(/changed since it was last loaded/i);
  });

  it("refetches the checklist on 409 CHECKLIST_CHANGED and does not retry the write", async () => {
    const { api, calls } = fakeRequest((path) => {
      if (isChecklistPut(path)) return checklistChanged;
      return {
        json: {
          id: "j1",
          checklist: [{ ...ITEM_TRUE, is_completed: true }],
        },
      };
    });
    const { result, conflict: hit, refreshed } = await putChecklistAndRecover(api, "j1", [
      { ...ITEM_TRUE, completed: false },
    ]);
    expect(hit).toBe(true);
    expect(result.status).toBe(409);
    expect(result.data.errorCode).toBe("CHECKLIST_CHANGED");
    expect(refreshed.data.checklist.items[0].completed).toBe(true);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    expect(checklistConflictMessage(result)).toMatch(/changed since it was last loaded/i);
  });
});

describe("wf-6 v2 checklist: offline replay drop", () => {
  let clock;
  const deps = { now: () => clock };

  it("replaces an earlier queued write for the same job with the later snapshot", () => {
    const first = createOperation(
      { type: "checklist_update", data: { jobId: "j1", items: [{ id: "a", completed: true }] } },
      1,
    );
    const second = createOperation(
      { type: "checklist_update", data: { jobId: "j1", items: [{ id: "a", completed: false }] } },
      2,
    );
    const other = createOperation(
      { type: "checklist_update", data: { jobId: "j2", items: [] } },
      3,
    );
    const out = coalesceChecklistOps(coalesceChecklistOps([first, other], second), second);
    expect(out.filter((op) => op.data.jobId === "j1")).toHaveLength(1);
    expect(out.find((op) => op.data.jobId === "j1").data.items[0].completed).toBe(false);
    expect(out.find((op) => op.data.jobId === "j2")).toBeTruthy();
  });

  it("drops a 409 CHECKLIST_CHANGED replay, refetches, logs no PII, and does not retry the write", async () => {
    clock = 1_000_000;
    const info = jest.spyOn(console, "info").mockImplementation(() => {});
    const { api, calls } = fakeRequest((path) => {
      if (isChecklistPut(path)) {
        return {
          status: 409,
          json: { success: false, error: { code: "CHECKLIST_CHANGED", message: "The checklist changed since it was read" } },
        };
      }
      return {
        json: {
          id: "j1",
          checklist: [{ id: "secret-item", title: "Customer SSN 123-45-6789", required: true, is_completed: true }],
        },
      };
    });
    const op = createOperation(
      {
        type: "checklist_update",
        data: {
          jobId: "j1",
          items: [{ id: "secret-item", title: "Customer SSN 123-45-6789", required: true, completed: false }],
        },
      },
      clock,
    );
    const out = await processQueue({ ops: [op], api, deps });
    expect(out.dropped).toHaveLength(1);
    expect(out.dropped[0].reason).toBe("CHECKLIST_CHANGED");
    expect(out.remaining).toHaveLength(0);
    expect(calls.filter((c) => c.path === PUT)).toHaveLength(1);
    expect(calls.filter((c) => c.path === "/v1/jobs/j1" && c.method === "GET")).toHaveLength(1);
    const logged = info.mock.calls.map((c) => JSON.stringify(c)).join(" ");
    expect(logged).toMatch(/checklist_update dropped/);
    expect(logged).toMatch(/CHECKLIST_CHANGED/);
    expect(logged).not.toMatch(/SSN/);
    expect(logged).not.toMatch(/Customer/);
    expect(logged).not.toMatch(/secret-item/);
    expect(logged).not.toMatch(/123-45-6789/);
    info.mockRestore();
  });

  it("reuses the queued Idempotency-Key on replay", async () => {
    clock = 1_000_000;
    const { api, calls } = fakeRequest(() => ({
      json: { items: [{ ...ITEM_TRUE, is_completed: true }] },
    }));
    const op = createOperation(
      { type: "checklist_update", data: { jobId: "j1", items: [{ ...ITEM_TRUE, completed: true }] } },
      clock,
    );
    const key = op.idempotencyKey;
    expect(key).toBeTruthy();
    const out = await processQueue({ ops: [op], api, deps });
    expect(out.done).toHaveLength(1);
    expect(calls.filter((c) => c.path === PUT)).toHaveLength(1);
    expect(calls[0].headers["Idempotency-Key"]).toBe(key);
  });

  it("drops a 400 CHECKLIST_REQUIRED_IMMUTABLE replay, refetches, and does not retry", async () => {
    clock = 1_000_000;
    const info = jest.spyOn(console, "info").mockImplementation(() => {});
    const { api, calls } = fakeRequest((path) => {
      if (isChecklistPut(path)) {
        return {
          status: 400,
          json: {
            success: false,
            error: {
              code: "CHECKLIST_REQUIRED_IMMUTABLE",
              message: "Checklist item required flags can't be changed here",
              details: [{ index: 0, code: "required_immutable" }],
            },
          },
        };
      }
      return { json: { id: "j1", checklist: [ITEM_TRUE] } };
    });
    const op = createOperation(
      { type: "checklist_update", data: { jobId: "j1", items: [{ ...ITEM_TRUE, required: false, completed: true }] } },
      clock,
    );
    const out = await processQueue({ ops: [op], api, deps });
    expect(out.dropped[0].reason).toBe("CHECKLIST_REQUIRED_IMMUTABLE");
    expect(out.remaining).toHaveLength(0);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
    const logged = info.mock.calls.map((c) => JSON.stringify(c)).join(" ");
    expect(logged).not.toMatch(/Take before photo/);
    info.mockRestore();
  });
});
