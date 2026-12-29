// Isolated network adapter for Driver Daily Vehicle Checklist & Vehicle Management.
// Aligned to /workspace/prism/handoff/dsd-vehicle-management/CONTRACT.md:
//   GET  /v1/dsd/vehicle-inspections/today
//   POST /v1/dsd/vehicle-inspections/uploads
//   POST /v1/dsd/vehicle-inspections
// Never surfaces raw server error messages; always maps status/code to fixed strings.
import { apiClient, isAuthRequiredError } from "./index";
import { newIdempotencyKey } from "./client";
import { putUpload } from "./uploadPut";
import { errorCodeOf } from "./errorCode";
import { convertToJpeg } from "@/utils/photoPrep";
import { validatePhoto, normalizePhotoType } from "@/utils/uploadRules";
import { reportRequestOutcome } from "@/utils/networkState";
import {
  VEHICLE_CHECKLIST_ERRORS,
  VEHICLE_CHECKLIST_LIMITS,
  VEHICLE_INSPECTION_PHASES,
  VEHICLE_INSPECTION_RESULTS,
  groupsForPhase,
} from "@/constants/vehicleChecklist";

const TIMEOUT_MS = 15000;
const SUBMISSION_ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export function newVehicleInspectionSubmissionId() {
  return newIdempotencyKey("vi");
}

export function vehicleInspectionErrorMessage({ status, errorCode, network } = {}) {
  if (network || status === 0) return VEHICLE_CHECKLIST_ERRORS.OFFLINE;
  const code = typeof errorCode === "string" ? errorCode.toUpperCase() : "";
  if (code === "VEHICLE_NOT_ASSIGNED") return VEHICLE_CHECKLIST_ERRORS.VEHICLE_NOT_ASSIGNED;
  if (code === "INSPECTION_ALREADY_SUBMITTED") {
    return VEHICLE_CHECKLIST_ERRORS.INSPECTION_ALREADY_SUBMITTED;
  }
  if (code === "IDEMPOTENCY_CONFLICT") return VEHICLE_CHECKLIST_ERRORS.IDEMPOTENCY_CONFLICT;
  if (code === "STORAGE_NOT_CONFIGURED") return VEHICLE_CHECKLIST_ERRORS.STORAGE_NOT_CONFIGURED;
  if (status === 404 || status === 503) return VEHICLE_CHECKLIST_ERRORS.NOT_AVAILABLE;
  if (status === 401 || status === 403) return VEHICLE_CHECKLIST_ERRORS.FORBIDDEN;
  if (status === 400 || status === 422) return VEHICLE_CHECKLIST_ERRORS.VALIDATION;
  return VEHICLE_CHECKLIST_ERRORS.GENERIC;
}

export function parseMileage(value) {
  if (typeof value === "number" && Number.isInteger(value)) {
    if (
      value >= VEHICLE_CHECKLIST_LIMITS.MIN_MILEAGE &&
      value <= VEHICLE_CHECKLIST_LIMITS.MAX_MILEAGE
    ) {
      return value;
    }
    return null;
  }
  const raw = String(value ?? "").replace(/,/g, "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const num = Number.parseInt(raw, 10);
  if (
    !Number.isSafeInteger(num) ||
    num < VEHICLE_CHECKLIST_LIMITS.MIN_MILEAGE ||
    num > VEHICLE_CHECKLIST_LIMITS.MAX_MILEAGE
  ) {
    return null;
  }
  return num;
}

export function validateVehicleInspectionDraft(draft, serverGroups) {
  const errors = [];
  if (!draft || typeof draft !== "object") {
    return { valid: false, errors: ["Draft is missing."] };
  }
  const phase = draft.phase;
  if (
    phase !== VEHICLE_INSPECTION_PHASES.START_OF_DAY &&
    phase !== VEHICLE_INSPECTION_PHASES.END_OF_DAY
  ) {
    errors.push("Select Start of Day or End of Day.");
  }
  if (!draft.vehicle_id) {
    errors.push("No assigned vehicle is selected.");
  }
  const mileage = parseMileage(draft.mileage);
  if (mileage === null) {
    errors.push("Enter a valid whole-number mileage (0 to 10,000,000).");
  }

  const requiredGroups = groupsForPhase(phase, serverGroups);
  const groupState = draft.groups || {};
  for (const g of requiredGroups) {
    const entry = groupState[g.key];
    if (
      !entry ||
      (entry.result !== VEHICLE_INSPECTION_RESULTS.PASS &&
        entry.result !== VEHICLE_INSPECTION_RESULTS.FAIL)
    ) {
      errors.push(`Mark Pass or Fail for Group ${g.number} (${g.label}).`);
      continue;
    }
    if (entry.result === VEHICLE_INSPECTION_RESULTS.FAIL) {
      const note = typeof entry.note === "string" ? entry.note.trim() : "";
      if (!note) {
        errors.push(`Add a defect note for Group ${g.number} (${g.label}).`);
      } else if (note.length > VEHICLE_CHECKLIST_LIMITS.MAX_FAIL_NOTE) {
        errors.push(
          `Defect note for Group ${g.number} must be ${VEHICLE_CHECKLIST_LIMITS.MAX_FAIL_NOTE} characters or fewer.`,
        );
      }
      const photos = Array.isArray(entry.photos) ? entry.photos : [];
      if (photos.length > VEHICLE_CHECKLIST_LIMITS.MAX_PHOTOS_PER_FAILED_GROUP) {
        errors.push(
          `Group ${g.number} can have at most ${VEHICLE_CHECKLIST_LIMITS.MAX_PHOTOS_PER_FAILED_GROUP} photos.`,
        );
      }
    }
  }

  const generalNotes = typeof draft.notes === "string" ? draft.notes.trim() : "";
  if (generalNotes.length > VEHICLE_CHECKLIST_LIMITS.MAX_GENERAL_NOTES) {
    errors.push(
      `General notes must be ${VEHICLE_CHECKLIST_LIMITS.MAX_GENERAL_NOTES} characters or fewer.`,
    );
  }

  const signOffName =
    typeof draft.sign_off_name === "string" ? draft.sign_off_name.trim() : "";
  if (!signOffName || signOffName.length > VEHICLE_CHECKLIST_LIMITS.MAX_SIGN_OFF_NAME) {
    errors.push("Enter your name to sign off.");
  }
  if (draft.sign_off_confirmed !== true) {
    errors.push("Confirm your inspection sign-off before submitting.");
  }

  return { valid: errors.length === 0, errors };
}

// Builds the strict POST /v1/dsd/vehicle-inspections body per CONTRACT.md.
export function buildVehicleInspectionBody(draft, serverGroups) {
  const mileage = parseMileage(draft.mileage);
  if (mileage === null) throw new Error("Invalid mileage");

  const submissionId =
    typeof draft.client_submission_id === "string" &&
    SUBMISSION_ID_RE.test(draft.client_submission_id)
      ? draft.client_submission_id
      : newVehicleInspectionSubmissionId();

  const occurredAt =
    typeof draft.occurred_at === "string" && draft.occurred_at
      ? draft.occurred_at
      : new Date().toISOString();

  const requiredGroups = groupsForPhase(draft.phase, serverGroups);
  const groupState = draft.groups || {};

  const groups = requiredGroups.map((g) => {
    const entry = groupState[g.key] || {};
    const result = entry.result;
    if (result === VEHICLE_INSPECTION_RESULTS.FAIL) {
      const note = String(entry.note || "").trim();
      const uploadedPhotos = (Array.isArray(entry.photos) ? entry.photos : [])
        .filter((p) => p && typeof p.storage_key === "string" && p.storage_key)
        .slice(0, VEHICLE_CHECKLIST_LIMITS.MAX_PHOTOS_PER_FAILED_GROUP)
        .map((p) => ({
          storage_key: p.storage_key,
          content_type: normalizePhotoType(p.content_type || "image/jpeg"),
          ...(p.filename ? { filename: String(p.filename).slice(0, 200) } : {}),
        }));
      return {
        key: g.key,
        result: VEHICLE_INSPECTION_RESULTS.FAIL,
        note,
        ...(uploadedPhotos.length > 0 ? { photos: uploadedPhotos } : {}),
      };
    }
    return {
      key: g.key,
      result: VEHICLE_INSPECTION_RESULTS.PASS,
    };
  });

  const generalNotes = typeof draft.notes === "string" ? draft.notes.trim() : "";
  const body = {
    client_submission_id: submissionId,
    vehicle_id: draft.vehicle_id,
    phase: draft.phase,
    occurred_at: occurredAt,
    mileage,
    groups,
    ...(generalNotes ? { notes: generalNotes } : {}),
    sign_off: {
      name: String(draft.sign_off_name || "").trim(),
      confirmed: true,
    },
  };
  return body;
}

export function createVehicleInspectionsApi(
  request = (path, init) => apiClient.request(path, init),
) {
  async function callJson(path, { method = "GET", body, timeout = TIMEOUT_MS } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    try {
      const res = await request(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      reportRequestOutcome(res.status);
      const text = res.status === 204 ? "" : await res.text();
      let json = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = {};
      }
      const code = errorCodeOf(json);
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          network: false,
          errorCode: code,
          error: vehicleInspectionErrorMessage({ status: res.status, errorCode: code }),
        };
      }
      return {
        ok: true,
        status: res.status,
        data: json?.data ?? json,
        upload: json?.upload,
        replayed: Boolean(json?.replayed),
      };
    } catch (err) {
      if (isAuthRequiredError(err)) {
        return {
          ok: false,
          status: 401,
          network: false,
          errorCode: "AUTH_REQUIRED",
          error: VEHICLE_CHECKLIST_ERRORS.FORBIDDEN,
        };
      }
      reportRequestOutcome(err);
      return {
        ok: false,
        status: 0,
        network: true,
        errorCode: "NETWORK_ERROR",
        error: VEHICLE_CHECKLIST_ERRORS.OFFLINE,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    getToday() {
      return callJson("/v1/dsd/vehicle-inspections/today", { method: "GET" });
    },

    // Lightweight reachability probe, used only while an inspection is waiting to send.
    checkConnection() {
      return callJson("/v1/me", { method: "HEAD", timeout: 5000 });
    },

    presignUpload({ vehicleId, contentType, byteSize }) {
      return callJson("/v1/dsd/vehicle-inspections/uploads", {
        method: "POST",
        body: {
          vehicle_id: vehicleId,
          content_type: normalizePhotoType(contentType || "image/jpeg"),
          byte_size: byteSize,
        },
      });
    },

    async uploadPhoto(
      { vehicleId, uri, filename },
      {
        convertImpl = convertToJpeg,
        putImpl = putUpload,
        fetchImpl = (...a) => fetch(...a),
      } = {},
    ) {
      // Security L-1: remember JPEG copies written for this upload and delete them when it ends.
      const copies = new Set();
      const photoFiles = () => require("@/utils/vehicleChecklistPhotoFiles");
      const converting = async (source, options = {}) => {
        if (convertImpl !== convertToJpeg) return convertImpl(source, options);
        const m = options.manipulator || require("expo-image-manipulator");
        const manipulator = {
          SaveFormat: m.SaveFormat,
          manipulateAsync: async (...args) => {
            const result = await m.manipulateAsync(...args);
            if (result?.uri && result.uri !== source) {
              copies.add(result.uri);
              await photoFiles().trackVehicleChecklistPhotoFiles([result.uri]);
            }
            return result;
          },
        };
        return convertToJpeg(source, { ...options, manipulator });
      };
      try {
        return await uploadPrepared.call(this);
      } finally {
        const stale = [...copies].filter((u) => u !== uri);
        if (stale.length > 0) {
          try {
            await photoFiles().deleteVehicleChecklistPhotoFiles(stale);
          } catch {
            // best-effort; sign-out cleanup deletes tracked files
          }
        }
      }

      async function uploadPrepared() {
      let prepared;
      try {
        prepared = await converting(uri, { fetchImpl });
        if (prepared?.uri && prepared.uri !== uri) {
          copies.add(prepared.uri);
          await photoFiles().trackVehicleChecklistPhotoFiles([prepared.uri]);
        }
      } catch {
        return {
          ok: false,
          status: 400,
          network: false,
          errorCode: "PHOTO_PREP_FAILED",
          error: VEHICLE_CHECKLIST_ERRORS.PHOTO_UPLOAD_FAILED,
        };
      }
      const contentType = normalizePhotoType(prepared.contentType || "image/jpeg");
      const bad = validatePhoto({ size: prepared.size, contentType });
      if (bad) {
        return {
          ok: false,
          status: 400,
          network: false,
          errorCode: "INVALID_PHOTO",
          error: VEHICLE_CHECKLIST_ERRORS.PHOTO_UPLOAD_FAILED,
        };
      }

      const presign = await this.presignUpload({
        vehicleId,
        contentType,
        byteSize: prepared.size,
      });
      if (!presign.ok) return presign;

      const grant = presign.upload || presign.data?.upload || presign.data || {};
      if (!grant.upload_url || !grant.storage_key) {
        return {
          ok: false,
          status: 500,
          network: false,
          errorCode: "INVALID_GRANT",
          error: VEHICLE_CHECKLIST_ERRORS.PHOTO_UPLOAD_FAILED,
        };
      }

      try {
        const blob = await (await fetchImpl(prepared.uri)).blob();
        const putRes = await putImpl(grant.upload_url, {
          method: grant.method || "PUT",
          headers: grant.headers || { "Content-Type": contentType },
          body: blob,
        });
        if (!putRes.ok) {
          return {
            ok: false,
            status: putRes.status || 500,
            network: false,
            errorCode: "UPLOAD_PUT_FAILED",
            error: VEHICLE_CHECKLIST_ERRORS.PHOTO_UPLOAD_FAILED,
          };
        }
        return {
          ok: true,
          status: 201,
          attachment: {
            storage_key: grant.storage_key,
            content_type: contentType,
            filename: filename || "vehicle-defect.jpg",
          },
        };
      } catch (err) {
        reportRequestOutcome(err);
        return {
          ok: false,
          status: 0,
          network: true,
          errorCode: "NETWORK_ERROR",
          error: VEHICLE_CHECKLIST_ERRORS.OFFLINE,
        };
      }
      }
    },

    submitInspection(body) {
      return callJson("/v1/dsd/vehicle-inspections", {
        method: "POST",
        body,
      });
    },
  };
}

export const vehicleInspectionsApi = createVehicleInspectionsApi();
export default vehicleInspectionsApi;
