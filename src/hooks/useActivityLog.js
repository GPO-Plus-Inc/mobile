import { useState, useCallback, useEffect, useRef } from "react";
import { v1 } from "@/api/v1";
import { toTimelineItem, timelineNoteIdOf, jobNoteTimelineEntry } from "@/utils/jobTimeline";
import { BLEND } from "@/constants/brand";

// PM-39 (QA #211 L-1): posted technician notes are stored by the API but hidden from the job detail
// timeline (GET /v1/jobs/:id), so a note vanished on refresh. The timeline now reads
// GET /v1/jobs/:jobId/activity-log (job events plus posted notes, newest first, limit=100), served since
// API #211. The job detail timeline passed in by the job screen stays the fallback while the activity-log
// read is pending, fails (offline, 404 on an older server), or returns nothing, so the quiet
// "No activities yet" state and the offline cached timeline behave as before. No error pop-up.
const ACTIVITY_LOG_LIMIT = 100;

function timeOf(item) {
  const t = item && item.timestamp_occurred ? new Date(item.timestamp_occurred).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
}

export function useActivityLog(
  jobId,
  { timeline = [], loading: timelineLoading = false, onRefresh, detailUpdatedAt = null } = {},
) {
  const [posted, setPosted] = useState([]);
  // null until the activity log has been read successfully for this job.
  const [log, setLog] = useState(null);
  const [logTotal, setLogTotal] = useState(0);
  const [logLoading, setLogLoading] = useState(false);
  const seq = useRef(0);
  const alive = useRef(true);

  const loadActivityLog = useCallback(async () => {
    if (jobId == null || jobId === "") return false;
    const mine = ++seq.current;
    setLogLoading(true);
    try {
      const response = await v1.listActivity(jobId, { limit: ACTIVITY_LOG_LIMIT, offset: 0 });
      if (!alive.current || mine !== seq.current) return false;
      if (response && response.ok && response.data && Array.isArray(response.data.activities)) {
        const items = response.data.activities.map((a, i) => toTimelineItem(a, i)).filter(Boolean);
        setLog(items);
        const total = Number(response.data.totalCount);
        setLogTotal(Number.isFinite(total) && total >= items.length ? total : items.length);
        return true;
      }
      return false;
    } catch (error) {
      // Fixed string only; never a raw server message.
      console.error("Error loading activity timeline");
      return false;
    } finally {
      if (alive.current && mine === seq.current) setLogLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    alive.current = true;
    setLog(null);
    setLogTotal(0);
    setPosted([]);
    loadActivityLog();
    return () => {
      alive.current = false;
    };
  }, [loadActivityLog]);

  // The job screen's pull-to-refresh (and a reload after sync) re-reads the job detail, which updates
  // detailLastUpdated and hands this hook a new timeline array. Follow either change with an
  // activity-log read so notes and events posted elsewhere show up too. The timeline is compared by
  // content, not identity, so a caller passing a fresh array every render cannot cause a read loop.
  const timelineKey = JSON.stringify(Array.isArray(timeline) ? timeline.map((a) => (a && a.id != null ? String(a.id) : null)) : null);
  const seenDetail = useRef({ key: timelineKey, updated: detailUpdatedAt });
  useEffect(() => {
    const prev = seenDetail.current;
    if (prev.key === timelineKey && prev.updated === detailUpdatedAt) return;
    seenDetail.current = { key: timelineKey, updated: detailUpdatedAt };
    loadActivityLog();
  }, [timelineKey, detailUpdatedAt, loadActivityLog]);

  const detail = Array.isArray(timeline) ? timeline : [];
  // Entries posted from this screen go on top, unless the activity log (or detail) already has them.
  const logged = Array.isArray(log) ? log : [];
  const known = new Set([...logged, ...detail].map((a) => (a && a.id != null ? String(a.id) : null)));
  // vc16: a job note saved on this screen shows at once as a local "Note added" entry. Once the server
  // lists that same note (same id, "note_<id>" / "job_note_<id>", or a note id in metadata/data), the
  // local copy is dropped so the note appears exactly once.
  const serverNoteIds = new Set(
    [...logged, ...detail].map((a) => timelineNoteIdOf(a)).filter((v) => v != null),
  );
  const localPosted = posted
    .map((a, i) => toTimelineItem(a, i))
    .filter((a) => a && !(a.id != null && known.has(String(a.id))))
    .filter((a) => {
      const noteId = timelineNoteIdOf(a);
      return !(noteId != null && serverNoteIds.has(noteId));
    });
  // The activity log wins when it has entries; an empty log keeps the detail timeline (for example
  // an older server), so nothing that showed before disappears.
  let base;
  if (logged.length) {
    // Detail entries newer than the last activity-log read (e.g. a status change) stay visible on top.
    const logIds = new Set(logged.map((a) => a.id));
    const newestLogged = logged.reduce((m, a) => {
      const t = timeOf(a);
      return t != null && (m == null || t > m) ? t : m;
    }, null);
    const newerDetail =
      newestLogged == null
        ? []
        : detail.filter((a) => a && !logIds.has(String(a.id)) && timeOf(a) != null && timeOf(a) > newestLogged);
    base = [...newerDetail, ...logged];
  } else {
    base = detail;
  }
  const activities = [...localPosted, ...base];
  const loading = (!!timelineLoading || logLoading) && activities.length === 0;
  const loadingMore = false;
  const hasMore = false; // one page of up to 100 entries, newest first
  const totalCount = logged.length ? Math.max(logTotal, activities.length) : activities.length;

  // Pull-to-refresh / explicit refresh: re-read the job detail and the activity log.
  const refreshActivities = useCallback(() => {
    const detailRead = onRefresh ? onRefresh() : undefined;
    return Promise.all([Promise.resolve(detailRead).catch(() => undefined), loadActivityLog()]).then(
      () => undefined,
    );
  }, [onRefresh, loadActivityLog]);

  const loadMore = useCallback(() => {}, []);

  // Log a new activity
  const logActivity = async (
    activityType,
    description,
    metadata = {},
    durationSeconds = 0,
  ) => {
    try {
      const response = await v1.createActivity(jobId, {
        activityType,
        description,
        metadata,
        durationSeconds,
        locationData: {}, // Could be enhanced with GPS data
      });
      const result = response.ok
        ? response.data
        : { success: false, error: response.data?.error };

      if (result.success) {
        // Add the new activity to the top of the list
        if (result.activity) setPosted((prev) => [result.activity, ...prev]);
        // Re-read the activity log so the saved note (with its server id) is the one shown.
        loadActivityLog();
      } else {
        throw new Error("Failed to log activity");
      }

      return result.success;
    } catch (error) {
      // Fixed string only; never a raw server message.
      console.error("Error logging activity");
      return false;
    }
  };

  // vc16: a job note (Notes section, POST /v1/jobs/:jobId/notes) was saved. Show it in the timeline now
  // and re-read the activity log so a server-emitted entry for it takes over (deduplicated by note id).
  const recordJobNote = useCallback(
    (note) => {
      const entry = jobNoteTimelineEntry(note);
      if (!entry) {
        loadActivityLog();
        return;
      }
      setPosted((prev) => [entry, ...prev.filter((a) => !(a && String(a.id) === entry.id))]);
      loadActivityLog();
    },
    [loadActivityLog],
  );

  // Helper function to format activity timestamps
  const formatActivityTime = (timestamp) => {
    const date = new Date(timestamp);
    const now = new Date();
    const diffMs = now - date;
    const diffMinutes = Math.floor(diffMs / (1000 * 60));
    const diffHours = Math.floor(diffMinutes / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMinutes < 1) {
      return "Just now";
    } else if (diffMinutes < 60) {
      return `${diffMinutes}m ago`;
    } else if (diffHours < 24) {
      return `${diffHours}h ago`;
    } else if (diffDays === 1) {
      return "Yesterday";
    } else {
      return date.toLocaleDateString();
    }
  };

  // Get activity icon and color based on type
  const getActivityDisplay = (activityType) => {
    const activityTypes = {
      planogram_cell: {
        icon: "CheckSquare",
        color: "#0EA5E9",
        label: "Planogram Cell Updated",
      },
      time_tracking_start: {
        icon: "Play",
        color: BLEND.primary,
        label: "Timer Started",
      },
      time_tracking_stop: {
        icon: "Square",
        color: "#EF4444",
        label: "Timer Stopped",
      },
      time_tracking_pause: {
        icon: "Pause",
        color: "#F59E0B",
        label: "Timer Paused",
      },
      photo_captured: {
        icon: "Camera",
        color: "#8B5CF6",
        label: "Photo Taken",
      },
      inventory_scanned: {
        icon: "Scan",
        color: BLEND.primary,
        label: "Item Scanned",
      },
      inventory_added: {
        icon: "Package",
        color: "#06B6D4",
        label: "Item Added",
      },
      signature_captured: {
        icon: "Edit3",
        color: "#EC4899",
        label: "Signature Captured",
      },
      checklist_updated: {
        icon: "CheckSquare",
        color: "#84CC16",
        label: "Checklist Updated",
      },
      job_status_changed: {
        icon: "RefreshCw",
        color: "#F97316",
        label: "Status Changed",
      },
      service_report_created: {
        icon: "FileText",
        color: BLEND.primary,
        label: "Service Report Created",
      },
      invoice_created: {
        icon: "Receipt",
        color: "#8B5CF6",
        label: "Invoice Created",
      },
      document_shared: {
        icon: "Share2",
        color: BLEND.primary,
        label: "Document Shared",
      },
      notification_sent: {
        icon: "MessageSquare",
        color: "#06B6D4",
        label: "Notification Sent",
      },
      location_update: {
        icon: "MapPin",
        color: "#84CC16",
        label: "Location Updated",
      },
      note_added: { icon: "FileText", color: "#6B7280", label: "Note Added" },
    };

    return (
      activityTypes[activityType] || {
        icon: "Activity",
        color: "#6B7280",
        label: "Activity",
      }
    );
  };

  // Auto-log helper functions for common activities
  const logPhoto = (photoType, photoUrl) => {
    return logActivity("photo_captured", `${photoType} photo captured`, {
      photoType,
      photoUrl,
    });
  };

  const logInventoryAction = (action, itemName, quantity = 1) => {
    return logActivity(
      action === "scan" ? "inventory_scanned" : "inventory_added",
      `${action === "scan" ? "Scanned" : "Added"} ${itemName} (${quantity})`,
      { action, itemName, quantity },
    );
  };

  const logSignature = (signerName) => {
    return logActivity(
      "signature_captured",
      `Signature captured from ${signerName}`,
      { signerName },
    );
  };

  const logStatusChange = (fromStatus, toStatus) => {
    return logActivity(
      "job_status_changed",
      `Job status changed from ${fromStatus} to ${toStatus}`,
      { fromStatus, toStatus },
    );
  };

  const logDocumentAction = (documentType, action, documentNumber) => {
    return logActivity(
      documentType === "service-report"
        ? "service_report_created"
        : "invoice_created",
      `${documentType === "service-report" ? "Service report" : "Invoice"} ${action}: ${documentNumber}`,
      { documentType, action, documentNumber },
    );
  };

  // Security L-2 (#48 r3): no recipient / email in the description or metadata.
  const logDocumentShare = (documentType, method) => {
    return logActivity(
      "document_shared",
      `${documentType === "service-report" ? "Service report" : "Invoice"} sent via ${method}`,
      { documentType, method },
    );
  };

  const logNotification = (notificationType, recipient) => {
    return logActivity(
      "notification_sent",
      `${notificationType} notification sent to ${recipient}`,
      { notificationType, recipient },
    );
  };

  return {
    // Data
    activities,
    totalCount,
    hasMore,

    // Loading states
    loading,
    loadingMore,

    // Actions
    logActivity,
    loadMore,
    refreshActivities,
    recordJobNote,

    // Helper functions
    formatActivityTime,
    getActivityDisplay,

    // Activity shortcuts
    logPhoto,
    logInventoryAction,
    logSignature,
    logStatusChange,
    logDocumentAction,
    logDocumentShare,
    logNotification,
  };
}
