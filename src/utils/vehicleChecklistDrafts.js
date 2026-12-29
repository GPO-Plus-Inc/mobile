// Owner-scoped offline draft & today-cache storage for Driver Daily Vehicle Checklist.
// Keeps OFFLINE_STATUS_QUEUE_ENABLED false and never puts DSD writes into the legacy offline queue.
// Every draft is bound to { user_id, org_id, origin } via currentOwner(), keeps photos local until
// submit, persists each storage_key + uploaded_at immediately after its upload succeeds (before
// submit), and reuses client_submission_id, occurred_at, and storage_keys across retries.
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { currentOwner } from "@/utils/sessionOwner";
import { isLocalWipeInProgress } from "@/utils/wipeGate";
import {
  buildVehicleInspectionBody,
  newVehicleInspectionSubmissionId,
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

export async function loadVehicleChecklistDrafts(owner = currentOwner()) {
  if (!owner) return {};
  const env = await readEnvelope();
  if (!env || !sameOwner(env.owner, owner)) return {};
  return env.drafts && typeof env.drafts === "object" ? env.drafts : {};
}

export async function saveVehicleChecklistDraft(phase, draft, owner = currentOwner()) {
  if (!owner || !phase || isLocalWipeInProgress()) return null;
  const existing = await loadVehicleChecklistDrafts(owner);
  const prev = existing[phase];
  const next = {
    ...draft,
    phase,
    client_submission_id:
      draft?.client_submission_id ||
      prev?.client_submission_id ||
      newVehicleInspectionSubmissionId(),
    updated_at: new Date().toISOString(),
  };
  const updated = { ...existing, [phase]: next };
  await AsyncStorage.setItem(
    VEHICLE_DRAFTS_STORAGE_KEY,
    JSON.stringify({ owner, drafts: updated }),
  );
  return next;
}

export async function removeVehicleChecklistDraft(phase, owner = currentOwner()) {
  if (!owner || !phase) return;
  const existing = await loadVehicleChecklistDrafts(owner);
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
}

export async function saveTodayVehicleCache(todayData, owner = currentOwner()) {
  if (!owner || !todayData || isLocalWipeInProgress()) return;
  try {
    await AsyncStorage.setItem(
      VEHICLE_TODAY_CACHE_KEY,
      JSON.stringify({ owner, data: todayData, cached_at: new Date().toISOString() }),
    );
  } catch {
    // non-fatal cache write
  }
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
  const env = await readEnvelope();
  const uris = collectDraftPhotoUris(env);
  let fileFailures = 0;
  for (const uri of uris) {
    try {
      await FileSystem.deleteAsync(uri, { idempotent: true });
    } catch {
      fileFailures += 1;
    }
  }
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
async function uploadPendingDraftPhotos(draft, { owner, api, nowMs }) {
  let working = draft;
  const groups = working.groups && typeof working.groups === "object" ? working.groups : {};
  for (const [key, entry] of Object.entries(groups)) {
    if (entry?.result !== VEHICLE_INSPECTION_RESULTS.FAIL) continue;
    const photos = Array.isArray(entry.photos) ? [...entry.photos] : [];
    for (let i = 0; i < photos.length; i += 1) {
      const photo = photos[i];
      if (photo?.storage_key) continue;
      if (!photo?.localUri) continue;

      const uploadRes = await api.uploadPhoto({
        vehicleId: working.vehicle_id,
        uri: photo.localUri,
        filename: photo.filename,
      });
      if (!uploadRes.ok) {
        const failedDraft = {
          ...working,
          pendingSubmit: uploadRes.status !== 403 && uploadRes.status !== 400,
          lastErrorCode: uploadRes.errorCode || null,
          lastAttemptAt: new Date(nowMs).toISOString(),
        };
        await saveVehicleChecklistDraft(working.phase, failedDraft, owner);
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
      await saveVehicleChecklistDraft(working.phase, working, owner);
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
export async function submitOrQueueVehicleChecklistDraft(
  draft,
  {
    serverGroups,
    owner = currentOwner(),
    api = vehicleInspectionsApi,
    online = true,
    now = () => Date.now(),
  } = {},
) {
  const nowMs = now();
  const stamped = {
    ...draft,
    client_submission_id:
      draft.client_submission_id || newVehicleInspectionSubmissionId(),
    occurred_at: draft.occurred_at || new Date(nowMs).toISOString(),
    pendingSubmit: true,
  };

  // Persist immediately so nothing is lost if the app closes or network drops mid-flight.
  const persisted = (await saveVehicleChecklistDraft(stamped.phase, stamped, owner)) || stamped;

  if (!online) {
    return {
      ok: false,
      queuedOffline: true,
      draft: persisted,
      error: VEHICLE_CHECKLIST_ERRORS.OFFLINE,
    };
  }

  const uploadPass = await uploadPendingDraftPhotos(persisted, { owner, api, nowMs });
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
  let submitRes = await api.submitInspection(buildVehicleInspectionBody(readyDraft, serverGroups));

  // If the server rejected with 400 and any stored storage_key is older than the 24h attach window,
  // the first attempt was not stored (otherwise the server would have replayed 200). Re-upload the
  // expired local photos under a fresh client_submission_id (keeping occurred_at unchanged) once.
  if (
    !submitRes.ok &&
    submitRes.status === 400 &&
    hasExpiredLocalUploadedPhoto(readyDraft, nowMs)
  ) {
    const refreshed = clearExpiredPhotoStorageKeys(readyDraft, nowMs);
    await saveVehicleChecklistDraft(refreshed.phase, refreshed, owner);
    const reuploadPass = await uploadPendingDraftPhotos(refreshed, { owner, api, nowMs });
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
    submitRes = await api.submitInspection(buildVehicleInspectionBody(readyDraft, serverGroups));
  }

  if (submitRes.ok) {
    await removeVehicleChecklistDraft(readyDraft.phase, owner);
    return {
      ok: true,
      status: submitRes.status,
      replayed: Boolean(submitRes.replayed),
      inspection: submitRes.data,
    };
  }

  if (submitRes.errorCode === "INSPECTION_ALREADY_SUBMITTED") {
    await removeVehicleChecklistDraft(readyDraft.phase, owner);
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
    Boolean(submitRes.network) ||
    submitRes.status === 0 ||
    submitRes.status >= 500 ||
    submitRes.status === 404;

  const failedDraft = {
    ...readyDraft,
    pendingSubmit: keepPending,
    lastErrorCode: submitRes.errorCode || null,
    lastAttemptAt: new Date(nowMs).toISOString(),
  };
  await saveVehicleChecklistDraft(readyDraft.phase, failedDraft, owner);

  return {
    ok: false,
    queuedOffline: Boolean(submitRes.network),
    status: submitRes.status,
    errorCode: submitRes.errorCode,
    draft: failedDraft,
    error: submitRes.error,
  };
}
