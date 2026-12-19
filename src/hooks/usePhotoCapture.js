import { useState, useRef, useEffect, useCallback } from "react";
import { convertToJpeg } from "@/utils/photoPrep";
import {
  isNetworkError,
  queuePhotoOffline,
  SAVED_OFFLINE_MESSAGE,
} from "@/utils/offlineCapture";
import { normalizeJobStatus } from "@/utils/jobStatusActions";
import { Alert } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { v1 } from "@/api/v1";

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
export function usePhotoCapture(job, fetchJobDetail, offline = {}) {
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  // Security L-2: the staged batch is bound to the job it was staged on.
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

  // Latest staged items (both purposes) and in-flight uploads, for cleanup decisions.
  const stagedRef = useRef({ jobKey, items: [] });
  stagedRef.current = {
    jobKey: pendingState.jobKey,
    items: [...pendingState.photos.before, ...pendingState.photos.after],
  };
  const jobKeyRef = useRef(jobKey);
  jobKeyRef.current = jobKey;
  const inFlightRef = useRef(new Set()); // staged item ids currently uploading

  // True when another staged item (not in exceptIds) still uses this URI.
  const stillReferenced = (uri, exceptIds) =>
    stagedRef.current.items.some((p) => p && p.uri === uri && !exceptIds.has(p.id));

  const releaseUris = (uris, exceptIds = new Set()) => {
    const drop = uris.filter(
      (u, i, arr) => typeof u === "string" && u && arr.indexOf(u) === i && !stillReferenced(u, exceptIds),
    );
    if (drop.length > 0) void deleteStagedPhotoFiles(drop);
  };

  // Job id changed on a reused screen instance: drop the previous job's staged batch and its files.
  useEffect(() => {
    if (pendingState.jobKey !== jobKey) {
      const stale = [...pendingState.photos.before, ...pendingState.photos.after];
      setPendingState({ jobKey, photos: EMPTY_PENDING });
      setUploadStatus({ before: null, after: null });
      const uris = stale
        .filter((p) => p && !inFlightRef.current.has(p.id))
        .map((p) => p.uri);
      if (uris.length > 0) void deleteStagedPhotoFiles(uris);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobKey, pendingState.jobKey]);

  // Leaving the screen: delete files of staged photos that were never uploaded.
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
          .filter((p) => p && !inFlight.has(p.id))
          .map((p) => p.uri);
        stagedRef.current = { jobKey: stagedRef.current.jobKey, items: [] };
        if (uris.length > 0) void deleteStagedPhotoFiles(uris);
      });
    };
  }, []);

  const checkClosedGate = () => {
    if (isClosedJob(job)) {
      Alert.alert("Job Closed", PHOTO_JOB_CLOSED_MESSAGE);
      return false;
    }
    return true;
  };

  // Stage picker results for the job that was open when the picker started. If the screen now
  // shows a different job (route id changed while the picker was open), discard them instead.
  const stageAssets = (purpose, assets, startedForJobKey) => {
    const added = (Array.isArray(assets) ? assets : [])
      .filter((a) => a && typeof a.uri === "string" && a.uri.length > 0)
      .map((a) => ({ id: `local-${nextIdRef.current++}`, uri: a.uri }));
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
  };

  const checkBeforeGate = (purpose) => {
    if (purpose === "before" && !isBeforePhotoAllowed(job)) {
      Alert.alert("Job Not Started", BEFORE_PHOTO_START_REQUIRED);
      return false;
    }
    return true;
  };

  const uploadOneUri = async (uri, type, purpose, targetJobId = job?.id ?? job?._id) => {
    // Always JPEG on the device (server cannot decode HEIC), ~0.8 quality,
    // downscaled if still over 15 MB.
    const jpeg = await convertToJpeg(uri);
    const blob = await (await fetch(jpeg.uri)).blob();
    const queueOffline = async () => {
      const queued = await queuePhotoOffline(offline.queuePhotoUpload, {
        jobId: targetJobId,
        uri: jpeg.uri,
        size: blob.size,
        caption: `${type} photo`,
        purpose,
      });
      if (!queued.ok) throw new Error(queued.error);
      // The offline queue now owns jpeg.uri (it replays from that file); callers must keep it.
      return { outcome: "queued", jpegUri: jpeg.uri };
    };

    if (offline.isOnline === false && offline.queuePhotoUpload) {
      return queueOffline();
    }

    try {
      const uploadResult = await v1.uploadJobFile(targetJobId, {
        blob,
        contentType: "image/jpeg",
        purpose,
      });
      if (!uploadResult.ok) {
        // Presign network failure / timeout (no HTTP answer): keep the old thrown-network
        // behavior so the photo is queued offline instead of shown as refused.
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
      if (isNetworkError(error) && offline.queuePhotoUpload) {
        return queueOffline();
      }
      throw error;
    }
  };

  // Single immediate capture (kept for backwards compatibility with existing callers/tests).
  // MQA-13: allowsEditing is false (no forced crop).
  // MQA-14: no per-photo "Photo uploaded successfully" popup; shows inline status instead.
  const takePicture = async (type) => {
    const purpose = toPurpose(type);
    if (!checkClosedGate()) return;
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

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        quality: 0.8,
      });

      if (!result.canceled && result.assets && result.assets[0]) {
        setUploadingPhoto(true);
        try {
          const sourceUri = result.assets[0].uri;
          const { outcome, jpegUri } = await uploadOneUri(sourceUri, type, purpose);
          if (outcome === "queued") {
            // Keep jpegUri: the queued upload replays from it. The picker copy can go.
            if (jpegUri !== sourceUri) releaseUris([sourceUri]);
            setUploadStatus((prev) => ({
              ...prev,
              [purpose]: { kind: "offline", message: SAVED_OFFLINE_MESSAGE },
            }));
            Alert.alert("Photo saved", `${SAVED_OFFLINE_MESSAGE}`);
            return;
          }
          releaseUris([sourceUri, jpegUri]);
          await fetchJobDetail();
          setUploadStatus((prev) => ({
            ...prev,
            [purpose]: { kind: "success", message: "1 photo uploaded." },
          }));
        } catch (error) {
          console.error("Failed to upload photo:", error);
          setUploadStatus((prev) => ({
            ...prev,
            [purpose]: { kind: "error", message: PHOTO_UPLOAD_FAILED_MESSAGE },
          }));
          Alert.alert("Error", PHOTO_UPLOAD_FAILED_MESSAGE);
        } finally {
          setUploadingPhoto(false);
        }
      }
    } catch (error) {
      console.error("Failed to take picture:", error);
      setUploadingPhoto(false);
    }
  };

  // MQA-13 + MQA-14: Rapid camera capture into a local batch (no crop, no per-photo popup).
  const stageCameraPhoto = async (type) => {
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

  // MQA-13 + MQA-14: Multi-select photos from library into the batch (no crop, no per-photo popup).
  const pickLibraryPhotos = async (type) => {
    const purpose = toPurpose(type);
    if (!checkClosedGate()) return;
    const startedForJobKey = jobKeyRef.current;
    if (!checkBeforeGate(purpose)) return;

    try {
      if (typeof ImagePicker.requestMediaLibraryPermissionsAsync === "function") {
        const permissionResult =
          await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permissionResult.granted) {
          Alert.alert(
            "Permission Required",
            "Photo library permission is required to select photos",
          );
          return;
        }
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        allowsMultipleSelection: true,
        quality: 0.8,
      });

      if (!result.canceled && Array.isArray(result.assets) && result.assets.length > 0) {
        stageAssets(purpose, result.assets, startedForJobKey);
      }
    } catch (error) {
      console.error("Failed to pick photos:", error);
    }
  };

  const removePendingPhoto = (type, photoId) => {
    const purpose = toPurpose(type);
    const removed = pendingPhotos[purpose].find((p) => p.id === photoId);
    setPendingPhotos((prev) => ({
      ...prev,
      [purpose]: prev[purpose].filter((p) => p.id !== photoId),
    }));
    // Security L-2: delete the removed photo's cached file (unless still used / queued).
    if (removed && !inFlightRef.current.has(photoId)) {
      releaseUris([removed.uri], new Set([photoId]));
    }
  };

  // MQA-14: Upload all staged photos for a category in one batch with a single inline summary.
  const uploadPendingPhotos = async (type) => {
    const purpose = toPurpose(type);
    if (!checkClosedGate()) return;
    if (!checkBeforeGate(purpose)) return;

    // Security L-2: only upload a batch staged for the job currently shown.
    if (pendingState.jobKey !== jobKey) return;
    const batchJobKey = jobKey;
    const batchJobId = job?.id ?? job?._id;
    const batch = pendingPhotos[purpose];
    if (!Array.isArray(batch) || batch.length === 0) return;

    setUploadingPhoto(true);
    let uploadedCount = 0;
    let queuedCount = 0;
    const failed = [];
    const done = []; // { item, outcome, jpegUri }
    const batchIds = new Set(batch.map((b) => b.id));
    for (const b of batch) inFlightRef.current.add(b.id);

    try {
      for (const item of batch) {
        if (jobKeyRef.current !== batchJobKey) {
          // The screen moved to another job mid-batch: never upload the rest to the new job.
          failed.push(item);
          continue;
        }
        try {
          const { outcome, jpegUri } = await uploadOneUri(item.uri, purpose, purpose, batchJobId);
          done.push({ item, outcome, jpegUri });
          if (outcome === "queued") {
            queuedCount += 1;
          } else {
            uploadedCount += 1;
          }
        } catch (error) {
          console.error("Failed to upload photo in batch:", error);
          failed.push(item);
        }
      }

      for (const b of batch) inFlightRef.current.delete(b.id);
      const jobChanged = stagedRef.current.jobKey !== batchJobKey || jobKeyRef.current !== batchJobKey;
      if (jobChanged) {
        // Items not handed off belong to the previous job: drop their files.
        void deleteStagedPhotoFiles(failed.map((f) => f.uri));
      } else {
        setPendingPhotos((prev) => ({
          ...prev,
          [purpose]: failed,
        }));
      }

      // Security L-2: best-effort delete cached files of photos that were uploaded, or handed to
      // the offline queue (the queue replays from jpegUri, which is kept when queued).
      const failedUris = new Set(failed.map((f) => f.uri));
      const release = [];
      for (const d of done) {
        if (!failedUris.has(d.item.uri)) release.push(d.item.uri);
        if (d.outcome === "uploaded" && d.jpegUri) release.push(d.jpegUri);
        // Queued: jpegUri stays (the queue replays from it, and deleteStagedPhotoFiles also skips
        // any URI the queue references). The separate picker copy can go.
      }
      // Every batch item that was handed off is no longer staged, even though state has not
      // re-rendered yet.
      const exceptIds = new Set([...batchIds].filter((id) => !failed.some((f) => f.id === id)));
      releaseUris(release.filter(Boolean), exceptIds);

      if (uploadedCount > 0) {
        await fetchJobDetail();
      }

      if (failed.length === 0 && queuedCount === 0) {
        setUploadStatus((prev) => ({
          ...prev,
          [purpose]: {
            kind: "success",
            message: `${pluralPhotos(uploadedCount)} uploaded.`,
          },
        }));
      } else if (failed.length === 0 && uploadedCount === 0 && queuedCount > 0) {
        setUploadStatus((prev) => ({
          ...prev,
          [purpose]: {
            kind: "offline",
            message: `${pluralPhotos(queuedCount)} saved offline. They will upload when you're back online.`,
          },
        }));
      } else if (failed.length === 0) {
        setUploadStatus((prev) => ({
          ...prev,
          [purpose]: {
            kind: "offline",
            message: `${pluralPhotos(uploadedCount)} uploaded, ${pluralPhotos(queuedCount)} saved offline.`,
          },
        }));
      } else {
        const done = uploadedCount + queuedCount;
        const msg =
          done > 0
            ? `${done} saved, ${failed.length} failed. Tap Upload to try again.`
            : PHOTO_UPLOAD_FAILED_MESSAGE;
        setUploadStatus((prev) => ({
          ...prev,
          [purpose]: { kind: "error", message: msg },
        }));
      }
    } finally {
      setUploadingPhoto(false);
    }
  };

  return {
    uploadingPhoto,
    takePicture,
    pendingPhotos,
    uploadStatus,
    stageCameraPhoto,
    pickLibraryPhotos,
    removePendingPhoto,
    uploadPendingPhotos,
  };
}

export const BEFORE_PHOTO_START_REQUIRED =
  "Start the job to take before photos.";

export const PHOTO_UPLOAD_FAILED_MESSAGE =
  "Could not upload photo. Please try again.";

// Before photos require the job to be started (in_progress). Callers/tests passing a job
// without a status field remain allowed for backwards compatibility.
export function isBeforePhotoAllowed(job) {
  if (!job || job.status === undefined || job.status === null || job.status === "") {
    return true;
  }
  return normalizeJobStatus(job.status) === "in_progress";
}

export default usePhotoCapture;
