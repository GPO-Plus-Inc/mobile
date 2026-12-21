// vc14: Per-Job Driver Notes with Photo & Video Attachments (api/job-notes-media).
// Loads paginated notes (newest first), stages LIVE CAMERA photo / video captures only (MQA-25: no
// library picker anywhere), and submits a note: presign -> binary PUT (with progress) -> create note.
import { useState, useRef, useEffect, useCallback } from "react";
import * as ImagePicker from "expo-image-picker";
import { v1 as defaultApi } from "@/api/v1";
import { convertToJpeg } from "@/utils/photoPrep";
import {
  JOB_NOTES_PAGE_SIZE,
  MAX_NOTE_ATTACHMENTS,
  MAX_NOTE_TEXT,
  NOTE_MESSAGES,
  filenameOf,
  inferAttachmentContentType,
  kindOfContentType,
  normalizeNote,
  normalizeNoteText,
  noteErrorMessage,
  validateNoteAttachment,
  validateNoteDraft,
} from "@/utils/jobNotes";

let noteFileSystem = null;
try {
  noteFileSystem = require("expo-file-system/legacy");
} catch {
  noteFileSystem = null;
}

async function blobSize(uri) {
  try {
    const blob = await (await fetch(uri)).blob();
    return Number(blob && blob.size) || 0;
  } catch {
    return 0;
  }
}

async function fileSizeOf(asset, uri) {
  if (Number(asset && asset.fileSize) > 0) return Number(asset.fileSize);
  try {
    if (noteFileSystem && typeof noteFileSystem.getInfoAsync === "function") {
      const info = await noteFileSystem.getInfoAsync(uri);
      if (info && info.exists !== false && Number(info.size) > 0) return Number(info.size);
    }
  } catch {}
  return blobSize(uri);
}

const keyOf = (jobId) => (jobId === undefined || jobId === null || jobId === "" ? null : String(jobId));

export function useJobNotes(jobId, { api = defaultApi, pageSize = JOB_NOTES_PAGE_SIZE } = {}) {
  const jobKey = keyOf(jobId);
  const [notes, setNotes] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [text, setTextState] = useState("");
  const [pending, setPending] = useState([]);
  const [submitPhase, setSubmitPhase] = useState("idle"); // idle | uploading | saving
  const [submitError, setSubmitError] = useState(null);
  const [captureError, setCaptureError] = useState(null);

  const jobKeyRef = useRef(jobKey);
  jobKeyRef.current = jobKey;
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const textRef = useRef(text);
  textRef.current = text;
  const submittingRef = useRef(false);
  const capturingRef = useRef(false);
  const nextIdRef = useRef(1);
  const loadSeqRef = useRef(0);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const setText = useCallback((v) => {
    const s = typeof v === "string" ? v : "";
    setTextState(s.length > MAX_NOTE_TEXT ? s.slice(0, MAX_NOTE_TEXT) : s);
  }, []);

  // ---- list -------------------------------------------------------------------------------------
  const fetchPage = useCallback(
    async (offset) => {
      if (!jobKey) return { ok: false, status: 404 };
      if (!api || typeof api.listJobNotes !== "function") return { ok: false, status: 0, network: true };
      try {
        return await api.listJobNotes(jobKey, { limit: pageSize, offset });
      } catch {
        return { ok: false, status: 0, network: true };
      }
    },
    [api, jobKey, pageSize],
  );

  const reload = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const forKey = jobKey;
    setLoading(true);
    const r = await fetchPage(0);
    if (!aliveRef.current || seq !== loadSeqRef.current || jobKeyRef.current !== forKey) return;
    setLoading(false);
    if (r && r.ok) {
      const list = Array.isArray(r.data && r.data.notes) ? r.data.notes.map(normalizeNote).filter(Boolean) : [];
      setNotes(list);
      const t = Number(r.data && r.data.total);
      setTotal(Number.isFinite(t) && t >= list.length ? t : list.length);
      setLoadError(null);
    } else {
      setLoadError(noteErrorMessage(r, "load"));
    }
  }, [fetchPage, jobKey]);

  const loadMore = useCallback(async () => {
    if (loadingMore || loading) return;
    const offset = notesRef.current.length;
    const forKey = jobKey;
    const seq = loadSeqRef.current;
    setLoadingMore(true);
    const r = await fetchPage(offset);
    if (!aliveRef.current || seq !== loadSeqRef.current || jobKeyRef.current !== forKey) {
      if (aliveRef.current) setLoadingMore(false);
      return;
    }
    setLoadingMore(false);
    if (r && r.ok) {
      const list = Array.isArray(r.data && r.data.notes) ? r.data.notes.map(normalizeNote).filter(Boolean) : [];
      setNotes((prev) => {
        const seen = new Set(prev.map((n) => n.id));
        return [...prev, ...list.filter((n) => !seen.has(n.id))];
      });
      const t = Number(r.data && r.data.total);
      if (Number.isFinite(t)) setTotal(t);
      setLoadError(null);
    } else {
      setLoadError(noteErrorMessage(r, "load"));
    }
  }, [fetchPage, jobKey, loading, loadingMore]);

  // Job changed (or first mount): reset everything and load the first page.
  useEffect(() => {
    setNotes([]);
    setTotal(0);
    setLoadError(null);
    setTextState("");
    setPending([]);
    setSubmitError(null);
    setCaptureError(null);
    setSubmitPhase("idle");
    if (jobKey) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobKey]);

  // ---- live camera capture (MQA-25: camera only) --------------------------------------------------
  const capture = async (kind) => {
    if (capturingRef.current || submittingRef.current) return;
    if (pendingRef.current.length >= MAX_NOTE_ATTACHMENTS) {
      setCaptureError(NOTE_MESSAGES.tooManyAttachments);
      return;
    }
    capturingRef.current = true;
    const startedFor = jobKeyRef.current;
    try {
      setCaptureError(null);
      let perm;
      try {
        perm = await ImagePicker.requestCameraPermissionsAsync();
      } catch {
        perm = { granted: false };
      }
      if (!perm || !perm.granted) {
        setCaptureError(NOTE_MESSAGES.cameraPermission);
        return;
      }
      const result = await ImagePicker.launchCameraAsync(
        kind === "video"
          ? { mediaTypes: ["videos"], allowsEditing: false, videoMaxDuration: 120 }
          : { mediaTypes: ["images"], allowsEditing: false, quality: 0.8 },
      );
      if (!result || result.canceled || !Array.isArray(result.assets) || !result.assets[0]) return;
      const asset = result.assets[0];
      let uri = asset.uri;
      let contentType = inferAttachmentContentType(asset, kind);
      let size;
      let width = Number(asset.width) > 0 ? Number(asset.width) : undefined;
      let height = Number(asset.height) > 0 ? Number(asset.height) : undefined;
      let filename = filenameOf(asset, contentType);
      if (kind === "photo") {
        // Photos are converted to JPEG on the device (same as job photos: HEIC is not accepted).
        try {
          const jpeg = await convertToJpeg(uri);
          uri = jpeg.uri;
          contentType = "image/jpeg";
          size = Number(jpeg.size) > 0 ? Number(jpeg.size) : await fileSizeOf(null, uri);
          if (Number(jpeg.width) > 0) width = Number(jpeg.width);
          if (Number(jpeg.height) > 0) height = Number(jpeg.height);
          filename = filename.replace(/\.[a-z0-9]+$/i, "") + ".jpg";
        } catch {
          size = await fileSizeOf(asset, uri);
        }
      } else {
        size = await fileSizeOf(asset, uri);
      }
      const bad = validateNoteAttachment({ contentType, size });
      if (bad) {
        setCaptureError(bad);
        return;
      }
      if (jobKeyRef.current !== startedFor) return;
      if (pendingRef.current.length >= MAX_NOTE_ATTACHMENTS) {
        setCaptureError(NOTE_MESSAGES.tooManyAttachments);
        return;
      }
      const item = {
        id: "att-" + nextIdRef.current++,
        kind: kindOfContentType(contentType) || kind,
        uri,
        contentType,
        filename,
        size,
        durationMs: kind === "video" && Number(asset.duration) > 0 ? Math.round(Number(asset.duration)) : undefined,
        width,
        height,
        progress: 0,
        storageKey: null,
      };
      setPending((prev) => (prev.length >= MAX_NOTE_ATTACHMENTS ? prev : [...prev, item]));
    } catch {
      setCaptureError(NOTE_MESSAGES.cameraFailed);
    } finally {
      capturingRef.current = false;
    }
  };

  const addPhoto = useCallback(() => capture("photo"), []); // eslint-disable-line react-hooks/exhaustive-deps
  const recordVideo = useCallback(() => capture("video"), []); // eslint-disable-line react-hooks/exhaustive-deps

  const removePending = useCallback((id) => {
    if (submittingRef.current) return;
    setPending((prev) => prev.filter((p) => p.id !== id));
  }, []);

  // ---- submit -----------------------------------------------------------------------------------
  const setItemProgress = (id, patch) =>
    setPending((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const submit = useCallback(async () => {
    if (submittingRef.current) return { ok: false, busy: true };
    const draftText = normalizeNoteText(textRef.current);
    const items = pendingRef.current;
    const bad = validateNoteDraft({ text: textRef.current, attachmentCount: items.length });
    if (bad) {
      setSubmitError(bad);
      return { ok: false, error: bad };
    }
    submittingRef.current = true;
    const forKey = jobKeyRef.current;
    setSubmitError(null);
    try {
      const attachments = [];
      if (items.length > 0) setSubmitPhase("uploading");
      for (const item of items) {
        let storageKey = item.storageKey;
        if (!storageKey) {
          setItemProgress(item.id, { progress: 0 });
          let grant;
          try {
            grant = await api.requestJobNoteUploadUrl(forKey, {
              contentType: item.contentType,
              byteSize: item.size,
              filename: item.filename,
            });
          } catch {
            grant = { ok: false, status: 0, network: true };
          }
          const up = grant && grant.ok ? grant.data && (grant.data.upload || grant.data) : null;
          if (!up || typeof up.upload_url !== "string" || !up.storage_key) {
            const msg = noteErrorMessage(grant && grant.ok ? { status: 500 } : grant, "upload");
            setSubmitError(msg);
            return { ok: false, error: msg };
          }
          const put = await api.putJobNoteUpload(up.upload_url, {
            uri: item.uri,
            contentType: up.content_type || item.contentType,
            headers: up.headers || {},
            onProgress: (p) => {
              if (aliveRef.current && jobKeyRef.current === forKey) setItemProgress(item.id, { progress: p });
            },
          });
          if (!put || !put.ok) {
            const msg = noteErrorMessage(put, "upload");
            setSubmitError(msg);
            return { ok: false, error: msg };
          }
          storageKey = up.storage_key;
          setItemProgress(item.id, { progress: 1, storageKey });
        }
        attachments.push({
          storage_key: storageKey,
          content_type: item.contentType,
          ...(item.filename ? { filename: item.filename } : {}),
          ...(item.kind === "video" && item.durationMs ? { duration_ms: item.durationMs } : {}),
          ...(item.width ? { width: item.width } : {}),
          ...(item.height ? { height: item.height } : {}),
        });
      }
      setSubmitPhase("saving");
      let created;
      try {
        created = await api.createJobNote(forKey, {
          ...(draftText ? { text: draftText } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
        });
      } catch {
        created = { ok: false, status: 0, network: true };
      }
      if (!created || !created.ok) {
        const msg = noteErrorMessage(created, "save");
        setSubmitError(msg);
        return { ok: false, error: msg };
      }
      if (!aliveRef.current || jobKeyRef.current !== forKey) return { ok: true };
      const note = normalizeNote(created.data && (created.data.note || created.data));
      setTextState("");
      setPending([]);
      if (note) {
        setNotes((prev) => [note, ...prev.filter((n) => n.id !== note.id)]);
        setTotal((t) => t + 1);
      } else {
        void reload();
      }
      return { ok: true, note };
    } catch {
      const msg = NOTE_MESSAGES.saveFailed;
      setSubmitError(msg);
      return { ok: false, error: msg };
    } finally {
      submittingRef.current = false;
      if (aliveRef.current) setSubmitPhase("idle");
    }
  }, [api, reload]);

  const canSubmit =
    submitPhase === "idle" && validateNoteDraft({ text, attachmentCount: pending.length }) === null;

  return {
    notes,
    total,
    hasMore: notes.length < total,
    loading,
    loadingMore,
    loadError,
    reload,
    loadMore,
    text,
    setText,
    pending,
    addPhoto,
    recordVideo,
    removePending,
    submit,
    submitPhase,
    submitting: submitPhase !== "idle",
    submitError,
    captureError,
    canSubmit,
    attachmentLimitReached: pending.length >= MAX_NOTE_ATTACHMENTS,
  };
}

export default useJobNotes;
