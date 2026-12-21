import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { v1 } from "@/api/v1";
import { pngDataUrlFromBase64, validateSignature } from "@/utils/uploadRules";
import {
  isNetworkError,
  queueSignatureOffline,
  SAVED_OFFLINE_MESSAGE,
} from "@/utils/offlineCapture";
import {
  writeSignatureFile,
  deleteSignatureFile,
  blobFromFileUri,
  isLocalFileError,
} from "@/utils/signatureFile";
import { customerReviewFields } from "@/utils/customerReview";
import { notifyServerRefresh } from "@/utils/syncRefresh";
import {
  normalizeCustomerFeedback,
  toggleCustomerRating,
  CUSTOMER_FEEDBACK_MAX_LENGTH,
} from "@/utils/customerReview";
import { showToast } from "@/utils/toast";

// An upload/confirm result that failed without an HTTP answer (status 0) is a connectivity failure.
function resultIsNetwork(result) {
  // uploadJobFile marks a presign network failure / timeout with network: true and status 0.
  return Boolean(result) && (result.network === true || result.status === 0);
}

class SignatureStepError extends Error {
  constructor(message, { status, network = false } = {}) {
    super(message);
    this.name = "SignatureStepError";
    this.status = status;
    this.network = network;
  }
}

// offline: { isOnline, queueSignatureUpload } from useOfflineSync.
export function useSignatureCapture(job, fetchJobDetail, offline = {}) {
  const [showSignatureModal, setShowSignatureModal] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [savingSignature, setSavingSignature] = useState(false);
  // Optional Customer Review (SPEC.md): 1..5 or null, and free text (<= 2000 chars).
  const [customerRating, setCustomerRatingState] = useState(null);
  const [customerFeedback, setCustomerFeedbackState] = useState("");
  // The save reads the review from refs so the pad's Save always uses the latest values.
  const ratingRef = useRef(null);
  const feedbackRef = useRef("");

  const setCustomerRating = (value) => {
    const next = toggleCustomerRating(ratingRef.current, value);
    ratingRef.current = next;
    setCustomerRatingState(next);
  };
  const setCustomerFeedback = (text) => {
    const next = typeof text === "string" ? text.slice(0, CUSTOMER_FEEDBACK_MAX_LENGTH) : "";
    feedbackRef.current = next;
    setCustomerFeedbackState(next);
  };
  const resetReview = () => {
    ratingRef.current = null;
    feedbackRef.current = "";
    setCustomerRatingState(null);
    setCustomerFeedbackState("");
  };

  const closeAndReset = () => {
    setShowSignatureModal(false);
    setCustomerName("");
    resetReview();
  };

  // A different active job never inherits the previous job's review (or open modal).
  const jobId = job?.id;
  const lastJobId = useRef(jobId);
  useEffect(() => {
    if (lastJobId.current !== jobId) {
      lastJobId.current = jobId;
      closeAndReset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  const handleSignature = async (signatureDataUrl) => {
    if (!customerName.trim()) {
      Alert.alert("Error", "Please enter the customer's name");
      return;
    }

    setSavingSignature(true);
    const signerName = customerName.trim();
    let fileUri = null;
    let queued = false;
    // Snapshot the optional review at the moment Save is tapped.
    const review = {
      customerRating: ratingRef.current,
      customerFeedback: normalizeCustomerFeedback(feedbackRef.current),
    };

    try {
      // Real PNG, 1 MB or less; rejected here before any upload.
      let bytes;
      try {
        ({ bytes } = pngDataUrlFromBase64(signatureDataUrl));
      } catch {
        Alert.alert(SIGNATURE_FAILED_TITLE, SIGNATURE_INVALID_MESSAGE);
        return;
      }
      const queueForLater = async () => {
        // The queued item keeps the data URL (small, <= 1 MB, survives cache eviction);
        // the sync drain writes it to a cache file before uploading.
        const q = await queueSignatureOffline(offline.queueSignatureUpload, {
          jobId: job.id,
          dataUrl: signatureDataUrl,
          signerName,
          review,
        });
        if (!q.ok) throw new SignatureStepError("queue refused", { status: 422 });
        queued = true;
        closeAndReset();
        showToast("Signature saved. " + SAVED_OFFLINE_MESSAGE);
      };
      if (offline.isOnline === false && offline.queueSignatureUpload) {
        await queueForLater();
        return;
      }

      // Android-safe: write the PNG to a cache file and read it back from file://.
      // Never fetch(dataUrl): Android reports that local read as "Network request failed".
      const file = await writeSignatureFile(signatureDataUrl);
      fileUri = file.uri;
      const blob = await blobFromFileUri(fileUri);
      const sizeError = validateSignature({ size: blob.size || bytes.length, bytes });
      if (sizeError) throw new SignatureStepError("invalid", { status: 422 });

      let uploadResult;
      try {
        uploadResult = await v1.uploadJobFile(job.id, {
          blob,
          contentType: "image/png",
          purpose: "signature",
        });
      } catch (e) {
        if (isNetworkError(e)) throw e;
        throw new SignatureStepError("upload failed", { status: e?.status });
      }
      if (!uploadResult.ok) {
        if (resultIsNetwork(uploadResult)) throw new TypeError("Network request failed");
        throw new SignatureStepError("upload refused", { status: uploadResult.status || 400 });
      }
      let response;
      try {
        response = await v1.createSignature(job.id, {
          storage_key: uploadResult.storageKey,
          ...(uploadResult.storageKey ? {} : { signature_url: uploadResult.url }),
          signer_name: signerName,
          ...customerReviewFields(review),
        });
      } catch (e) {
        if (isNetworkError(e)) throw e;
        throw new SignatureStepError("save failed", { status: e?.status });
      }
      if (!response.ok) {
        if (response.status === 0) throw new TypeError("Network request failed");
        throw new SignatureStepError("save refused", { status: response.status });
      }
      closeAndReset();
      // Refresh this job (signature list) and any other mounted job views.
      await fetchJobDetail();
      notifyServerRefresh({ jobId: job.id, reason: "signature" });
      showToast(SIGNATURE_SAVED_MESSAGE);
    } catch (error) {
      if (!queued && isNetworkError(error) && offline.queueSignatureUpload) {
        try {
          const q = await queueSignatureOffline(offline.queueSignatureUpload, {
            jobId: job.id,
            dataUrl: signatureDataUrl,
            signerName,
            review,
          });
          if (q.ok) {
            closeAndReset();
            showToast("Signature saved. " + SAVED_OFFLINE_MESSAGE);
            return;
          }
        } catch {}
      }
      console.error("Failed to save signature");
      if (isLocalFileError(error)) {
        Alert.alert(
          SIGNATURE_FAILED_TITLE,
          error.invalid ? SIGNATURE_INVALID_MESSAGE : SIGNATURE_STORAGE_MESSAGE,
        );
      } else if (error instanceof SignatureStepError && error.status >= 400 && error.status < 500) {
        Alert.alert(SIGNATURE_FAILED_TITLE, SIGNATURE_REJECTED_MESSAGE);
      } else {
        Alert.alert(SIGNATURE_FAILED_TITLE, SIGNATURE_FAILED_MESSAGE);
      }
    } finally {
      // The online path's cache file is temporary: remove it once the attempt is over.
      // Queued items never reference it (they keep the data URL).
      if (fileUri) await deleteSignatureFile(fileUri);
      setSavingSignature(false);
    }
  };

  const openSignatureModal = (clientName) => {
    setCustomerName(clientName || "");
    setShowSignatureModal(true);
  };

  const closeSignatureModal = () => {
    closeAndReset();
  };

  return {
    showSignatureModal,
    customerName,
    savingSignature,
    customerRating,
    customerFeedback,
    setCustomerRating,
    setCustomerFeedback,
    setCustomerName,
    handleSignature,
    openSignatureModal,
    closeSignatureModal,
  };
}

// Fixed user text only: never a server message or an exception message.
export const SIGNATURE_SAVED_TITLE = "Success";
export const SIGNATURE_SAVED_MESSAGE = "Customer signature saved successfully!";
export const SIGNATURE_FAILED_TITLE = "Signature not saved";
export const SIGNATURE_FAILED_MESSAGE =
  "The signature couldn't be saved. Please try again.";
export const SIGNATURE_INVALID_MESSAGE =
  "The signature couldn't be read. Please clear it and sign again.";
export const SIGNATURE_REJECTED_MESSAGE =
  "The server didn't accept this signature. Please try again.";
export const SIGNATURE_STORAGE_MESSAGE =
  "The signature couldn't be saved on this phone. Please try again.";

// QA M-1: the module-load smoke test reads `default ?? first export`; export the hook as default
// so it is found regardless of the alphabetical order of the named exports.
export default useSignatureCapture;
