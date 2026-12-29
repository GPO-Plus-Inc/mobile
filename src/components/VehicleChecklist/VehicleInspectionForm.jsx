// Start-of-Day (groups 1–7) and End-of-Day (groups 1–8) Daily Vehicle Inspection Form.
// - Required defect note + optional live-camera photos (up to 5, allowsEditing: false, no library chooser) on Fail.
// - Prominent Do-Not-Drive warning for safety-critical defects (LD-001 Section 6).
// - Driver sign-off (confirmation showing the signed-in driver's name) required before submit.
// - Persists owner-scoped offline drafts and submits via the isolated vehicleInspectionsApi adapter.
import React, { useState, useCallback } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Image,
  ActivityIndicator,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  XCircle,
  BookOpen,
  Trash2,
  Save,
  Send,
} from "lucide-react-native";
import { BLEND, RADIUS } from "@/constants/brand";
import {
  DO_NOT_DRIVE_HEADLINE,
  OUT_OF_SERVICE_RULE,
  SAFETY_CRITICAL_DEFECTS,
  VEHICLE_CHECKLIST_ERRORS,
  VEHICLE_CHECKLIST_LIMITS,
  VEHICLE_INSPECTION_PHASES,
  VEHICLE_INSPECTION_RESULTS,
  groupsForPhase,
} from "@/constants/vehicleChecklist";
import { validateVehicleInspectionDraft } from "@/api/vehicleInspections";

// Live camera only (MQA-25: no photo-library chooser; MQA-13: allowsEditing: false).
export async function captureDefectPhotoLive(imagePicker = ImagePicker) {
  const perm = await imagePicker.requestCameraPermissionsAsync();
  if (!perm?.granted) {
    return { ok: false, error: VEHICLE_CHECKLIST_ERRORS.CAMERA_PERMISSION };
  }
  const res = await imagePicker.launchCameraAsync({
    mediaTypes: ["images"],
    allowsEditing: false,
    quality: 0.8,
  });
  if (res?.canceled) return { ok: false, canceled: true };
  const asset = res?.assets?.[0];
  if (!asset?.uri) {
    return { ok: false, error: VEHICLE_CHECKLIST_ERRORS.CAMERA_FAILED };
  }
  return {
    ok: true,
    photo: {
      localUri: asset.uri,
      filename: asset.fileName || `defect-${Date.now()}.jpg`,
      content_type: "image/jpeg",
    },
  };
}

export function VehicleInspectionForm({
  phase,
  vehicle,
  serverGroups,
  driverName = "",
  draft,
  canSubmit = true,
  submitting = false,
  statusMessage,
  statusError,
  onChangeDraft,
  onSaveDraft,
  onSubmit,
  onOpenGuidance,
  imagePicker = ImagePicker,
}) {
  const [showSafetyList, setShowSafetyList] = useState(false);
  const [cameraError, setCameraError] = useState(null);

  const isStart = phase === VEHICLE_INSPECTION_PHASES.START_OF_DAY;
  const phaseLabel = isStart ? "Start of Day" : "End of Day";
  const requiredGroups = groupsForPhase(phase, serverGroups);
  const groupState = draft?.groups || {};

  const hasAnyFail = requiredGroups.some(
    (g) => groupState[g.key]?.result === VEHICLE_INSPECTION_RESULTS.FAIL,
  );

  const signedInName = typeof driverName === "string" ? driverName.trim() : "";
  // A queued inspection keeps the name the driver confirmed, so retries send the same content.
  const signOffName =
    draft?.pendingSubmit && draft?.sign_off_name
      ? String(draft.sign_off_name).trim()
      : signedInName || String(draft?.sign_off_name || "").trim();
  const signOffConfirmed =
    draft?.sign_off_confirmed === true &&
    signOffName.length > 0 &&
    String(draft?.sign_off_name || "").trim() === signOffName;

  const validation = validateVehicleInspectionDraft(
    {
      ...draft,
      phase,
      vehicle_id: vehicle?.id,
      sign_off_confirmed: signOffConfirmed,
    },
    serverGroups,
  );

  const updateGroup = useCallback(
    (key, patch) => {
      const current = groupState[key] || { result: null, note: "", photos: [] };
      const nextEntry = { ...current, ...patch };
      // Per contract: pass groups cannot carry photos or fail notes.
      if (nextEntry.result === VEHICLE_INSPECTION_RESULTS.PASS) {
        nextEntry.note = "";
        nextEntry.photos = [];
      }
      onChangeDraft({
        ...draft,
        phase,
        vehicle_id: vehicle?.id,
        groups: {
          ...groupState,
          [key]: nextEntry,
        },
      });
    },
    [draft, groupState, onChangeDraft, phase, vehicle?.id],
  );

  const handleAddPhoto = useCallback(
    async (groupKey) => {
      setCameraError(null);
      const currentPhotos = Array.isArray(groupState[groupKey]?.photos)
        ? groupState[groupKey].photos
        : [];
      if (currentPhotos.length >= VEHICLE_CHECKLIST_LIMITS.MAX_PHOTOS_PER_FAILED_GROUP) {
        setCameraError(VEHICLE_CHECKLIST_ERRORS.PHOTO_LIMIT);
        return;
      }
      const captured = await captureDefectPhotoLive(imagePicker);
      if (captured.canceled) return;
      if (!captured.ok) {
        setCameraError(captured.error || VEHICLE_CHECKLIST_ERRORS.CAMERA_FAILED);
        return;
      }
      updateGroup(groupKey, { photos: [...currentPhotos, captured.photo] });
    },
    [groupState, imagePicker, updateGroup],
  );

  const handleRemovePhoto = useCallback(
    (groupKey, index) => {
      const currentPhotos = Array.isArray(groupState[groupKey]?.photos)
        ? groupState[groupKey].photos
        : [];
      updateGroup(groupKey, {
        photos: currentPhotos.filter((_, i) => i !== index),
      });
    },
    [groupState, updateGroup],
  );

  return (
    <View testID={`vehicle-inspection-form-${phase}`}>
      {/* Phase & Vehicle Context */}
      <View
        style={{
          backgroundColor: BLEND.card,
          borderRadius: RADIUS.card,
          borderWidth: 1,
          borderColor: BLEND.border,
          padding: 14,
          marginBottom: 12,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 15, fontWeight: "700", color: BLEND.text }}>
              {phaseLabel} Inspection ({isStart ? "Groups 1–7" : "Groups 1–8"})
            </Text>
            <Text style={{ fontSize: 12, color: BLEND.textMuted, marginTop: 2 }}>
              {vehicle?.name}
              {vehicle?.license_plate ? ` · ${vehicle.license_plate}` : ""}
              {vehicle?.hub_location ? ` · ${vehicle.hub_location}` : ""}
            </Text>
          </View>
          <TouchableOpacity
            testID="form-open-guidance-btn"
            onPress={onOpenGuidance}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: RADIUS.pill,
              backgroundColor: BLEND.primaryTint,
            }}
          >
            <BookOpen size={14} color={BLEND.primary} />
            <Text style={{ fontSize: 12, fontWeight: "700", color: BLEND.primary }}>Guide</Text>
          </TouchableOpacity>
        </View>

        <Text
          style={{
            fontSize: 13,
            fontWeight: "600",
            color: BLEND.textSecondary,
            marginTop: 14,
            marginBottom: 6,
          }}
        >
          {isStart ? "Start Mileage *" : "End Mileage *"}
        </Text>
        <TextInput
          testID="vehicle-mileage-input"
          value={draft?.mileage != null ? String(draft.mileage) : ""}
          onChangeText={(text) =>
            onChangeDraft({
              ...draft,
              phase,
              vehicle_id: vehicle?.id,
              mileage: text.replace(/[^0-9]/g, ""),
            })
          }
          keyboardType="number-pad"
          placeholder={
            typeof vehicle?.current_mileage === "number"
              ? `Last recorded: ${vehicle.current_mileage.toLocaleString()}`
              : "Enter odometer reading"
          }
          placeholderTextColor={BLEND.textMuted}
          style={{
            borderWidth: 1,
            borderColor: BLEND.border,
            borderRadius: RADIUS.control,
            paddingHorizontal: 12,
            paddingVertical: 10,
            fontSize: 15,
            color: BLEND.text,
            backgroundColor: BLEND.screen,
          }}
        />
      </View>

      {/* Do-Not-Drive Warning Banner (always expanded on any Fail, expandable anytime) */}
      <View
        testID="do-not-drive-warning-banner"
        style={{
          backgroundColor: "#FEF2F2",
          borderRadius: RADIUS.card,
          borderWidth: 1,
          borderColor: hasAnyFail ? BLEND.alert : "#FECACA",
          padding: 12,
          marginBottom: 12,
        }}
      >
        <TouchableOpacity
          testID="toggle-safety-defects-btn"
          onPress={() => setShowSafetyList((prev) => !prev)}
          style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}
        >
          <AlertTriangle size={18} color={BLEND.alert} style={{ marginTop: 1 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 13, fontWeight: "700", color: BLEND.alert, lineHeight: 18 }}>
              {hasAnyFail
                ? "SAFETY WARNING — Defect Reported: DO NOT DRIVE if safety-critical"
                : "Safety-Critical Do-Not-Drive Rule"}
            </Text>
            <Text style={{ fontSize: 12, color: BLEND.textSecondary, marginTop: 3, lineHeight: 17 }}>
              {DO_NOT_DRIVE_HEADLINE}
            </Text>
            <Text style={{ fontSize: 11, fontWeight: "700", color: BLEND.alert, marginTop: 4 }}>
              {hasAnyFail || showSafetyList
                ? "Safety-critical defects (LD-001 §6):"
                : "Tap to view all 6 safety-critical defect criteria"}
            </Text>
          </View>
        </TouchableOpacity>

        {(hasAnyFail || showSafetyList) && (
          <View testID="safety-critical-defects-list" style={{ marginTop: 8, paddingLeft: 4 }}>
            {SAFETY_CRITICAL_DEFECTS.map((item, idx) => (
              <Text
                key={idx}
                style={{ fontSize: 11, color: BLEND.textSecondary, lineHeight: 16, marginBottom: 4 }}
              >
                • {item}
              </Text>
            ))}
            <Text style={{ fontSize: 11, fontWeight: "700", color: BLEND.alert, marginTop: 2 }}>
              {OUT_OF_SERVICE_RULE}
            </Text>
          </View>
        )}
      </View>

      {Boolean(cameraError) && (
        <View
          testID="vehicle-camera-error"
          style={{
            backgroundColor: "#FEF2F2",
            borderRadius: 8,
            borderWidth: 1,
            borderColor: "#FECACA",
            padding: 10,
            marginBottom: 10,
          }}
        >
          <Text style={{ fontSize: 12, color: BLEND.alert, fontWeight: "600" }}>{cameraError}</Text>
        </View>
      )}

      {/* Inspection Groups */}
      {requiredGroups.map((group) => {
        const entry = groupState[group.key] || { result: null, note: "", photos: [] };
        const isPass = entry.result === VEHICLE_INSPECTION_RESULTS.PASS;
        const isFail = entry.result === VEHICLE_INSPECTION_RESULTS.FAIL;
        const photos = Array.isArray(entry.photos) ? entry.photos : [];
        const noteTrimmed = typeof entry.note === "string" ? entry.note.trim() : "";

        return (
          <View
            key={group.key}
            testID={`inspection-group-${group.key}`}
            style={{
              backgroundColor: BLEND.card,
              borderRadius: RADIUS.card,
              borderWidth: 1,
              borderColor: isFail ? BLEND.alert : isPass ? BLEND.primaryTintBorder : BLEND.border,
              padding: 14,
              marginBottom: 10,
            }}
          >
            <Text style={{ fontSize: 14, fontWeight: "700", color: BLEND.text }}>
              {group.number}. {group.label}
            </Text>
            <Text style={{ fontSize: 12, color: BLEND.textMuted, marginTop: 3, lineHeight: 17 }}>
              {group.items}
            </Text>

            <View style={{ flexDirection: "row", gap: 10, marginTop: 10 }}>
              <TouchableOpacity
                testID={`group-${group.key}-pass`}
                accessibilityRole="button"
                onPress={() =>
                  updateGroup(group.key, { result: VEHICLE_INSPECTION_RESULTS.PASS })
                }
                style={{
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  paddingVertical: 10,
                  borderRadius: RADIUS.control,
                  backgroundColor: isPass ? BLEND.primary : BLEND.screen,
                  borderWidth: 1,
                  borderColor: isPass ? BLEND.primary : BLEND.border,
                }}
              >
                <CheckCircle2 size={16} color={isPass ? BLEND.onPrimary : BLEND.textSecondary} />
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: "700",
                    color: isPass ? BLEND.onPrimary : BLEND.textSecondary,
                  }}
                >
                  Pass
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                testID={`group-${group.key}-fail`}
                accessibilityRole="button"
                onPress={() =>
                  updateGroup(group.key, { result: VEHICLE_INSPECTION_RESULTS.FAIL })
                }
                style={{
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  paddingVertical: 10,
                  borderRadius: RADIUS.control,
                  backgroundColor: isFail ? BLEND.alert : BLEND.screen,
                  borderWidth: 1,
                  borderColor: isFail ? BLEND.alert : BLEND.border,
                }}
              >
                <XCircle size={16} color={isFail ? BLEND.onPrimary : BLEND.textSecondary} />
                <Text
                  style={{
                    fontSize: 13,
                    fontWeight: "700",
                    color: isFail ? BLEND.onPrimary : BLEND.textSecondary,
                  }}
                >
                  Fail
                </Text>
              </TouchableOpacity>
            </View>

            {isFail && (
              <View style={{ marginTop: 12 }}>
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "700",
                    color: BLEND.alert,
                    marginBottom: 4,
                  }}
                >
                  Defect Note (Required) *
                </Text>
                <TextInput
                  testID={`group-${group.key}-note`}
                  value={entry.note || ""}
                  onChangeText={(text) => updateGroup(group.key, { note: text })}
                  placeholder="Describe the defect, warning light, or damage..."
                  placeholderTextColor={BLEND.textMuted}
                  multiline
                  maxLength={VEHICLE_CHECKLIST_LIMITS.MAX_FAIL_NOTE}
                  style={{
                    borderWidth: 1,
                    borderColor: noteTrimmed ? BLEND.border : BLEND.alert,
                    borderRadius: RADIUS.control,
                    padding: 10,
                    minHeight: 68,
                    fontSize: 13,
                    color: BLEND.text,
                    backgroundColor: BLEND.screen,
                    textAlignVertical: "top",
                  }}
                />
                {!noteTrimmed && (
                  <Text style={{ fontSize: 11, color: BLEND.alert, marginTop: 4 }}>
                    A note is required when marking a group Fail.
                  </Text>
                )}

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginTop: 10,
                  }}
                >
                  <Text style={{ fontSize: 12, fontWeight: "600", color: BLEND.textSecondary }}>
                    Defect Photos ({photos.length}/{VEHICLE_CHECKLIST_LIMITS.MAX_PHOTOS_PER_FAILED_GROUP})
                  </Text>
                  <TouchableOpacity
                    testID={`group-${group.key}-add-photo`}
                    onPress={() => handleAddPhoto(group.key)}
                    disabled={photos.length >= VEHICLE_CHECKLIST_LIMITS.MAX_PHOTOS_PER_FAILED_GROUP}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 10,
                      paddingVertical: 6,
                      borderRadius: RADIUS.control,
                      backgroundColor:
                        photos.length >= VEHICLE_CHECKLIST_LIMITS.MAX_PHOTOS_PER_FAILED_GROUP
                          ? BLEND.disabled
                          : BLEND.primary,
                    }}
                  >
                    <Camera size={14} color={BLEND.onPrimary} />
                    <Text style={{ fontSize: 12, fontWeight: "700", color: BLEND.onPrimary }}>
                      Take Photo
                    </Text>
                  </TouchableOpacity>
                </View>

                {photos.length > 0 && (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                    {photos.map((photo, idx) => (
                      <View
                        key={photo.localUri || photo.storage_key || idx}
                        testID={`group-${group.key}-photo-${idx}`}
                        style={{
                          position: "relative",
                          borderRadius: 8,
                          overflow: "hidden",
                          borderWidth: 1,
                          borderColor: BLEND.border,
                        }}
                      >
                        <Image
                          source={{ uri: photo.localUri }}
                          style={{ width: 64, height: 64 }}
                        />
                        <TouchableOpacity
                          testID={`group-${group.key}-remove-photo-${idx}`}
                          onPress={() => handleRemovePhoto(group.key, idx)}
                          style={{
                            position: "absolute",
                            top: 2,
                            right: 2,
                            backgroundColor: "rgba(17,24,39,0.75)",
                            borderRadius: 10,
                            padding: 3,
                          }}
                        >
                          <Trash2 size={12} color="#FFFFFF" />
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            )}
          </View>
        );
      })}

      {/* Optional General Notes */}
      <View
        style={{
          backgroundColor: BLEND.card,
          borderRadius: RADIUS.card,
          borderWidth: 1,
          borderColor: BLEND.border,
          padding: 14,
          marginBottom: 12,
        }}
      >
        <Text style={{ fontSize: 13, fontWeight: "700", color: BLEND.text, marginBottom: 4 }}>
          Additional Defects, Warning Lights, Damage, or Notes
        </Text>
        <Text style={{ fontSize: 11, color: BLEND.textMuted, marginBottom: 8 }}>
          Optional overall notes (up to 2,000 characters).
        </Text>
        <TextInput
          testID="vehicle-general-notes-input"
          value={draft?.notes || ""}
          onChangeText={(text) =>
            onChangeDraft({ ...draft, phase, vehicle_id: vehicle?.id, notes: text })
          }
          placeholder="Add any additional notes for the Warehouse Manager..."
          placeholderTextColor={BLEND.textMuted}
          multiline
          maxLength={VEHICLE_CHECKLIST_LIMITS.MAX_GENERAL_NOTES}
          style={{
            borderWidth: 1,
            borderColor: BLEND.border,
            borderRadius: RADIUS.control,
            padding: 10,
            minHeight: 68,
            fontSize: 13,
            color: BLEND.text,
            backgroundColor: BLEND.screen,
            textAlignVertical: "top",
          }}
        />
      </View>

      {/* Driver Sign-Off */}
      <View
        testID="vehicle-sign-off-section"
        style={{
          backgroundColor: BLEND.card,
          borderRadius: RADIUS.card,
          borderWidth: 1,
          borderColor: BLEND.border,
          padding: 14,
          marginBottom: 14,
        }}
      >
        <Text style={{ fontSize: 14, fontWeight: "700", color: BLEND.text, marginBottom: 8 }}>
          Driver Sign-Off *
        </Text>

        <View
          style={{
            backgroundColor: BLEND.primaryTint,
            borderColor: BLEND.primaryTintBorder,
            borderWidth: 1,
            borderRadius: RADIUS.control,
            padding: 12,
            marginBottom: 12,
          }}
        >
          <Text style={{ fontSize: 12, color: BLEND.textSecondary }}>
            Signing off as
          </Text>
          {signedInName || draft?.pendingSubmit ? (
            <Text
              testID="vehicle-sign-off-name"
              style={{
                fontSize: 15,
                fontWeight: "700",
                color: BLEND.text,
                marginTop: 2,
              }}
            >
              {signOffName}
            </Text>
          ) : (
            <TextInput
              testID="vehicle-sign-off-name-input"
              accessibilityLabel="Driver name"
              value={draft?.sign_off_name || ""}
              onChangeText={(text) =>
                onChangeDraft({
                  ...draft,
                  phase,
                  vehicle_id: vehicle?.id,
                  sign_off_name: text,
                  sign_off_confirmed: false,
                })
              }
              placeholder="Enter your full name"
              placeholderTextColor={BLEND.textMuted}
              maxLength={VEHICLE_CHECKLIST_LIMITS.MAX_SIGN_OFF_NAME}
              editable={!submitting}
              style={{
                borderWidth: 1,
                borderColor: BLEND.border,
                borderRadius: RADIUS.control,
                paddingHorizontal: 12,
                paddingVertical: 10,
                fontSize: 14,
                color: BLEND.text,
                backgroundColor: BLEND.card,
                marginTop: 6,
              }}
            />
          )}
          <Text
            style={{
              fontSize: 12,
              color: BLEND.textSecondary,
              marginTop: 6,
              lineHeight: 17,
            }}
          >
            Your name and the time you submit will be saved with this
            inspection.
          </Text>
        </View>

        <TouchableOpacity
          testID="vehicle-sign-off-confirm-checkbox"
          accessibilityRole="checkbox"
          accessibilityState={{
            checked: signOffConfirmed,
            disabled: submitting || !canSubmit,
          }}
          disabled={submitting || !canSubmit || !signOffName}
          onPress={() =>
            onChangeDraft({
              ...draft,
              phase,
              vehicle_id: vehicle?.id,
              sign_off_name: signOffName,
              sign_off_confirmed: !signOffConfirmed,
              // Withdrawing confirmation also stops an automatic retry until the driver confirms again.
              pendingSubmit: signOffConfirmed
                ? false
                : Boolean(draft?.pendingSubmit),
            })
          }
          style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
        >
          <View
            style={{
              width: 22,
              height: 22,
              borderRadius: 6,
              borderWidth: 2,
              borderColor: signOffConfirmed ? BLEND.primary : BLEND.textMuted,
              backgroundColor: signOffConfirmed ? BLEND.primary : BLEND.card,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {signOffConfirmed && (
              <Text
                style={{
                  color: BLEND.onPrimary,
                  fontSize: 13,
                  fontWeight: "700",
                }}
              >
                ✓
              </Text>
            )}
          </View>
          <Text
            style={{
              flex: 1,
              fontSize: 12,
              color: BLEND.textSecondary,
              lineHeight: 17,
            }}
          >
            {signOffName ? "I, " + signOffName + ", confirm" : "I confirm"} that
            this {phaseLabel.toLowerCase()} vehicle inspection is accurate and
            complete.
          </Text>
        </TouchableOpacity>
      </View>

      {/* Status / Error Feedback */}
      {Boolean(statusError) && (
        <View
          testID="vehicle-form-error"
          style={{
            backgroundColor: "#FEF2F2",
            borderRadius: 8,
            borderWidth: 1,
            borderColor: "#FECACA",
            padding: 10,
            marginBottom: 10,
          }}
        >
          <Text style={{ fontSize: 12, color: BLEND.alert, fontWeight: "600" }}>{statusError}</Text>
        </View>
      )}

      {Boolean(statusMessage) && (
        <View
          testID="vehicle-form-status"
          style={{
            backgroundColor: BLEND.primaryTint,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: BLEND.primaryTintBorder,
            padding: 10,
            marginBottom: 10,
          }}
        >
          <Text style={{ fontSize: 12, color: BLEND.primary, fontWeight: "600" }}>
            {statusMessage}
          </Text>
        </View>
      )}

      {!validation.valid && (
        <View
          testID="vehicle-validation-hint"
          style={{
            backgroundColor: BLEND.screen,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: BLEND.border,
            padding: 10,
            marginBottom: 10,
          }}
        >
          <Text style={{ fontSize: 12, color: BLEND.textMuted }}>
            Before submitting: {validation.errors[0]}
          </Text>
        </View>
      )}

      {/* Save Draft & Submit Actions (Save and Submit stay separate) */}
      <View style={{ flexDirection: "row", gap: 10 }}>
        <TouchableOpacity
          testID="vehicle-save-draft-btn"
          onPress={onSaveDraft}
          disabled={submitting}
          style={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            paddingVertical: 13,
            borderRadius: RADIUS.control,
            borderWidth: 1,
            borderColor: BLEND.primary,
            backgroundColor: BLEND.card,
          }}
        >
          <Save size={16} color={BLEND.primary} />
          <Text style={{ fontSize: 13, fontWeight: "700", color: BLEND.primary }}>Save Draft</Text>
        </TouchableOpacity>

        <TouchableOpacity
          testID="vehicle-submit-inspection-btn"
          onPress={onSubmit}
          disabled={submitting || !canSubmit || !validation.valid}
          style={{
            flex: 1.4,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            paddingVertical: 13,
            borderRadius: RADIUS.control,
            backgroundColor:
              submitting || !canSubmit || !validation.valid ? BLEND.disabled : BLEND.primary,
          }}
        >
          {submitting ? (
            <ActivityIndicator size="small" color={BLEND.onPrimary} />
          ) : (
            <Send size={16} color={BLEND.onPrimary} />
          )}
          <Text style={{ fontSize: 13, fontWeight: "700", color: BLEND.onPrimary }}>
            {submitting ? "Submitting..." : `Submit ${phaseLabel}`}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

export default VehicleInspectionForm;
