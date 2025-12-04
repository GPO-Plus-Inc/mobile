import { useState } from "react";
import { Alert } from "react-native";

export function useSignatureCapture(job, upload, fetchJobDetail) {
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
      const uploadResult = await upload({
        base64: signatureDataUrl,
      });

      if (uploadResult && uploadResult.url) {
        const response = await fetch(`/api/jobs/${job.id}/signatures`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            signature_url: uploadResult.url,
            signer_name: customerName.trim(),
          }),
        });

        if (response.ok) {
          setShowSignatureModal(false);
          setCustomerName("");
          await fetchJobDetail();
          Alert.alert("Success", "Customer signature saved successfully!");
        } else {
          throw new Error("Failed to save signature");
        }
      } else if (uploadResult && uploadResult.error) {
        throw new Error(uploadResult.error);
      } else {
        throw new Error("Upload failed - no URL returned");
      }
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
