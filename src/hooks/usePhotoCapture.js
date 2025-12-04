import { useState } from "react";
import { Alert } from "react-native";
import * as ImagePicker from "expo-image-picker";

export function usePhotoCapture(job, upload, fetchJobDetail) {
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const takePicture = async (type) => {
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
        allowsEditing: true,
        aspect: [4, 3],
        quality: 0.8,
      });

      if (!result.canceled && result.assets[0]) {
        setUploadingPhoto(true);

        try {
          const asset = {
            uri: result.assets[0].uri,
            name: `${type}_${Date.now()}.jpg`,
            mimeType: "image/jpeg",
          };

          const uploadResult = await upload({
            reactNativeAsset: asset,
          });

          if (uploadResult && uploadResult.url) {
            const response = await fetch(`/api/jobs/${job.id}/attachments`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                file_url: uploadResult.url,
                file_type: "image",
                caption: `${type} photo`,
              }),
            });

            if (response.ok) {
              await fetchJobDetail();
              Alert.alert("Success", `${type} photo uploaded successfully!`);
            } else {
              throw new Error("Failed to save attachment");
            }
          } else if (uploadResult && uploadResult.error) {
            throw new Error(uploadResult.error);
          } else {
            throw new Error("Upload failed - no URL returned");
          }
        } catch (error) {
          console.error("Failed to upload photo:", error);
          Alert.alert("Error", `Failed to upload photo: ${error.message}`);
        } finally {
          setUploadingPhoto(false);
        }
      }
    } catch (error) {
      console.error("Failed to take picture:", error);
      setUploadingPhoto(false);
    }
  };

  return {
    uploadingPhoto,
    takePicture,
  };
}
