// Standalone Vehicle Management & Driver Daily Vehicle Checklist screen (/vehicle).
// Role-gated to DSD Drivers (inventory.view.scoped for read; stock.load/deliver/return for submit).
import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  RefreshControl,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { router } from "expo-router";
import { ArrowLeft, BookOpen, WifiOff } from "lucide-react-native";
import { useQueryClient } from "@tanstack/react-query";
import { BLEND, RADIUS } from "@/constants/brand";
import { useAuthStore } from "@/utils/auth/store";
import { useVehicleChecklistCapabilities } from "@/utils/vehicleChecklistAccess";
import {
  validateVehicleInspectionDraft,
  vehicleInspectionsApi,
} from "@/api/vehicleInspections";
import {
  isVehicleChecklistSubmitting,
  loadTodayVehicleCache,
  loadVehicleChecklistDrafts,
  onVehicleChecklistChange,
  saveTodayVehicleCache,
  vehicleChecklistOwnerKey,
  saveVehicleChecklistDraft,
  submitOrQueueVehicleChecklistDraft,
} from "@/utils/vehicleChecklistDrafts";
import { isProbablyOnline, onNetworkChange } from "@/utils/networkState";
import { currentOwner } from "@/utils/sessionOwner";
import useOfflineMode from "@/utils/useOfflineMode";
import {
  VEHICLE_CHECKLIST_ERRORS,
  VEHICLE_INSPECTION_PHASES,
} from "@/constants/vehicleChecklist";
import { VehicleManagementCard } from "@/components/VehicleChecklist/VehicleManagementCard";
import { VehicleInspectionForm } from "@/components/VehicleChecklist/VehicleInspectionForm";
import { VehicleGuidanceModal } from "@/components/VehicleChecklist/VehicleGuidanceModal";

const TABS = [
  { id: "overview", label: "Vehicle" },
  { id: VEHICLE_INSPECTION_PHASES.START_OF_DAY, label: "Start of Day" },
  { id: VEHICLE_INSPECTION_PHASES.END_OF_DAY, label: "End of Day" },
];

function contentOfGroups(groups) {
  return JSON.stringify(
    Object.keys(groups || {})
      .sort()
      .map((key) => {
        const g = groups[key] || {};
        return [
          key,
          g.result || null,
          g.note || "",
          (g.photos || []).map((p) => p?.localUri || p?.storage_key || ""),
        ];
      }),
  );
}

function createEmptyDraft(phase, vehicleId, driverName) {
  return {
    phase,
    vehicle_id: vehicleId || null,
    mileage: "",
    groups: {},
    notes: "",
    sign_off_name: String(driverName || "").trim(),
    sign_off_confirmed: false,
    pendingSubmit: false,
  };
}

export default function VehicleChecklistScreen() {
  const insets = useSafeAreaInsets();
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const { canView, canSubmit } = useVehicleChecklistCapabilities();
  const { offlineMode } = useOfflineMode();

  const [activeTab, setActiveTab] = useState("overview");
  const [todayData, setTodayData] = useState(null);
  const [drafts, setDrafts] = useState({});
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [guidanceVisible, setGuidanceVisible] = useState(false);
  const [submittingPhase, setSubmittingPhase] = useState(null);
  const [statusMessage, setStatusMessage] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const [online, setOnline] = useState(() => isProbablyOnline());

  const effectiveOnline = online && !offlineMode;

  const loadData = useCallback(
    async ({ silent = false } = {}) => {
      if (!canView) {
        setLoading(false);
        return;
      }
      if (!silent) setLoading(true);
      setLoadError(null);
      const localDrafts = await loadVehicleChecklistDrafts();
      setDrafts(localDrafts);

      if (!effectiveOnline) {
        const cached = await loadTodayVehicleCache();
        if (cached) setTodayData(cached);
        setLoading(false);
        setRefreshing(false);
        return;
      }

      const res = await vehicleInspectionsApi.getToday();
      if (res.ok && res.data) {
        setTodayData(res.data);
        await saveTodayVehicleCache(res.data);
        queryClient.setQueryData(["vehicle-inspections-today"], res.data);
        queryClient.setQueryData(
          [
            "vehicle-inspections-today",
            vehicleChecklistOwnerKey(currentOwner()),
          ],
          res.data,
        );
      } else {
        const cached = await loadTodayVehicleCache();
        if (cached) setTodayData(cached);
        setLoadError(res.error || VEHICLE_CHECKLIST_ERRORS.LOAD_FAILED);
      }
      setLoading(false);
      setRefreshing(false);
    },
    [canView, effectiveOnline, queryClient],
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  const loadDataRef = useRef(loadData);
  loadDataRef.current = loadData;

  const handleRetryPhase = useCallback(
    async (phase) => {
      const targetDraft = drafts[phase];
      if (!targetDraft || !canSubmit) return;
      if (isVehicleChecklistSubmitting(phase)) return;
      setStatusError(null);
      setStatusMessage(null);
      const validation = validateVehicleInspectionDraft(
        targetDraft,
        todayData?.groups,
      );
      if (!validation.valid) {
        setStatusError(VEHICLE_CHECKLIST_ERRORS.VALIDATION);
        return;
      }
      setSubmittingPhase(phase);
      const res = await submitOrQueueVehicleChecklistDraft(targetDraft, {
        serverGroups: todayData?.groups,
        online: effectiveOnline,
      });
      setSubmittingPhase(null);
      const refreshedDrafts = await loadVehicleChecklistDrafts();
      setDrafts(refreshedDrafts);
      queryClient.invalidateQueries({ queryKey: ["vehicle-inspections-drafts"] });
      if (res.ok) {
        setStatusMessage("Daily vehicle inspection submitted.");
        await loadData({ silent: true });
        setActiveTab("overview");
      } else if (res.alreadySubmitted) {
        setStatusMessage(VEHICLE_CHECKLIST_ERRORS.INSPECTION_ALREADY_SUBMITTED);
        await loadData({ silent: true });
        setActiveTab("overview");
      } else if (res.queuedOffline) {
        setStatusMessage(res.error || VEHICLE_CHECKLIST_ERRORS.OFFLINE);
      } else {
        setStatusError(res.error || VEHICLE_CHECKLIST_ERRORS.GENERIC);
      }
    },
    [canSubmit, drafts, effectiveOnline, loadData, queryClient, todayData?.groups],
  );

  // Retries run at app level (VehicleChecklistAutoSync). Keep this screen in sync with them.
  useEffect(() => {
    return onNetworkChange((state) => {
      setOnline(state.online !== false);
    });
  }, []);

  useEffect(() => {
    let active = true;
    let sequence = 0;
    const stop = onVehicleChecklistChange((event) => {
      if (event?.type === "session") {
        setDrafts({});
        setTodayData(null);
        return;
      }
      if (event?.type === "submitted") {
        if (event.today) setTodayData(event.today);
        else if (event.inspection) {
          setTodayData((prev) =>
            prev ? { ...prev, [event.phase]: event.inspection } : prev,
          );
        }
      }
      if (
        ["submitting", "settled", "submitted", "conflict"].includes(event?.type)
      ) {
        const seq = ++sequence;
        loadVehicleChecklistDrafts()
          .then((stored) => {
            if (active && seq === sequence) setDrafts(stored);
          })
          .catch(() => {});
        if (event.type === "conflict" && isProbablyOnline()) {
          loadDataRef.current({ silent: true }).catch(() => {});
        }
      }
    });
    return () => {
      active = false;
      stop();
    };
  }, []);

  const activeDraftFor = (phase) => {
    return (
      drafts[phase] ||
      createEmptyDraft(phase, todayData?.vehicle?.id, user?.name || "")
    );
  };

  const handleChangeDraft = useCallback((nextDraft) => {
    if (isVehicleChecklistSubmitting(nextDraft.phase)) return;
    setStatusError(null);
    setStatusMessage(null);
    let changed = nextDraft;
    const previous = draftsRef.current[nextDraft.phase];
    // Changing inspection content after confirming requires a new confirmation.
    if (
      previous?.sign_off_confirmed === true &&
      nextDraft.sign_off_confirmed === true &&
      (previous.mileage !== nextDraft.mileage ||
        (previous.notes || "") !== (nextDraft.notes || "") ||
        contentOfGroups(previous.groups) !== contentOfGroups(nextDraft.groups))
    ) {
      changed = {
        ...nextDraft,
        sign_off_confirmed: false,
        pendingSubmit: false,
      };
    }
    draftsRef.current = { ...draftsRef.current, [changed.phase]: changed };
    setDrafts((prev) => ({ ...prev, [changed.phase]: changed }));
    saveVehicleChecklistDraft(changed.phase, changed).catch(() => {});
  }, []);

  const handleSaveDraft = useCallback(async () => {
    if (activeTab === "overview" || isVehicleChecklistSubmitting(activeTab))
      return;
    const current = activeDraftFor(activeTab);
    const saved = await saveVehicleChecklistDraft(activeTab, current);
    if (saved) {
      setDrafts((prev) => ({ ...prev, [activeTab]: saved }));
      queryClient.invalidateQueries({ queryKey: ["vehicle-inspections-drafts"] });
      setStatusError(null);
      setStatusMessage("Draft saved on this device.");
    }
  }, [activeTab, drafts, queryClient, todayData?.vehicle?.id, user?.name]);

  const handleSubmitActive = useCallback(async () => {
    if (activeTab === "overview" || !canSubmit) return;
    const current = activeDraftFor(activeTab);
    const validation = validateVehicleInspectionDraft(
      current,
      todayData?.groups,
    );
    if (!validation.valid) {
      setStatusError(VEHICLE_CHECKLIST_ERRORS.VALIDATION);
      return;
    }
    setSubmittingPhase(activeTab);
    setStatusError(null);
    setStatusMessage(null);
    const res = await submitOrQueueVehicleChecklistDraft(current, {
      serverGroups: todayData?.groups,
      online: effectiveOnline,
    });
    setSubmittingPhase(null);
    const refreshedDrafts = await loadVehicleChecklistDrafts();
    setDrafts(refreshedDrafts);
    queryClient.invalidateQueries({ queryKey: ["vehicle-inspections-drafts"] });
    if (res.ok) {
      setStatusMessage("Daily vehicle inspection submitted.");
      await loadData({ silent: true });
      setActiveTab("overview");
    } else if (res.alreadySubmitted) {
      setStatusMessage(VEHICLE_CHECKLIST_ERRORS.INSPECTION_ALREADY_SUBMITTED);
      await loadData({ silent: true });
      setActiveTab("overview");
    } else if (res.queuedOffline) {
      setStatusMessage(res.error || VEHICLE_CHECKLIST_ERRORS.OFFLINE);
    } else {
      setStatusError(res.error || VEHICLE_CHECKLIST_ERRORS.GENERIC);
    }
  }, [activeTab, canSubmit, drafts, effectiveOnline, loadData, queryClient, todayData, user?.name]);

  if (!canView) {
    return (
      <View
        testID="vehicle-access-denied"
        style={{ flex: 1, backgroundColor: BLEND.screen, paddingTop: insets.top }}
      >
        <StatusBar style="dark" />
        <View style={{ padding: 20 }}>
          <TouchableOpacity onPress={() => router.back()} style={{ marginBottom: 16 }}>
            <ArrowLeft size={22} color={BLEND.text} />
          </TouchableOpacity>
          <Text style={{ fontSize: 16, fontWeight: "700", color: BLEND.text }}>
            Driver Vehicle Checklist Unavailable
          </Text>
          <Text style={{ fontSize: 13, color: BLEND.textMuted, marginTop: 6 }}>
            This section is only available to DSD drivers.
          </Text>
        </View>
      </View>
    );
  }

  const submittedForActive =
    activeTab === VEHICLE_INSPECTION_PHASES.START_OF_DAY
      ? todayData?.start_of_day
      : activeTab === VEHICLE_INSPECTION_PHASES.END_OF_DAY
        ? todayData?.end_of_day
        : null;

  return (
    <View testID="vehicle-checklist-screen" style={{ flex: 1, backgroundColor: BLEND.screen }}>
      <StatusBar style="light" />

      {/* Dark Blend Header */}
      <View
        style={{
          backgroundColor: BLEND.header,
          paddingTop: insets.top + 10,
          paddingBottom: 12,
          paddingHorizontal: 16,
          flexDirection: "row",
          alignItems: "center",
        }}
      >
        <TouchableOpacity
          testID="vehicle-back-btn"
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
          style={{ marginRight: 12, padding: 4 }}
        >
          <ArrowLeft size={22} color={BLEND.onHeader} />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 17, fontWeight: "700", color: BLEND.onHeader }}>
            Vehicle & Daily Checklist
          </Text>
          <Text style={{ fontSize: 12, color: BLEND.onHeaderMuted }}>
            LD-001 Start & End of Day Inspection
          </Text>
        </View>
        <TouchableOpacity
          testID="vehicle-header-guide-btn"
          onPress={() => setGuidanceVisible(true)}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: RADIUS.pill,
            backgroundColor: BLEND.headerRaised,
          }}
        >
          <BookOpen size={14} color={BLEND.teal} />
          <Text style={{ fontSize: 12, fontWeight: "700", color: BLEND.onHeader }}>Guide</Text>
        </TouchableOpacity>
      </View>

      {/* Offline Indicator */}
      {!effectiveOnline && (
        <View
          testID="vehicle-offline-banner"
          style={{
            backgroundColor: "#FEF3C7",
            paddingHorizontal: 16,
            paddingVertical: 8,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            borderBottomWidth: 1,
            borderBottomColor: "#FDE68A",
          }}
        >
          <WifiOff size={15} color="#B45309" />
          <Text style={{ flex: 1, fontSize: 12, fontWeight: "600", color: "#92400E" }}>
            Offline — checklist drafts save on this device and submit once you reconnect.
          </Text>
        </View>
      )}

      {/* Sub-Navigation Tabs */}
      <View
        style={{
          flexDirection: "row",
          backgroundColor: BLEND.card,
          borderBottomWidth: 1,
          borderBottomColor: BLEND.border,
          paddingHorizontal: 12,
          paddingVertical: 8,
          gap: 8,
        }}
      >
        {TABS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <TouchableOpacity
              key={tab.id}
              testID={`vehicle-tab-${tab.id}`}
              onPress={() => {
                setActiveTab(tab.id);
                setStatusError(null);
                setStatusMessage(null);
              }}
              style={{
                flex: 1,
                paddingVertical: 8,
                borderRadius: RADIUS.pill,
                backgroundColor: selected ? BLEND.primary : BLEND.screen,
                alignItems: "center",
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  fontWeight: "700",
                  color: selected ? BLEND.onPrimary : BLEND.textSecondary,
                }}
              >
                {tab.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {loading ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator size="large" color={BLEND.primary} />
        </View>
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                loadData({ silent: true });
              }}
            />
          }
        >
          {Boolean(loadError) && (
            <View
              style={{
                backgroundColor: "#FEF2F2",
                borderRadius: 8,
                borderWidth: 1,
                borderColor: "#FECACA",
                padding: 10,
                marginBottom: 12,
              }}
            >
              <Text style={{ fontSize: 12, color: BLEND.alert, fontWeight: "600" }}>
                {loadError}
              </Text>
            </View>
          )}

          {activeTab === "overview" ? (
            <VehicleManagementCard
              todayData={todayData}
              drafts={drafts}
              onOpenPhase={(p) => setActiveTab(p)}
              onRetryDraft={handleRetryPhase}
              retryingPhase={submittingPhase}
            />
          ) : !todayData?.vehicle ? (
            <VehicleManagementCard todayData={todayData} drafts={drafts} />
          ) : submittedForActive ? (
            <View
              testID={`vehicle-already-submitted-${activeTab}`}
              style={{
                backgroundColor: BLEND.card,
                borderRadius: RADIUS.card,
                borderWidth: 1,
                borderColor: BLEND.primaryTintBorder,
                padding: 16,
              }}
            >
              <Text style={{ fontSize: 15, fontWeight: "700", color: BLEND.primary }}>
                {activeTab === VEHICLE_INSPECTION_PHASES.START_OF_DAY
                  ? "Start of Day"
                  : "End of Day"}{" "}
                Inspection Already Submitted
              </Text>
              <Text style={{ fontSize: 13, color: BLEND.textSecondary, marginTop: 6 }}>
                Mileage: {submittedForActive.mileage?.toLocaleString?.() ?? submittedForActive.mileage}{" "}
                mi · Signed by {submittedForActive.sign_off?.name || "Driver"}
              </Text>
              <TouchableOpacity
                onPress={() => setActiveTab("overview")}
                style={{
                  marginTop: 12,
                  paddingVertical: 10,
                  borderRadius: RADIUS.control,
                  backgroundColor: BLEND.primary,
                  alignItems: "center",
                }}
              >
                <Text style={{ fontSize: 13, fontWeight: "700", color: BLEND.onPrimary }}>
                  Back to Vehicle Overview
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <VehicleInspectionForm
              key={activeTab}
              phase={activeTab}
              vehicle={todayData.vehicle}
              driverName={user?.name || ""}
              serverGroups={todayData.groups}
              draft={activeDraftFor(activeTab)}
              canSubmit={canSubmit}
              submitting={
                submittingPhase === activeTab ||
                isVehicleChecklistSubmitting(activeTab)
              }
              statusMessage={statusMessage}
              statusError={statusError}
              onChangeDraft={handleChangeDraft}
              onSaveDraft={handleSaveDraft}
              onSubmit={handleSubmitActive}
              onOpenGuidance={() => setGuidanceVisible(true)}
            />
          )}
        </ScrollView>
      )}

      <VehicleGuidanceModal
        visible={guidanceVisible}
        onClose={() => setGuidanceVisible(false)}
      />
    </View>
  );
}
