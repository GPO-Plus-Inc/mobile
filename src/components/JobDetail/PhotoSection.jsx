import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from "react-native";
import { Image } from "expo-image";
import { Camera, Images, Upload, X } from "lucide-react-native";
import MissingImage, { hasImageUrl } from "@/components/MissingImage";
import { normalizeJobStatus } from "@/utils/jobStatusActions";
import { BEFORE_PHOTO_START_REQUIRED } from "@/hooks/usePhotoCapture";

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

function PendingBatchStrip({
  purpose,
  pending,
  onRemove,
  onUpload,
  uploadingPhoto,
  buttonColor,
}) {
  if (!Array.isArray(pending) || pending.length === 0) return null;
  const label =
    pending.length === 1 ? "Upload 1 Photo" : `Upload ${pending.length} Photos`;

  return (
    <View
      testID={`photo-pending-${purpose}`}
      style={{
        marginTop: 12,
        padding: 10,
        borderRadius: 8,
        backgroundColor: "#F9FAFB",
        borderWidth: 1,
        borderColor: "#E5E7EB",
      }}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: "600",
          color: "#374151",
          marginBottom: 8,
        }}
      >
        Ready to upload ({pending.length})
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ marginBottom: 10 }}
      >
        {pending.map((item) => (
          <View key={item.id} style={{ marginRight: 8, position: "relative" }}>
            <Image
              source={{ uri: item.uri }}
              style={{
                width: 64,
                height: 64,
                borderRadius: 8,
              }}
              contentFit="cover"
            />
            {onRemove && !uploadingPhoto && (
              <TouchableOpacity
                testID={`photo-pending-remove-${item.id}`}
                onPress={() => onRemove(item.id)}
                accessibilityLabel="Remove staged photo"
                style={{
                  position: "absolute",
                  top: -6,
                  right: -6,
                  width: 20,
                  height: 20,
                  borderRadius: 10,
                  backgroundColor: "#111827",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <X size={12} color="#fff" />
              </TouchableOpacity>
            )}
          </View>
        ))}
      </ScrollView>

      <TouchableOpacity
        testID={`photo-batch-upload-${purpose}`}
        onPress={onUpload}
        disabled={uploadingPhoto}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: uploadingPhoto ? "#9CA3AF" : buttonColor,
          paddingVertical: 10,
          borderRadius: 8,
        }}
      >
        {uploadingPhoto ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <>
            <Upload size={16} color="#fff" />
            <Text
              style={{
                fontSize: 14,
                color: "#fff",
                fontWeight: "600",
                marginLeft: 6,
              }}
            >
              {label}
            </Text>
          </>
        )}
      </TouchableOpacity>
    </View>
  );
}

function PhotoCategory({
  purpose,
  title,
  count,
  photos,
  onTakePhoto,
  onPickLibrary,
  pending = [],
  onRemovePending,
  onUploadPending,
  status,
  uploadingPhoto,
  buttonColor,
  buttonLabel,
  canCapture = true,
  gatedMessage = null,
  showPendingBatch = true,
}) {
  const effectiveLabel =
    pending.length > 0 ? "Take Another" : buttonLabel;

  return (
    <View style={{ marginBottom: 4 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          marginBottom: 12,
          flexWrap: "wrap",
          gap: 8,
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
        {canCapture && !gatedMessage && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {onPickLibrary && (
              <TouchableOpacity
                testID={`photo-library-${purpose}`}
                onPress={onPickLibrary}
                disabled={uploadingPhoto}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  backgroundColor: "#F3F4F6",
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: "#D1D5DB",
                }}
              >
                <Images size={15} color="#374151" />
                <Text
                  style={{
                    fontSize: 12,
                    color: "#374151",
                    marginLeft: 5,
                    fontWeight: "500",
                  }}
                >
                  Library
                </Text>
              </TouchableOpacity>
            )}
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
                    {effectiveLabel}
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        )}
      </View>

      {canCapture && gatedMessage ? (
        <Text
          testID="before-photo-start-gate"
          style={{
            fontSize: 13,
            color: "#6B7280",
            marginBottom: 10,
          }}
        >
          {gatedMessage}
        </Text>
      ) : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <PhotoGallery photos={photos} emptyMessage="No photos" />
      </ScrollView>

      {/* Security L-3 (PR #75): no staged-batch strip / Upload button on a closed job or when the
          user cannot capture photos. */}
      {showPendingBatch ? (
        <PendingBatchStrip
          purpose={purpose}
          pending={pending}
          onRemove={onRemovePending}
          onUpload={onUploadPending}
          uploadingPhoto={uploadingPhoto}
          buttonColor={buttonColor}
        />
      ) : null}

      {status && status.message ? (
        <Text
          testID={`photo-status-${purpose}`}
          style={{
            fontSize: 12,
            marginTop: 8,
            color:
              status.kind === "error"
                ? "#B91C1C"
                : status.kind === "offline"
                  ? "#B45309"
                  : "#047857",
          }}
        >
          {status.message}
        </Text>
      ) : null}
    </View>
  );
}

export function PhotoSection({
  mode = "both",
  beforePhotos = [],
  afterPhotos = [],
  takePicture,
  stageCameraPhoto,
  pickLibraryPhotos,
  pendingPhotos,
  removePendingPhoto,
  uploadPendingPhotos,
  uploadStatus,
  uploadingPhoto,
  canCapture = true,
  jobStatus,
}) {
  const showBefore = mode === "both" || mode === "before";
  const showAfter = mode === "both" || mode === "after";

  const normalized = normalizeJobStatus(jobStatus);
  const hasStatus = normalized.length > 0;
  // Security L-3 (PR #75): "canceled" spelling counts as closed too.
  const isClosed =
    normalized === "completed" || normalized === "cancelled" || normalized === "canceled";
  const isStarted = !hasStatus || normalized === "in_progress";

  const beforeGatedMessage =
    hasStatus && !isStarted && !isClosed ? BEFORE_PHOTO_START_REQUIRED : null;
  const effectiveCanCaptureBefore = canCapture && !isClosed;
  const effectiveCanCaptureAfter = canCapture && !isClosed;

  const heading =
    mode === "before"
      ? "Before Photos"
      : mode === "after"
        ? "After Photos"
        : "Photos";

  const handleCamera = (purpose) => {
    if (typeof stageCameraPhoto === "function") {
      stageCameraPhoto(purpose);
    } else if (typeof takePicture === "function") {
      takePicture(purpose);
    }
  };

  return (
    <View
      testID={`photo-section-${mode}`}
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
        {heading}
      </Text>

      {showBefore && (
        <View style={{ marginBottom: showAfter ? 16 : 0 }}>
          <PhotoCategory
            purpose="before"
            title="Before Photos"
            count={beforePhotos.length}
            photos={beforePhotos}
            onTakePhoto={() => handleCamera("before")}
            onPickLibrary={
              typeof pickLibraryPhotos === "function"
                ? () => pickLibraryPhotos("before")
                : undefined
            }
            pending={pendingPhotos?.before || []}
            onRemovePending={
              typeof removePendingPhoto === "function"
                ? (id) => removePendingPhoto("before", id)
                : undefined
            }
            onUploadPending={
              typeof uploadPendingPhotos === "function"
                ? () => uploadPendingPhotos("before")
                : undefined
            }
            status={uploadStatus?.before || null}
            uploadingPhoto={uploadingPhoto}
            buttonColor="#EF4444"
            buttonLabel="Take Before"
            canCapture={effectiveCanCaptureBefore}
            gatedMessage={beforeGatedMessage}
            showPendingBatch={canCapture && !isClosed}
          />
        </View>
      )}

      {showAfter && (
        <PhotoCategory
          purpose="after"
          title="After Photos"
          count={afterPhotos.length}
          photos={afterPhotos}
          onTakePhoto={() => handleCamera("after")}
          onPickLibrary={
            typeof pickLibraryPhotos === "function"
              ? () => pickLibraryPhotos("after")
              : undefined
          }
          pending={pendingPhotos?.after || []}
          onRemovePending={
            typeof removePendingPhoto === "function"
              ? (id) => removePendingPhoto("after", id)
              : undefined
          }
          onUploadPending={
            typeof uploadPendingPhotos === "function"
              ? () => uploadPendingPhotos("after")
              : undefined
          }
          status={uploadStatus?.after || null}
          uploadingPhoto={uploadingPhoto}
          buttonColor="#10B981"
          buttonLabel="Take After"
          canCapture={effectiveCanCaptureAfter}
          showPendingBatch={canCapture && !isClosed}
        />
      )}
    </View>
  );
}
