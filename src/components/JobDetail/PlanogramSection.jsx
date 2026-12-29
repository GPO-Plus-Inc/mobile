import {
  View,
  Text,
  ScrollView,
  Modal,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
} from "react-native";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useViewMode } from "@/utils/viewMode";
import { v1, MAX_CELL_NOTE, CELL_STATUSES } from "@/api/v1";
import { newIdempotencyKey } from "@/api/client";
import { PLANOGRAM_GRID_ENABLED } from "@/utils/featureLocks";
import { BLEND } from "@/constants/brand";

// Planogram grid (contract v1.2.7 read, v1.2.8 write).
// GET /v1/jobs/{id}/planogram; PUT /v1/jobs/{id}/planogram/cells/{cell_id}.

// Editing needs job.update or job.update.assigned and a job that is not completed.
export function canEditPlanogram(permissions, job) {
  if (!job || String(job.status).toLowerCase() === "completed") return false;
  return (Array.isArray(permissions) ? permissions : []).some(
    (p) => p === "job.update" || p === "job.update.assigned",
  );
}

// One update. Online: send now with the change's key. A network error, 429 or 5xx
// queues it (same key); 403/404/409/422 and other 4xx are errors to roll back.
// Offline, or a cell that already has a queued change: queue to keep order.
export async function submitCellUpdate({
  jobId, cell, status, note, isOnline, hasQueued, queue, key, api = v1,
}) {
  const fields = { status, ...(note !== undefined ? { note } : {}) };
  const data = { jobId, cellId: cell.cell_id, ...fields };
  if (!isOnline || hasQueued) {
    await queue(data, key);
    return { state: "queued" };
  }
  const res = await api.updatePlanogramCell(jobId, cell.cell_id, fields, { idempotencyKey: key });
  if (res.ok) return { state: "saved", cell: res.data };
  if (res.status === 0 || res.status === 429 || res.status >= 500) {
    await queue(data, key);
    return { state: "queued" };
  }
  return {
    state: "error",
    status: res.status,
    message: res.data?.error || res.data?.message || "Couldn't update the cell.",
  };
}
export function cellLabel(cell) {
  if (cell.product_name) return cell.product_name;
  if (cell.product_id) return `Item …${String(cell.product_id).slice(-4)}`;
  return "";
}

export function buildGrid(cells) {
  const list = Array.isArray(cells) ? cells : [];
  const rows = list.reduce((m, c) => Math.max(m, Number(c.row) + 1 || 0), 0);
  const cols = list.reduce((m, c) => Math.max(m, Number(c.col) + 1 || 0), 0);
  const byKey = new Map(list.map((c) => [`${c.row}-${c.col}`, c]));
  const grid = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
    for (let c = 0; c < cols; c++) row.push(byKey.get(`${r}-${c}`) || null);
    grid.push(row);
  }
  return grid;
}

const STATUS_STYLE = {
  done: { bg: BLEND.primaryTint, mark: "Done", color: BLEND.primary },
  issue: { bg: "#FEF2F2", mark: "Issue", color: "#DC2626" },
  pending: { bg: "#fff", mark: "", color: "#6B7280" },
};

function Cell({ cell, onPress, queued }) {
  if (!cell) return <View style={styles.cell} />;
  const st = STATUS_STYLE[cell.status] || STATUS_STYLE.pending;
  const Wrap = onPress ? TouchableOpacity : View;
  return (
    <Wrap
      testID={`planogram-cell-${cell.cell_id}`}
      onPress={onPress}
      style={[styles.cell, { backgroundColor: st.bg }]}
    >
      <Text style={styles.cellLabel}>{cell.caseLabel ? cell.caseLabel + " · r" + cell.caseRow + "c" + cell.col : cell.cell_id}</Text>
      <Text style={styles.cellProduct} numberOfLines={2}>
        {cellLabel(cell)}
      </Text>
      {cell.expected_qty != null && (
        <Text style={styles.cellQty}>Qty {cell.expected_qty}</Text>
      )}
      {!!st.mark && (
        <Text style={[styles.cellMark, { color: st.color }]}>{st.mark}</Text>
      )}
      {!!cell.note && (
        <Text style={styles.cellNote} numberOfLines={2}>
          {cell.note}
        </Text>
      )}
      {queued && <Text style={styles.cellQueued}>Saved, will upload when online</Text>}
    </Wrap>
  );
}

export default function PlanogramSection({
  job,
  canEdit = false,
  isOnline = true,
  queueCellUpdate,
}) {
  const { role } = useViewMode();
  const [fullscreen, setFullscreen] = useState(false);
  const qc = useQueryClient();
  const [overrides, setOverrides] = useState({}); // optimistic: cell_id -> fields
  const [queuedCells, setQueuedCells] = useState({}); // cell_id -> true
  const [editing, setEditing] = useState(null);
  const [draftNote, setDraftNote] = useState("");
  const [saving, setSaving] = useState(false);
  const keys = useRef(new Map()); // `${cell}|${status}|${note}` -> key, reused on retry
  const planogramId = job?.planogram_id || null;
  const active = PLANOGRAM_GRID_ENABLED && role === "dsd" && !!planogramId;

  const query = useQuery({
    queryKey: ["job-planogram", job?.id],
    enabled: active && !!job?.id,
    queryFn: async () => {
      const res = await v1.getJobPlanogram(job.id);
      if (!res.ok) throw new Error(res.data?.error || "Failed to load planogram");
      return res.data;
    },
  });

  // Nothing at all when the lock is off, the user is not a driver, or planogram_id is null.
  if (!active) return null;

  const editable = !!canEdit && !["completed", "cancelled"].includes(String(job?.status).toLowerCase());
  const merged = (query.data?.cells || []).map((c) => c.progressKey ? { ...c, cell_id: c.progressKey } : c).map((c) =>
    overrides[c.cell_id] ? { ...c, ...overrides[c.cell_id] } : c,
  );
  const grid = buildGrid(merged);

  const openEditor = (cell) => {
    setEditing(cell);
    setDraftNote(cell.note || "");
  };

  const save = async (status) => {
    const cell = editing;
    if (!cell || saving) return;
    const note = draftNote.trim();
    const sameNote = note === (cell.note || "");
    // Leaving note out keeps the earlier note, so send it only when it changed.
    const body = sameNote ? undefined : note;
    const sig = `${cell.cell_id}|${status}|${body ?? ""}`;
    if (!keys.current.has(sig)) keys.current.set(sig, newIdempotencyKey());
    const key = keys.current.get(sig);
    const before = overrides[cell.cell_id];
    setSaving(true);
    setOverrides((o) => ({
      ...o,
      [cell.cell_id]: { status, ...(body !== undefined ? { note: body } : {}) },
    }));
    setEditing(null);
    try {
      const r = await submitCellUpdate({
        jobId: job.id, cell, status, note: body, isOnline,
        hasQueued: !!queuedCells[cell.cell_id],
        queue: queueCellUpdate || (async () => { throw new Error("offline queue unavailable"); }),
        key,
      });
      if (r.state === "queued") {
        setQueuedCells((q) => ({ ...q, [cell.cell_id]: true }));
        return;
      }
      keys.current.delete(sig); // a later identical change is a new change: new key
      if (r.state === "saved") {
        setOverrides((o) => { const n = { ...o }; delete n[cell.cell_id]; return n; });
        qc.invalidateQueries({ queryKey: ["job-planogram", job.id] });
        return;
      }
      // Rollback with the server's message.
      setOverrides((o) => { const n = { ...o }; if (before) n[cell.cell_id] = before; else delete n[cell.cell_id]; return n; });
      Alert.alert("Planogram", r.message);
    } catch (e) {
      keys.current.delete(sig);
      setOverrides((o) => { const n = { ...o }; if (before) n[cell.cell_id] = before; else delete n[cell.cell_id]; return n; });
      Alert.alert("Planogram", e?.message || "Couldn't update the cell.");
    } finally {
      setSaving(false);
    }
  };
  const hasGrid = grid.length > 0;

  const renderGrid = () => (
    <View>
      {grid.map((row, r) => (
        <View key={r} style={styles.row}>
          {row.map((cell, c) => (
            <Cell
              key={`${r}-${c}`}
              cell={cell}
              queued={!!(cell && queuedCells[cell.cell_id])}
              onPress={editable && cell ? () => openEditor(cell) : undefined}
            />
          ))}
        </View>
      ))}
    </View>
  );

  return (
    <View style={styles.container} testID="planogram-section">
      <View style={styles.header}>
        <Text style={styles.title}>Assigned Planogram</Text>
        {hasGrid && (
          <TouchableOpacity onPress={() => setFullscreen(true)}>
            <Text style={styles.link}>View Fullscreen</Text>
          </TouchableOpacity>
        )}
      </View>
      {query.isLoading && <Text style={styles.muted}>Loading…</Text>}
      {query.isError && (
        <Text style={styles.muted}>Couldn't load the planogram.</Text>
      )}
      {query.isSuccess && !hasGrid && (
        <Text style={styles.muted}>This planogram has no cells yet.</Text>
      )}
      {hasGrid && (
        <ScrollView horizontal style={{ marginTop: 8 }}>
          {renderGrid()}
        </ScrollView>
      )}

      <Modal
        visible={fullscreen}
        animationType="slide"
        onRequestClose={() => setFullscreen(false)}
      >
        <View style={{ flex: 1, backgroundColor: "#fff" }}>
          <View style={[styles.header, styles.modalHeader]}>
            <Text style={{ fontSize: 16, fontWeight: "600" }}>Planogram</Text>
            <TouchableOpacity onPress={() => setFullscreen(false)}>
              <Text style={styles.link}>Close</Text>
            </TouchableOpacity>
          </View>
          <ScrollView
            style={{ flex: 1, padding: 12 }}
            horizontal
            maximumZoomScale={3}
            minimumZoomScale={1}
            contentContainerStyle={{ paddingBottom: 40 }}
          >
            {renderGrid()}
          </ScrollView>
        </View>
      </Modal>

      <Modal
        visible={!!editing}
        transparent
        animationType="fade"
        onRequestClose={() => setEditing(null)}
      >
        <View style={styles.backdrop}>
          <View style={styles.sheet} testID="planogram-editor">
            <Text style={styles.title}>Cell {editing?.cell_id}</Text>
            <Text style={styles.muted}>{editing ? cellLabel(editing) : ""}</Text>
            <TextInput
              testID="planogram-note"
              value={draftNote}
              onChangeText={(t) => setDraftNote(t.slice(0, MAX_CELL_NOTE))}
              maxLength={MAX_CELL_NOTE}
              multiline
              placeholder="Note (optional)"
              style={styles.input}
            />
            <Text style={styles.muted}>{draftNote.length}/{MAX_CELL_NOTE}</Text>
            <View style={styles.statusRow}>
              {CELL_STATUSES.map((s) => (
                <TouchableOpacity
                  key={s}
                  testID={`planogram-set-${s}`}
                  disabled={saving}
                  onPress={() => save(s)}
                  style={styles.statusBtn}
                >
                  <Text style={styles.link}>{STATUS_STYLE[s].mark || "Pending"}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TouchableOpacity onPress={() => setEditing(null)}>
              <Text style={styles.link}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: "#fff",
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    marginBottom: 12,
  },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  modalHeader: { padding: 12, borderBottomWidth: 1, borderColor: "#E5E7EB" },
  title: { fontSize: 16, fontWeight: "600", color: "#111827" },
  muted: { marginTop: 4, color: "#6B7280", fontSize: 12 },
  link: { color: BLEND.primary, fontSize: 12 },
  row: { flexDirection: "row", borderBottomWidth: 1, borderColor: "#E5E7EB" },
  cell: { width: 120, minHeight: 64, padding: 6, borderRightWidth: 1, borderColor: "#E5E7EB" },
  cellLabel: { fontSize: 10, color: "#6B7280" },
  cellProduct: { fontSize: 12, color: "#111827" },
  cellQty: { fontSize: 12, color: "#111827" },
  cellNote: { fontSize: 11, color: "#374151", fontStyle: "italic" },
  cellQueued: { fontSize: 10, color: "#B45309" },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)", justifyContent: "center", padding: 24 },
  sheet: { backgroundColor: "#fff", borderRadius: 12, padding: 16, gap: 8 },
  input: { borderWidth: 1, borderColor: "#D1D5DB", borderRadius: 8, padding: 10, minHeight: 70, textAlignVertical: "top" },
  statusRow: { flexDirection: "row", justifyContent: "space-between", marginVertical: 8 },
  statusBtn: { padding: 10, borderWidth: 1, borderColor: "#D1D5DB", borderRadius: 8 },
  cellMark: { fontSize: 12, fontWeight: "700" },
});
