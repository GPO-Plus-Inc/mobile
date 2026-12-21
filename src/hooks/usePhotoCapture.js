import { useState, useRef, useEffect, useCallback } from "react";
import { convertToJpeg } from "@/utils/photoPrep";
import { isNetworkError, queuePhotoOffline } from "@/utils/offlineCapture";
import { normalizeJobStatus } from "@/utils/jobStatusActions";
import { Alert } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { v1 } from "@/api/v1";
import { photoQueueOutcome } from "@/utils/photoQueueOutcomes";

function toPurpose(type) {
  return String(type).toLowerCase() === "after" ? "after" : "before";
}

// Security L-2 (PR #75): staged / compressed photo files live in the app cache (picker copies,
// expo-image-manipulator output). Delete them best-effort when they are no longer needed, but only
// app-owned file:// URIs strictly inside the cache or document directory (never a gallery path or
// content:// URI), and never a file the offline queue still references (a queued photo upload
// replays from that file later). If the queue cannot be read, nothing is deleted.
const PENDING_OPERATIONS_KEY = "offlineSync_pendingOperations";

// QA PR #78 M-1: load these at module load, not lazily inside the cleanup. The unmount cleanup can
// run after the screen is gone, and a lazy require() at that point can run after a Jest environment
// has been torn down ("trying to import a file after the Jest environment has been torn down").
// A module that fails to load is kept as null; cleanup then deletes nothing.
let stagedPhotoFileSystem = null;
try {
  stagedPhotoFileSystem = require("expo-file-system/legacy");
} catch {
  stagedPhotoFileSystem = null;
}
// vc16: the shared offline queue store, loaded at module load (QA PR #78 M-1: never lazily after
// unmount). Suites without the AsyncStorage native module get null: no queue thumbnails restored.
let photoQueueStore = null;
try {
  photoQueueStore = require("@/api/offlineQueueStore");
} catch {
  photoQueueStore = null;
}
// QA PR #85 L-1: restored queued thumbnails are filtered by owner too. Loaded at module load.
let photoQueueOwners = null;
let photoSessionOwner = null;
try {
  photoQueueOwners = require("@/api/offlineQueue");
  // QA PR #85 M-3: the same helper useOfflineSync uses to stamp queued ops, so the API origin
  // (stage / prod builds) is part of the session owner here too.
  photoSessionOwner = require("@/utils/sessionOwner").currentOwner;
} catch {
  photoQueueOwners = null;
  photoSessionOwner = null;
}

// Same owner rule as replay: an op is shown only when its owner matches the signed-in user (user,
// org and origin). If the owner modules are unavailable, nothing is restored (fail closed).
function queuedPhotoOwnedByCurrentUser(op) {
  try {
    if (!photoQueueOwners || typeof photoSessionOwner !== "function" || typeof photoQueueOwners.ownerMatches !== "function") return false;
    const session = photoSessionOwner();
    if (!session) return false;
    return photoQueueOwners.ownerMatches(op && op.owner, session);
  } catch {
    return false;
  }
}

let stagedPhotoAsyncStorage = null;
try {
  // Some suites import this hook without the AsyncStorage native module; a failure only means the
  // queue cannot be read, so no staged file is deleted.
  const asyncStorageModule = require("@react-native-async-storage/async-storage");
  stagedPhotoAsyncStorage = asyncStorageModule.default || asyncStorageModule;
} catch {
  stagedPhotoAsyncStorage = null;
}

function decodeUriSafe(uri) {
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

function isAppOwnedCacheUri(uri, roots) {
  if (typeof uri !== "string" || !uri.startsWith("file://")) return false;
  const decoded = decodeUriSafe(uri);
  if (/(^|\/)\.\.(\/|$)/.test(uri) || /(^|\/)\.\.(\/|$)/.test(decoded)) return false;
  if (/%2e%2e/i.test(uri)) return false;
  return roots.some((root) => {
    if (typeof root !== "string" || !root) return false;
    const r = root.endsWith("/") ? root : `${root}/`;
    return uri.startsWith(r) && uri.length > r.length;
  });
}

async function queuedFileUriSet() {
  const set = new Set();
  try {
    const AsyncStorage = stagedPhotoAsyncStorage;
    if (!AsyncStorage || typeof AsyncStorage.getItem !== "function") return null;
    const raw = await AsyncStorage.getItem(PENDING_OPERATIONS_KEY);
    const ops = raw ? JSON.parse(raw) : [];
    for (const op of Array.isArray(ops) ? ops : []) {
      const uri = op?.data?.uri;
      if (typeof uri === "string") {
        set.add(uri);
        set.add(decodeUriSafe(uri));
      }
    }
  } catch {
    return null; // unknown queue state: keep every file
  }
  return set;
}

// Deletes the given URIs if app-owned and not referenced by the offline queue. Never throws.
export async function deleteStagedPhotoFiles(uris) {
  const list = [...new Set((Array.isArray(uris) ? uris : [uris]).filter((u) => typeof u === "string" && u))];
  if (list.length === 0) return 0;
  let deleted = 0;
  try {
    const FileSystem = stagedPhotoFileSystem;
    if (!FileSystem) return 0;
    const roots = [FileSystem.cacheDirectory, FileSystem.documentDirectory];
    const owned = list.filter((u) => isAppOwnedCacheUri(u, roots));
    if (owned.length === 0) return 0;
    const queued = await queuedFileUriSet();
    if (queued === null) return 0;
    for (const uri of owned) {
      if (queued.has(uri) || queued.has(decodeUriSafe(uri))) continue;
      try {
        await FileSystem.deleteAsync(uri, { idempotent: true });
        deleted += 1;
      } catch {}
    }
  } catch {}
  return deleted;
}

function jobKeyOf(job) {
  const v = job?.id ?? job?._id;
  return v === undefined || v === null ? null : String(v);
}

const EMPTY_PENDING = { before: [], after: [] };

// Security L-3 (PR #75): no photo staging or batch upload on a closed job.
export function isClosedJob(job) {
  const n = normalizeJobStatus(job?.status);
  return n === "completed" || n === "cancelled" || n === "canceled";
}

export const PHOTO_JOB_CLOSED_MESSAGE = "This job is closed. Photos can no longer be added.";

function pluralPhotos(n) {
  return n === 1 ? "1 photo" : `${n} photos`;
}

// offline: { isOnline, queuePhotoUpload } from useOfflineSync.
// Keep usePhotoCapture as the first export (template-cleanup.qa.test.js).
//
// vc16 (Bryan): local-first background photo upload. Every captured before / after photo is shown
// right away as a thumbnail with a subtle "Syncing..." badge and handed to the existing offline
// photo queue, which uploads it in the background (presign -> PUT -> confirm) and retries on its own
// backoff rules. There is no separate "Upload N Photos" step and the driver never waits on an upload.
export function usePhotoCapture(job, fetchJobDetail, offline = {}) {
  // Kept for API compatibility: capture never blocks the UI any more, so this stays false.
  const [uploadingPhoto] = useState(false);
  // Security L-2: the local batch is bound to the job it was captured on.
  const jobKey = jobKeyOf(job);
  const [pendingState, setPendingState] = useState({ jobKey, photos: EMPTY_PENDING });
  const pendingPhotos =
    pendingState.jobKey === jobKey ? pendingState.photos : EMPTY_PENDING;
  const setPendingPhotos = useCallback(
    (updater) => {
      setPendingState((prev) => {
        const base = prev.jobKey === jobKey ? prev.photos : EMPTY_PENDING;
        const photos = typeof updater === "function" ? updater(base) : updater;
        return { jobKey, photos };
      });
    },
    [jobKey],
  );
  const [uploadStatus, setUploadStatus] = useState({ before: null, after: null });
  const nextIdRef = useRef(1);

  // Latest local items (both purposes) and in-flight work, for cleanup decisions.
  const stagedRef = useRef({ jobKey, items: [] });
  stagedRef.current = {
    jobKey: pendingState.jobKey,
    items: [...pendingState.photos.before, ...pendingState.photos.after],
  };
  const jobKeyRef = useRef(jobKey);
  jobKeyRef.current = jobKey;
  const inFlightRef = useRef(new Set()); // item ids being prepared / uploaded right now
  const offlineRef = useRef(offline);
  offlineRef.current = offline || {};
  const fetchRef = useRef(fetchJobDetail);
  fetchRef.current = fetchJobDetail;
  const reconcileRef = useRef(null);
  const seenQueuedRef = useRef(new Set());
  const preparedRef = useRef(new Map()); // item id -> compressed JPEG uri (set before queueing)

  const updateItem = (id, patch) => {
    const apply = (list) => list.map((p) => (p && p.id === id ? { ...p, ...patch } : p));
    setPendingState((prev) => ({
      ...prev,
      photos: { before: apply(prev.photos.before), after: apply(prev.photos.after) },
    }));
  };
  const dropItems = (ids) => {
    if (ids.size === 0) return;
    const keep = (list) => list.filter((p) => !(p && ids.has(p.id)));
    setPendingState((prev) => ({
      ...prev,
      photos: { before: keep(prev.photos.before), after: keep(prev.photos.after) },
    }));
  };

  // True when another local item (not in exceptIds) still uses this URI.
  const stillReferenced = (uri, exceptIds) =>
    stagedRef.current.items.some((p) => p && p.uri === uri && !exceptIds.has(p.id));

  const releaseUris = (uris, exceptIds = new Set()) => {
    const drop = uris.filter(
      (u, i, arr) => typeof u === "string" && u && arr.indexOf(u) === i && !stillReferenced(u, exceptIds),
    );
    if (drop.length > 0) void deleteStagedPhotoFiles(drop);
  };

  // Job id changed on a reused screen instance: drop the previous job's local batch and its files.
  useEffect(() => {
    if (pendingState.jobKey !== jobKey) {
      const stale = [...pendingState.photos.before, ...pendingState.photos.after];
      setPendingState({ jobKey, photos: EMPTY_PENDING });
      setUploadStatus({ before: null, after: null });
      const uris = stale
        .filter((p) => p && !p.queueId && !inFlightRef.current.has(p.id))
        .map((p) => p.uri);
      if (uris.length > 0) void deleteStagedPhotoFiles(uris);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobKey, pendingState.jobKey]);

  // Leaving the screen: delete files of local photos that were never queued or uploaded. Queued
  // photos belong to the offline queue (it replays from those files) and keep uploading.
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    const inFlight = inFlightRef.current;
    return () => {
      aliveRef.current = false;
      // Microtask instead of a timer (QA PR #78 M-1): it runs right after the current commit, after a
      // StrictMode remount has set aliveRef back to true, and never outlives the Jest environment.
      queueMicrotask(() => {
        if (aliveRef.current) return; // remounted (StrictMode): still on screen
        const uris = stagedRef.current.items
          .filter((p) => p && !p.queueId && !inFlight.has(p.id))
          .map((p) => p.uri);
        stagedRef.current = { jobKey: stagedRef.current.jobKey, items: [] };
        if (uris.length > 0) void deleteStagedPhotoFiles(uris);
      });
    };
  }, []);

  // Follow the offline queue: queued photos of this job show as "Syncing..." thumbnails (also after
  // leaving and reopening the job, or an app restart). When a queued photo leaves the queue it was
  // uploaded (refresh the job so the server copy replaces the local thumbnail, no duplicates) or
  // refused for good (the queue records a fixed-text sync issue; the thumbnail goes away).
  useEffect(() => {
    if (!jobKey) return undefined;
    let cancelled = false;
    const reconcile = async (ops) => {
      const list = Array.isArray(ops) ? ops : [];
      const mine = list.filter(
        (op) =>
          op &&
          op.type === "photo_upload" &&
          op.data &&
          String(op.data.jobId) === String(jobKey) &&
          queuedPhotoOwnedByCurrentUser(op),
      );
      const present = new Set(mine.map((op) => String(op.id)));
      const current = stagedRef.current.jobKey === jobKey ? stagedRef.current.items : [];
      const known = new Set(current.filter((p) => p && p.queueId).map((p) => String(p.queueId)));
      // Ops of this job's photos that this screen already saw leave the queue as uploaded and that
      // are waiting for the refreshed server list.
      const restored = mine
        .filter(
          (op) =>
            !known.has(String(op.id)) &&
            typeof op.data.uri === "string" &&
            op.data.uri &&
            !current.some((p) => p && !p.queueId && (p.uri === op.data.uri ||
              p.jpegUri === op.data.uri ||
              p.sourceUri === op.data.uri ||
              preparedRef.current.get(p.id) === op.data.uri)),
        )
        .map((op) => ({
          id: "queued-" + op.id,
          uri: op.data.uri,
          queueId: String(op.id),
          status: "syncing",
          purpose: op.data.purpose === "after" ? "after" : "before",
        }));
      // A local photo that is still being prepared (no queueId yet) but whose file is already in the
      // queue: adopt the queue id so it is tracked from now on.
      const adoptions = [];
      for (const op of mine) {
        if (known.has(String(op.id))) continue;
        const local = current.find(
          (p) => p && !p.queueId && (p.uri === op.data.uri ||
              p.jpegUri === op.data.uri ||
              p.sourceUri === op.data.uri ||
              preparedRef.current.get(p.id) === op.data.uri),
        );
        if (local) adoptions.push({ id: local.id, queueId: String(op.id) });
      }
      for (const id of present) seenQueuedRef.current.add(id);
      // Only a photo this screen saw stored in the queue (or whose replay outcome is known) can
      // have left it; a queue id that was never observed stored is left alone.
      const left = current.filter(
        (p) =>
          p &&
          p.queueId &&
          !present.has(String(p.queueId)) &&
          (seenQueuedRef.current.has(String(p.queueId)) || photoQueueOutcome(p.queueId) !== null),
      );
      const uploaded = left.filter((p) => photoQueueOutcome(p.queueId) !== "dropped");
      const refused = left.filter((p) => photoQueueOutcome(p.queueId) === "dropped");
      if (cancelled) return;
      if (restored.length > 0 || adoptions.length > 0 || refused.length > 0) {
        setPendingState((prev) => {
          if (prev.jobKey !== jobKey) return prev;
          const adopt = new Map(adoptions.map((a) => [a.id, a.queueId]));
          const refusedIds = new Set(refused.map((p) => p.id));
          const fix = (list) =>
            list
              .filter((p) => !(p && refusedIds.has(p.id)))
              .map((p) => (p && adopt.has(p.id) ? { ...p, queueId: adopt.get(p.id) } : p));
          const before = fix(prev.photos.before);
          const after = fix(prev.photos.after);
          const have = new Set(
            [...before, ...after].filter((p) => p && p.queueId).map((p) => String(p.queueId)),
          );
          const add = restored.filter((r) => !have.has(r.queueId));
          return {
            jobKey,
            photos: {
              before: [...before, ...add.filter((r) => r.purpose === "before")],
              after: [...after, ...add.filter((r) => r.purpose === "after")],
            },
          };
        });
      }
      if (refused.length > 0) {
        for (const purpose of ["before", "after"]) {
          if (refused.some((p) => p.purpose === purpose)) {
            setUploadStatus((prev) => ({
              ...prev,
              [purpose]: { kind: "error", message: PHOTO_NOT_ACCEPTED_MESSAGE },
            }));
          }
        }
      }
      if (uploaded.length > 0) {
        // Uploaded: drop the local thumbnails first, then refresh the job so the server copies take
        // their place. The photo never shows twice (a brief gap beats a duplicate thumbnail).
        dropItems(new Set(uploaded.map((p) => p.id)));
        if (typeof fetchRef.current === "function") {
          try {
            await fetchRef.current();
          } catch {}
        }
      }
    };
    reconcileRef.current = reconcile;
    if (!photoQueueStore || typeof photoQueueStore.onQueueChange !== "function") return undefined;
    const unsubscribe = photoQueueStore.onQueueChange((ops) => {
      void reconcile(ops);
    });
    Promise.resolve()
      .then(() => photoQueueStore.readStoredOps())
      .then((ops) => {
        if (!cancelled) void reconcile(ops);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobKey]);

  const checkClosedGate = () => {
    if (isClosedJob(job)) {
      Alert.alert("Job Closed", PHOTO_JOB_CLOSED_MESSAGE);
      return false;
    }
    return true;
  };

  const checkBeforeGate = (purpose) => {
    if (purpose === "before" && !isBeforePhotoAllowed(job)) {
      Alert.alert("Job Not Started", BEFORE_PHOTO_START_REQUIRED);
      return false;
    }
    return true;
  };

  const uploadOneUri = async (uri, type, purpose, targetJobId = job?.id ?? job?._id, onPrepared) => {
    // Always JPEG on the device (server cannot decode HEIC), ~0.8 quality,
    // downscaled if still over 15 MB.
    const jpeg = await convertToJpeg(uri);
    if (typeof onPrepared === "function") onPrepared(jpeg.uri);
    const blob = await (await fetch(jpeg.uri)).blob();
    const queueOffline = async () => {
      const queued = await queuePhotoOffline(offlineRef.current.queuePhotoUpload, {
        jobId: targetJobId,
        uri: jpeg.uri,
        size: blob.size,
        caption: `${type} photo`,
        purpose,
      });
      if (!queued.ok) throw new Error(queued.error);
      // The offline queue now owns jpeg.uri (it replays from that file); callers must keep it.
      return { outcome: "queued", jpegUri: jpeg.uri, queueId: queued.id != null ? String(queued.id) : null };
    };

    // vc16: local-first. Whenever the offline queue is available the photo is persisted there
    // first; queueing it starts the background upload when online, and the queue retries on its
    // own when the signal is weak or lost. The driver never waits on the network.
    if (offlineRef.current.queuePhotoUpload) {
      return queueOffline();
    }

    try {
      const uploadResult = await v1.uploadJobFile(targetJobId, {
        blob,
        contentType: "image/jpeg",
        purpose,
      });
      if (!uploadResult.ok) {
        if (uploadResult.network === true || uploadResult.status === 0) {
          throw new TypeError("Network request failed");
        }
        throw new Error("Photo upload failed");
      }
      const response = await v1.createAttachment(targetJobId, {
        storage_key: uploadResult.storageKey,
        file_url: uploadResult.url,
        caption: `${type} photo`,
        purpose,
      });
      if (!response.ok) {
        throw new Error("Failed to save attachment");
      }
      return { outcome: "uploaded", jpegUri: jpeg.uri };
    } catch (error) {
      if (isNetworkError(error) && offlineRef.current.queuePhotoUpload) {
        return queueOffline();
      }
      throw error;
    }
  };

  // Background hand-off of one captured photo. Never awaited by the capture flow.
  const syncItem = async (item, purpose, targetJobKey, targetJobId) => {
    inFlightRef.current.add(item.id);
    try {
      const { outcome, jpegUri, queueId } = await uploadOneUri(
        item.uri,
        purpose,
        purpose,
        targetJobId,
        // Record the compressed file before it is queued, so a queue change in between can match
        // this local thumbnail instead of restoring a second copy of the same photo.
        (preparedUri) => {
          preparedRef.current.set(item.id, preparedUri);
          updateItem(item.id, { jpegUri: preparedUri });
        },
      );
      inFlightRef.current.delete(item.id);
      if (outcome === "queued") {
        if (jpegUri && jpegUri !== item.uri) releaseUris([item.uri], new Set([item.id]));
        updateItem(item.id, { uri: jpegUri || item.uri, sourceUri: item.uri, queueId: queueId || null, status: "syncing" });
        if (queueId) {
          // The op may already have been uploaded (and left the queue) before this update landed.
          if (photoQueueStore) {
            Promise.resolve()
              .then(() => photoQueueStore.readStoredOps())
              .then((ops) => reconcileSoon(ops))
              .catch(() => {});
          }
        }
        return;
      }
      releaseUris([item.uri, jpegUri].filter(Boolean), new Set([item.id]));
      // Drop the local thumbnail before the refresh so it never shows twice.
      dropItems(new Set([item.id]));
      if (typeof fetchRef.current === "function") {
        try {
          await fetchRef.current();
        } catch {}
      }
    } catch (error) {
      inFlightRef.current.delete(item.id);
      console.error("Failed to upload photo:", error);
      updateItem(item.id, { status: "failed" });
      setUploadStatus((prev) => ({
        ...prev,
        [purpose]: { kind: "error", message: PHOTO_UPLOAD_FAILED_MESSAGE },
      }));
    }
  };
  const reconcileSoon = (ops) => {
    if (reconcileRef.current) reconcileRef.current(ops);
  };

  // Show captured photos immediately (thumbnail + "Syncing..."), then hand each to the background.
  // MQA-25: captured photos come only from live camera capture (launchCameraAsync).
  // If the screen now shows a different job (route id changed while the camera was open), discard.
  const stageAssets = (purpose, assets, startedForJobKey) => {
    const added = (Array.isArray(assets) ? assets : [])
      .filter((a) => a && typeof a.uri === "string" && a.uri.length > 0)
      .map((a) => ({ id: `local-${nextIdRef.current++}`, uri: a.uri, status: "syncing", purpose, jobKey: startedForJobKey }));
    if (added.length === 0) return;
    if (jobKeyRef.current !== startedForJobKey) {
      void deleteStagedPhotoFiles(added.map((a) => a.uri));
      return;
    }
    setPendingPhotos((prev) => ({
      ...prev,
      [purpose]: [...prev[purpose], ...added],
    }));
    setUploadStatus((prev) => ({ ...prev, [purpose]: null }));
    const targetJobId = startedForJobKey;
    for (const item of added) {
      inFlightRef.current.add(item.id);
      void syncItem(item, purpose, startedForJobKey, targetJobId);
    }
  };

  const capture = async (type) => {
    const purpose = toPurpose(type);
    if (!checkClosedGate()) return;
    const startedForJobKey = jobKeyRef.current;
    if (!checkBeforeGate(purpose)) return;

    try {
      const permissionResult =
        await ImagePicker.requestCameraPermissionsAsync();
      if (!permissionResult.granted) {
        Alert.alert(
          "Permission Required",
          "Camera permission is required to take photos",
        );
        return;
      }

      // MQA-13: allowsEditing is false (no forced crop).
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        quality: 0.8,
      });

      if (!result.canceled && Array.isArray(result.assets) && result.assets.length > 0) {
        stageAssets(purpose, result.assets, startedForJobKey);
      }
    } catch (error) {
      console.error("Failed to take picture:", error);
    }
  };

  // MQA-14: rapid camera capture; each photo syncs in the background, no per-photo popup.
  const stageCameraPhoto = capture;
  // Single capture (kept for backwards compatibility): same local-first background flow.
  const takePicture = capture;

  // Remove a local photo that has NOT been handed to the offline queue (failed preparation, or a
  // caller without the queue). Queued photos are owned by the queue and keep uploading.
  const removePendingPhoto = (type, photoId) => {
    const purpose = toPurpose(type);
    const removed = pendingPhotos[purpose].find((p) => p.id === photoId);
    if (!removed || removed.queueId) return;
    if (removed.status !== "failed" && offlineRef.current.queuePhotoUpload) return;
    setPendingPhotos((prev) => ({
      ...prev,
      [purpose]: prev[purpose].filter((p) => p.id !== photoId),
    }));
    if (!inFlightRef.current.has(photoId)) {
      releaseUris([removed.uri], new Set([photoId]));
    }
  };

  // Retry local photos whose preparation / upload failed (tap the thumbnail).
  const retryPendingPhoto = (type, photoId) => {
    const purpose = toPurpose(type);
    const item = pendingPhotos[purpose].find((p) => p.id === photoId);
    if (!item || item.status !== "failed" || inFlightRef.current.has(photoId)) return;
    // Security L-2: a failed photo is only retried on the job it was captured for.
    if (item.jobKey !== undefined && item.jobKey !== jobKeyRef.current) return;
    if (!checkClosedGate()) return;
    updateItem(photoId, { status: "syncing" });
    setUploadStatus((prev) => ({ ...prev, [purpose]: null }));
    inFlightRef.current.add(photoId);
    void syncItem(item, purpose, jobKeyRef.current, item.jobKey ?? jobKeyRef.current);
  };

  // Kept for backwards compatibility: photos now upload in the background as soon as they are
  // captured, so this only retries failed ones. It never blocks on the network.
  const uploadPendingPhotos = async (type) => {
    const purpose = toPurpose(type);
    for (const p of pendingPhotos[purpose]) {
      if (p && p.status === "failed") retryPendingPhoto(purpose, p.id);
    }
  };

  return {
    uploadingPhoto,
    takePicture,
    pendingPhotos,
    uploadStatus,
    stageCameraPhoto,
    removePendingPhoto,
    retryPendingPhoto,
    uploadPendingPhotos,
  };
}

export const BEFORE_PHOTO_START_REQUIRED =
  "Start the job to take before photos.";

export const PHOTO_UPLOAD_FAILED_MESSAGE =
  "Could not upload photo. Please try again.";

export const PHOTO_NOT_ACCEPTED_MESSAGE =
  "A photo wasn't accepted by the server. Please take it again.";

// Before photos require the job to be started (in_progress). Callers/tests passing a job
// without a status field remain allowed for backwards compatibility.
export function isBeforePhotoAllowed(job) {
  if (!job || job.status === undefined || job.status === null || job.status === "") {
    return true;
  }
  return normalizeJobStatus(job.status) === "in_progress";
}

export default usePhotoCapture;
