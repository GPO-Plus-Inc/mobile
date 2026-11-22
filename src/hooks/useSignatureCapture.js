import { useState } from "react";
import { Alert } from "react-native";
import { v1 } from "@/api/v1";
import { pngDataUrlFromBase64, validateSignature } from "@/utils/uploadRules";

export function useSignatureCapture(job, fetchJobDetail) {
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
