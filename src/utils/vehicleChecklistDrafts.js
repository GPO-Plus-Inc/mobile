// Owner-scoped offline draft & today-cache storage for Driver Daily Vehicle Checklist.
// Keeps OFFLINE_STATUS_QUEUE_ENABLED false and never puts DSD writes into the legacy offline queue.
// Every draft is bound to { user_id, org_id, origin } via currentOwner(), keeps photos local until
// submit, persists each storage_key + uploaded_at immediately after its upload succeeds (before
// submit), and reuses client_submission_id, occurred_at, and storage_keys across retries.
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { currentOwner } from "@/utils/sessionOwner";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import { getSessionEpoch } from "@/utils/sessionReset";
import {
  clearVehicleChecklistPhotoFiles,
  deleteVehicleChecklistPhotoFiles,
  draftPhotoUris,
  trackVehicleChecklistPhotoFiles,
} from "@/utils/vehicleChecklistPhotoFiles";
import {
  emitVehicleChecklistChange,
  endVehicleChecklistSession,
  getVehicleChecklistGeneration,
  onVehicleChecklistSessionEnd,
  vehicleChecklistOwnerKey,
} from "@/utils/vehicleChecklistEvents";

export {
  onVehicleChecklistChange,
  onVehicleChecklistSessionEnd,
  vehicleChecklistOwnerKey,
} from "@/utils/vehicleChecklistEvents";
import {
  buildVehicleInspectionBody,
  newVehicleInspectionSubmissionId,
  validateVehicleInspectionDraft,
  vehicleInspectionsApi,
} from "@/api/vehicleInspections";
import {
  VEHICLE_CHECKLIST_ERRORS,
  VEHICLE_INSPECTION_RESULTS,
} from "@/constants/vehicleChecklist";

export const VEHICLE_DRAFTS_STORAGE_KEY = "vehicleChecklist:drafts:v1";
export const VEHICLE_TODAY_CACHE_KEY = "vehicleChecklist:todayCache:v1";
// Server requires uploaded inspection photos to be attached within 24 hours.
export const PHOTO_ATTACH_WINDOW_MS = 24 * 60 * 60 * 1000;

function sameOwner(a, b) {
  if (!a || !b) return false;
  return (
    String(a.user_id || "") === String(b.user_id || "") &&
    String(a.org_id || "") === String(b.org_id || "") &&
    String(a.origin || "") === String(b.origin || "")
  );
}

function isStrictlyInsideAppDirs(uri, dirs) {
  if (typeof uri !== "string" || !uri.startsWith("file://")) return false;
  if (/(^|\/)\.\.(\/|$)/.test(uri) || /%2e%2e/i.test(uri)) return false;
  try {
    const decoded = decodeURIComponent(uri);
    if (decoded !== uri && /(^|\/)\.\.(\/|$)/.test(decoded)) return false;
  } catch {
    return false;
  }
  for (const root of dirs) {
    if (typeof root !== "string" || !root) continue;
    const norm = root.endsWith("/") ? root : `${root}/`;
    if (uri.startsWith(norm) && uri.length > norm.length) return true;
  }
  return false;
}

export function collectDraftPhotoUris(envelope, dirs) {
  const roots = (dirs || [FileSystem.cacheDirectory, FileSystem.documentDirectory]).filter(
    (d) => typeof d === "string" && d,
  );
  const uris = new Set();
  const drafts = envelope?.drafts && typeof envelope.drafts === "object" ? envelope.drafts : {};
  for (const draft of Object.values(drafts)) {
    const groups = draft?.groups && typeof draft.groups === "object" ? draft.groups : {};
    for (const entry of Object.values(groups)) {
      const photos = Array.isArray(entry?.photos) ? entry.photos : [];
      for (const p of photos) {
        const u = p?.localUri;
        if (isStrictlyInsideAppDirs(u, roots)) uris.add(u);
      }
    }
  }
  return [...uris];
}

function isPhotoUploadExpired(photo, nowMs) {
  if (!photo?.storage_key || !photo?.uploaded_at) return false;
  const ts = Date.parse(photo.uploaded_at);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts >= PHOTO_ATTACH_WINDOW_MS;
}

function hasExpiredLocalUploadedPhoto(draft, nowMs) {
  const groups = draft?.groups && typeof draft.groups === "object" ? draft.groups : {};
  for (const entry of Object.values(groups)) {
    if (entry?.result !== VEHICLE_INSPECTION_RESULTS.FAIL) continue;
    const photos = Array.isArray(entry.photos) ? entry.photos : [];
    for (const photo of photos) {
      if (photo?.localUri && isPhotoUploadExpired(photo, nowMs)) return true;
    }
  }
  return false;
}

function clearExpiredPhotoStorageKeys(draft, nowMs) {
  const groups = draft?.groups && typeof draft.groups === "object" ? draft.groups : {};
  const nextGroups = {};
  for (const [key, entry] of Object.entries(groups)) {
    if (entry?.result !== VEHICLE_INSPECTION_RESULTS.FAIL) {
      nextGroups[key] = entry;
      continue;
    }
    const photos = (Array.isArray(entry.photos) ? entry.photos : []).map((photo) => {
      if (photo?.localUri && isPhotoUploadExpired(photo, nowMs)) {
        const { storage_key, uploaded_at, ...rest } = photo;
        return rest;
      }
      return photo;
    });
    nextGroups[key] = { ...entry, photos };
  }
  return {
    ...draft,
    // New storage_keys will be attached, so mint a fresh client_submission_id while keeping occurred_at unchanged.
    client_submission_id: newVehicleInspectionSubmissionId(),
    groups: nextGroups,
  };
}

let storageChain = Promise.resolve();
const inFlight = new Map();
const sentSubmissions = new Set();

onVehicleChecklistSessionEnd(() => {
  inFlight.clear();
  sentSubmissions.clear();
});

function serial(fn) {
  const run = storageChain.then(fn, fn);
  storageChain = run.catch(() => {});
  return run;
}

function captureSession(owner, isActive) {
  return {
    owner,
    generation: getVehicleChecklistGeneration(),
    epoch: getSessionEpoch(),
    current: currentOwner(),
    isActive,
  };
}

function isSessionValid(ctx) {
  if (
    ctx.generation !== getVehicleChecklistGeneration() ||
    ctx.epoch !== getSessionEpoch() ||
    isLocalWipeInProgress()
  )
    return false;
  if (ctx.isActive && !ctx.isActive()) return false;
  if (
    ctx.current &&
    (!sameOwner(ctx.current, currentOwner()) ||
      !sameOwner(ctx.current, ctx.owner))
  ) {
    return false;
  }
  return true;
}

function assertSession(ctx) {
  if (ctx && !isSessionValid(ctx)) {
    const e = new Error("Vehicle checklist session ended");
    e.vehicleSessionEnded = true;
    throw e;
  }
}

const LEGACY_SIGNATURE_FIELDS = [
  "signed_drawn",
  "signature",
  "signatureData",
  "signature_data",
  "signatureUri",
];

function withoutLegacySignature(draft) {
  if (!draft || typeof draft !== "object") return draft;
  if (
    !LEGACY_SIGNATURE_FIELDS.some((k) =>
      Object.prototype.hasOwnProperty.call(draft, k),
    )
  )
    return draft;
  const next = { ...draft };
  for (const k of LEGACY_SIGNATURE_FIELDS) delete next[k];
  return next;
}

const PERMANENT_CODES = new Set([
  "VEHICLE_NOT_ASSIGNED",
  "FORBIDDEN",
  "IDEMPOTENCY_CONFLICT",
  "INSPECTION_ALREADY_SUBMITTED",
  "VALIDATION_ERROR",
  "PHOTO_PREP_FAILED",
  "INVALID_PHOTO",
]);

function permanentFailure(result) {
  return Boolean(
    result &&
    ([400, 403, 409].includes(result.status) ||
      (!result.network && PERMANENT_CODES.has(result.errorCode))),
  );
}

export function isVehicleChecklistDraftPending(draft) {
  return Boolean(
    draft &&
    draft.pendingSubmit === true &&
    !draft.retryStopped &&
    !PERMANENT_CODES.has(draft.lastErrorCode) &&
    ![400, 403, 409].includes(draft.lastErrorStatus),
  );
}

function lockKey(owner, phase) {
  return vehicleChecklistOwnerKey(owner) + ":" + phase;
}

export function isVehicleChecklistSubmitting(phase, owner = currentOwner()) {
  return inFlight.has(lockKey(owner, phase));
}

// Preserve identifiers and uploaded photo keys when the screen holds an older copy.
function preserveSubmittedIdentity(draft, prev) {
  if (!draft || !prev) return draft;
  if (
    draft.vehicle_id &&
    prev.vehicle_id &&
    String(draft.vehicle_id) !== String(prev.vehicle_id)
  )
    return draft;
  const next = { ...draft };
  if (
    prev.client_submission_id &&
    (prev.occurred_at || !draft.client_submission_id)
  ) {
    next.client_submission_id = prev.client_submission_id;
  }
  if (prev.occurred_at) next.occurred_at = prev.occurred_at;
  if (draft.groups) {
    const groups = {};
    for (const [key, entry] of Object.entries(draft.groups)) {
      const previousPhotos = prev.groups?.[key]?.photos;
      if (
        !entry ||
        !Array.isArray(entry.photos) ||
        !Array.isArray(previousPhotos)
      ) {
        groups[key] = entry;
        continue;
      }
      groups[key] = {
        ...entry,
        photos: entry.photos.map((photo) => {
          if (!photo || photo.storage_key || !photo.localUri) return photo;
          const old = previousPhotos.find(
            (p) => p?.localUri === photo.localUri && p?.storage_key,
          );
          return old
            ? {
                ...photo,
                storage_key: old.storage_key,
                content_type: old.content_type,
                filename: old.filename,
                uploaded_at: old.uploaded_at,
              }
            : photo;
        }),
      };
    }
    next.groups = groups;
  }
  return next;
}

async function readEnvelope() {
  try {
    const raw = await AsyncStorage.getItem(VEHICLE_DRAFTS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function readDrafts(owner) {
  if (!owner) return {};
  const env = await readEnvelope();
  if (!env || !sameOwner(env.owner, owner)) return {};
  return env.drafts && typeof env.drafts === "object" ? env.drafts : {};
}

export async function loadVehicleChecklistDrafts(owner = currentOwner()) {
  if (!owner) return {};
  await storageChain;
  const drafts = await readDrafts(owner);
  if (!Object.values(drafts).some((d) => withoutLegacySignature(d) !== d))
    return drafts;
  // Remove signature state stored by the previous version.
  return serial(async () => {
    const env = await readEnvelope();
    if (!env || !sameOwner(env.owner, owner)) return {};
    const cleaned = {};
    for (const [phase, d] of Object.entries(env.drafts || {}))
      cleaned[phase] = withoutLegacySignature(d);
    if (!isLocalWipeInProgress()) {
      await AsyncStorage.setItem(
        VEHICLE_DRAFTS_STORAGE_KEY,
        JSON.stringify({ ...env, drafts: cleaned }),
      );
    }
    return cleaned;
  });
}

function saveInternal(phase, draft, owner, ctx = null, options = {}) {
  const context = ctx || captureSession(owner);
  return serial(async () => {
    if (!owner || !phase || isLocalWipeInProgress()) return null;
    if (!isSessionValid(context)) {
      if (ctx) assertSession(context);
      return null;
    }
    // Read the raw envelope so a different owner's leftover drafts (held or failed cleanup) are seen.
    const priorEnv = await readEnvelope();
    const existing = await readDrafts(owner);
    const prev = existing[phase];
    if (options.external) {
      if (inFlight.has(lockKey(owner, phase))) return prev || null;
      if (
        draft?.client_submission_id &&
        sentSubmissions.has(
          vehicleChecklistOwnerKey(owner) + ":" + draft.client_submission_id,
        )
      )
        return null;
    }
    const base = withoutLegacySignature(
      options.replace ? draft : preserveSubmittedIdentity(draft, prev),
    );
    const next = {
      ...base,
      phase,
      client_submission_id:
        base?.client_submission_id ||
        prev?.client_submission_id ||
        newVehicleInspectionSubmissionId(),
      updated_at: new Date().toISOString(),
    };
    if (options.external && prev?.retryStopped) {
      next.retryStopped = true;
      next.pendingSubmit = false;
      next.lastErrorCode = prev.lastErrorCode;
      next.lastErrorStatus = prev.lastErrorStatus;
    }
    const storedDrafts = { ...existing, [phase]: next };
    await AsyncStorage.setItem(
      VEHICLE_DRAFTS_STORAGE_KEY,
      JSON.stringify({ owner, drafts: storedDrafts }),
    );
    // Security L-1: remember new photo files, and delete photo files this save dropped
    // (removed photos, Fail switched to Pass, or another owner's replaced envelope).
    const kept = new Set(draftPhotoUris(storedDrafts));
    const before = priorEnv ? draftPhotoUris(priorEnv.drafts) : [];
    await trackVehicleChecklistPhotoFiles(draftPhotoUris({ [phase]: next }));
    const dropped = before.filter((uri) => !kept.has(uri));
    if (dropped.length > 0) await deleteVehicleChecklistPhotoFiles(dropped);
    emitVehicleChecklistChange({ type: "drafts", phase, owner });
    return next;
  });
}

export async function saveVehicleChecklistDraft(
  phase,
  draft,
  owner = currentOwner(),
) {
  return saveInternal(phase, draft, owner, null, { external: true });
}

async function removeInternal(phase, owner, ctx = null) {
  await serial(async () => {
    if (!owner || !phase) return;
    assertSession(ctx);
    const env = await readEnvelope();
    if (!env || !sameOwner(env.owner, owner)) return;
    const existing =
      env.drafts && typeof env.drafts === "object" ? env.drafts : {};
    const target = existing[phase];
    if (target) {
      const uris = collectDraftPhotoUris({ drafts: { [phase]: target } });
      for (const uri of uris) {
        try {
          await FileSystem.deleteAsync(uri, { idempotent: true });
        } catch {
          // best-effort file cleanup
        }
      }
    }
    assertSession(ctx);
    const rest = { ...existing };
    delete rest[phase];
    if (Object.keys(rest).length === 0) {
      await AsyncStorage.removeItem(VEHICLE_DRAFTS_STORAGE_KEY);
    } else if (!isLocalWipeInProgress()) {
      await AsyncStorage.setItem(
        VEHICLE_DRAFTS_STORAGE_KEY,
        JSON.stringify({ owner, drafts: rest }),
      );
    }
  });
}

export async function removeVehicleChecklistDraft(
  phase,
  owner = currentOwner(),
) {
  await removeInternal(phase, owner);
  emitVehicleChecklistChange({ type: "drafts", phase, owner });
}

export async function saveTodayVehicleCache(todayData, owner = currentOwner()) {
  if (!owner || !todayData || isLocalWipeInProgress()) return;
  const ctx = captureSession(owner);
  await serial(async () => {
    if (!isSessionValid(ctx)) return;
    try {
      await AsyncStorage.setItem(
        VEHICLE_TODAY_CACHE_KEY,
        JSON.stringify({
          owner,
          data: todayData,
          cached_at: new Date().toISOString(),
        }),
      );
    } catch {
      // non-fatal cache write
    }
  });
}

export async function loadTodayVehicleCache(owner = currentOwner()) {
  if (!owner) return null;
  try {
    const raw = await AsyncStorage.getItem(VEHICLE_TODAY_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !sameOwner(parsed.owner, owner)) return null;
    return parsed.data || null;
  } catch {
    return null;
  }
}

// Deletes all local draft photo files inside app cache/document dirs and clears AsyncStorage keys.
// Called on sign-out (signOutCleanup.js) and full account wipe (wipeLocalData.js).
export async function clearVehicleChecklistLocalData() {
  endVehicleChecklistSession();
  await serial(clearVehicleChecklistStorage);
}

async function clearVehicleChecklistStorage() {
  const env = await readEnvelope();
  const uris = collectDraftPhotoUris(env);
  // Security L-1: also delete tracked photo files the drafts no longer reference
  // (removed photos, JPEG upload copies) and sweep untracked leftovers.
  const fileFailures = await clearVehicleChecklistPhotoFiles(uris);
  await AsyncStorage.multiRemove([
    VEHICLE_DRAFTS_STORAGE_KEY,
    VEHICLE_TODAY_CACHE_KEY,
  ]);
  if (fileFailures > 0) {
    throw new Error(`${fileFailures} vehicle checklist photo file(s) not deleted`);
  }
}

// Uploads any failed-group local photos that do not yet have a storage_key, persisting each
// storage_key + uploaded_at into the draft immediately as soon as its upload succeeds (before
// uploading the next photo or calling submitInspection).
async function uploadPendingDraftPhotos(draft, { owner, api, nowMs, ctx }) {
  let working = draft;
  const groups = working.groups && typeof working.groups === "object" ? working.groups : {};
  for (const [key, entry] of Object.entries(groups)) {
    if (entry?.result !== VEHICLE_INSPECTION_RESULTS.FAIL) continue;
    const photos = Array.isArray(entry.photos) ? [...entry.photos] : [];
    for (let i = 0; i < photos.length; i += 1) {
      const photo = photos[i];
      if (photo?.storage_key) continue;
      if (!photo?.localUri) continue;

      assertSession(ctx);
      const uploadRes = await api.uploadPhoto({
        vehicleId: working.vehicle_id,
        uri: photo.localUri,
        filename: photo.filename,
      });
      assertSession(ctx);
      if (!uploadRes.ok) {
        const failedDraft = {
          ...working,
          pendingSubmit: !permanentFailure(uploadRes),
          retryStopped: permanentFailure(uploadRes),
          lastErrorStatus: uploadRes.status ?? null,
          lastErrorCode: uploadRes.errorCode || null,
          lastAttemptAt: new Date(nowMs).toISOString(),
        };
        await saveInternal(working.phase, failedDraft, owner, ctx);
        return { ok: false, uploadRes, draft: failedDraft };
      }

      photos[i] = {
        ...photo,
        storage_key: uploadRes.attachment.storage_key,
        content_type: uploadRes.attachment.content_type,
        filename: uploadRes.attachment.filename,
        uploaded_at: new Date(nowMs).toISOString(),
      };
      working = {
        ...working,
        groups: {
          ...working.groups,
          [key]: { ...entry, photos: [...photos] },
        },
      };
      // Persist immediately after each successful upload so retries never re-upload this photo.
      await saveInternal(working.phase, working, owner, ctx);
    }
  }
  return { ok: true, draft: working };
}

// Submits a validated draft:
// - Keeps photos local until submit; uploads un-uploaded photos right before submit and persists
//   each storage_key + uploaded_at immediately.
// - On retry, always reuses persisted storage_keys, client_submission_id, and occurred_at first so
//   a stored first attempt cleanly replays (200 replayed: true) instead of 409 IDEMPOTENCY_CONFLICT.
// - If submit returns 400 and the draft holds storage_keys older than 24 hours (meaning the first
//   attempt was never stored and the unattached uploads expired past the 24h attach window), clears
//   only those expired keys, mints a fresh client_submission_id (preserving occurred_at), re-uploads
//   those local photos, and re-submits once.
async function runSubmission(
  draft,
  {
    serverGroups,
    owner = currentOwner(),
    api = vehicleInspectionsApi,
    online = true,
    automatic = false,
    ctx,
    now = () => Date.now(),
  } = {},
) {
  assertSession(ctx);
  await storageChain;
  const stored = (await readDrafts(owner))[draft.phase];
  assertSession(ctx);
  if (automatic) {
    if (!isVehicleChecklistDraftPending(stored))
      return { ok: false, skipped: true };
    // Always resend the persisted submission, including its original identifiers and photo keys.
    draft = stored;
    if (!validateVehicleInspectionDraft(draft, serverGroups).valid) {
      await saveInternal(
        draft.phase,
        { ...draft, pendingSubmit: false, retryStopped: true },
        owner,
        ctx,
      );
      return {
        ok: false,
        skipped: true,
        error: VEHICLE_CHECKLIST_ERRORS.VALIDATION,
      };
    }
  } else if (
    !stored &&
    draft.client_submission_id &&
    sentSubmissions.has(
      vehicleChecklistOwnerKey(owner) + ":" + draft.client_submission_id,
    )
  ) {
    return { ok: false, skipped: true, alreadySent: true };
  }

  const nowMs = now();
  const stamped = {
    ...withoutLegacySignature(draft),
    retryStopped: false,
    lastErrorCode: null,
    lastErrorStatus: null,
    client_submission_id:
      draft.client_submission_id || newVehicleInspectionSubmissionId(),
    occurred_at: draft.occurred_at || new Date(nowMs).toISOString(),
    pendingSubmit: true,
  };

  // Persist immediately so nothing is lost if the app closes or network drops mid-flight.
  const persisted =
    (await saveInternal(stamped.phase, stamped, owner, ctx)) || stamped;

  if (!online) {
    return {
      ok: false,
      queuedOffline: true,
      draft: persisted,
      error: VEHICLE_CHECKLIST_ERRORS.OFFLINE,
    };
  }

  const uploadPass = await uploadPendingDraftPhotos(persisted, {
    owner,
    api,
    nowMs,
    ctx,
  });
  if (!uploadPass.ok) {
    const { uploadRes, draft: failedDraft } = uploadPass;
    return {
      ok: false,
      queuedOffline: Boolean(uploadRes.network),
      status: uploadRes.status,
      errorCode: uploadRes.errorCode,
      draft: failedDraft,
      error: uploadRes.error || VEHICLE_CHECKLIST_ERRORS.PHOTO_UPLOAD_FAILED,
    };
  }

  let readyDraft = uploadPass.draft;
  assertSession(ctx);
  let submitRes = await api.submitInspection(
    buildVehicleInspectionBody(readyDraft, serverGroups),
  );
  assertSession(ctx);

  // If the server rejected with 400 and any stored storage_key is older than the 24h attach window,
  // the first attempt was not stored (otherwise the server would have replayed 200). Re-upload the
  // expired local photos under a fresh client_submission_id (keeping occurred_at unchanged) once.
  if (
    !submitRes.ok &&
    submitRes.status === 400 &&
    hasExpiredLocalUploadedPhoto(readyDraft, nowMs)
  ) {
    const refreshed = clearExpiredPhotoStorageKeys(readyDraft, nowMs);
    await saveInternal(refreshed.phase, refreshed, owner, ctx, {
      replace: true,
    });
    const reuploadPass = await uploadPendingDraftPhotos(refreshed, {
      owner,
      api,
      nowMs,
      ctx,
    });
    if (!reuploadPass.ok) {
      const { uploadRes, draft: failedDraft } = reuploadPass;
      return {
        ok: false,
        queuedOffline: Boolean(uploadRes.network),
        status: uploadRes.status,
        errorCode: uploadRes.errorCode,
        draft: failedDraft,
        error: uploadRes.error || VEHICLE_CHECKLIST_ERRORS.PHOTO_UPLOAD_FAILED,
      };
    }
    readyDraft = reuploadPass.draft;
    assertSession(ctx);
    submitRes = await api.submitInspection(
      buildVehicleInspectionBody(readyDraft, serverGroups),
    );
    assertSession(ctx);
  }

  if (submitRes.ok) {
    {
      sentSubmissions.add(
        vehicleChecklistOwnerKey(owner) + ":" + readyDraft.client_submission_id,
      );
      assertSession(ctx);
      if (submitRes.ok)
        await recordSubmittedInspection(submitRes.data, readyDraft, owner, ctx);
      else
        emitVehicleChecklistChange({
          type: "conflict",
          phase: readyDraft.phase,
          owner,
        });
      await removeInternal(readyDraft.phase, owner, ctx);
    }
    return {
      ok: true,
      status: submitRes.status,
      replayed: Boolean(submitRes.replayed),
      inspection: submitRes.data,
    };
  }

  if (submitRes.errorCode === "INSPECTION_ALREADY_SUBMITTED") {
    {
      sentSubmissions.add(
        vehicleChecklistOwnerKey(owner) + ":" + readyDraft.client_submission_id,
      );
      assertSession(ctx);
      if (submitRes.ok)
        await recordSubmittedInspection(submitRes.data, readyDraft, owner, ctx);
      else
        emitVehicleChecklistChange({
          type: "conflict",
          phase: readyDraft.phase,
          owner,
        });
      await removeInternal(readyDraft.phase, owner, ctx);
    }
    return {
      ok: false,
      alreadySubmitted: true,
      status: submitRes.status,
      errorCode: submitRes.errorCode,
      error: submitRes.error,
    };
  }

  // Stop auto-retry on 403 VEHICLE_NOT_ASSIGNED, 409 IDEMPOTENCY_CONFLICT, or 400 validation.
  const keepPending =
    !permanentFailure(submitRes) &&
    (Boolean(submitRes.network) ||
      submitRes.status === 0 ||
      submitRes.status >= 500 ||
      submitRes.status === 404);

  const failedDraft = {
    ...readyDraft,
    pendingSubmit: keepPending,
    retryStopped: permanentFailure(submitRes),
    lastErrorStatus: submitRes.status ?? null,
    lastErrorCode: submitRes.errorCode || null,
    lastAttemptAt: new Date(nowMs).toISOString(),
  };
  await saveInternal(readyDraft.phase, failedDraft, owner, ctx);

  return {
    ok: false,
    queuedOffline: Boolean(submitRes.network),
    status: submitRes.status,
    errorCode: submitRes.errorCode,
    draft: failedDraft,
    error: submitRes.error,
  };
}

async function recordSubmittedInspection(inspection, draft, owner, ctx) {
  let today = null;
  try {
    const raw = await AsyncStorage.getItem(VEHICLE_TODAY_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && sameOwner(parsed.owner, owner)) today = parsed.data || null;
  } catch {
    today = null;
  }
  assertSession(ctx);
  if (
    today &&
    inspection &&
    String(today.vehicle?.id || "") ===
      String(inspection.vehicle_id || draft.vehicle_id || "") &&
    (!inspection.date || !today.date || inspection.date === today.date)
  ) {
    today = { ...today, [draft.phase]: inspection };
    await saveTodayVehicleCache(today, owner);
    assertSession(ctx);
    const { queryClient } = require("@/utils/queryClient");
    queryClient.setQueryData(["vehicle-inspections-today"], today);
    queryClient.setQueryData(
      ["vehicle-inspections-today", vehicleChecklistOwnerKey(owner)],
      today,
    );
  }
  emitVehicleChecklistChange({
    type: "submitted",
    phase: draft.phase,
    owner,
    today,
    inspection,
  });
}

// Single shared in-flight guard: concurrent calls for the same owner's inspection join one submission.
export function submitOrQueueVehicleChecklistDraft(draft, options = {}) {
  const owner = Object.prototype.hasOwnProperty.call(options, "owner")
    ? options.owner
    : currentOwner();
  const phase = draft?.phase;
  const key = lockKey(owner, phase);
  const existing = inFlight.get(key);
  if (existing) return existing.promise;

  const ctx = captureSession(owner, options.isActive);
  const entry = { promise: null };
  inFlight.set(key, entry);
  entry.promise = (async () => {
    try {
      return await runSubmission(draft, { ...options, owner, ctx });
    } catch (e) {
      if (e?.vehicleSessionEnded) return { ok: false, cancelled: true };
      throw e;
    } finally {
      if (inFlight.get(key) === entry) inFlight.delete(key);
      emitVehicleChecklistChange({ type: "settled", phase, owner });
    }
  })();
  emitVehicleChecklistChange({ type: "submitting", phase, owner });
  return entry.promise;
}
