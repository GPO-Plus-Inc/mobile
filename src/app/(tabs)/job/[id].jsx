import { View, ScrollView, RefreshControl, Alert } from "react-native";
import { v1, isJobClosedStatus } from "@/api/v1";
import { StatusBar } from "expo-status-bar";
import { useLocalSearchParams, router } from "expo-router";
import { jobBreadcrumbLabel, setJobBreadcrumb, resetJobBreadcrumb } from "@/utils/jobBreadcrumb";
import { useMemo, useState, useEffect, useCallback, useRef, useContext } from "react";
import { NavigationContext } from "@react-navigation/core";
import {
  isWorkingJob,
  setWorkingJobHeaderHidden,
  resetWorkingJobHeaderHidden,
} from "@/utils/workingJobHeader";
import { useUser } from "@/utils/useUser";
import { useJobDetail } from "@/hooks/useJobDetail";
import { useJobActions } from "@/hooks/useJobActions";
import { usePhotoCapture } from "@/hooks/usePhotoCapture";
import { ToastHost } from "@/components/Toast";
import { useSignatureCapture } from "@/hooks/useSignatureCapture";
import { useJobInventory } from "@/hooks/useJobInventory";
import { useJobReports } from "@/hooks/useJobReports";
import { useTimeTracking } from "@/hooks/useTimeTracking";
import { useActivityLog } from "@/hooks/useActivityLog";
// Removed per-job location tracking; now handled globally on clock-in in tabs layout
// import { useLocationTracking } from "@/hooks/useLocationTracking";
import { useOfflineSync } from "@/hooks/useOfflineSync"; // Add offline sync import
import { getStatusActions, categorizePhotos, normalizeJobStatus } from "@/utils/jobStatusActions";
import { JobHeader } from "@/components/JobDetail/JobHeader";
import { JobInfo } from "@/components/JobDetail/JobInfo";
import { PhotoSection } from "@/components/JobDetail/PhotoSection";
import { InventorySection } from "@/components/JobDetail/InventorySection";
import { RemovedItemsSection } from "@/components/JobDetail/RemovedItemsSection";
import { normalizeRemovalsList } from "@/utils/removals";
import { InventoryScannerModal } from "@/components/JobDetail/InventoryScannerModal";
import ServicePickerModal from "@/components/JobDetail/ServicePickerModal";
import { SignatureSection } from "@/components/JobDetail/SignatureSection";
import { ChecklistSection } from "@/components/JobDetail/ChecklistSection";
import { ActivityTimeline } from "@/components/JobDetail/ActivityTimeline";
import { JobNotesSection } from "@/components/JobDetail/JobNotesSection";
import { ActionButtons } from "@/components/JobDetail/ActionButtons";
import { NoInventoryRequiredCheckbox } from "@/components/JobDetail/NoInventoryRequiredCheckbox";
import { persistedNoInventoryRequired } from "@/utils/noInventoryRequired";
import { SignatureModal } from "@/components/JobDetail/SignatureModal";
import { LoadingState } from "@/components/JobDetail/LoadingState";
import { EmptyState } from "@/components/JobDetail/EmptyState";
import { DocumentShareModal } from "@/components/JobDetail/DocumentShareModal";
import { OnTheWayModal } from "@/components/JobDetail/OnTheWayModal";
import { OfflineBanner } from "@/components/OfflineBanner";
import { usePendingStatusLabel } from "@/hooks/usePendingStatusActions";
import { SendDocumentSection } from "@/components/JobDetail/SendDocumentSection";
import { SendDocumentModal } from "@/components/JobDetail/SendDocumentModal";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { refreshJobsLists } from "@/utils/jobsListSync";
import PlanogramSection, { canEditPlanogram } from "@/components/JobDetail/PlanogramSection";
import PlanogramEnforcementSection from "@/components/JobDetail/PlanogramEnforcementSection";
import { isPlanogramEnforced } from "@/utils/planogram";
import EquipmentAssetsSection from "@/components/JobDetail/EquipmentAssetsSection";
import {
  EQUIPMENT_AI_ENABLED,
  mockOnlyRoutesEnabled,
  notifyOnWayEnabled,
  SEND_DOCUMENT_ENABLED,
} from "@/utils/featureLocks";
import { openDocumentPdf, linkingOpen, downloadServiceReportPdf, printServiceReportPdf, PDF_DOWNLOAD_READY } from "@/utils/openPdf";
import { useViewMode } from "@/utils/viewMode";
import { useRoleCapabilities } from "@/utils/useRoleCapabilities";
import { canStartJob, isUnassignedJob } from "@/utils/roleCapabilities";
import { useAuthStore } from "@/utils/auth/store";
import { queryClockStatus, clockedOutSession, CLOCK_IN } from "@/utils/workSession";

export default function JobDetailScreen() {
  const { id } = useLocalSearchParams();
  const { role } = useViewMode();
  const caps = useRoleCapabilities();
  const me = useAuthStore((s) => s.user);
  const { data: user, loading: userLoading } = useUser();
  const [showInventoryScanner, setShowInventoryScanner] = useState(false);
  const [showServicePicker, setShowServicePicker] = useState(false);
  const [showDocumentShareModal, setShowDocumentShareModal] = useState(false);
  const [shareDocument, setShareDocument] = useState(null);
  const [shareDocumentType, setShareDocumentType] = useState(null);
  const [showOnTheWayModal, setShowOnTheWayModal] = useState(false);
  const [showSendDocumentModal, setShowSendDocumentModal] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(null);
  const [pdfStatus, setPdfStatus] = useState(null);

  // Add current time state for header display
  const [currentTime, setCurrentTime] = useState(new Date());

  // Update current time every second
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  // Work status (clocked in / breaks)
  const workStatusQuery = useQuery({
    queryKey: ["work-status"],
    queryFn: async () => {
      const res = await v1.getWorkStatus();
      if (!res.ok) throw new Error("Failed to load work status");
      return res.data;
    },
    enabled: caps.clockInOut,
    refetchInterval: 15_000,
  });
  const queryClient = useQueryClient();
  const markClockedOut = useCallback(
    () => queryClient.setQueryData(["work-status"], (prev) => clockedOutSession(prev)),
    [queryClient],
  );
  const clockStatus = queryClockStatus(workStatusQuery);
  const isClockedIn = clockStatus === CLOCK_IN;

  // Add offline sync functionality
  const {
    isOnline,
    queueLocationUpdate,
    queuePhotoUpload,
    queueSignatureUpload,
    queuePlanogramCell,
    queueActivityLogEntry,
    queueChecklistUpdate,
    readOnlyChecklistJobIds = [],
    pendingCount: pendingSyncCount = 0,
    queueJobStatus,
    queueLineItemUpdate,
    queueLineItemRemove,
  } = useOfflineSync();

  const {
    job,
    checklist,
    attachments,
    signatures,
    timeline: jobTimeline,
    loading,
    refreshing,
    onRefresh,
    fetchJobDetail,
    setChecklist,
    fromCache: detailFromCache,
    lastUpdated: detailLastUpdated,
  } = useJobDetail(id);

  // vc19: recorded item removals for this job (GET /v1/jobs/:jobId/removals; graceful 404/501 fallback).
  const [jobRemovals, setJobRemovals] = useState([]);
  useEffect(() => {
    const targetId = job?.id ?? job?._id ?? id;
    if (!targetId || typeof v1.listJobRemovals !== "function") {
      setJobRemovals([]);
      return undefined;
    }
    let live = true;
    (async () => {
      try {
        const r = await v1.listJobRemovals(targetId);
        if (!live) return;
        if (r && r.ok) {
          setJobRemovals(normalizeRemovalsList(r.data));
        } else if (r && (r.status === 404 || r.status === 501)) {
          setJobRemovals([]);
        }
      } catch {
        // Graceful fallback before 1.2.13 deploys or while offline.
      }
    })();
    return () => {
      live = false;
    };
  }, [job?.id, job?._id, id, detailLastUpdated]);

  // vc14 item 2: publish a clean top-bar label ("Job #<number>" or the job title, "Job" while
  // loading / not found) so the header never shows the route name "job/[id]".
  useEffect(() => {
    setJobBreadcrumb(job ? jobBreadcrumbLabel(job) : "Job");
    return () => resetJobBreadcrumb();
  }, [job]);

  // vc17 (Bryan): while this job is being worked (Start Job -> in progress / paused) hide the top
  // PRISM+ tab bar so the job content gets maximum vertical room. Shown again before Start, once
  // completed / cancelled, and whenever this screen blurs or unmounts (no stale hidden header).
  const workingJob = isWorkingJob(job);
  const navigation = useContext(NavigationContext);
  const [screenFocused, setScreenFocused] = useState(() =>
    navigation && typeof navigation.isFocused === "function" ? navigation.isFocused() : true,
  );
  useEffect(() => {
    if (!navigation || typeof navigation.addListener !== "function") return undefined;
    if (typeof navigation.isFocused === "function") setScreenFocused(navigation.isFocused());
    const unsubFocus = navigation.addListener("focus", () => setScreenFocused(true));
    const unsubBlur = navigation.addListener("blur", () => setScreenFocused(false));
    return () => {
      if (typeof unsubFocus === "function") unsubFocus();
      if (typeof unsubBlur === "function") unsubBlur();
    };
  }, [navigation]);
  useEffect(() => {
    setWorkingJobHeaderHidden(workingJob && screenFocused);
    return () => resetWorkingJobHeaderHidden();
  }, [workingJob, screenFocused]);
  // Flag-gated offline status queue: "Start waiting to sync" on this job until it replays.
  const pendingStatus = usePendingStatusLabel(id);

  // Checklist writes the server refused for good (409 JOB_CLOSED, or 403 for a view-only role),
  // live or on replay: show the checklist read-only. A Completed/Cancelled job is read-only
  // by status as well. The lock clears when the job's status changes (e.g. Restart).
  const [checklistLocked, setChecklistLocked] = useState(false);
  const jobIsClosed = isJobClosedStatus(job?.status);
  const replayLocked = readOnlyChecklistJobIds.includes(String(id));
  useEffect(() => {
    setChecklistLocked(false);
  }, [job?.status]);
  useEffect(() => {
    if (!replayLocked) return;
    setChecklistLocked(true);
    // The queued op was dropped; refetch the job so the screen shows the server's state.
    Promise.resolve(fetchJobDetail?.()).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replayLocked]);

  // Local-only job timer (PM-7 item 8): derived from the job's actual_start / actual_end. The old
  // /v1/jobs/:id/time-tracking route is not served (API 1.2.9+), so nothing here calls the network.
  const {
    formattedTime,
    isActive: timerActive,
    startTimer,
    stopTimer,
  } = useTimeTracking(job);

  // Office start (Dispatch Manager / Admin on an UNASSIGNED job): no clock-in and no personal timer,
  // the server does not require them for an office start and logs who started the job.
  const officeStart =
    isUnassignedJob(job) && canStartJob({ role: me?.role, job, userId: me?.id });

  // "No inventory required" (PM-41): local checkbox state, sent only with Complete (Save and Complete
  // stay separate; nothing is written when the box is toggled). It follows the job's saved value
  // (job.no_inventory_required) when the job loads, refreshes, or the saved value changes; a local
  // toggle in between is kept.
  const persistedNoInventory = persistedNoInventoryRequired(job);
  const jobKey = job ? String(job.id ?? job._id ?? id) : null;
  const [noInventoryRequired, setNoInventoryRequired] = useState(persistedNoInventory);
  const noInventorySync = useRef({ key: jobKey, persisted: persistedNoInventory });
  useEffect(() => {
    const prev = noInventorySync.current;
    if (prev.key !== jobKey || prev.persisted !== persistedNoInventory) {
      noInventorySync.current = { key: jobKey, persisted: persistedNoInventory };
      setNoInventoryRequired(persistedNoInventory);
    }
  }, [jobKey, persistedNoInventory]);
  const noInventoryRef = useRef(noInventoryRequired);
  noInventoryRef.current = noInventoryRequired;
  const getNoInventoryRequired = useCallback(() => noInventoryRef.current === true, []);
  // Editable while the job is in progress and this role may complete it; otherwise the saved value is
  // shown read-only (e.g. on a completed job), and hidden when it was never set.
  const noInventoryEditable =
    !!job && normalizeJobStatus(job.status) === "in_progress" && caps.completeJob === true;
  const showNoInventory = noInventoryEditable || persistedNoInventory;

  const { updating, updateJobStatus, toggleChecklistItem } = useJobActions(
    job,
    fetchJobDetail,
    officeStart
      ? { officeStart: true, isOnline, queueChecklistUpdate, getNoInventoryRequired, onChecklistReadOnly: () => setChecklistLocked(true) } // office start: no clock-in gate, no timer
      : {
          startTimer,
          stopTimer,
          isClockedIn,
          clockStatus,
          refetchWorkStatus: workStatusQuery.refetch,
          markClockedOut,
          onClockInRequired: () => router.push("/(tabs)/home"),
          isOnline,
          queueChecklistUpdate,
          queueJobStatus,
          getNoInventoryRequired,
          onChecklistReadOnly: () => setChecklistLocked(true),
        },
  );

  const {
    uploadingPhoto,
    takePicture,
    pendingPhotos,
    uploadStatus: photoUploadStatus,
    stageCameraPhoto,
    removePendingPhoto,
    retryPendingPhoto,
    uploadPendingPhotos,
  } = usePhotoCapture(job, fetchJobDetail, {
    isOnline,
    queuePhotoUpload,
  });

  const {
    showSignatureModal,
    customerName,
    savingSignature,
    customerRating,
    customerFeedback,
    setCustomerRating,
    setCustomerFeedback,
    setCustomerName,
    handleSignature,
    openSignatureModal,
    closeSignatureModal,
  } = useSignatureCapture(job, fetchJobDetail, {
    isOnline,
    queueSignatureUpload,
  });

  const {
    lineItems,
    scanningInventory,
    addInventoryByBarcode,
    addInventoryItem,
    addMultipleInventoryItems, // Add this new function
    addService,
    updateQuantity,
    removeItem,
    isLineLocked,
    fetchLineItems,
  } = useJobInventory(id, { isOnline, queueLineItemUpdate, queueLineItemRemove });

  // vc16: after every successful Save / re-Save of the planogram arrival counts, reload the job and
  // re-read the job's inventory / cart (GET /v1/jobs/:jobId/line-items), which the server re-syncs from
  // the saved counts, so the populated / adjusted restock lines show right away. A refusal that means
  // the job closed (onSaved(null)) still reloads the job, as before.
  const handlePlanogramSaved = useCallback(
    (data) => {
      const jobReload = Promise.resolve(fetchJobDetail?.()).catch(() => {});
      if (data && typeof fetchLineItems === "function") {
        return Promise.all([jobReload, Promise.resolve(fetchLineItems()).catch(() => {})]);
      }
      return jobReload;
    },
    [fetchJobDetail, fetchLineItems],
  );

  // Service reports for a completed job (GET /v1/jobs/:id/service-reports, signed pdf_url). Nothing is
  // created from the app: POST service-report and the invoice routes are not served.
  const { serviceReports } = useJobReports(id);

  const {
    activities,
    totalCount: activityCount,
    loading: activitiesLoading,
    loadingMore: activitiesLoadingMore,
    hasMore: hasMoreActivities,
    loadMore: loadMoreActivities,
    refreshActivities,
    recordJobNote,
    formatActivityTime,
    getActivityDisplay,
    logPhoto,
    logInventoryAction,
    logSignature,
    logStatusChange,
    logDocumentAction,
    logDocumentShare,
    logNotification,
  } = useActivityLog(id, {
    timeline: jobTimeline,
    loading,
    onRefresh: fetchJobDetail,
    // PM-39: changes on every job detail read (pull-to-refresh, reload after sync), so the activity log
    // (posted technician notes) is re-read too.
    detailUpdatedAt: detailLastUpdated,
  });

  // Removed per-job location tracking; handled globally on Clock In

  // Override location update function to use offline queue
  const sendLocationUpdateOffline = async (locationData) => {
    try {
      if (isOnline) {
        // Send immediately if online
        const response = await v1.postLocationBatch([locationData]);

        if (!response.ok) {
          throw new Error("Failed to update location");
        }
      } else {
        // Queue for offline sync
        await queueLocationUpdate(locationData);
        console.log("Location update queued for offline sync");
      }
    } catch (error) {
      console.error("Error handling location update:", error);
      // Queue for retry even if online call failed
      await queueLocationUpdate(locationData);
    }
  };

  const { beforePhotos, afterPhotos } = categorizePhotos(attachments);

  // vc14: Planogram Enforcement is data-driven (planogramEnforcement.enforced + planogram items), no role check.
  const planogramEnforced = isPlanogramEnforced(job);
  // A before photo counts once it is uploaded, or as soon as it is taken and staged for upload.
  const hasBeforePhoto =
    beforePhotos.length > 0 ||
    (Array.isArray(pendingPhotos?.before) && pendingPhotos.before.length > 0);

  // Memoize statusActions to ensure proper updates when job status changes
  const statusActions = useMemo(() => {
    if (!job) return [];
    // Only offer the status actions this role's API permissions allow (view-only roles get none).
    // Start Job is decided in getStatusActions by canStartJob (role, user id and assignee_ids; fails
    // closed): assignees, plus Admin / Dispatch Manager on unassigned jobs. Complete needs
    // completeJob; Pause and Restart need startPauseJob.
    return getStatusActions(job, checklist, updateJobStatus, {
      userId: me?.id ?? user?.id,
      role: me?.role,
    }).filter((a) => {
      if (a.label === "Start Job") return true;
      if (a.label === "Complete Job") return caps.completeJob;
      return caps.startPauseJob;
    });
  }, [job, checklist, updateJobStatus, me?.id, me?.role, user?.id, caps.completeJob, caps.startPauseJob]);

  // vc18 (Bryan): "Finish Job" on a completed job closes the job page and goes straight to the Home
  // tab. "/(tabs)/home" is the app's Home route (the root index redirects staff there, and "index"
  // is the Jobs tab). navigate switches the tab navigator to Home; the job screen blurs, which
  // resets the vc17 working-job header flag and the job breadcrumb. No API call.
  // vc20: before leaving, refresh the jobs lists (a read only: GET /v1/jobs) so Home's "Next Job"
  // card and the Jobs tab are current when Home appears. Still no status change or other write.
  const handleFinishJob = useCallback(() => {
    refreshJobsLists(queryClient);
    router.navigate("/(tabs)/home");
  }, [queryClient]);

  // vc18: the sticky bar is taller (Finish Job above Restart Job) only in the completed state where
  // Restart Job is offered; the scroll content then needs the larger bottom clearance.
  const showFinishJobClearance =
    normalizeJobStatus(job?.status) === "completed" &&
    statusActions.some((a) => a.label === "Restart Job");

  const handleAddInventory = () => {
    // vc14: enforced planogram jobs have no freeform inventory selection.
    if (planogramEnforced) return;
    setShowInventoryScanner(true);
  };

  const handleAddService = () => {
    setShowServicePicker(true);
  };

  const handleBarcodeScanned = async (barcode) => {
    const success = await addInventoryByBarcode(barcode);
    if (success) {
      setShowInventoryScanner(false);
      // Log inventory scanning activity - with offline support
      const activityData = {
        jobId: id,
        activityType: "inventory_scan",
        description: "Item scanned by barcode",
      };

      if (isOnline) {
        logInventoryAction("scan", "Item scanned by barcode");
      } else {
        await queueActivityLogEntry(activityData);
      }
    }
    return success;
  };

  const handleInventorySelected = async (inventoryItem) => {
    const success = await addInventoryItem(
      inventoryItem.id,
      1,
      inventoryItem.name,
    );
    if (success) {
      setShowInventoryScanner(false);
      // Log inventory addition activity - with offline support
      const activityData = {
        jobId: id,
        activityType: "inventory_add",
        description: `${inventoryItem.name} added (quantity: 1)`,
      };

      if (isOnline) {
        logInventoryAction("add", inventoryItem.name, 1);
      } else {
        await queueActivityLogEntry(activityData);
      }
    }
    return success;
  };

  const handleServiceSelected = async (service) => {
    const success = await addService(service.id, 1, service.name);
    if (success) {
      setShowServicePicker(false);
      // Log activity (optional)
      const activityData = {
        jobId: id,
        activityType: "service_add",
        description: `${service.name} added (quantity: 1)`,
      };
      if (isOnline) {
        logInventoryAction("add_service", service.name, 1);
      } else {
        await queueActivityLogEntry(activityData);
      }
    }
  };

  // A service report opens its signed pdf_url (no Bearer; the list is read fresh right before, and no
  // pre-open request is made). The GET /v1/service-reports/:id/pdf route is not served and never called.
  const handleViewServiceReport = async (report) => {
    const result = await openDocumentPdf({
      kind: "service-report",
      id: report.id,
      list: () => v1.listServiceReports(id),
      open: linkingOpen,
    });
    if (!result.ok) Alert.alert("PDF", result.error);
  };

  // Sharing needs POST /v1/send-document, which only the contract mock serves today.
  const handleDownloadServiceReportPdf = async () => {
    setPdfBusy("download");
    setPdfStatus(null);
    try {
      const r = await downloadServiceReportPdf({
        list: () => v1.listServiceReports(id),
      });
      if (!r.ok) {
        setPdfStatus({ kind: "error", message: r.error });
      } else {
        setPdfStatus({ kind: "success", message: PDF_DOWNLOAD_READY });
      }
    } finally {
      setPdfBusy(null);
    }
  };

  const handlePrintServiceReportPdf = async () => {
    setPdfBusy("print");
    setPdfStatus(null);
    try {
      const r = await printServiceReportPdf({
        list: () => v1.listServiceReports(id),
      });
      if (!r.ok) {
        setPdfStatus({ kind: "error", message: r.error });
      }
    } finally {
      setPdfBusy(null);
    }
  };

  const handleShareServiceReport = (report) => {
    setShareDocument(report);
    setShareDocumentType("service-report");
    setShowDocumentShareModal(true);
  };

  const handleOpenOnTheWayModal = () => {
    setShowOnTheWayModal(true);
  };

  // Enhanced handlers with activity logging and offline support
  // Security L-2 (#48 r3): the recipient address is never written to the activity log.
  const handleDocumentShared = async (documentType, method) => {
    // Log document sharing activity - with offline support
    const activityData = {
      jobId: id,
      activityType: "document_share",
      description: `${documentType} shared via ${method}`,
    };

    if (isOnline) {
      logDocumentShare(documentType, method);
    } else {
      await queueActivityLogEntry(activityData);
    }
  };

  const handleNotificationSent = async (notificationType, recipient) => {
    // Log notification activity - with offline support
    const activityData = {
      jobId: id,
      activityType: "notification_sent",
      description: `${notificationType} notification sent to ${recipient || job?.client_phone || "Unknown"}`,
    };

    if (isOnline) {
      logNotification(
        notificationType,
        recipient || job?.client_phone || "Unknown",
      );
    } else {
      await queueActivityLogEntry(activityData);
    }
  };

  // Debug logging to see what's happening with statusActions
  console.log("Job status:", job?.status);
  console.log("Checklist items:", checklist?.items?.length || 0);
  console.log("Status actions length:", statusActions.length);
  console.log(
    "Status actions:",
    statusActions.map((a) => a.label),
  );
  console.log("Online status:", isOnline);

  if (userLoading || loading) {
    return <LoadingState />;
  }

  if (!job) {
    return <EmptyState message="Job not found" />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: "#F9FAFB" }}>
      <StatusBar style="light" />

      <JobHeader
        job={job}
        formattedTime={formattedTime}
        isTimerActive={timerActive}
        currentTime={currentTime}
        isOnline={isOnline}
        topHeaderHidden={workingJob}
      />

      {/* vc17: below the dark job header, so with the tab header hidden the banner never sits
          under the Android status bar. */}
      <OfflineBanner
        offline={isOnline === false}
        fromCache={detailFromCache}
        lastUpdated={detailLastUpdated}
        pendingCount={pendingSyncCount}
        pendingStatus={pendingStatus}
      />

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: 16,
          // vc17: clears the sticky action bar (8 + >=44 button + 8 + 1 border, ~61px). The bottom
          // safe-area inset is handled by the tab bar below, so it is not added here.
          paddingBottom: 72,
          // vc18: the completed state stacks Finish Job above Restart Job (~113px bar); clear it.
          ...(showFinishJobClearance ? { paddingBottom: 124 } : null),
        }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} />
        }
      >
        <JobInfo job={job} />

        {/* Show Planogram ONLY for DSD drivers */}
        {role === "dsd" && (
          <PlanogramSection
            job={job}
            canEdit={canEditPlanogram(user?.permissions, job)}
            isOnline={isOnline}
            queueCellUpdate={queuePlanogramCell}
          />
        )}

        {/* Equipment & Assets hidden for DSD */}
        {EQUIPMENT_AI_ENABLED && role !== "dsd" && (
          <EquipmentAssetsSection job={job} />
        )}

        {/* REMOVE redundant TimerSection now that timer is in sticky blue header */}
        {/**
        <TimerSection
          formattedTime={formattedTime}
          isActive={timerActive}
          actionLoading={timerLoading}
          onStart={startTimer}
          onStop={stopTimer}
          onPause={pauseTimer}
          totalSessions={timeData?.allSessions?.length || 0}
        />
        **/}

        <PhotoSection
          mode="before"
          beforePhotos={beforePhotos}
          afterPhotos={afterPhotos}
          takePicture={takePicture}
          stageCameraPhoto={stageCameraPhoto}
          pendingPhotos={pendingPhotos}
          removePendingPhoto={removePendingPhoto}
          retryPendingPhoto={retryPendingPhoto}
          uploadPendingPhotos={uploadPendingPhotos}
          uploadStatus={photoUploadStatus}
          uploadingPhoto={uploadingPhoto}
          canCapture={caps.uploadPhotos}
          jobStatus={job.status}
        />

        {/* vc14: Planogram Enforcement, right after the Before Photos, only when the job is enforced */}
        {planogramEnforced && (
          <PlanogramEnforcementSection
            job={job}
            jobId={job?.id ?? job?._id ?? id}
            hasBeforePhoto={hasBeforePhoto}
            readOnly={jobIsClosed}
            canSave={caps.editLineItems}
            onSaved={handlePlanogramSaved}
          />
        )}

        {(caps.editLineItems || caps.viewLineItems) && (
        <InventorySection
          lineItems={lineItems}
          readOnly={!caps.editLineItems}
          isLineLocked={isLineLocked}
          onAddInventory={caps.editLineItems ? handleAddInventory : undefined}
          onAddService={caps.editLineItems ? handleAddService : undefined}
          onUpdateQuantity={caps.editLineItems ? updateQuantity : undefined}
          onRemoveItem={caps.editLineItems ? removeItem : undefined}
          scanningInventory={scanningInventory}
          inventorySelectionLocked={planogramEnforced}
          showPricing={true}
          serviceReports={serviceReports}
          onViewServiceReport={handleViewServiceReport}
          onShareServiceReport={mockOnlyRoutesEnabled() && caps.sendDocumentCustomAddress ? handleShareServiceReport : undefined}
        />
        )}

        <RemovedItemsSection removals={jobRemovals} />

        {showNoInventory && (
          <NoInventoryRequiredCheckbox
            checked={noInventoryRequired}
            onChange={setNoInventoryRequired}
            disabled={!noInventoryEditable || updating}
          />
        )}

        <SignatureSection
          signatures={signatures}
          onGetSignature={() => openSignatureModal(job.client_name)}
          canCapture={caps.captureSignature}
        />

        <PhotoSection
          mode="after"
          beforePhotos={beforePhotos}
          afterPhotos={afterPhotos}
          takePicture={takePicture}
          stageCameraPhoto={stageCameraPhoto}
          pendingPhotos={pendingPhotos}
          removePendingPhoto={removePendingPhoto}
          retryPendingPhoto={retryPendingPhoto}
          uploadPendingPhotos={uploadPendingPhotos}
          uploadStatus={photoUploadStatus}
          uploadingPhoto={uploadingPhoto}
          canCapture={caps.uploadPhotos}
          jobStatus={job.status}
        />

        {/* vc16: Checklist sits below After Photos, so it is the last thing the driver completes
            (unless they scroll on to add a Note): After Photos -> Checklist -> Notes */}
        <ChecklistSection
          checklist={checklist}
          readOnly={!caps.editChecklist}
          locked={checklistLocked || jobIsClosed}
          onToggleItem={(itemId) =>
            toggleChecklistItem(itemId, checklist, setChecklist)
          }
        />

        {/* vc14: per-job driver notes with live-camera photo / video attachments */}
        <JobNotesSection jobId={job?.id ?? job?._id ?? id} onNoteSaved={recordJobNote} />

        {SEND_DOCUMENT_ENABLED && (
          <SendDocumentSection
            caps={caps}
            job={job}
            onPress={() => setShowSendDocumentModal(true)}
            onDownloadPdf={handleDownloadServiceReportPdf}
            onPrintPdf={handlePrintServiceReportPdf}
            pdfBusy={pdfBusy}
            pdfStatus={pdfStatus}
          />
        )}

        {/* Add Activity Timeline */}
        <ActivityTimeline
          activities={activities}
          loading={activitiesLoading}
          loadingMore={activitiesLoadingMore}
          hasMore={hasMoreActivities}
          loadMore={loadMoreActivities}
          refreshActivities={refreshActivities}
          totalCount={activityCount}
          formatActivityTime={formatActivityTime}
          getActivityDisplay={getActivityDisplay}
          refreshing={refreshing}
        />
      </ScrollView>

      <ActionButtons
        statusActions={statusActions}
        updating={updating}
        onFinishJob={handleFinishJob}
        onNotifyOnTheWay={
          caps.notifyOnWay && notifyOnWayEnabled()
            ? handleOpenOnTheWayModal
            : undefined
        }
        job={job}
      />

      <SignatureModal
        visible={showSignatureModal}
        customerName={customerName}
        savingSignature={savingSignature}
        onCustomerNameChange={setCustomerName}
        onSignatureComplete={handleSignature}
        customerRating={customerRating}
        customerFeedback={customerFeedback}
        onCustomerRatingChange={setCustomerRating}
        onCustomerFeedbackChange={setCustomerFeedback}
        onClose={closeSignatureModal}
      />

      <InventoryScannerModal
        visible={showInventoryScanner && !planogramEnforced}
        onClose={() => setShowInventoryScanner(false)}
        onBarcodeScanned={handleBarcodeScanned}
        onInventorySelected={handleInventorySelected}
        onMultipleItemsAdded={addMultipleInventoryItems} // Add the shopping cart handler
        scanning={scanningInventory}
      />

      <ServicePickerModal
        visible={showServicePicker}
        onClose={() => setShowServicePicker(false)}
        onSelect={handleServiceSelected}
      />

      {/* Add the new modals at the end */}
      <DocumentShareModal
        visible={showDocumentShareModal}
        onClose={() => {
          setShowDocumentShareModal(false);
          setShareDocument(null);
          setShareDocumentType(null);
        }}
        documentType={shareDocumentType}
        document={shareDocument}
        clientPhone={job?.client_phone}
        clientEmail={job?.client_email}
        clientName={job?.client_name}
        jobId={id}
        onDocumentShared={handleDocumentShared}
        role={me?.role}
      />

      {SEND_DOCUMENT_ENABLED && (
        <SendDocumentModal
          visible={showSendDocumentModal}
          onClose={() => setShowSendDocumentModal(false)}
          jobId={id}
          job={job}
          caps={caps}
          role={me?.role}
          isOnline={isOnline}
          customerName={job?.client_name}
        />
      )}

      <OnTheWayModal
        visible={showOnTheWayModal}
        onClose={() => setShowOnTheWayModal(false)}
        job={job}
        clientPhone={job?.client_phone}
        clientName={job?.client_name}
        onNotificationSent={handleNotificationSent}
      />
      <ToastHost />
    </View>
  );
}
