// vc14 item 3: the Photos tab is the read-only Photos gallery (same design and metadata as the Web Admin
// Photos page), scoped by the API to the jobs assigned to a Technician / DSD Driver.
// MQA-25: read-only. No picker of existing photos, no camera and no control that adds photos on this tab.
import { View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { BLEND } from "@/constants/brand";
import { PhotosGallery } from "@/components/Photos/PhotosGallery";

export default function PhotosScreen() {
  return (
    <View style={{ flex: 1, backgroundColor: BLEND.screen }} testID="photos-screen">
      <StatusBar style="light" />
      <PhotosGallery />
    </View>
  );
}
