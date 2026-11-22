import {
  View,
  Text,
  ScrollView,
  Modal,
  TouchableOpacity,
  StyleSheet,
} from "react-native";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useViewMode } from "@/utils/viewMode";
import { v1 } from "@/api/v1";
import { PLANOGRAM_GRID_ENABLED } from "@/utils/featureLocks";

// Read-only planogram grid (contract v1.2.7): GET /v1/jobs/{id}/planogram.
// There are no write calls: the cell update route is not out yet.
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
  done: { bg: "#ECFDF5", mark: "Done", color: "#059669" },
  issue: { bg: "#FEF2F2", mark: "Issue", color: "#DC2626" },
  pending: { bg: "#fff", mark: "", color: "#6B7280" },
};

function Cell({ cell }) {
  if (!cell) return <View style={styles.cell} />;
  const st = STATUS_STYLE[cell.status] || STATUS_STYLE.pending;
  return (
    <View
      testID={`planogram-cell-${cell.cell_id}`}
      style={[styles.cell, { backgroundColor: st.bg }]}
    >
      <Text style={styles.cellLabel}>{cell.cell_id}</Text>
      <Text style={styles.cellProduct} numberOfLines={2}>
        {cellLabel(cell)}
      </Text>
      {cell.expected_qty != null && (
        <Text style={styles.cellQty}>Qty {cell.expected_qty}</Text>
      )}
      {!!st.mark && (
        <Text style={[styles.cellMark, { color: st.color }]}>{st.mark}</Text>
      )}
    </View>
  );
}

export default function PlanogramSection({ job }) {
  const { role } = useViewMode();
  const [fullscreen, setFullscreen] = useState(false);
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

  const grid = buildGrid(query.data?.cells);
  const hasGrid = grid.length > 0;

  const renderGrid = () => (
    <View>
      {grid.map((row, r) => (
        <View key={r} style={styles.row}>
          {row.map((cell, c) => (
            <Cell key={`${r}-${c}`} cell={cell} />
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
  link: { color: "#3B82F6", fontSize: 12 },
  row: { flexDirection: "row", borderBottomWidth: 1, borderColor: "#E5E7EB" },
  cell: { width: 120, minHeight: 64, padding: 6, borderRightWidth: 1, borderColor: "#E5E7EB" },
  cellLabel: { fontSize: 10, color: "#6B7280" },
  cellProduct: { fontSize: 12, color: "#111827" },
  cellQty: { fontSize: 12, color: "#111827" },
  cellMark: { fontSize: 12, fontWeight: "700" },
});
