import { useState, useEffect, useCallback } from "react";
import { Alert } from "react-native";
import { v1 } from "@/api/v1";

export function useActivityLog(jobId) {
  const [activities, setActivities] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [totalCount, setTotalCount] = useState(0);

  const limit = 20; // Activities per page

  // Fetch activity timeline
  const fetchActivities = async (offset = 0, append = false) => {
    try {
      if (offset === 0 && !append) {
        setLoading(true);
      } else {
        setLoadingMore(true);
      }

      const response = await v1.listActivity(jobId, { limit, offset });

      if (!response.ok) {
        throw new Error("Failed to fetch activity log");
      }

      const data = response.data;

      if (append) {
        setActivities((prev) => [...prev, ...data.activities]);
      } else {
        setActivities(data.activities);
      }

      setHasMore(data.hasMore);
      setTotalCount(data.totalCount);
    } catch (error) {
      console.error("Error fetching activities:", error);
      Alert.alert("Error", "Failed to load activity timeline");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  // Load more activities (pagination)
  const loadMore = useCallback(() => {
    if (!loadingMore && hasMore) {
      fetchActivities(activities.length, true);
    }
  }, [loadingMore, hasMore, activities.length]);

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
        setActivities((prev) => [result.activity, ...prev]);
        setTotalCount((prev) => prev + 1);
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

  // Initial data fetch
  useEffect(() => {
    if (jobId) {
      fetchActivities();
    }
  }, [jobId]);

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
    refreshActivities: () => fetchActivities(),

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
