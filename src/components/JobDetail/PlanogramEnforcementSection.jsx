// vc14: Planogram Enforcement (api/planogram-enforcement), Blend styled, speed-first driver UX.
// Shown on Job Detail right after the Before Photos when the job's planogramEnforcement.enforced is true
// and the planogram has items (data-driven, no role check). One row per planogram item: - / + steppers,
// direct keypad entry, quick "0" and "Full" pills, and live "Add N" / "Full · Add 0" feedback.
// vc15: reworded as an arrival count -> set point restock workflow: two-step helper copy, shelf/column
// position (item.positionLabel), "Set point: M", a visible "On shelf upon arrival" input label, quick
// buttons "None (0)" / "Already full (M)", and a bold restock directive banner on every row.
// Multi-case: groups items under a Blend heading for each display case, keeps counts separate per case
// even when two cases share a planogram, and supports bidirectional restock overrides (0..1000) with reason.
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
} from "react-native";
import { ClipboardList, CheckCircle2 } from "lucide-react-native";
import { BLEND, RADIUS } from "@/constants/brand";
import { usePlanogramEnforcement } from "@/hooks/usePlanogramEnforcement";
import {
  MAX_OVERRIDE_QTY,
  OVERRIDE_REASONS,
  ARRIVAL_COUNT_LABEL,
  PLANOGRAM_STEPS_COPY,
  computePlanogramRow,
  computePlanogramSummary,
  planogramItemKey,
  restockDirective,
  setPointText,
  stripCasePrefix,
} from "@/utils/planogram";

export const BEFORE_PHOTO_REQUIRED_NOTICE = "Take the Before Photo above to begin counting shelf inventory";

const STEP = 48;

function Pill({ testID, label, onPress, disabled, active, accessibilityLabel }) {
  return (
    <TouchableOpacity
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || label}
      accessibilityState={{ disabled: !!disabled, selected: !!active }}
      style={{
        minWidth: STEP,
        minHeight: 44,
        paddingHorizontal: 12,
        borderRadius: RADIUS.pill,
        borderWidth: 1,
        borderColor: active ? BLEND.primary : BLEND.primaryTintBorder,
        backgroundColor: active ? BLEND.primaryTint : BLEND.card,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ fontSize: 14, fontWeight: "700", color: BLEND.primary }}>{label}</Text>
    </TouchableOpacity>
  );
}

function StepButton({ testID, sign, onPress, disabled, label }) {
  return (
    <TouchableOpacity
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      style={{
        width: STEP,
        height: STEP,
        borderRadius: RADIUS.control,
        borderWidth: 1,
        borderColor: BLEND.primaryTintBorder,
        backgroundColor: BLEND.primaryTint,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ fontSize: 26, fontWeight: "700", color: BLEND.primary, lineHeight: 30 }}>{sign}</Text>
    </TouchableOpacity>
  );
}

function RestockDirective({ row, id }) {
  const tone = !row.isCounted
    ? { bg: "#F3F4F6", border: BLEND.border, fg: BLEND.textMuted }
    : row.isFull
      ? { bg: BLEND.primaryTint, border: BLEND.primaryTintBorder, fg: BLEND.primary }
      : { bg: "#FEF2F2", border: BLEND.alert, fg: BLEND.alert };
  const state = !row.isCounted ? "uncounted" : row.isFull ? "full" : "add";
  return (
    <View
      testID={"planogram-directive-" + id}
      style={{
        marginTop: 10,
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: RADIUS.control,
        borderWidth: 1,
        borderColor: tone.border,
        backgroundColor: tone.bg,
      }}
    >
      <Text
        testID={"planogram-badge-" + state + "-" + id}
        style={{ fontSize: 16, fontWeight: "800", color: tone.fg }}
      >
        {restockDirective(row)}
      </Text>
    </View>
  );
}

function CaseHeading({ section, counts }) {
  const s = computePlanogramSummary(section.items, counts);
  return (
    <View
      testID={"planogram-case-heading-" + section.key}
      style={{
        marginTop: 12,
        marginBottom: 2,
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: RADIUS.control,
        backgroundColor: BLEND.primaryTint,
        borderWidth: 1,
        borderColor: BLEND.primaryTintBorder,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
      }}
    >
      <Text
        accessibilityRole="header"
        style={{ fontSize: 15, fontWeight: "700", color: BLEND.text, flexShrink: 1 }}
      >
        {section.label}
      </Text>
      <Text
        testID={"planogram-case-progress-" + section.key}
        style={{ fontSize: 12, fontWeight: "700", color: BLEND.primary, marginLeft: 8 }}
      >
        {s.countedCount + " of " + s.totalCount + " counted"}
      </Text>
    </View>
  );
}

function PlanogramRow({ item, caseLabel, count, editable, hasGeneration, actions }) {
  const row = computePlanogramRow(item, count);
  const id = row.itemKey;
  const displayName = (caseLabel ? stripCasePrefix(row.name, caseLabel) : row.name) || "Item";
  const draft = actions.drafts?.[id];
  const update = (fields) => actions.editOverride(id, fields);
  const saved = item.overridden && item.onShelfCount === count;
  const canOverride = editable && hasGeneration && Boolean(item.planogramId) && (row.isCounted || Boolean(draft));
  return (
    <View
      testID={"planogram-row-" + id}
      style={{
        paddingVertical: 12,
        borderTopWidth: 1,
        borderTopColor: BLEND.border,
      }}
    >
      <Text style={{ fontSize: 15, fontWeight: "600", color: BLEND.text }} numberOfLines={2}>
        {displayName}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", marginTop: 2 }}>
        {row.positionLabel ? (
          <Text testID={"planogram-position-" + id} style={{ fontSize: 12, fontWeight: "600", color: BLEND.teal, marginRight: 10 }}>
            {row.positionLabel}
          </Text>
        ) : null}
        {row.sku ? (
          <Text testID={"planogram-sku-" + id} style={{ fontSize: 12, color: BLEND.textMuted, marginRight: 10 }}>
            SKU {row.sku}
          </Text>
        ) : null}
        <Text testID={"planogram-need-" + id} style={{ fontSize: 13, fontWeight: "600", color: BLEND.textSecondary }}>
          {setPointText(row.requiredQty)}
        </Text>
      </View>

      <Text testID={"planogram-arrival-label-" + id} style={{ fontSize: 13, fontWeight: "700", color: BLEND.text, marginTop: 10, marginBottom: 6 }}>
        {ARRIVAL_COUNT_LABEL}
      </Text>

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", rowGap: 8 }}>
        <StepButton
          testID={"planogram-minus-" + id}
          sign="−"
          label={"Decrease " + displayName}
          disabled={!editable}
          onPress={() => actions.decrement(id)}
        />
        <TextInput
          testID={"planogram-count-" + id}
          value={row.isCounted ? String(row.onShelfCount) : ""}
          onChangeText={(t) => actions.setExact(id, t)}
          editable={editable}
          keyboardType="number-pad"
          inputMode="numeric"
          maxLength={7}
          placeholder="–"
          placeholderTextColor={BLEND.textMuted}
          accessibilityLabel={ARRIVAL_COUNT_LABEL + " for " + displayName}
          selectTextOnFocus
          style={{
            width: 72,
            height: STEP,
            marginHorizontal: 8,
            borderWidth: 1,
            borderColor: row.isCounted ? BLEND.primary : BLEND.border,
            borderRadius: RADIUS.control,
            textAlign: "center",
            fontSize: 20,
            fontWeight: "700",
            color: BLEND.text,
            backgroundColor: editable ? BLEND.card : "#F3F4F6",
          }}
        />
        <StepButton
          testID={"planogram-plus-" + id}
          sign="+"
          label={"Increase " + displayName}
          disabled={!editable}
          onPress={() => actions.increment(id)}
        />
        <View style={{ flex: 1 }} />
        <Pill testID={"planogram-zero-" + id} label="None (0)" accessibilityLabel={"None, 0 on shelf upon arrival for " + displayName} disabled={!editable} active={row.isCounted && row.onShelfCount === 0} onPress={() => actions.setZero(id)} />
        <View style={{ width: 8 }} />
        <Pill testID={"planogram-full-" + id} label={"Already full (" + row.requiredQty + ")"} accessibilityLabel={"Already full, " + row.requiredQty + " on shelf upon arrival for " + displayName} disabled={!editable} active={row.isFull} onPress={() => actions.setFull(id)} />
      </View>

      {saved && !draft ? (
        <Text testID={"planogram-override-saved-" + id} style={{ marginTop: 8, color: BLEND.primary, fontWeight: "700" }}>
          Visit override · Added {item.addedQty} instead of {row.toAddQty}
        </Text>
      ) : draft ? (
        <Text style={{ marginTop: 8, color: BLEND.textSecondary, fontWeight: "600" }}>
          Suggested restock · {row.toAddQty} units
        </Text>
      ) : (
        <RestockDirective row={row} id={id} />
      )}
      {canOverride ? (
        <View style={{ marginTop: 8 }}>
          <Pill
            testID={"override-" + id}
            label={draft ? "Cancel override" : "Override restock for this visit"}
            onPress={() => update(draft ? null : { qty: "", reason: "", note: "" })}
          />
          {draft ? (
            <View style={{ marginTop: 8 }}>
              <Text style={{ marginBottom: 6, fontSize: 13, fontWeight: "600", color: BLEND.text }}>
                Actual units added (0–{MAX_OVERRIDE_QTY.toLocaleString("en-US")}, different from {row.toAddQty})
              </Text>
              <TextInput
                testID={"override-qty-" + id}
                accessibilityLabel="Actual units added"
                keyboardType="number-pad"
                inputMode="numeric"
                maxLength={7}
                value={draft.qty}
                onChangeText={(qty) => update({ qty })}
                placeholder="0–1000"
                placeholderTextColor={BLEND.textMuted}
                style={{
                  minHeight: 46,
                  padding: 8,
                  borderWidth: 1,
                  borderColor: BLEND.border,
                  borderRadius: RADIUS.control,
                  color: BLEND.text,
                  backgroundColor: BLEND.card,
                }}
              />
              <Text style={{ marginVertical: 8, fontSize: 13, fontWeight: "600", color: BLEND.text }}>
                Reason required
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {Object.entries(OVERRIDE_REASONS).map(([reason, label]) => (
                  <Pill
                    key={reason}
                    testID={"override-" + reason + "-" + id}
                    label={label}
                    active={draft.reason === reason}
                    onPress={() => update({ reason })}
                  />
                ))}
              </View>
              <TextInput
                testID={"override-note-" + id}
                accessibilityLabel="Override note"
                multiline
                maxLength={500}
                placeholder={draft.reason === "other" ? "Note required" : "Optional note"}
                placeholderTextColor={BLEND.textMuted}
                value={draft.note}
                onChangeText={(note) => update({ note })}
                style={{
                  minHeight: 64,
                  marginTop: 8,
                  padding: 8,
                  borderWidth: 1,
                  borderColor: BLEND.border,
                  borderRadius: RADIUS.control,
                  color: BLEND.text,
                  backgroundColor: BLEND.card,
                }}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function PlanogramEnforcementSection({
  job,
  jobId,
  hasBeforePhoto = false,
  readOnly = false,
  canSave = true,
  onSaved,
  api,
}) {
  const p = usePlanogramEnforcement(job, { jobId, onSaved, ...(api ? { api } : {}) });
  const waitingForBefore = !readOnly && !hasBeforePhoto;
  const editable = !readOnly && !waitingForBefore && !p.saving && canSave;
  const hasGeneration = Number.isInteger(job?.planogram?.generation);
  const saveEnabled = editable && p.summary.allCounted && p.changes !== null;
  const name = typeof job?.planogram?.name === "string" && job.planogram.name ? job.planogram.name : "Planogram";
  const s = p.summary;

  return (
    <View
      testID="planogram-enforcement"
      style={{
        backgroundColor: BLEND.card,
        borderRadius: RADIUS.card,
        padding: 16,
        marginBottom: 16,
        borderWidth: 1,
        borderColor: BLEND.border,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
        <ClipboardList size={18} color={BLEND.teal} />
        <Text testID="planogram-enforcement-name" style={{ fontSize: 17, fontWeight: "700", color: BLEND.text, marginLeft: 8, flexShrink: 1 }}>
          {name}
        </Text>
        <View testID="planogram-required-badge" style={{ marginLeft: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: RADIUS.pill, backgroundColor: BLEND.primary }}>
          <Text style={{ fontSize: 11, fontWeight: "700", color: BLEND.onPrimary }}>Planogram Required</Text>
        </View>
        {p.hasSaved ? (
          <View testID="planogram-saved-badge" style={{ marginLeft: 6, flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingVertical: 3, borderRadius: RADIUS.pill, backgroundColor: BLEND.primaryTint }}>
            <CheckCircle2 size={12} color={BLEND.primary} />
            <Text style={{ fontSize: 11, fontWeight: "700", color: BLEND.primary, marginLeft: 3 }}>Saved</Text>
          </View>
        ) : null}
      </View>

      <View testID="planogram-steps-copy" style={{ marginTop: 10, padding: 10, borderRadius: RADIUS.control, backgroundColor: BLEND.primaryTint, borderWidth: 1, borderColor: BLEND.primaryTintBorder }}>
        <Text style={{ fontSize: 14, fontWeight: "600", color: BLEND.text, lineHeight: 20 }}>{PLANOGRAM_STEPS_COPY}</Text>
      </View>

      {waitingForBefore ? (
        <View testID="planogram-before-photo-notice" style={{ marginTop: 12, padding: 10, borderRadius: RADIUS.control, backgroundColor: BLEND.primaryTint, borderWidth: 1, borderColor: BLEND.primaryTintBorder }}>
          <Text style={{ fontSize: 13, fontWeight: "600", color: BLEND.primary }}>{BEFORE_PHOTO_REQUIRED_NOTICE}</Text>
        </View>
      ) : null}

      {readOnly ? (
        <Text testID="planogram-readonly-note" style={{ fontSize: 12, color: BLEND.textMuted, marginTop: 8 }}>
          This job is closed. Planogram counts are read-only.
        </Text>
      ) : null}

      <View testID="planogram-summary" style={{ marginTop: 12, marginBottom: 4, padding: 10, borderRadius: RADIUS.control, backgroundColor: "#F9FAFB" }}>
        <Text style={{ fontSize: 14, fontWeight: "600", color: BLEND.text }}>
          {s.countedCount + " of " + s.totalCount + " items counted · Total to add: " + (p.changes?.total ?? s.totalToAdd)}
        </Text>
      </View>

      {p.loading ? <ActivityIndicator testID="planogram-loading" color={BLEND.primary} style={{ marginVertical: 8 }} /> : null}

      {p.caseSections.map((section) => (
        <View key={section.key} testID={section.isCaseSection ? "planogram-case-section-" + section.key : undefined}>
          {section.isCaseSection ? <CaseHeading section={section} counts={p.counts} /> : null}
          {section.items.map((item) => {
            const key = planogramItemKey(item);
            return (
              <PlanogramRow
                key={key}
                item={item}
                caseLabel={section.isCaseSection ? section.label : null}
                count={p.counts[key]}
                editable={editable}
                hasGeneration={hasGeneration}
                actions={p}
              />
            );
          })}
        </View>
      ))}

      {p.changes === null ? (
        <Text testID="planogram-override-alert" accessibilityRole="alert" style={{ marginTop: 8, color: BLEND.alert, fontSize: 13, fontWeight: "600" }}>
          Enter a whole number from 0 to 1,000 (different from suggested) and choose a reason. Other requires a note.
        </Text>
      ) : null}
      {p.error ? (
        <View testID="planogram-error" style={{ marginTop: 12, padding: 10, borderRadius: RADIUS.control, backgroundColor: "#FEF2F2", borderWidth: 1, borderColor: "#FECACA", flexDirection: "row", alignItems: "center" }}>
          <Text style={{ flex: 1, fontSize: 13, color: BLEND.alert }}>{p.error}</Text>
          <TouchableOpacity testID="planogram-error-retry" onPress={p.retry} disabled={p.saving} accessibilityRole="button" style={{ marginLeft: 8, minHeight: 44, justifyContent: "center", paddingHorizontal: 10 }}>
            <Text style={{ fontSize: 13, fontWeight: "700", color: BLEND.alert }}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {!readOnly && canSave ? (
        <TouchableOpacity
          testID="planogram-save"
          onPress={p.saveCounts}
          disabled={!saveEnabled}
          accessibilityRole="button"
          accessibilityState={{ disabled: !saveEnabled }}
          style={{
            marginTop: 14,
            minHeight: 48,
            borderRadius: RADIUS.card,
            backgroundColor: saveEnabled ? BLEND.primary : BLEND.disabled,
            alignItems: "center",
            justifyContent: "center",
            flexDirection: "row",
          }}
        >
          {p.saving ? <ActivityIndicator size="small" color={BLEND.onPrimary} style={{ marginRight: 8 }} /> : null}
          <Text style={{ color: BLEND.onPrimary, fontSize: 16, fontWeight: "700" }}>
            {p.saving ? "Saving…" : p.hasSaved && !p.dirty ? "Planogram Counts Saved" : "Save Planogram Counts"}
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

export default PlanogramEnforcementSection;
