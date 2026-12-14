import { useState, useCallback } from "react";
import { v1 } from "@/api/v1";

// Device Farm vc7 fix: the timeline is no longer fetched from GET /v1/jobs/:id/activity-log (not served by
// the API, 404 on stage). The job screen passes the timeline read from GET /v1/jobs/:id (useJobDetail),
// and onRefresh re-reads the job detail. No timeline data shows the quiet "No activities yet" state.
export function useActivityLog(jobId, { timeline = [], loading: timelineLoading = false, onRefresh } = {}) {
  const [posted, setPosted] = useState([]);
  const base = Array.isArray(timeline) ? timeline : [];
  // Entries posted from this screen since the last detail read go on top, unless the detail already has them.
  const baseIds = new Set(base.map((a) => (a && a.id != null ? String(a.id) : null)));
  const activities = [...posted.filter((a) => !(a && a.id != null && baseIds.has(String(a.id)))), ...base];
  const loading = !!timelineLoading && activities.length === 0;
  const loadingMore = false;
  const hasMore = false; // the job detail carries the whole timeline
  const totalCount = activities.length;

  const refreshActivities = useCallback(() => {
    setPosted([]);
    return onRefresh ? onRefresh() : undefined;
  }, [onRefresh]);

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
        setPosted((prev) => [result.activity, ...prev]);
      } else {
        throw new Error(result.error || "Failed to log activity");
      }

      return result.success;
    } catch (error) {
      console.error("Error logging activity:", error);
      return false;
    }
  };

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
        color: "#10B981",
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
        color: "#3B82F6",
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
        color: "#10B981",
        label: "Service Report Created",
      },
      invoice_created: {
        icon: "Receipt",
        color: "#8B5CF6",
        label: "Invoice Created",
      },
      document_shared: {
        icon: "Share2",
        color: "#3B82F6",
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
