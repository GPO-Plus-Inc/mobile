import { View, ScrollView, RefreshControl, Alert } from "react-native";
import { v1, isJobClosedStatus } from "@/api/v1";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useLocalSearchParams, router } from "expo-router";
import { useMemo, useState, useEffect, useCallback } from "react";
import useUser from "@/utils/useUser";
import { useJobDetail } from "@/hooks/useJobDetail";
import { useJobActions } from "@/hooks/useJobActions";
import { usePhotoCapture } from "@/hooks/usePhotoCapture";
import { useSignatureCapture } from "@/hooks/useSignatureCapture";
import { useJobInventory } from "@/hooks/useJobInventory";
import { useJobReports } from "@/hooks/useJobReports";
import { useTimeTracking } from "@/hooks/useTimeTracking";
import { useActivityLog } from "@/hooks/useActivityLog";
// Removed per-job location tracking; now handled globally on clock-in in tabs layout
// import { useLocationTracking } from "@/hooks/useLocationTracking";
import { useOfflineSync } from "@/hooks/useOfflineSync"; // Add offline sync import
import { getStatusActions, categorizePhotos } from "@/utils/jobStatusActions";
import { JobHeader } from "@/components/JobDetail/JobHeader";
import { JobInfo } from "@/components/JobDetail/JobInfo";
import { PhotoSection } from "@/components/JobDetail/PhotoSection";
import { InventorySection } from "@/components/JobDetail/InventorySection";
import { InventoryScannerModal } from "@/components/JobDetail/InventoryScannerModal";
import ServicePickerModal from "@/components/JobDetail/ServicePickerModal";
import { SignatureSection } from "@/components/JobDetail/SignatureSection";
import { ChecklistSection } from "@/components/JobDetail/ChecklistSection";
import { ActivityTimeline } from "@/components/JobDetail/ActivityTimeline";
import { ActionButtons } from "@/components/JobDetail/ActionButtons";
import { SignatureModal } from "@/components/JobDetail/SignatureModal";
import { ServiceReportViewer } from "@/components/JobDetail/ServiceReportViewer";
import { InvoiceViewer } from "@/components/JobDetail/InvoiceViewer";
import { LoadingState } from "@/components/JobDetail/LoadingState";
import { EmptyState } from "@/components/JobDetail/EmptyState";
import { DocumentShareModal } from "@/components/JobDetail/DocumentShareModal";
import { OnTheWayModal } from "@/components/JobDetail/OnTheWayModal";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import PlanogramSection, { canEditPlanogram } from "@/components/JobDetail/PlanogramSection";
import EquipmentAssetsSection from "@/components/JobDetail/EquipmentAssetsSection";
import {
  EQUIPMENT_AI_ENABLED,
  PDF_DOWNLOAD_ENABLED,
  mockOnlyRoutesEnabled,
  notifyOnWayEnabled,
} from "@/utils/featureLocks";
import { openDocumentPdf, linkingOpen, headProbe } from "@/utils/openPdf";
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
  const insets = useSafeAreaInsets();
  const { data: user, loading: userLoading } = useUser();
  const [showInventoryScanner, setShowInventoryScanner] = useState(false);
  const [showServicePicker, setShowServicePicker] = useState(false);
  const [creatingReport, setCreatingReport] = useState(false);
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [showServiceReportViewer, setShowServiceReportViewer] = useState(false);
  const [showInvoiceViewer, setShowInvoiceViewer] = useState(false);
  const [selectedServiceReport, setSelectedServiceReport] = useState(null);
  const [selectedInvoice, setSelectedInvoice] = useState(null);
  const [showDocumentShareModal, setShowDocumentShareModal] = useState(false);
  const [shareDocument, setShareDocument] = useState(null);
  const [shareDocumentType, setShareDocumentType] = useState(null);
  const [showOnTheWayModal, setShowOnTheWayModal] = useState(false);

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
    queueTimeTrackingUpdate,
    queueActivityLogEntry,
    queueAPICall,
    queueChecklistUpdate,
    readOnlyChecklistJobIds = [],
  } = useOfflineSync();

  const {
    job,
    checklist,
    attachments,
    signatures,
    loading,
    refreshing,
    onRefresh,
    fetchJobDetail,
    setChecklist,
  } = useJobDetail(id);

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

  // Add time tracking hook first so we can pass timer functions to job actions
  const {
    formattedTime,
    isActive: timerActive,
    actionLoading: timerLoading,
    startTimer,
    stopTimer,
    pauseTimer,
    timeData,
  } = useTimeTracking(id);

  // Office start (Dispatch Manager / Admin on an UNASSIGNED job): no clock-in and no personal timer,
  // the server does not require them for an office start and logs who started the job.
  const officeStart =
    isUnassignedJob(job) && canStartJob({ role: me?.role, job, userId: me?.id });

  const { updating, updateJobStatus, toggleChecklistItem } = useJobActions(
    job,
    fetchJobDetail,
    officeStart
      ? { officeStart: true, isOnline, queueChecklistUpdate, onChecklistReadOnly: () => setChecklistLocked(true) } // office start: no clock-in gate, no timer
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
          onChecklistReadOnly: () => setChecklistLocked(true),
        },
  );

  const { uploadingPhoto, takePicture } = usePhotoCapture(job, fetchJobDetail, {
    isOnline,
    queuePhotoUpload,
  });

  const {
    showSignatureModal,
    customerName,
    savingSignature,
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
  } = useJobInventory(id);

  const {
    serviceReports,
    invoices,
    loading: reportsLoading,
    refetch: refetchReports,
  } = useJobReports(id);

  const {
    activities,
    totalCount: activityCount,
    loading: activitiesLoading,
    loadingMore: activitiesLoadingMore,
    hasMore: hasMoreActivities,
    loadMore: loadMoreActivities,
    refreshActivities,
    formatActivityTime,
    getActivityDisplay,
    logPhoto,
    logInventoryAction,
    logSignature,
    logStatusChange,
    logDocumentAction,
    logDocumentShare,
    logNotification,
  } = useActivityLog(id);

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

  const handleAddInventory = () => {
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

  const handleCreateServiceReport = async () => {
    if (lineItems.length === 0) return;

    setCreatingReport(true);
    try {
      const requestData = {
        lineItems: lineItems,
        signatures: signatures,
      };

      if (isOnline) {
        const response = await v1.createDocument(
          id,
          "service-report",
          "Generated from the job screen.",
        );

        if (!response.ok) {
          throw new Error(
            response.data?.error || "Failed to create service report",
          );
        }

        const result = response.data;

        // Log document creation activity
        logDocumentAction(
          "service-report",
          "created",
          result.serviceReport?.report_number || "N/A",
        );

        // Refresh reports list
        await refetchReports();

        Alert.alert(
          "Service Report Created",
          "The service report has been generated successfully.",
          [{ text: "OK" }],
        );
      } else {
        // Queue for offline sync
        await queueAPICall(`/v1/jobs/${id}/service-report`, {
          note: "Generated from the job screen.",
        });

        // Queue activity log
        await queueActivityLogEntry({
          jobId: id,
          activityType: "document_create",
          description: "Service report creation queued for sync",
        });

        Alert.alert(
          "Service Report Queued",
          "The service report has been queued and will be created when connection is restored.",
          [{ text: "OK" }],
        );
      }
    } catch (error) {
      console.error("Error creating service report:", error);
      Alert.alert(
        "Error",
        "Failed to create service report. Please try again.",
      );
    } finally {
      setCreatingReport(false);
    }
  };

  const handleCreateInvoice = async () => {
    if (lineItems.length === 0) return;

    setCreatingInvoice(true);
    try {
      const requestData = {
        lineItems: lineItems,
        signatures: signatures,
      };

      if (isOnline) {
        const response = await v1.createDocument(
          id,
          "invoice",
          "Generated from the job screen.",
        );

        if (!response.ok) {
          throw new Error(response.data?.error || "Failed to create invoice");
        }

        const result = response.data;

        // Log document creation activity
        logDocumentAction(
          "invoice",
          "created",
          result.invoice?.invoice_number || "N/A",
        );

        // Refresh reports list
        await refetchReports();

        Alert.alert(
          "Invoice Created",
          "The invoice has been generated successfully.",
          [{ text: "OK" }],
        );
      } else {
        // Queue for offline sync
        await queueAPICall(`/v1/jobs/${id}/invoice`, {
          note: "Generated from the job screen.",
        });

        // Queue activity log
        await queueActivityLogEntry({
          jobId: id,
          activityType: "document_create",
          description: "Invoice creation queued for sync",
        });

        Alert.alert(
          "Invoice Queued",
          "The invoice has been queued and will be created when connection is restored.",
          [{ text: "OK" }],
        );
      }
    } catch (error) {
      console.error("Error creating invoice:", error);
      Alert.alert("Error", "Failed to create invoice. Please try again.");
    } finally {
      setCreatingInvoice(false);
    }
  };

  // With the PDF lock on, a tap opens the signed pdf_url (list read fresh, expired
  // link refetched once). Otherwise the in-app viewer opens as before.
  const openPdf = async (kind, doc) => {
    const result = await openDocumentPdf({
      kind,
      id: doc.id,
      list: () =>
        kind === "invoice" ? v1.listInvoices(id) : v1.listServiceReports(id),
      open: linkingOpen,
      probe: headProbe,
    });
    if (!result.ok) Alert.alert("PDF", result.error);
  };
  const pdfOpensOnTap = PDF_DOWNLOAD_ENABLED && mockOnlyRoutesEnabled();

  const handleViewServiceReport = (report) => {
    if (pdfOpensOnTap) return openPdf("service-report", report);
    setSelectedServiceReport(report);
    setShowServiceReportViewer(true);
  };

  const handleViewInvoice = (invoice) => {
    if (pdfOpensOnTap) return openPdf("invoice", invoice);
    setSelectedInvoice(invoice);
    setShowInvoiceViewer(true);
  };

  // Add handlers for new functionality
  const handleShareServiceReport = (report) => {
    setShareDocument(report);
    setShareDocumentType("service-report");
    setShowDocumentShareModal(true);
  };

  const handleShareInvoice = (invoice) => {
    setShareDocument(invoice);
    setShareDocumentType("invoice");
    setShowDocumentShareModal(true);
  };

  const handleOpenOnTheWayModal = () => {
    setShowOnTheWayModal(true);
  };

  // Enhanced handlers with activity logging and offline support
  const handleDocumentShared = async (
    documentType,
    method,
    recipient,
    documentNumber,
  ) => {
    // Log document sharing activity - with offline support
    const activityData = {
      jobId: id,
      activityType: "document_share",
      description: `${documentType} shared via ${method} to ${recipient || "Unknown"}`,
    };

    if (isOnline) {
      logDocumentShare(documentType, method, recipient || "Unknown");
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
      <StatusBar style="dark" />

      <JobHeader
        job={job}
        formattedTime={formattedTime}
        isTimerActive={timerActive}
        currentTime={currentTime}
        isOnline={isOnline}
      />

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: 16,
          paddingBottom: insets.bottom + 80,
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
          beforePhotos={beforePhotos}
          afterPhotos={afterPhotos}
          takePicture={takePicture}
          uploadingPhoto={uploadingPhoto}
          canCapture={caps.uploadPhotos}
        />

        {caps.editLineItems && (
        <InventorySection
          lineItems={lineItems}
          onAddInventory={handleAddInventory}
          onAddService={handleAddService}
          onUpdateQuantity={updateQuantity}
          onRemoveItem={removeItem}
          scanningInventory={scanningInventory}
          showPricing={true}
          onCreateServiceReport={handleCreateServiceReport}
          onCreateInvoice={handleCreateInvoice}
          creatingReport={creatingReport}
          creatingInvoice={creatingInvoice}
          serviceReports={serviceReports}
          invoices={invoices}
          onViewServiceReport={handleViewServiceReport}
          onViewInvoice={handleViewInvoice}
          onShareServiceReport={handleShareServiceReport}
          onShareInvoice={handleShareInvoice}
        />
        )}

        <SignatureSection
          signatures={signatures}
          onGetSignature={() => openSignatureModal(job.client_name)}
          canCapture={caps.captureSignature}
        />

        <ChecklistSection
          checklist={checklist}
          readOnly={!caps.editChecklist}
          locked={checklistLocked || jobIsClosed}
          onToggleItem={(itemId) =>
            toggleChecklistItem(itemId, checklist, setChecklist)
          }
        />

        {/* Add Activity Timeline */}
        <ActivityTimeline
          activities={activities}
          loading={activitiesLoading}
          loadingMore={activitiesLoadingMore}
          hasMore={hasMoreActivities}
          loadMore={loadMoreActivities}
          refreshActivities={refreshActivities}
          formatActivityTime={formatActivityTime}
          getActivityDisplay={getActivityDisplay}
          refreshing={refreshing}
        />
      </ScrollView>

      <ActionButtons
        statusActions={statusActions}
        updating={updating}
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
        onClose={closeSignatureModal}
      />

      <InventoryScannerModal
        visible={showInventoryScanner}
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

      <ServiceReportViewer
        visible={showServiceReportViewer}
        onClose={() => setShowServiceReportViewer(false)}
        serviceReport={selectedServiceReport}
      />

      <InvoiceViewer
        visible={showInvoiceViewer}
        onClose={() => setShowInvoiceViewer(false)}
        invoice={selectedInvoice}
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
      />

      <OnTheWayModal
        visible={showOnTheWayModal}
        onClose={() => setShowOnTheWayModal(false)}
        job={job}
        clientPhone={job?.client_phone}
        clientName={job?.client_name}
        onNotificationSent={handleNotificationSent}
      />
    </View>
  );
}
