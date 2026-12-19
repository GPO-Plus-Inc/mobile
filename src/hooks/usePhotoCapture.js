import { useState, useRef } from "react";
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

function pluralPhotos(n) {
  return n === 1 ? "1 photo" : `${n} photos`;
}

// offline: { isOnline, queuePhotoUpload } from useOfflineSync.
// Keep usePhotoCapture as the first export (template-cleanup.qa.test.js).
export function usePhotoCapture(job, fetchJobDetail, offline = {}) {
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [pendingPhotos, setPendingPhotos] = useState({ before: [], after: [] });
  const [uploadStatus, setUploadStatus] = useState({ before: null, after: null });
  const nextIdRef = useRef(1);

  const checkBeforeGate = (purpose) => {
    if (purpose === "before" && !isBeforePhotoAllowed(job)) {
      Alert.alert("Job Not Started", BEFORE_PHOTO_START_REQUIRED);
      return false;
    }
    return true;
  };

  const uploadOneUri = async (uri, type, purpose) => {
    // Always JPEG on the device (server cannot decode HEIC), ~0.8 quality,
    // downscaled if still over 15 MB.
    const jpeg = await convertToJpeg(uri);
    const blob = await (await fetch(jpeg.uri)).blob();
    const queueOffline = async () => {
      const queued = await queuePhotoOffline(offline.queuePhotoUpload, {
        jobId: job.id,
        uri: jpeg.uri,
        size: blob.size,
        caption: `${type} photo`,
        purpose,
      });
      if (!queued.ok) throw new Error(queued.error);
      return "queued";
    };

    if (offline.isOnline === false && offline.queuePhotoUpload) {
      return queueOffline();
    }

    try {
      const uploadResult = await v1.uploadJobFile(job.id, {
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
      const response = await v1.createAttachment(job.id, {
        storage_key: uploadResult.storageKey,
        file_url: uploadResult.url,
        caption: `${type} photo`,
        purpose,
      });
      if (!response.ok) {
        throw new Error("Failed to save attachment");
      }
      return "uploaded";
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
          const outcome = await uploadOneUri(result.assets[0].uri, type, purpose);
          if (outcome === "queued") {
            setUploadStatus((prev) => ({
              ...prev,
              [purpose]: { kind: "offline", message: SAVED_OFFLINE_MESSAGE },
            }));
            Alert.alert("Photo saved", `${SAVED_OFFLINE_MESSAGE}`);
            return;
          }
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
        const added = result.assets
          .filter((a) => a && typeof a.uri === "string" && a.uri.length > 0)
          .map((a) => ({ id: `local-${nextIdRef.current++}`, uri: a.uri }));
        if (added.length > 0) {
          setPendingPhotos((prev) => ({
            ...prev,
            [purpose]: [...prev[purpose], ...added],
          }));
          setUploadStatus((prev) => ({ ...prev, [purpose]: null }));
        }
      }
    } catch (error) {
      console.error("Failed to take picture:", error);
    }
  };

  // MQA-13 + MQA-14: Multi-select photos from library into the batch (no crop, no per-photo popup).
  const pickLibraryPhotos = async (type) => {
    const purpose = toPurpose(type);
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
        const added = result.assets
          .filter((a) => a && typeof a.uri === "string" && a.uri.length > 0)
          .map((a) => ({ id: `local-${nextIdRef.current++}`, uri: a.uri }));
        if (added.length > 0) {
          setPendingPhotos((prev) => ({
            ...prev,
            [purpose]: [...prev[purpose], ...added],
          }));
          setUploadStatus((prev) => ({ ...prev, [purpose]: null }));
        }
      }
    } catch (error) {
      console.error("Failed to pick photos:", error);
    }
  };

  const removePendingPhoto = (type, photoId) => {
    const purpose = toPurpose(type);
    setPendingPhotos((prev) => ({
      ...prev,
      [purpose]: prev[purpose].filter((p) => p.id !== photoId),
    }));
  };

  // MQA-14: Upload all staged photos for a category in one batch with a single inline summary.
  const uploadPendingPhotos = async (type) => {
    const purpose = toPurpose(type);
    if (!checkBeforeGate(purpose)) return;

    const batch = pendingPhotos[purpose];
    if (!Array.isArray(batch) || batch.length === 0) return;

    setUploadingPhoto(true);
    let uploadedCount = 0;
    let queuedCount = 0;
    const failed = [];

    try {
      for (const item of batch) {
        try {
          const outcome = await uploadOneUri(item.uri, purpose, purpose);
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

      setPendingPhotos((prev) => ({
        ...prev,
        [purpose]: failed,
      }));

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
