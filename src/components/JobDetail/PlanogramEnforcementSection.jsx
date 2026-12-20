// vc14: Planogram Enforcement (api/planogram-enforcement), Blend styled, speed-first driver UX.
// Shown on Job Detail right after the Before Photos when the job's planogramEnforcement.enforced is true
// and the planogram has items (data-driven, no role check). One row per planogram item: - / + steppers,
// direct keypad entry, quick "0" and "Full" pills, and live "Add N" / "Full · Add 0" feedback.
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
import { computePlanogramRow } from "@/utils/planogram";

export const BEFORE_PHOTO_REQUIRED_NOTICE = "Take the Before Photo above to begin counting shelf inventory";

const STEP = 48;

function Pill({ testID, label, onPress, disabled, active }) {
  return (
    <TouchableOpacity
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label === "Full" ? "Set shelf full" : "Set shelf count to 0"}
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

function PlanogramRow({ item, count, editable, actions }) {
  const row = computePlanogramRow(item, count);
  const id = row.itemId;
  return (
    <View
      testID={"planogram-row-" + id}
      style={{
        paddingVertical: 12,
        borderTopWidth: 1,
        borderTopColor: BLEND.border,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" }}>
        <View style={{ flex: 1, paddingRight: 8 }}>
          <Text style={{ fontSize: 15, fontWeight: "600", color: BLEND.text }} numberOfLines={2}>
            {row.name || "Item"}
          </Text>
          {row.sku ? (
            <Text testID={"planogram-sku-" + id} style={{ fontSize: 12, color: BLEND.textMuted, marginTop: 2 }}>
              SKU {row.sku}
            </Text>
          ) : null}
          <Text testID={"planogram-need-" + id} style={{ fontSize: 13, color: BLEND.textSecondary, marginTop: 2 }}>
            {row.isCounted
              ? "Need " + row.requiredQty + " · On shelf: " + row.onShelfCount
              : "Need " + row.requiredQty}
          </Text>
        </View>
        {!row.isCounted ? (
          <View
            testID={"planogram-badge-uncounted-" + id}
            style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: RADIUS.pill, backgroundColor: "#F3F4F6" }}
          >
            <Text style={{ fontSize: 12, fontWeight: "600", color: BLEND.textMuted }}>Tap to count</Text>
          </View>
        ) : row.isFull ? (
          <View
            testID={"planogram-badge-full-" + id}
            style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: RADIUS.pill, backgroundColor: "#DCFCE7" }}
          >
            <Text style={{ fontSize: 14, fontWeight: "700", color: "#15803D" }}>Full · Add 0</Text>
          </View>
        ) : (
          <View
            testID={"planogram-badge-add-" + id}
            style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: RADIUS.pill, backgroundColor: BLEND.alert }}
          >
            <Text style={{ fontSize: 15, fontWeight: "800", color: "#FFFFFF" }}>{"Add " + row.toAddQty}</Text>
          </View>
        )}
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", marginTop: 10 }}>
        <StepButton
          testID={"planogram-minus-" + id}
          sign="−"
          label={"Decrease " + (row.name || "item")}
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
          accessibilityLabel={"On shelf count for " + (row.name || "item")}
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
          label={"Increase " + (row.name || "item")}
          disabled={!editable}
          onPress={() => actions.increment(id)}
        />
        <View style={{ flex: 1 }} />
        <Pill testID={"planogram-zero-" + id} label="0" disabled={!editable} active={row.isCounted && row.onShelfCount === 0} onPress={() => actions.setZero(id)} />
        <View style={{ width: 8 }} />
        <Pill testID={"planogram-full-" + id} label="Full" disabled={!editable} active={row.isFull} onPress={() => actions.setFull(id)} />
      </View>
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
  const saveEnabled = editable && p.summary.allCounted;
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
          <View testID="planogram-saved-badge" style={{ marginLeft: 6, flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingVertical: 3, borderRadius: RADIUS.pill, backgroundColor: "#DCFCE7" }}>
            <CheckCircle2 size={12} color="#15803D" />
            <Text style={{ fontSize: 11, fontWeight: "700", color: "#15803D", marginLeft: 3 }}>Saved</Text>
          </View>
        ) : null}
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
          {s.countedCount + " of " + s.totalCount + " items counted · Total to add: " + s.totalToAdd}
        </Text>
      </View>

      {p.loading ? <ActivityIndicator testID="planogram-loading" color={BLEND.primary} style={{ marginVertical: 8 }} /> : null}

      {p.items.map((item) => (
        <PlanogramRow
          key={String(item.itemId)}
          item={item}
          count={p.counts[String(item.itemId)]}
          editable={editable}
          actions={p}
        />
      ))}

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
