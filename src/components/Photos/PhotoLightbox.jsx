// vc14 item 3: full-screen photo lightbox for the Photos tab, matching Web Admin PhotoLightbox
// (full image, full metadata, Previous / Next, "n of m" counter). The Close button is pinned to the
// top-right corner above the safe area, GPO red #DC2626, 44x44, always visible and tappable.
// Read-only: no picker, nothing is added from here.
import { useState } from "react";
import { Modal, View, Text, Pressable, ScrollView, StyleSheet } from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronLeft, ChevronRight, ImageOff, X } from "lucide-react-native";
import { BLEND, FONT_FAMILY, RADIUS } from "@/constants/brand";
import { useBrandFont } from "@/theme/fonts";
import { useAuthStore } from "@/utils/auth/store";
import { photoImageCacheKey } from "@/utils/photoImageCache";
import {
  driverInitials,
  formatGps,
  formatPhotoExact,
  photoFullSrc,
  photoJobLabel,
  purposeLabel,
  sourceLabel,
} from "@/utils/photosGallery";

export const LIGHTBOX_CLOSE_COLOR = "#DC2626";

function Row({ label, children, testID }) {
  return (
    <View style={{ marginBottom: 12 }} testID={testID}>
      <Text style={{ fontSize: 11, textTransform: "uppercase", color: BLEND.textMuted, letterSpacing: 0.4 }}>{label}</Text>
      <View style={{ marginTop: 2 }}>{children}</View>
    </View>
  );
}

function LightboxImage({ photo, alt }) {
  const src = photoFullSrc(photo);
  // vc27: presigned URLs change per request, so cache by user + photo id + variant.
  const userId = useAuthStore((s) => s.user && s.user.id);
  const cacheKey = photoImageCacheKey(userId, photo && photo.id, "full");
  const [failedSrc, setFailedSrc] = useState(null);
  if (!src || failedSrc === src) {
    return (
      <View testID="lightbox-unavailable" accessibilityRole="image" accessibilityLabel={alt + " (photo unavailable)"} style={{ alignItems: "center", padding: 40 }}>
        <ImageOff size={48} color="#BBBBBB" />
        <Text style={{ color: "#BBBBBB", marginTop: 8 }}>Photo unavailable</Text>
      </View>
    );
  }
  return (
    <Image
      testID="lightbox-img"
      source={cacheKey ? { uri: src, cacheKey } : { uri: src }}
      cachePolicy="memory-disk"
      recyclingKey={cacheKey}
      accessibilityLabel={alt}
      contentFit="contain"
      style={{ width: "100%", height: "100%" }}
      onError={() => setFailedSrc(src)}
    />
  );
}

export function PhotoLightbox({ photos, index, tz, onIndex, onClose }) {
  const insets = useSafeAreaInsets();
  const heading = useBrandFont(FONT_FAMILY.headingBold);
  const photo = photos[index];
  if (!photo) return null;
  const hasPrev = index > 0;
  const hasNext = index < photos.length - 1;
  const jobLabel = photoJobLabel(photo);
  const title = (photo.location && photo.location.name) || (photo.customer && photo.customer.name) || "Photo";
  const metaText = { fontSize: 14, color: BLEND.text };

  return (
    <Modal visible transparent={false} animationType="fade" onRequestClose={onClose} statusBarTranslucent testID="photo-lightbox-modal">
      <View style={{ flex: 1, backgroundColor: "#111827" }} testID="photo-lightbox" accessibilityViewIsModal>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingTop: insets.top + 64, paddingBottom: insets.bottom + 16 }}        >
          <View style={{ height: 340, justifyContent: "center", alignItems: "center" }} testID="lightbox-stage">
            <LightboxImage photo={photo} alt={title} />
            <Pressable
              testID="lightbox-prev"
              accessibilityRole="button"
              accessibilityLabel="Previous photo"
              accessibilityState={{ disabled: !hasPrev }}
              disabled={!hasPrev}
              onPress={() => hasPrev && onIndex(index - 1)}
              style={[styles.nav, { left: 8, opacity: hasPrev ? 1 : 0.35 }]}
            >
              <ChevronLeft size={24} color="#111827" />
            </Pressable>
            <Pressable
              testID="lightbox-next"
              accessibilityRole="button"
              accessibilityLabel="Next photo"
              accessibilityState={{ disabled: !hasNext }}
              disabled={!hasNext}
              onPress={() => hasNext && onIndex(index + 1)}
              style={[styles.nav, { right: 8, opacity: hasNext ? 1 : 0.35 }]}
            >
              <ChevronRight size={24} color="#111827" />
            </Pressable>
            <Text testID="lightbox-index" style={{ position: "absolute", bottom: 8, left: 0, right: 0, textAlign: "center", color: "#DDDDDD", fontSize: 13 }}>
              {index + 1} of {photos.length}
            </Text>
          </View>

          <View style={styles.meta} testID="lightbox-meta">
            <Text style={[{ fontSize: 18, fontWeight: "700", color: BLEND.text }, heading]}>{title}</Text>
            <View style={{ marginTop: 8, marginBottom: 12, flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
              {photo.purpose ? (
                <View style={[styles.badge, { backgroundColor: BLEND.primaryTint, borderColor: BLEND.primaryTintBorder }]} testID="lightbox-purpose">
                  <Text style={{ color: BLEND.primary, fontSize: 12, fontWeight: "600" }}>{purposeLabel(photo.purpose)}</Text>
                </View>
              ) : null}
              {photo.source ? (
                <View style={[styles.badge, { backgroundColor: "#F3F4F6", borderColor: BLEND.border }]} testID="lightbox-source">
                  <Text style={{ color: BLEND.textSecondary, fontSize: 12, fontWeight: "600" }}>{sourceLabel(photo.source)}</Text>
                </View>
              ) : null}
            </View>
            {photo.customer && photo.customer.name ? (
              <Row label="Customer" testID="lightbox-customer"><Text style={metaText}>{photo.customer.name}</Text></Row>
            ) : null}
            {photo.location && (photo.location.name || photo.location.address) ? (
              <Row label="Location" testID="lightbox-location">
                {photo.location.name ? <Text style={metaText}>{photo.location.name}</Text> : null}
                {photo.location.address ? <Text testID="lightbox-address" style={{ fontSize: 13, color: BLEND.textMuted }}>{photo.location.address}</Text> : null}
              </Row>
            ) : null}
            {photo.gps ? <Row label="GPS" testID="lightbox-gps"><Text style={metaText}>{formatGps(photo.gps)}</Text></Row> : null}
            <Row label={photo.captured_at ? "Captured" : "Uploaded"} testID="lightbox-time">
              <Text style={metaText}>{formatPhotoExact(photo, tz) || "\u2014"}</Text>
            </Row>
            {photo.job ? (
              <Row label="Job" testID="lightbox-job">
                <Text style={metaText}>
                  {jobLabel || "Job"}
                  {photo.job.title && jobLabel !== photo.job.title ? <Text style={{ color: BLEND.textMuted }}> {"\u00b7"} {photo.job.title}</Text> : null}
                  {photo.job.status ? <Text style={{ color: BLEND.textMuted }}> {"\u00b7"} {photo.job.status}</Text> : null}
                </Text>
              </Row>
            ) : null}
            {photo.driver && photo.driver.name ? (
              <Row label="Driver / Technician" testID="lightbox-driver">
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={styles.initials}>
                    <Text style={{ color: "#FFFFFF", fontSize: 11, fontWeight: "600" }}>{driverInitials(photo.driver.name)}</Text>
                  </View>
                  <Text style={metaText}>{photo.driver.name}</Text>
                </View>
              </Row>
            ) : null}
            {photo.caption ? (
              <Row label="Caption" testID="lightbox-caption"><Text style={metaText}>{photo.caption}</Text></Row>
            ) : null}
            {photo.tags && photo.tags.length > 0 ? (
              <Row label="Tags" testID="lightbox-tags">
                <View style={{ flexDirection: "row", gap: 4, flexWrap: "wrap" }}>
                  {photo.tags.map((t) => (
                    <View key={t} style={[styles.badge, { backgroundColor: "#F3F4F6", borderColor: BLEND.border }]}>
                      <Text style={{ color: BLEND.textSecondary, fontSize: 12 }}>{t}</Text>
                    </View>
                  ))}
                </View>
              </Row>
            ) : null}
            <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 8 }}>
              <Pressable
                testID="lightbox-prev-btn"
                accessibilityRole="button"
                disabled={!hasPrev}
                onPress={() => hasPrev && onIndex(index - 1)}
                style={[styles.smallBtn, { opacity: hasPrev ? 1 : 0.4 }]}
              >
                <Text style={{ color: BLEND.text, fontWeight: "600" }}>Previous</Text>
              </Pressable>
              <Pressable
                testID="lightbox-next-btn"
                accessibilityRole="button"
                disabled={!hasNext}
                onPress={() => hasNext && onIndex(index + 1)}
                style={[styles.smallBtn, { opacity: hasNext ? 1 : 0.4 }]}
              >
                <Text style={{ color: BLEND.text, fontWeight: "600" }}>Next</Text>
              </Pressable>
            </View>
          </View>
        </ScrollView>

        {/* Pinned close: fixed to the top-right, below the status bar / notch inset, above all content. */}
        <Pressable
          testID="lightbox-close"
          accessibilityRole="button"
          accessibilityLabel="Close photo"
          onPress={onClose}
          hitSlop={8}
          style={[styles.close, { top: insets.top + 10 }]}
        >
          <X size={24} color="#FFFFFF" />
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  nav: {
    position: "absolute",
    top: "50%",
    marginTop: -22,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(255,255,255,0.9)",
    alignItems: "center",
    justifyContent: "center",
  },
  meta: {
    backgroundColor: BLEND.card,
    marginHorizontal: 12,
    marginTop: 12,
    borderRadius: RADIUS.card,
    padding: 16,
    borderWidth: 1,
    borderColor: BLEND.border,
  },
  badge: { borderRadius: RADIUS.pill, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 3 },
  initials: {
    width: 24, height: 24, borderRadius: 12, backgroundColor: BLEND.primary, alignItems: "center", justifyContent: "center",
  },
  smallBtn: {
    borderWidth: 1, borderColor: BLEND.border, borderRadius: RADIUS.pill, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: BLEND.card,
  },
  close: {
    position: "absolute",
    right: 12,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: LIGHTBOX_CLOSE_COLOR,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 100,
    elevation: 10,
    borderWidth: 2,
    borderColor: "#FFFFFF",
  },
});

export default PhotoLightbox;
