import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from "react-native";
import { Image } from "expo-image";
import { Camera } from "lucide-react-native";
import MissingImage, { hasImageUrl } from "@/components/MissingImage";

function PhotoGallery({ photos, emptyMessage }) {
  if (photos.length === 0) {
    return (
      <View
        style={{
          width: 80,
          height: 80,
          borderRadius: 8,
          borderWidth: 2,
          borderColor: "#E5E7EB",
          borderStyle: "dashed",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Camera size={24} color="#9CA3AF" />
        <Text style={{ fontSize: 10, color: "#9CA3AF", marginTop: 4 }}>
          {emptyMessage}
        </Text>
      </View>
    );
  }

  return (
    <>
      {photos.map((photo) =>
        !hasImageUrl(photo.file_url) ? (
          <MissingImage key={photo.id} testID="photo-missing" />
        ) : (
        <Image
          key={photo.id}
          source={{ uri: photo.file_url }}
          style={{
            width: 80,
            height: 80,
            borderRadius: 8,
            marginRight: 8,
          }}
          contentFit="cover"
        />
        ),
      )}
    </>
  );
}

function PhotoCategory({
  title,
  count,
  photos,
  onTakePhoto,
  uploadingPhoto,
  buttonColor,
  buttonLabel,
  canCapture = true,
}) {
  return (
    <View style={{ marginBottom: 20 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          marginBottom: 12,
        }}
      >
        <Text
          style={{
            fontSize: 14,
            fontWeight: "500",
            color: "#6B7280",
            flex: 1,
          }}
        >
          {title} ({count})
        </Text>
        {canCapture && (
        <TouchableOpacity
          testID="photo-capture"
          onPress={onTakePhoto}
          disabled={uploadingPhoto}
          style={{
            flexDirection: "row",
            alignItems: "center",
            backgroundColor: buttonColor,
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: 6,
          }}
        >
          {uploadingPhoto ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <>
              <Camera size={16} color="#fff" />
              <Text
                style={{
                  fontSize: 12,
                  color: "#fff",
                  marginLeft: 6,
                  fontWeight: "500",
                }}
              >
                {buttonLabel}
              </Text>
            </>
          )}
        </TouchableOpacity>
        )}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <PhotoGallery photos={photos} emptyMessage="No photos" />
      </ScrollView>
    </View>
  );
}

export function PhotoSection({
  beforePhotos,
  afterPhotos,
  takePicture,
  uploadingPhoto,
  canCapture = true,
}) {
  return (
    <View
      style={{
        backgroundColor: "#fff",
        borderRadius: 12,
        padding: 16,
        marginBottom: 16,
      }}
    >
      <Text
        style={{
          fontSize: 16,
          fontWeight: "600",
          color: "#374151",
          marginBottom: 16,
        }}
      >
        Photos
      </Text>

      <PhotoCategory
        title="Before Photos"
        count={beforePhotos.length}
        photos={beforePhotos}
        onTakePhoto={() => takePicture("before")}
        uploadingPhoto={uploadingPhoto}
        buttonColor="#EF4444"
        buttonLabel="Take Before"
        canCapture={canCapture}
      />

      <PhotoCategory
        title="After Photos"
        count={afterPhotos.length}
        photos={afterPhotos}
        onTakePhoto={() => takePicture("after")}
        uploadingPhoto={uploadingPhoto}
        buttonColor="#10B981"
        buttonLabel="Take After"
        canCapture={canCapture}
      />
    </View>
  );
}
