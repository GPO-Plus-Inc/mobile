import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
} from "react-native";
import { Image } from "expo-image";
import { Camera, X } from "lucide-react-native";
import MissingImage, { hasImageUrl } from "@/components/MissingImage";
import { normalizeJobStatus } from "@/utils/jobStatusActions";
import { BEFORE_PHOTO_START_REQUIRED } from "@/hooks/usePhotoCapture";
import { BLEND } from "@/constants/brand";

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

// vc16: locally captured photos that are uploading in the background (or waiting in the offline
// queue). Each shows its thumbnail with a subtle "Syncing..." badge; a photo whose preparation
// failed shows "Tap to retry" and can be removed.
function SyncingStrip({ purpose, pending, onRemove, onRetry }) {
  if (!Array.isArray(pending) || pending.length === 0) return null;
  const syncingCount = pending.filter((p) => p && p.status !== "failed").length;
  return (
    <View testID={`photo-pending-${purpose}`} style={{ marginTop: 12 }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        {pending.map((item) => {
          const failed = item.status === "failed";
          return (
            <View
              key={item.id}
              testID={`photo-syncing-${item.id}`}
              style={{ marginRight: 8, position: "relative" }}
            >
              <TouchableOpacity
                activeOpacity={failed ? 0.7 : 1}
                disabled={!failed || typeof onRetry !== "function"}
                onPress={() => onRetry && onRetry(item.id)}
                accessibilityLabel={failed ? "Retry photo upload" : "Photo syncing"}
              >
                <Image
                  source={{ uri: item.uri }}
                  style={{
                    width: 80,
                    height: 80,
                    borderRadius: 8,
                    opacity: failed ? 0.6 : 0.85,
                  }}
                  contentFit="cover"
                />
                <View
                  testID={`photo-sync-badge-${item.id}`}
                  pointerEvents="none"
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: 0,
                    paddingVertical: 2,
                    borderBottomLeftRadius: 8,
                    borderBottomRightRadius: 8,
                    alignItems: "center",
                    backgroundColor: failed ? "rgba(185, 28, 28, 0.85)" : "rgba(31, 41, 55, 0.72)",
                  }}
                >
                  <Text style={{ fontSize: 10, color: "#fff", fontWeight: "600" }}>
                    {failed ? "Tap to retry" : "Syncing..."}
                  </Text>
                </View>
              </TouchableOpacity>
              {failed && onRemove && !item.queueId && (
                <TouchableOpacity
                  testID={`photo-pending-remove-${item.id}`}
                  onPress={() => onRemove(item.id)}
                  accessibilityLabel="Remove photo"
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
          );
        })}
      </ScrollView>
      {syncingCount > 0 ? (
        <Text
          testID={`photo-syncing-note-${purpose}`}
          style={{ fontSize: 12, color: "#6B7280", marginTop: 6 }}
        >
          {syncingCount === 1 ? "1 photo is" : `${syncingCount} photos are`} uploading in the
          background. You can keep working.
        </Text>
      ) : null}
    </View>
  );
}

function PhotoCategory({
  purpose,
  title,
  count,
  photos,
  onTakePhoto,
  pending = [],
  onRemovePending,
  onRetryPending,
  status,
  uploadingPhoto,
  buttonColor,
  buttonLabel,
  canCapture = true,
  gatedMessage = null,
  showPendingBatch = true,
}) {
  const effectiveLabel = buttonLabel;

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
        <SyncingStrip
          purpose={purpose}
          pending={pending}
          onRemove={onRemovePending}
          onRetry={onRetryPending}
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
                  : BLEND.primary,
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
  pendingPhotos,
  removePendingPhoto,
  uploadPendingPhotos,
  retryPendingPhoto,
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
            count={beforePhotos.length + (pendingPhotos?.before?.length || 0)}
            photos={beforePhotos}
            onTakePhoto={() => handleCamera("before")}
            pending={pendingPhotos?.before || []}
            onRemovePending={
              typeof removePendingPhoto === "function"
                ? (id) => removePendingPhoto("before", id)
                : undefined
            }
            onRetryPending={
              typeof retryPendingPhoto === "function"
                ? (id) => retryPendingPhoto("before", id)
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
          count={afterPhotos.length + (pendingPhotos?.after?.length || 0)}
          photos={afterPhotos}
          onTakePhoto={() => handleCamera("after")}
          pending={pendingPhotos?.after || []}
          onRemovePending={
            typeof removePendingPhoto === "function"
              ? (id) => removePendingPhoto("after", id)
              : undefined
          }
          onRetryPending={
            typeof retryPendingPhoto === "function"
              ? (id) => retryPendingPhoto("after", id)
              : undefined
          }
          status={uploadStatus?.after || null}
          uploadingPhoto={uploadingPhoto}
          buttonColor={BLEND.primary}
          buttonLabel="Take After"
          canCapture={effectiveCanCaptureAfter}
          showPendingBatch={canCapture && !isClosed}
        />
      )}
    </View>
  );
}
