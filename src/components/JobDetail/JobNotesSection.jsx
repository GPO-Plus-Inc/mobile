// vc14: Per-Job Driver Notes with Photo & Video Attachments (api/job-notes-media), Blend styled.
// Live camera only (MQA-25): "Add Photo" and "Record Video" open the camera; there is no library picker.
// Photo attachments open in a full-screen lightbox with a pinned top-right red #DC2626 Close button;
// video attachments play in the in-app browser (expo-web-browser, already installed).
import { useState } from "react";
import {
  View,
  Text,
  TextInput,
  Pressable,
  Modal,
  ActivityIndicator,
  StyleSheet,
} from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Camera, Video, X, Play, MessageSquare, ImageOff } from "lucide-react-native";
import { BLEND, RADIUS } from "@/constants/brand";
import { useJobNotes } from "@/hooks/useJobNotes";
import {
  MAX_NOTE_ATTACHMENTS,
  MAX_NOTE_TEXT,
  NOTE_COUNTER_FROM,
  NOTE_MESSAGES,
  formatBytes,
  formatDuration,
  formatNoteTime,
  safeNoteMediaUrl,
} from "@/utils/jobNotes";

export const NOTE_LIGHTBOX_CLOSE_COLOR = "#DC2626";

function CloseButton({ onPress, testID, label }) {
  const insets = useSafeAreaInsets();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={8}
      style={[styles.close, { top: insets.top + 10 }]}
    >
      <X size={24} color="#FFFFFF" />
    </Pressable>
  );
}

export function NotePhotoLightbox({ uri, onClose }) {
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState(false);
  return (
    <Modal visible transparent={false} animationType="fade" onRequestClose={onClose} statusBarTranslucent testID="note-photo-lightbox-modal">
      <View style={{ flex: 1, backgroundColor: "#111827" }} testID="note-photo-lightbox" accessibilityViewIsModal>
        <View style={{ flex: 1, justifyContent: "center", paddingTop: insets.top + 64, paddingBottom: insets.bottom + 16 }}>
          {uri && !failed ? (
            <Image
              testID="note-lightbox-img"
              source={{ uri }}
              accessibilityLabel="Note photo"
              contentFit="contain"
              style={{ width: "100%", height: "100%" }}
              onError={() => setFailed(true)}
            />
          ) : (
            <View testID="note-lightbox-unavailable" style={{ alignItems: "center", padding: 40 }}>
              <ImageOff size={48} color="#BBBBBB" />
              <Text style={{ color: "#BBBBBB", marginTop: 8 }}>Photo unavailable</Text>
            </View>
          )}
        </View>
        <CloseButton onPress={onClose} testID="note-lightbox-close" label="Close photo" />
      </View>
    </Modal>
  );
}

// Video playback without a new native module and without loading react-native-webview into every
// Job Detail render: the https video URL opens in the in-app browser (expo-web-browser).
export async function openNoteVideo(url, deps = {}) {
  const safe = safeNoteMediaUrl(url);
  if (!safe) return { ok: false, error: NOTE_MESSAGES.mediaUnavailable };
  try {
    const WB = deps.webBrowser || require("expo-web-browser");
    await WB.openBrowserAsync(safe);
    return { ok: true };
  } catch {
    return { ok: false, error: NOTE_MESSAGES.videoOpenFailed };
  }
}

function ProgressBar({ value, testID }) {
  const pct = Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100);
  return (
    <View testID={testID} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: pct }} style={styles.progressTrack}>
      <View style={[styles.progressFill, { width: pct + "%" }]} />
    </View>
  );
}

function PendingChip({ item, submitting, onRemove }) {
  const meta = [formatBytes(item.size), item.kind === "video" ? formatDuration(item.durationMs) : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <View style={styles.chip} testID={"note-pending-" + item.id}>
      {item.kind === "photo" ? (
        <Image source={{ uri: item.uri }} style={styles.chipThumb} contentFit="cover" accessibilityLabel="Pending photo" />
      ) : (
        <View style={[styles.chipThumb, styles.videoThumb]}>
          <Video size={22} color="#FFFFFF" />
        </View>
      )}
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{item.kind === "video" ? "Video" : "Photo"}</Text>
          </View>
          <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: BLEND.textSecondary }}>
            {item.filename}
          </Text>
        </View>
        {meta ? <Text style={{ fontSize: 11, color: BLEND.textMuted, marginTop: 2 }}>{meta}</Text> : null}
        {submitting ? <ProgressBar value={item.progress} testID={"note-progress-" + item.id} /> : null}
      </View>
      {!submitting ? (
        <Pressable
          testID={"note-pending-remove-" + item.id}
          accessibilityRole="button"
          accessibilityLabel={"Remove " + (item.kind === "video" ? "video" : "photo")}
          onPress={() => onRemove(item.id)}
          hitSlop={8}
          style={styles.removeBtn}
        >
          <X size={16} color={BLEND.alert} />
        </Pressable>
      ) : null}
    </View>
  );
}

function AttachmentCard({ att, onOpenPhoto, onOpenVideo, noteId }) {
  if (att.kind === "video") {
    const meta = [formatDuration(att.duration_ms), formatBytes(att.size_bytes)].filter(Boolean).join(" · ");
    return (
      <View style={styles.videoCard} testID={"note-video-" + att.id}>
        <View style={[styles.videoThumb, { width: 40, height: 40, borderRadius: 8 }]}>
          <Video size={20} color="#FFFFFF" />
        </View>
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={{ fontSize: 13, color: BLEND.text, fontWeight: "600" }}>
            {att.filename || "Video"}
          </Text>
          {meta ? <Text style={{ fontSize: 11, color: BLEND.textMuted }}>{meta}</Text> : null}
        </View>
        <Pressable
          testID={"note-video-play-" + att.id}
          accessibilityRole="button"
          accessibilityLabel="Play video"
          disabled={!att.url}
          onPress={() => att.url && onOpenVideo(att.url)}
          style={[styles.playBtn, { opacity: att.url ? 1 : 0.4 }]}
        >
          <Play size={14} color={BLEND.onPrimary} />
          <Text style={{ color: BLEND.onPrimary, fontSize: 12, fontWeight: "600" }}>Play</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <Pressable
      testID={"note-photo-" + att.id}
      accessibilityRole="imagebutton"
      accessibilityLabel="Open note photo"
      disabled={!att.url}
      onPress={() => att.url && onOpenPhoto({ noteId, id: att.id })}
      style={[styles.photoThumbWrap, { opacity: att.url ? 1 : 0.5 }]}
    >
      {att.url ? (
        <Image source={{ uri: att.url }} style={styles.photoThumb} contentFit="cover" accessibilityLabel="Note photo" />
      ) : (
        <View style={[styles.photoThumb, { alignItems: "center", justifyContent: "center" }]}>
          <ImageOff size={20} color={BLEND.textMuted} />
        </View>
      )}
    </Pressable>
  );
}

function NoteCard({ note, onOpenPhoto, onOpenVideo }) {
  return (
    <View style={styles.noteCard} testID={"job-note-" + note.id}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
        <Text style={{ fontSize: 13, fontWeight: "600", color: BLEND.text, flex: 1 }} numberOfLines={1}>
          {note.author_name}
        </Text>
        <Text style={{ fontSize: 11, color: BLEND.textMuted }}>{formatNoteTime(note.created_at)}</Text>
      </View>
      {note.text ? (
        <Text style={{ fontSize: 14, color: BLEND.textSecondary, marginTop: 6 }} testID={"job-note-text-" + note.id}>
          {note.text}
        </Text>
      ) : null}
      {note.attachments.length > 0 ? (
        <View style={styles.attachGrid}>
          {note.attachments.map((att) => (
            <AttachmentCard key={att.id} att={att} noteId={note.id} onOpenPhoto={onOpenPhoto} onOpenVideo={onOpenVideo} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function JobNotesSection({ jobId, api, onNoteSaved }) {
  const n = useJobNotes(jobId, api ? { api } : {});
  const [photo, setPhoto] = useState(null); // { noteId, id }
  const [videoError, setVideoError] = useState(null);
  const onOpenVideo = async (url) => {
    setVideoError(null);
    const r = await openNoteVideo(url);
    if (!r.ok) setVideoError(r.error);
  };

  const photoList = [];
  for (const note of n.notes) {
    for (const a of note.attachments) if (a.kind === "photo" && a.url) photoList.push({ noteId: note.id, id: a.id, url: a.url });
  }
  const photoIndex = photo ? photoList.findIndex((p) => p.noteId === photo.noteId && p.id === photo.id) : -1;
  const currentPhoto = photoIndex >= 0 ? photoList[photoIndex] : null;

  // vc16: tell the job screen when a note was saved so it shows in the Activity Timeline.
  const handleSubmit = async () => {
    const r = await n.submit();
    if (r && r.ok && !r.busy && typeof onNoteSaved === "function") {
      try {
        onNoteSaved(r.note || null);
      } catch {
        // The timeline refresh must never break note saving.
      }
    }
    return r;
  };

  const submitLabel = n.submitPhase === "uploading" ? "Uploading…" : n.submitPhase === "saving" ? "Saving…" : "Add Note";
  const showCounter = n.text.length >= NOTE_COUNTER_FROM;

  return (
    <View style={styles.card} testID="job-notes-section">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <MessageSquare size={18} color={BLEND.teal} />
        <Text style={styles.title}>Job Notes</Text>
        {n.total > 0 ? <Text style={{ fontSize: 12, color: BLEND.textMuted }}>({n.total})</Text> : null}
      </View>
      <Text style={{ fontSize: 13, color: BLEND.textMuted, marginBottom: 12 }}>
        Leave a note for this job, with live camera photos or videos.
      </Text>

      <TextInput
        testID="job-note-input"
        accessibilityLabel="Note text"
        value={n.text}
        onChangeText={n.setText}
        editable={!n.submitting}
        multiline
        maxLength={MAX_NOTE_TEXT}
        placeholder="Write a note…"
        placeholderTextColor={BLEND.textMuted}
        style={styles.input}
        textAlignVertical="top"
      />
      {showCounter ? (
        <Text testID="job-note-counter" style={{ alignSelf: "flex-end", fontSize: 11, color: n.text.length >= MAX_NOTE_TEXT ? BLEND.alert : BLEND.textMuted, marginTop: 4 }}>
          {n.text.length + " / " + MAX_NOTE_TEXT}
        </Text>
      ) : null}

      <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
        <Pressable
          testID="job-note-add-photo"
          accessibilityRole="button"
          accessibilityLabel="Add Photo"
          disabled={n.submitting || n.attachmentLimitReached}
          onPress={n.addPhoto}
          style={[styles.secondaryBtn, { opacity: n.submitting || n.attachmentLimitReached ? 0.5 : 1 }]}
        >
          <Camera size={16} color={BLEND.primary} />
          <Text style={styles.secondaryBtnText}>Add Photo</Text>
        </Pressable>
        <Pressable
          testID="job-note-record-video"
          accessibilityRole="button"
          accessibilityLabel="Record Video"
          disabled={n.submitting || n.attachmentLimitReached}
          onPress={n.recordVideo}
          style={[styles.secondaryBtn, { opacity: n.submitting || n.attachmentLimitReached ? 0.5 : 1 }]}
        >
          <Video size={16} color={BLEND.primary} />
          <Text style={styles.secondaryBtnText}>Record Video</Text>
        </Pressable>
      </View>
      <Text style={{ fontSize: 11, color: BLEND.textMuted, marginTop: 6 }}>
        {n.pending.length} / {MAX_NOTE_ATTACHMENTS} attachments
      </Text>

      {n.captureError ? (
        <Text testID="job-note-capture-error" style={styles.errorText}>
          {n.captureError}
        </Text>
      ) : null}

      {n.pending.length > 0 ? (
        <View style={{ marginTop: 8, gap: 8 }} testID="job-note-pending-list">
          {n.pending.map((item) => (
            <PendingChip key={item.id} item={item} submitting={n.submitting} onRemove={n.removePending} />
          ))}
        </View>
      ) : null}

      {n.submitError ? (
        <Text testID="job-note-submit-error" style={styles.errorText}>
          {n.submitError}
        </Text>
      ) : null}

      <Pressable
        testID="job-note-submit"
        accessibilityRole="button"
        accessibilityLabel="Add Note"
        accessibilityState={{ disabled: !n.canSubmit, busy: n.submitting }}
        disabled={!n.canSubmit}
        onPress={handleSubmit}
        style={[styles.primaryBtn, { opacity: n.canSubmit ? 1 : 0.5 }]}
      >
        {n.submitting ? <ActivityIndicator size="small" color={BLEND.onPrimary} /> : null}
        <Text style={styles.primaryBtnText}>{submitLabel}</Text>
      </Pressable>

      <View style={{ marginTop: 16 }}>
        {n.loading && n.notes.length === 0 ? (
          <ActivityIndicator testID="job-notes-loading" color={BLEND.primary} />
        ) : null}
        {videoError ? (
          <Text testID="job-note-video-error" style={styles.errorText}>
            {videoError}
          </Text>
        ) : null}
        {n.loadError ? (
          <View style={styles.errorBox} testID="job-notes-load-error">
            <Text style={{ color: BLEND.alert, fontSize: 13, flex: 1 }}>{n.loadError}</Text>
            <Pressable testID="job-notes-retry" accessibilityRole="button" onPress={n.reload} style={styles.retryBtn}>
              <Text style={{ color: BLEND.primary, fontWeight: "600", fontSize: 13 }}>Retry</Text>
            </Pressable>
          </View>
        ) : null}
        {!n.loading && !n.loadError && n.notes.length === 0 ? (
          <Text testID="job-notes-empty" style={{ fontSize: 13, color: BLEND.textMuted, textAlign: "center", paddingVertical: 8 }}>
            No notes yet.
          </Text>
        ) : null}
        <View style={{ gap: 8 }}>
          {n.notes.map((note) => (
            <NoteCard key={note.id} note={note} onOpenPhoto={setPhoto} onOpenVideo={onOpenVideo} />
          ))}
        </View>
        {n.hasMore ? (
          <Pressable
            testID="job-notes-load-more"
            accessibilityRole="button"
            disabled={n.loadingMore}
            onPress={n.loadMore}
            style={[styles.secondaryBtn, { marginTop: 10, justifyContent: "center" }]}
          >
            {n.loadingMore ? <ActivityIndicator size="small" color={BLEND.primary} /> : null}
            <Text style={styles.secondaryBtnText}>Load More</Text>
          </Pressable>
        ) : null}
      </View>

      {photo && currentPhoto ? (
        <NotePhotoLightbox uri={currentPhoto.url} onClose={() => setPhoto(null)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: BLEND.card,
    borderRadius: RADIUS.card,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: BLEND.border,
  },
  title: { fontSize: 16, fontWeight: "600", color: BLEND.textSecondary },
  input: {
    minHeight: 72,
    borderWidth: 1,
    borderColor: BLEND.border,
    borderRadius: RADIUS.control,
    padding: 10,
    fontSize: 14,
    color: BLEND.text,
    backgroundColor: BLEND.screen,
  },
  secondaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderColor: BLEND.primaryTintBorder,
    backgroundColor: BLEND.primaryTint,
    borderRadius: RADIUS.pill,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  secondaryBtnText: { color: BLEND.primary, fontWeight: "600", fontSize: 13 },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 12,
    backgroundColor: BLEND.primary,
    borderRadius: RADIUS.pill,
    paddingVertical: 10,
  },
  primaryBtnText: { color: BLEND.onPrimary, fontWeight: "700", fontSize: 14 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderColor: BLEND.border,
    borderRadius: RADIUS.control,
    padding: 8,
    backgroundColor: BLEND.screen,
  },
  chipThumb: { width: 44, height: 44, borderRadius: 8, backgroundColor: BLEND.border },
  videoThumb: { backgroundColor: BLEND.header, alignItems: "center", justifyContent: "center" },
  badge: {
    borderRadius: RADIUS.pill,
    backgroundColor: BLEND.primaryTint,
    borderWidth: 1,
    borderColor: BLEND.primaryTintBorder,
    paddingHorizontal: 8,
    paddingVertical: 1,
  },
  badgeText: { color: BLEND.primary, fontSize: 11, fontWeight: "600" },
  removeBtn: { padding: 6 },
  progressTrack: { height: 4, borderRadius: 2, backgroundColor: BLEND.border, marginTop: 6, overflow: "hidden" },
  progressFill: { height: 4, backgroundColor: BLEND.teal },
  errorText: { color: BLEND.alert, fontSize: 13, marginTop: 8 },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: "#FECACA",
    backgroundColor: "#FEF2F2",
    borderRadius: RADIUS.control,
    padding: 10,
    marginBottom: 8,
  },
  retryBtn: { paddingHorizontal: 8, paddingVertical: 4 },
  noteCard: {
    borderWidth: 1,
    borderColor: BLEND.border,
    borderRadius: RADIUS.control,
    padding: 12,
    backgroundColor: BLEND.screen,
  },
  attachGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  photoThumbWrap: { borderRadius: 8, overflow: "hidden" },
  photoThumb: { width: 72, height: 72, borderRadius: 8, backgroundColor: BLEND.border },
  videoCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    width: "100%",
    borderWidth: 1,
    borderColor: BLEND.border,
    borderRadius: 8,
    padding: 8,
    backgroundColor: BLEND.card,
  },
  playBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: BLEND.primary,
    borderRadius: RADIUS.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  close: {
    position: "absolute",
    right: 12,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: NOTE_LIGHTBOX_CLOSE_COLOR,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 100,
    elevation: 10,
    borderWidth: 2,
    borderColor: "#FFFFFF",
  },
});

export default JobNotesSection;
