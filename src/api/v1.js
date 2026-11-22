// Technician /v1 endpoints (OpenAPI contract v1). Every call goes through the
// bearer-aware apiClient, so there is no cookie or `auth.token` path.
// Each function returns { ok, status, data }. Errors are normalized to
// data.error (message string), data.errorCode, data.errorDetails.
import { apiClient, isAuthRequiredError } from "./index";
import { newIdempotencyKey } from "./client";
import { putUpload } from "./uploadPut";
import {
  validatePhoto,
  validateSignature,
  normalizePhotoType,
} from "@/utils/uploadRules";

const WORK_ACTIONS = {
  clock_in: "/v1/clock-in",
  clock_out: "/v1/clock-out",
  start_lunch: "/v1/lunch/start",
  end_lunch: "/v1/lunch/end",
  start_break: "/v1/break/start",
  end_break: "/v1/break/end",
};

// Contract v1.2.1 rejects unknown request fields (400), so every body is built
// from the spec's field list only. Undefined/null values are dropped.
export const BODY_FIELDS = {
  workPoint: ["latitude", "longitude", "accuracy"],
  location: ["latitude", "longitude", "accuracy", "timestamp", "batteryMode", "jobId"],
  activity: ["activityType", "description", "metadata", "durationSeconds", "locationData"],
  lineItemCreate: ["barcode", "description", "inventoryItemId", "itemType", "quantity", "serviceId"],
  checklistItem: ["id", "type", "title", "required", "is_completed"],
};
export const CELL_ID_RE = /^r\d+c\d+$/;
export const CELL_STATUSES = ["pending", "done", "issue"];
export const MAX_CELL_NOTE = 500;

export function pickFields(obj, keys) {
  const out = {};
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null) out[k] = obj[k];
  }
  return out;
}

function dayRange(from, to) {
  const q = new URLSearchParams();
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  const str = q.toString();
  return str ? `?${str}` : "";
}

const jid = (id) => encodeURIComponent(String(id));

// details[].code: the mock says unknown_field, the real API still sends zod's
// unrecognized_keys until Security maps it. Accept both as "unknown_field".
// details[].path may be a string or a zod path array.
export function normalizeDetail(d) {
  if (!d || typeof d !== "object") return d;
  const code = d.code === "unrecognized_keys" ? "unknown_field" : d.code;
  const path = Array.isArray(d.path) ? d.path.join(".") : d.path;
  return { ...d, code, path };
}

// Error shapes: the single v1.2.6 envelope
// { error: { code, message, details: [{ code, path, message? }] } }
// (a top-level success:false / code / message may repeat it and is ignored), a
// plain string `error`, or the older { message, errors } body. Always yields
// data.error (message string), data.errorCode and data.errorDetails.
export function normalizeError(data) {
  if (!data || typeof data !== "object") return data;
  if (data.error && typeof data.error === "object") {
    return {
      ...data,
      error: data.error.message || data.error.code || "Request failed",
      errorCode: data.error.code,
      errorDetails: Array.isArray(data.error.details)
        ? data.error.details.map(normalizeDetail)
        : [],
    };
  }
  if (typeof data.error === "string") return data;
  if (data.success === false && typeof data.message === "string") {
    return {
      ...data,
      error: data.message,
      errorCode: data.code,
      errorDetails: Array.isArray(data.errors) ? data.errors : [],
    };
  }
  return data;
}

// Spec job summary/detail -> the field names the screens already read.
export function adaptJob(job) {
  if (!job || typeof job !== "object") return job;
  const loc = job.service_location || {};
  const account = job.account || {};
  const contact = (account.contacts || [])[0] || {};
  const contactName = [contact.first_name, contact.last_name]
    .filter(Boolean)
    .join(" ");
  return {
    ...job,
    // actual_start/actual_end are null on older jobs; keep them null, never undefined.
    // job_type is the stored value (service or delivery); never assume "service".
    job_type: job.job_type ?? null,
    planogram_id: job.planogram_id ?? null,
    actual_start: job.actual_start ?? null,
    actual_end: job.actual_end ?? null,
    job_address: job.job_address ?? job.address ?? loc.address ?? null,
    job_city: job.job_city ?? job.city ?? loc.city ?? null,
    job_state: job.job_state ?? job.state ?? loc.state ?? null,
    job_zip: job.job_zip ?? job.zip ?? loc.zip ?? null,
    client_id: job.client_id ?? account.id ?? loc.account_id ?? null,
    client_name:
      job.client_name ??
      account.name ??
      job.location_name ??
      loc.location_name ??
      null,
    client_phone: job.client_phone ?? contact.phone ?? null,
    client_email: job.client_email ?? contact.email ?? null,
    client_contact_name: contactName || null,
    access_notes: loc.notes ?? null,
  };
}

// Integration failures (v1.2.2): 409 NOT_CONFIGURED / NOT_CONNECTED are not
// retryable and show the server's message; 502 UPSTREAM_ERROR is retryable
// with a friendly message. Returns { message, retryable }.
export function describeFailure(result, what = "that") {
  const status = result?.status;
  const code = result?.data?.errorCode;
  const server = result?.data?.error;
  if (
    status === 409 &&
    /^(INTEGRATION_)?NOT_(CONFIGURED|CONNECTED)$/.test(String(code))
  ) {
    return { message: server || "This isn't set up yet.", retryable: false };
  }
  if (status === 502 || /^(INTEGRATION_)?UPSTREAM_ERROR$/.test(String(code))) {
    return {
      message: `We couldn't reach the service for ${what} right now. Please try again in a moment.`,
      retryable: true,
    };
  }
  if (status === 429 || status >= 500 || status === 0) {
    return { message: server || "Something went wrong. Please try again.", retryable: true };
  }
  return { message: server || "Request failed", retryable: false };
}

// v1.2.7 document list items: { id, status, number, created_at, total: {amount,currency}|null,
// pdf_url }. The old screens read report_number / invoice_number / created_at / total, so
// map to those. The id-derived number is only a fallback when `number` is null.
const shortId = (id) => String(id || "").slice(-6).toUpperCase();
export function adaptDocuments(list, kind) {
  return (list?.documents || []).map((d) => {
    const fallback = kind === "invoice" ? `INV-${shortId(d.id)}` : `SR-${shortId(d.id)}`;
    const number = d.number ?? fallback;
    const amount = d.total?.amount;
    return {
      ...d,
      ...(kind === "invoice"
        ? { invoice_number: number }
        : { report_number: number }),
      created_at: d.created_at ?? null,
      total: amount != null ? Number(amount) : null,
      currency: d.total?.currency ?? null,
      pdf_url: d.pdf_url ?? null,
    };
  });
}

export function adaptActivity(a) {
  if (!a || typeof a !== "object") return a;
  return {
    ...a,
    activity_type: a.activity_type ?? a.activityType,
    timestamp_occurred: a.timestamp_occurred ?? a.at,
    user_name: a.user_name ?? a.actor_name,
  };
}

export function adaptChecklist(checklist) {
  const items = (checklist?.items || []).map((item) => ({
    ...item,
    completed: !!item.is_completed,
  }));
  return { ...(checklist || {}), items };
}

export function checklistBody(items) {
  return {
    items: (items || []).map((item) => ({
      id: item.id,
      type: item.type,
      title: item.title,
      required: !!item.required,
      is_completed:
        item.completed !== undefined ? !!item.completed : !!item.is_completed,
    })),
  };
}

export function entrySeconds(entry, now = Date.now()) {
  if (!entry) return 0;
  if (entry.ended_at) {
    if (Number.isFinite(entry.duration_minutes))
      return entry.duration_minutes * 60;
    return Math.max(
      0,
      Math.floor(
        (Date.parse(entry.ended_at) - Date.parse(entry.started_at)) / 1000,
      ),
    );
  }
  return Math.max(0, Math.floor((now - Date.parse(entry.started_at)) / 1000));
}

// Spec { entries, running } -> the shape useTimeTracking already uses.
export function adaptTimeData(list, now = Date.now()) {
  const entries = list?.entries || [];
  const running = list?.running || entries.find((e) => !e.ended_at) || null;
  return {
    activeSession: running,
    allSessions: entries,
    totalTime: entries.reduce((sum, e) => sum + entrySeconds(e, now), 0),
    isActive: !!running,
    flags: entries.flatMap((e) => e.flags || []),
  };
}

// Retry-After as seconds (number or HTTP date), or null.
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (Number.isFinite(n)) return Math.max(0, n);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - now) / 1000)) : null;
}

export function createV1Api(
  request = (path, init) => apiClient.request(path, init),
) {
  async function call(
    path,
    {
      method = "GET",
      body,
      idempotent,
      idempotencyKey,
      timeout = 8000,
      headers = {},
    } = {},
  ) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const finalHeaders = { ...headers };
    const mutating = method !== "GET" && method !== "HEAD";
    if (body !== undefined) finalHeaders["Content-Type"] = "application/json";
    // A caller-supplied key (queued replays) is reused verbatim so a replay
    // cannot double-apply.
    if (idempotencyKey) finalHeaders["Idempotency-Key"] = idempotencyKey;
    else if (idempotent ?? mutating)
      finalHeaders["Idempotency-Key"] = newIdempotencyKey();
    try {
      const res = await request(path, {
        method,
        headers: finalHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const text = res.status === 204 ? "" : await res.text();
      let data;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      return {
        ok: res.ok,
        status: res.status,
        data: normalizeError(data),
        retryAfter: parseRetryAfter(res.headers?.get?.("Retry-After")),
      };
    } catch (error) {
      if (isAuthRequiredError(error)) {
        return {
          ok: false,
          status: 401,
          data: { error: "Sign in required", errorCode: "UNAUTHENTICATED" },
        };
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  const api = {
    call,

    // --- clock in/out, work-session status
    getWorkStatus: () => call("/v1/work-sessions"),
    workAction(action, point) {
      const path = WORK_ACTIONS[action];
      if (!path) throw new Error(`Unknown work action: ${action}`);
      const body = point ? pickFields(point, BODY_FIELDS.workPoint) : undefined;
      return call(path, {
        method: "POST",
        body: body && Object.keys(body).length ? body : undefined,
      });
    },

    // --- jobs
    async listJobs({ date = "today", limit = 25, offset = 0, role } = {}) {
      const q = new URLSearchParams({
        date,
        limit: String(limit),
        offset: String(offset),
      });
      if (role) q.set("role", role);
      const r = await call(`/v1/jobs?${q}`);
      if (r.ok)
        r.data = {
          ...r.data,
          jobs: (r.data.jobs || []).map(adaptJob),
          hasMore: !!r.data.hasMore,
        };
      return r;
    },
    async getJob(id) {
      const r = await call(`/v1/jobs/${jid(id)}`);
      if (!r.ok) return r;
      const d = r.data;
      return {
        ...r,
        data: {
          job: adaptJob(d),
          checklist: adaptChecklist({ items: d.checklist || [] }),
          attachments: d.attachments || [],
          signatures: d.signature ? [d.signature] : [],
          timeEntry: d.time_entry || null,
          lineItems: d.line_items || [],
          proof: d.proof || null,
          // v1.2.4/1.2.5 optional extras (web fields); absent on older servers.
          timeline: d.timeline || [],
          timelineComplete: d.timeline_complete ?? null,
          statusLabel: d.status_label ?? null,
        },
      };
    },
    completeJob: (id) =>
      call(`/v1/jobs/${jid(id)}/complete`, { method: "POST" }),
    // `completed` goes to /complete so server-side proof checks cannot be skipped.
    updateJobStatus(id, { status, actual_start, actual_end, notes }) {
      if (status === "completed") return api.completeJob(id);
      const body = { status };
      if (actual_start !== undefined) body.actual_start = actual_start;
      if (actual_end !== undefined) body.actual_end = actual_end;
      if (notes !== undefined) body.notes = notes;
      return call(`/v1/jobs/${jid(id)}`, { method: "PUT", body });
    },

    // --- proof of work
    async getTimeTracking(jobId) {
      const r = await call(`/v1/jobs/${jid(jobId)}/time-tracking`);
      if (r.ok) r.data = adaptTimeData(r.data);
      return r;
    },
    // v1.1: stop with nothing open is 200 { stopped: false } (success, no
    // alert); a real stop is { stopped: true, ...entry }.
    async timerAction(jobId, action, notes = "", opts = {}) {
      const r = await call(`/v1/jobs/${jid(jobId)}/time-tracking`, {
        method: "POST",
        body: { action, ...(notes ? { notes } : {}) },
        ...opts,
      });
      return {
        ...r,
        data: r.ok
          ? {
              ...r.data,
              success: true,
              nothingToStop: r.data.stopped === false,
              totalDuration:
                r.data.stopped === false ? 0 : entrySeconds(r.data),
            }
          : { ...r.data, success: false },
      };
    },
    async getChecklist(jobId) {
      const r = await call(`/v1/jobs/${jid(jobId)}/checklist`);
      if (r.ok) r.data = adaptChecklist(r.data);
      return r;
    },
    async putChecklist(jobId, items) {
      const r = await call(`/v1/jobs/${jid(jobId)}/checklist`, {
        method: "PUT",
        body: checklistBody(items),
      });
      if (r.ok) r.data = adaptChecklist(r.data);
      return r;
    },
    listAttachments: (jobId) => call(`/v1/jobs/${jid(jobId)}/attachments`),
    // v1.2: send storage_key from the presign grant (file_url is still accepted).
    createAttachment: (
      jobId,
      { storage_key, file_url, caption, purpose },
      opts = {},
    ) =>
      call(`/v1/jobs/${jid(jobId)}/attachments`, {
        ...opts,
        method: "POST",
        body: {
          ...(storage_key ? { storage_key } : { file_url }),
          file_type: "image",
          ...(caption ? { caption } : {}),
          ...(purpose ? { purpose } : {}),
        },
      }),
    listSignatures: (jobId) => call(`/v1/jobs/${jid(jobId)}/signatures`),
    // v1.2: storage_key replaces signature_url; signer_name is optional; kind is
    // job_completion (default) or proof_of_delivery.
    createSignature: (
      jobId,
      { storage_key, signature_url, signer_name, kind },
      opts = {},
    ) =>
      call(`/v1/jobs/${jid(jobId)}/signatures`, {
        method: "POST",
        body: {
          ...(storage_key ? { storage_key } : { signature_url }),
          ...(signer_name ? { signer_name } : {}),
          ...(kind ? { kind } : {}),
        },
        ...opts,
      }),
    // v1.2 read-only helpers for the DSD delivery flow (no UI yet).
    getProof: (jobId) => call(`/v1/jobs/${jid(jobId)}/proof`),
    listDeliveryLines: (jobId) =>
      call(`/v1/jobs/${jid(jobId)}/delivery-lines`),
    presignUpload: (jobId, { contentType, byteSize, purpose }, opts = {}) =>
      call(`/v1/jobs/${jid(jobId)}/uploads`, {
        ...opts,
        method: "POST",
        body: { content_type: contentType, byte_size: byteSize, purpose },
      }),

    // Presign -> PUT bytes to the grant (no bearer) -> caller confirms with createAttachment/createSignature.
    async uploadJobFile(
      jobId,
      { blob, contentType, purpose },
      putImpl = putUpload,
    ) {
      // Reject locally before any request (v1.2 limits).
      const bad =
        purpose === "signature"
          ? validateSignature({ size: blob.size, contentType })
          : validatePhoto({ size: blob.size, contentType });
      if (bad) return { ok: false, error: bad };
      if (purpose !== "signature") contentType = normalizePhotoType(contentType);
      const grant = await api.presignUpload(jobId, {
        contentType,
        byteSize: blob.size,
        purpose,
      });
      if (!grant.ok)
        return { ok: false, error: grant.data.error || "Upload was refused" };
      const {
        upload_url,
        method = "PUT",
        headers = {},
        file_url,
        storage_key,
      } = grant.data;
      const put = await putImpl(upload_url, { method, headers, body: blob });
      if (!put.ok) {
        // Show the server's message (for example "Signatures must be PNG.").
        let message;
        try {
          const j = JSON.parse(await put.text());
          message = j?.error?.message || (typeof j?.error === "string" ? j.error : undefined);
        } catch {}
        return {
          ok: false,
          status: put.status,
          error: message || `Upload failed [${put.status}]`,
        };
      }
      return { ok: true, url: file_url, storageKey: storage_key };
    },

    // --- time entries (v1.2.4). from/to are org-local days (max 31, default last 7).
    getJobTimeEntries: (jobId, { from, to } = {}) =>
      call(`/v1/jobs/${jid(jobId)}/time-entries${dayRange(from, to)}`),
    getUserTimeEntries: (userId, { from, to } = {}) =>
      call(`/v1/users/${jid(userId)}/time-entries${dayRange(from, to)}`),

    // --- GPS (accepted only while clocked in; 409 NOT_CLOCKED_IN otherwise)
    postLocation(point, opts = {}) {
      const body = pickFields(point, BODY_FIELDS.location);
      return call("/v1/location", { method: "POST", body, ...opts });
    },
    postLocationBatch: (points, opts = {}) =>
      call("/v1/location-batches", {
        method: "POST",
        body: {
          points: (points || []).map((p) => pickFields(p, BODY_FIELDS.location)),
        },
        ...opts,
      }),

    // --- activity log (spec page { activities, total }; aliases keep
    // ActivityTimeline working)
    async listActivity(jobId, { limit = 20, offset = 0 } = {}) {
      const r = await call(
        `/v1/jobs/${jid(jobId)}/activity-log?limit=${limit}&offset=${offset}`,
      );
      if (r.ok) {
        const activities = (r.data.activities || []).map(adaptActivity);
        const total = Number.isFinite(r.data.total)
          ? r.data.total
          : offset + activities.length;
        r.data = {
          activities,
          totalCount: total,
          hasMore: offset + activities.length < total,
        };
      }
      return r;
    },
    async createActivity(jobId, body, opts = {}) {
      const r = await call(`/v1/jobs/${jid(jobId)}/activity-log`, {
        method: "POST",
        body: pickFields(body, BODY_FIELDS.activity),
        ...opts,
      });
      if (r.ok && r.data.activity) {
        r.data = { ...r.data, activity: adaptActivity(r.data.activity) };
      }
      return r;
    },

    // --- documents, services, notifications, branding, planograms (thin v1 reads)
    async listServiceReports(jobId) {
      const r = await call(`/v1/jobs/${jid(jobId)}/service-reports`);
      if (r.ok) r.data = { ...r.data, reports: adaptDocuments(r.data, "report") };
      return r;
    },
    async listInvoices(jobId) {
      const r = await call(`/v1/jobs/${jid(jobId)}/invoices`);
      if (r.ok) r.data = { ...r.data, invoices: adaptDocuments(r.data, "invoice") };
      return r;
    },
    listServices: () => call("/v1/services"),
    getNotificationSettings: () => call("/v1/admin/notifications"),
    // Optional strict snake_case body (v1.2.7). estimated_arrival: ISO 8601 with a zone,
    // in the future, within 24 h. template_key: on_my_way | running_late. Free text is
    // not supported.
    notifyOnWay(jobId, fields = {}, opts = {}) {
      const body = pickFields(fields, ["estimated_arrival", "template_key"]);
      return call(`/v1/jobs/${jid(jobId)}/notify-on-way`, {
        method: "POST",
        ...(Object.keys(body).length ? { body } : {}),
        ...opts,
      });
    },
    getOrganization: () => call("/v1/organization"),
    // channel is email only in v1; `to` is optional.
    sendDocument: ({ documentId, to }, opts = {}) =>
      call("/v1/send-document", {
        method: "POST",
        body: { documentId, channel: "email", ...(to ? { to } : {}) },
        ...opts,
      }),
    pdfPath: (kind, id) =>
      kind === "invoice"
        ? `/v1/invoices/${jid(id)}/pdf`
        : `/v1/service-reports/${jid(id)}/pdf`,
    getClient: (clientId) => call(`/v1/clients/${jid(clientId)}`),
    getPlanogram: (planogramId) =>
      call(`/v1/inventory/planograms/${jid(planogramId)}`),
    // v1.2.7 read-only grid for a job: { planogram_id, cells: [...] }. No write route yet.
    getJobPlanogram: (jobId) => call(`/v1/jobs/${jid(jobId)}/planogram`),
    // v1.2.8: set one cell. cellId is r<row>c<col>. Body is strict {status, note?}: leaving
    // note out keeps the earlier note. Idempotency-Key is required (missing key: 422).
    updatePlanogramCell(jobId, cellId, fields, opts = {}) {
      if (!CELL_ID_RE.test(String(cellId))) {
        return Promise.resolve({ ok: false, status: 422, data: { error: "Invalid cell." } });
      }
      return call(
        `/v1/jobs/${jid(jobId)}/planogram/cells/${encodeURIComponent(cellId)}`,
        { method: "PUT", body: pickFields(fields, ["status", "note"]), ...opts },
      );
    },
    getPlanogramProgress: (jobId) =>
      call(`/v1/jobs/${jid(jobId)}/planogram-progress`),

    // --- user settings, documents, connectivity
    getUserSettings: () => call("/v1/user/settings"),
    patchUserSettings: (settings, opts = {}) =>
      call("/v1/user/settings", {
        method: "PATCH",
        body: { settings },
        ...opts,
      }),
    // kind: "service-report" | "invoice"
    createDocument: (jobId, kind, note = "", opts = {}) =>
      call(`/v1/jobs/${jid(jobId)}/${kind}`, {
        method: "POST",
        body: note ? { note } : {},
        ...opts,
      }),
    headMe: (timeout = 5000) => call("/v1/me", { method: "HEAD", timeout }),

    // --- line items and inventory
    searchInventory: (search, limit = 20) =>
      call(`/v1/inventory?search=${encodeURIComponent(search)}&limit=${limit}`),
    async listLineItems(jobId) {
      const r = await call(`/v1/jobs/${jid(jobId)}/line-items`);
      if (r.ok) {
        r.data = {
          ...r.data,
          lineItems: (r.data.line_items || []).map((li) => ({
            ...li,
            total: (Number(li.quantity) || 0) * (Number(li.unit_price) || 0),
          })),
        };
      }
      return r;
    },
    createLineItem: (jobId, body) =>
      call(`/v1/jobs/${jid(jobId)}/line-items`, {
        method: "POST",
        body: pickFields(body, BODY_FIELDS.lineItemCreate),
      }),
    createLineItemsBulk: (jobId, items) =>
      call(`/v1/jobs/${jid(jobId)}/line-items/bulk`, {
        method: "POST",
        body: {
          items: (items || []).map((i) => pickFields(i, BODY_FIELDS.lineItemCreate)),
        },
      }),
    updateLineItem: (jobId, { lineItemId, quantity, description }) =>
      call(`/v1/jobs/${jid(jobId)}/line-items`, {
        method: "PUT",
        body: { lineItemId, quantity, ...(description ? { description } : {}) },
      }),
    deleteLineItem: (jobId, lineItemId) =>
      call(
        `/v1/jobs/${jid(jobId)}/line-items?lineItemId=${encodeURIComponent(lineItemId)}`,
        { method: "DELETE" },
      ),
    async lookupBarcode(barcode) {
      const r = await call(
        `/v1/inventory/barcode-lookup?barcode=${encodeURIComponent(barcode)}`,
      );
      return {
        ...r,
        data: r.ok
          ? { found: true, item: r.data }
          : { ...r.data, found: false },
      };
    },
  };
  return api;
}

export const v1 = createV1Api();
