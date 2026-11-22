import { useState } from "react";
import { convertToJpeg } from "@/utils/photoPrep";
import { Alert } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { v1 } from "@/api/v1";

export function usePhotoCapture(job, fetchJobDetail) {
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
          // presign -> PUT bytes -> confirm attachment (Uploadcare is gone)
          const purpose =
            String(type).toLowerCase() === "after" ? "after" : "before";
          // Always JPEG on the device (server cannot decode HEIC), ~0.8 quality,
          // downscaled if still over 15 MB.
          const jpeg = await convertToJpeg(result.assets[0].uri);
          const blob = await (await fetch(jpeg.uri)).blob();
          const uploadResult = await v1.uploadJobFile(job.id, {
            blob,
            contentType: "image/jpeg",
            purpose,
          });
          if (!uploadResult.ok) {
            throw new Error(uploadResult.error);
          }
          const response = await v1.createAttachment(job.id, {
            storage_key: uploadResult.storageKey,
            file_url: uploadResult.url,
            caption: `${type} photo`,
            purpose,
          });
          if (!response.ok) {
            throw new Error(
              response.data?.error || "Failed to save attachment",
            );
          }
          await fetchJobDetail();
          Alert.alert("Success", `${type} photo uploaded successfully!`);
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
