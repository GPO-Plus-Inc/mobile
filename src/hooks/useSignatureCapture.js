import { useState } from "react";
import { Alert } from "react-native";
import { v1 } from "@/api/v1";
import { pngDataUrlFromBase64, validateSignature } from "@/utils/uploadRules";
import {
  isNetworkError,
  queueSignatureOffline,
  SAVED_OFFLINE_MESSAGE,
} from "@/utils/offlineCapture";

// offline: { isOnline, queueSignatureUpload } from useOfflineSync.
export function useSignatureCapture(job, fetchJobDetail, offline = {}) {
  const [showSignatureModal, setShowSignatureModal] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [savingSignature, setSavingSignature] = useState(false);

  const handleSignature = async (signatureDataUrl) => {
    if (!customerName.trim()) {
      Alert.alert("Error", "Please enter the customer's name");
      return;
    }

    setSavingSignature(true);

    try {
      // Real PNG, 1 MB or less; rejected here before any upload.
      const { bytes } = pngDataUrlFromBase64(signatureDataUrl);
      const saveForLater = async () => {
        const queued = await queueSignatureOffline(offline.queueSignatureUpload, {
          jobId: job.id,
          dataUrl: signatureDataUrl,
          signerName: customerName.trim(),
        });
        if (!queued.ok) throw new Error(queued.error);
        setShowSignatureModal(false);
        setCustomerName("");
        Alert.alert("Signature saved", SAVED_OFFLINE_MESSAGE);
      };
      if (offline.isOnline === false && offline.queueSignatureUpload) {
        await saveForLater();
        return;
      }
      const blob = await (await fetch(signatureDataUrl)).blob();
      const sizeError = validateSignature({ size: blob.size, bytes });
      if (sizeError) throw new Error(sizeError);
      const uploadResult = await v1.uploadJobFile(job.id, {
        blob,
        contentType: "image/png",
        purpose: "signature",
      });
      if (!uploadResult.ok) {
        throw new Error(uploadResult.error);
      }
      const response = await v1.createSignature(job.id, {
        storage_key: uploadResult.storageKey,
        ...(uploadResult.storageKey ? {} : { signature_url: uploadResult.url }),
        signer_name: customerName.trim(),
      });
      if (!response.ok) {
        throw new Error(response.data?.error || "Failed to save signature");
      }
      setShowSignatureModal(false);
      setCustomerName("");
      await fetchJobDetail();
      Alert.alert("Success", "Customer signature saved successfully!");
    } catch (error) {
      if (isNetworkError(error) && offline.queueSignatureUpload) {
        try {
          await queueSignatureOffline(offline.queueSignatureUpload, {
            jobId: job.id,
            dataUrl: signatureDataUrl,
            signerName: customerName.trim(),
          });
          setShowSignatureModal(false);
          setCustomerName("");
          Alert.alert("Signature saved", SAVED_OFFLINE_MESSAGE);
          return;
        } catch {}
      }
      console.error("Failed to save signature:", error);
      Alert.alert("Error", `Failed to save signature: ${error.message}`);
    } finally {
      setSavingSignature(false);
    }
  };

  const openSignatureModal = (clientName) => {
    setCustomerName(clientName || "");
    setShowSignatureModal(true);
  };

  const closeSignatureModal = () => {
    setShowSignatureModal(false);
    setCustomerName("");
  };

  return {
    showSignatureModal,
    customerName,
    savingSignature,
    setCustomerName,
    handleSignature,
    openSignatureModal,
    closeSignatureModal,
  };
}
