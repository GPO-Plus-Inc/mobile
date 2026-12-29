// Owner-scoped offline draft & today-cache storage for Driver Daily Vehicle Checklist.
// Keeps OFFLINE_STATUS_QUEUE_ENABLED false and never puts DSD writes into the legacy offline queue.
// Every draft is bound to { user_id, org_id, origin } via currentOwner(), reuses client_submission_id
// and occurred_at across retries (per CONTRACT.md), and is wiped on sign-out and account deletion.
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

// Submits a validated draft (uploads any un-uploaded defect photos first, persists storage_key
// on the draft so retries never re-upload, and reuses client_submission_id & occurred_at).
// Never pretends a submission succeeded if the endpoint is unavailable or offline.
export async function submitOrQueueVehicleChecklistDraft(
  draft,
  {
    serverGroups,
    owner = currentOwner(),
    api = vehicleInspectionsApi,
    online = true,
  } = {},
) {
  const stamped = {
    ...draft,
    client_submission_id:
      draft.client_submission_id || newVehicleInspectionSubmissionId(),
    occurred_at: draft.occurred_at || new Date().toISOString(),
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

  // Upload any failed-group local photos that do not have a storage_key yet.
  const nextGroups = { ...(persisted.groups || {}) };
  for (const [key, entry] of Object.entries(nextGroups)) {
    if (entry?.result !== VEHICLE_INSPECTION_RESULTS.FAIL) continue;
    const photos = Array.isArray(entry.photos) ? entry.photos : [];
    const updatedPhotos = [];
    for (const photo of photos) {
      if (photo?.storage_key) {
        updatedPhotos.push(photo);
        continue;
      }
      if (!photo?.localUri) continue;
      const uploadRes = await api.uploadPhoto({
        vehicleId: persisted.vehicle_id,
        uri: photo.localUri,
        filename: photo.filename,
      });
      if (!uploadRes.ok) {
        const failedDraft = {
          ...persisted,
          groups: {
            ...nextGroups,
            [key]: { ...entry, photos: [...updatedPhotos, ...photos.slice(updatedPhotos.length)] },
          },
          pendingSubmit: uploadRes.status !== 403 && uploadRes.status !== 400,
          lastErrorCode: uploadRes.errorCode || null,
          lastAttemptAt: new Date().toISOString(),
        };
        await saveVehicleChecklistDraft(persisted.phase, failedDraft, owner);
        return {
          ok: false,
          queuedOffline: Boolean(uploadRes.network),
          status: uploadRes.status,
          errorCode: uploadRes.errorCode,
          draft: failedDraft,
          error: uploadRes.error || VEHICLE_CHECKLIST_ERRORS.PHOTO_UPLOAD_FAILED,
        };
      }
      updatedPhotos.push({
        ...photo,
        storage_key: uploadRes.attachment.storage_key,
        content_type: uploadRes.attachment.content_type,
        filename: uploadRes.attachment.filename,
      });
    }
    nextGroups[key] = { ...entry, photos: updatedPhotos };
  }

  const readyDraft = { ...persisted, groups: nextGroups };
  await saveVehicleChecklistDraft(readyDraft.phase, readyDraft, owner);

  const body = buildVehicleInspectionBody(readyDraft, serverGroups);
  const submitRes = await api.submitInspection(body);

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

  // Stop auto-retry on 403 VEHICLE_NOT_ASSIGNED or 409 IDEMPOTENCY_CONFLICT or 400 validation.
  const keepPending =
    Boolean(submitRes.network) ||
    submitRes.status === 0 ||
    submitRes.status >= 500 ||
    submitRes.status === 404;

  const failedDraft = {
    ...readyDraft,
    pendingSubmit: keepPending,
    lastErrorCode: submitRes.errorCode || null,
    lastAttemptAt: new Date().toISOString(),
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
