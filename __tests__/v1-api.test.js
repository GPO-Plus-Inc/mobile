jest.mock("expo-secure-store", () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: "WHEN_UNLOCKED_THIS_DEVICE_ONLY",
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
import {
  createV1Api,
  adaptJob,
  adaptTimeData,
  checklistBody,
  normalizeError,
} from "../src/api/v1";

function fakeRequest(responder) {
  const calls = [];
  const request = async (path, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, method: init.method || "GET", headers: init.headers || {}, body });
    const { status = 200, json = {} } = responder(path, init, body) || {};
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (status === 204 ? "" : JSON.stringify(json)),
    };
  };
  return { request, calls };
}

describe("v1 hooks wire format", () => {
  it("maps work-session actions to /v1 paths with Idempotency-Key", async () => {
    const { request, calls } = fakeRequest(() => ({ json: { isClockedIn: true } }));
    const api = createV1Api(request);
    const expected = {
      clock_in: "/v1/clock-in",
      clock_out: "/v1/clock-out",
      start_lunch: "/v1/lunch/start",
      end_lunch: "/v1/lunch/end",
      start_break: "/v1/break/start",
      end_break: "/v1/break/end",
    };
    for (const [action, path] of Object.entries(expected)) {
      await api.workAction(action);
      const call = calls.at(-1);
      expect(call.path).toBe(path);
      expect(call.method).toBe("POST");
      expect(call.headers["Idempotency-Key"]).toBeTruthy();
      expect(call.body).toBeUndefined();
    }
    await api.getWorkStatus();
    expect(calls.at(-1)).toMatchObject({ path: "/v1/work-sessions", method: "GET" });
    expect(calls.at(-1).headers["Idempotency-Key"]).toBeUndefined();
    expect(() => api.workAction("nope")).toThrow();
  });

  it("flattens the spec error object into data.error", async () => {
    const { request } = fakeRequest(() => ({
      status: 409,
      json: { error: { code: "ALREADY_CLOCKED_IN", message: "You are already clocked in." } },
    }));
    const r = await createV1Api(request).workAction("clock_in");
    expect(r.ok).toBe(false);
    expect(r.data.error).toBe("You are already clocked in.");
    expect(r.data.errorCode).toBe("ALREADY_CLOCKED_IN");
    expect(normalizeError({ error: "plain" })).toEqual({ error: "plain" });
  });

  it("lists assigned jobs with date, limit, offset, and adds legacy field aliases", async () => {
    const { request, calls } = fakeRequest(() => ({
      json: {
        jobs: [{ id: "j1", status: "assigned", job_type: "service", location_name: "Northwind", address: "1 Main", city: "LV", state: "NV" }],
        hasMore: true,
      },
    }));
    const r = await createV1Api(request).listJobs({ limit: 25, offset: 50, role: "technician" });
    expect(calls[0].path).toBe("/v1/jobs?date=today&limit=25&offset=50&role=technician");
    expect(r.data.hasMore).toBe(true);
    expect(r.data.jobs[0]).toMatchObject({ job_address: "1 Main", job_city: "LV", job_state: "NV", client_name: "Northwind" });
  });

  it("job detail yields job, checklist (completed alias), attachments, signatures", async () => {
    const { request } = fakeRequest(() => ({
      json: {
        id: "j1",
        title: "T",
        address: "1 Main",
        service_location: { zip: "89101", notes: "Gate 1234" },
        account: { id: "a1", name: "Northwind", contacts: [{ first_name: "Pat", last_name: "B", phone: "702", email: "p@x.co" }] },
        checklist: [{ id: "c1", type: "item", title: "Photo", required: true, is_completed: true }],
        attachments: [{ id: "p1" }],
        signature: { id: "s1" },
        time_entry: null,
        line_items: [],
      },
    }));
    const { data } = await createV1Api(request).getJob("j1");
    expect(data.job).toMatchObject({ client_name: "Northwind", client_phone: "702", job_zip: "89101", access_notes: "Gate 1234" });
    expect(data.checklist.items[0].completed).toBe(true);
    expect(data.signatures).toEqual([{ id: "s1" }]);
    expect(data.attachments).toHaveLength(1);
  });

  it("status in_progress uses PUT; completed uses POST /complete", async () => {
    const { request, calls } = fakeRequest(() => ({ json: { id: "j1" } }));
    const api = createV1Api(request);
    await api.updateJobStatus("j1", { status: "in_progress", actual_start: "2026-11-18T17:00:00Z", actual_end: null });
    expect(calls[0]).toMatchObject({ path: "/v1/jobs/j1", method: "PUT", body: { status: "in_progress", actual_start: "2026-11-18T17:00:00Z", actual_end: null } });
    await api.updateJobStatus("j1", { status: "completed", actual_end: "x" });
    expect(calls[1]).toMatchObject({ path: "/v1/jobs/j1/complete", method: "POST" });
    expect(calls[1].body).toBeUndefined();
    expect(calls[1].headers["Idempotency-Key"]).toBeTruthy();
  });

  it("surfaces PROOF_MISSING details on completion", async () => {
    const { request } = fakeRequest(() => ({
      status: 422,
      json: { error: { code: "PROOF_MISSING", message: "Required proof is missing.", details: [{ code: "PHOTO_REQUIRED", message: "Add a before photo." }] } },
    }));
    const r = await createV1Api(request).completeJob("j1");
    expect(r.data.errorCode).toBe("PROOF_MISSING");
    expect(r.data.errorDetails[0].code).toBe("PHOTO_REQUIRED");
  });

  it("timer: adapts entries, posts action/notes, reports success", async () => {
    const now = Date.parse("2026-11-18T18:00:00Z");
    const list = {
      entries: [
        { id: "e1", started_at: "2026-11-17T12:00:00Z", ended_at: "2026-11-17T22:30:00Z", duration_minutes: 630, notes: "", flags: ["over_10h"] },
        { id: "e2", started_at: "2026-11-18T17:00:00Z", ended_at: null, duration_minutes: null, notes: "", flags: [] },
      ],
      running: { id: "e2", started_at: "2026-11-18T17:00:00Z", ended_at: null },
    };
    const t = adaptTimeData(list, now);
    expect(t.isActive).toBe(true);
    expect(t.totalTime).toBe(630 * 60 + 3600);
    expect(t.flags).toEqual(["over_10h"]);

    const { request, calls } = fakeRequest(() => ({
      json: { id: "e2", started_at: "2026-11-18T17:00:00Z", ended_at: "2026-11-18T17:30:00Z", duration_minutes: 30, notes: "", flags: [] },
    }));
    const r = await createV1Api(request).timerAction("j1", "stop", "done");
    expect(calls[0]).toMatchObject({ path: "/v1/jobs/j1/time-tracking", method: "POST", body: { action: "stop", notes: "done" } });
    expect(r.data.success).toBe(true);
    expect(r.data.totalDuration).toBe(1800);
  });

  it("timer conflict returns success false and the message", async () => {
    const { request } = fakeRequest(() => ({
      status: 409,
      json: { error: { code: "TIME_ENTRY_ALREADY_RUNNING", message: "Stop the timer that is already running." } },
    }));
    const r = await createV1Api(request).timerAction("j1", "start");
    expect(r.data).toMatchObject({ success: false, error: "Stop the timer that is already running." });
  });

  it("checklist PUT sends spec fields only (is_completed, no completed)", () => {
    const body = checklistBody([{ id: "c1", type: "item", title: "T", required: true, completed: true, extra: 1 }]);
    expect(body).toEqual({ items: [{ id: "c1", type: "item", title: "T", required: true, is_completed: true }] });
  });

  it("photo upload: presign, PUT without bearer, confirm attachment", async () => {
    const { request, calls } = fakeRequest((path) => {
      if (path.endsWith("/uploads")) {
        return { status: 201, json: { upload_url: "https://store.example/put", method: "PUT", headers: { "content-type": "image/jpeg" }, file_url: "https://store.example/file.jpg", storage_key: "k", expires_in: 300 } };
      }
      return { status: 201, json: { id: "p1" } };
    });
    const api = createV1Api(request);
    const puts = [];
    const up = await api.uploadJobFile("j1", { blob: { size: 1234 }, contentType: "image/jpeg", purpose: "before" }, async (url, init) => {
      puts.push({ url, init });
      return { ok: true, status: 200 };
    });
    expect(up).toEqual({ ok: true, url: "https://store.example/file.jpg", storageKey: "k" });
    expect(calls[0].body).toEqual({ content_type: "image/jpeg", byte_size: 1234, purpose: "before" });
    expect(puts[0].url).toBe("https://store.example/put");
    expect(puts[0].init.headers.Authorization).toBeUndefined();
    await api.createAttachment("j1", { storage_key: up.storageKey, caption: "before photo", purpose: "before" });
    expect(calls[1]).toMatchObject({ path: "/v1/jobs/j1/attachments", body: { storage_key: "k", file_type: "image", caption: "before photo", purpose: "before" } });
  });

  it("upload stops when the presign is refused", async () => {
    const { request } = fakeRequest(() => ({ status: 413, json: { error: { code: "PAYLOAD_TOO_LARGE", message: "Photos must be 10 MB or smaller." } } }));
    const put = jest.fn();
    const up = await createV1Api(request).uploadJobFile("j1", { blob: { size: 5_000_000 }, contentType: "image/jpeg", purpose: "after" }, put);
    expect(up).toEqual({ ok: false, error: "Photos must be 10 MB or smaller." });
    expect(put).not.toHaveBeenCalled();
  });

  it("signature, line items, inventory routes", async () => {
    const { request, calls } = fakeRequest((path, init) => ({ status: init.method === "DELETE" ? 204 : 200, json: { line_items: [{ id: "l1", quantity: 2, unit_price: 1.5 }], found: undefined } }));
    const api = createV1Api(request);
    await api.createSignature("j1", { signature_url: "u", signer_name: "Pat" });
    expect(calls.at(-1)).toMatchObject({ path: "/v1/jobs/j1/signatures", body: { signature_url: "u", signer_name: "Pat" } });
    const li = await api.listLineItems("j1");
    expect(li.data.lineItems[0].total).toBe(3);
    await api.createLineItem("j1", { barcode: "012345678905", quantity: 1 });
    expect(calls.at(-1)).toMatchObject({ path: "/v1/jobs/j1/line-items", method: "POST", body: { barcode: "012345678905", quantity: 1 } });
    await api.createLineItemsBulk("j1", [{ inventoryItemId: "i1", quantity: 2 }]);
    expect(calls.at(-1)).toMatchObject({ path: "/v1/jobs/j1/line-items/bulk", body: { items: [{ inventoryItemId: "i1", quantity: 2 }] } });
    await api.updateLineItem("j1", { lineItemId: "l1", quantity: 3, description: "" });
    expect(calls.at(-1)).toMatchObject({ method: "PUT", body: { lineItemId: "l1", quantity: 3 } });
    const del = await api.deleteLineItem("j1", "l 1");
    expect(calls.at(-1).path).toBe("/v1/jobs/j1/line-items?lineItemId=l%201");
    expect(del.ok).toBe(true);
    await api.searchInventory("wat er");
    expect(calls.at(-1).path).toBe("/v1/inventory?search=wat%20er&limit=20");
  });

  it("barcode lookup: 200 is found, 404 is not found", async () => {
    let status = 200;
    const { request } = fakeRequest(() => status === 200 ? { json: { id: "i1", name: "Water" } } : { status: 404, json: { error: { code: "BARCODE_NOT_FOUND", message: "No inventory item has that barcode." } } });
    const api = createV1Api(request);
    expect((await api.lookupBarcode("012")).data).toEqual({ found: true, item: { id: "i1", name: "Water" } });
    status = 404;
    const nf = await api.lookupBarcode("999");
    expect(nf.status).toBe(404);
    expect(nf.data.found).toBe(false);
  });

  it("location drops null jobId and posts to /v1/location", async () => {
    const { request, calls } = fakeRequest(() => ({ status: 202, json: { accepted: 1 } }));
    await createV1Api(request).postLocation({ latitude: 1, longitude: 2, accuracy: 3, jobId: null, batteryMode: "balanced", timestamp: "t" });
    expect(calls[0]).toMatchObject({ path: "/v1/location", method: "POST", body: { latitude: 1, longitude: 2, accuracy: 3, batteryMode: "balanced", timestamp: "t" } });
    expect(calls[0].body.jobId).toBeUndefined();
  });

  it("adaptJob leaves unknown input alone", () => {
    expect(adaptJob(null)).toBeNull();
  });
});
