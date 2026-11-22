import {
  View,
  Text,
  ScrollView,
  Image,
  StyleSheet,
  Modal,
  TouchableOpacity,
} from "react-native";
import { useState, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useViewMode } from "@/utils/viewMode";
import { v1 } from "@/api/v1";
import { PLANOGRAM_GRID_ENABLED } from "@/utils/featureLocks";

function Cell({ r, c, product, qty, filled, onToggle }) {
  return (
    <TouchableOpacity onPress={onToggle} activeOpacity={0.7}>
      <View style={[styles.cell, filled && styles.cellFilled]}>
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <Text style={styles.cellLabel}>{`R${r + 1} • C${c + 1}`}</Text>
          {filled && <Text style={styles.cellCheck}>✓</Text>}
        </View>
        {!!product && <Text style={styles.cellProduct}>{product}</Text>}
        {qty !== undefined && qty !== null && (
          <Text style={styles.cellQty}>{`Qty: ${qty}`}</Text>
        )}
      </View>
    </TouchableOpacity>
  );
}

export default function PlanogramSection({ job }) {
  const { role } = useViewMode();

  const [fullscreen, setFullscreen] = useState(false);
  const [filledSet, setFilledSet] = useState(() => new Set());

  const clientId = job?.client_id || job?.clientId || job?.client?.id || null;

  const clientQuery = useQuery({
    queryKey: ["client", clientId],
    enabled: !!clientId && role === "dsd" && PLANOGRAM_GRID_ENABLED,
    queryFn: async () => {
      const res = await v1.getClient(clientId);
      if (!res.ok) throw new Error("Failed to load client");
      return res.data;
    },
  });

  const assignedPlanogramId =
    clientQuery.data?.client?.custom_fields?.assigned_planogram_id || null;

  const planogramQuery = useQuery({
    queryKey: ["planogram", assignedPlanogramId],
    enabled: !!assignedPlanogramId && role === "dsd" && PLANOGRAM_GRID_ENABLED,
    queryFn: async () => {
      const res = await v1.getPlanogram(assignedPlanogramId);
      if (!res.ok) throw new Error("Failed to load planogram");
      return { planogram: res.data };
    },
  });

  // NEW: load persisted progress for this job
  const progressQuery = useQuery({
    queryKey: ["planogram-progress", job?.id],
    enabled: !!job?.id && !!assignedPlanogramId && role === "dsd" && PLANOGRAM_GRID_ENABLED,
    queryFn: async () => {
      const res = await v1.getPlanogramProgress(job.id);
      if (!res.ok) throw new Error(res.data?.error || "Failed to load progress");
      return res.data;
    },
  });

  useEffect(() => {
    if (role !== "dsd") return;
    const cells = progressQuery.data?.cells || [];
    if (Array.isArray(cells)) {
      setFilledSet(new Set(cells));
    }
  }, [progressQuery.data, role]);

  if (role !== "dsd" || !PLANOGRAM_GRID_ENABLED) {
    return null;
  }

  const planogram = planogramQuery.data?.planogram;
  const schema = planogram?.schema || { rows: 0, cols: 0, cells: [] };

  const totalCells = (Number(schema.rows) || 0) * (Number(schema.cols) || 0);
  const getKey = (r, c) => `${r}-${c}`;
  const isFilled = (r, c) => filledSet.has(getKey(r, c));
  const persist = async (nextSet) => {
    try {
      const cells = Array.from(nextSet);
      // v1 stores only { planogramId, completed }: there is no per-cell progress.
      await v1.savePlanogramProgress(job.id, {
        planogramId: assignedPlanogramId,
        completed: cells.length > 0 && cells.length >= totalCells,
      });
    } catch (e) {
      console.error(e);
    }
  };
  const toggleFilled = (r, c) => {
    setFilledSet((prev) => {
      const next = new Set(prev);
      const k = getKey(r, c);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      // persist on change
      persist(next);
      return next;
    });
  };

  const renderGrid = () => {
    if (!(schema?.rows > 0 && schema?.cols > 0)) return null;
    const rows = [];
    for (let r = 0; r < Number(schema.rows) || 0; r++) {
      const cells = [];
      for (let c = 0; c < Number(schema.cols) || 0; c++) {
        const cell = (schema.cells || []).find(
          (x) => x.r === r && x.c === c,
        ) || {
          r,
          c,
          product: "",
          qty: 0,
        };
        cells.push(
          <Cell
            key={`${r}-${c}`}
            r={r}
            c={c}
            product={cell.product}
            qty={cell.qty}
            filled={isFilled(r, c)}
            onToggle={() => toggleFilled(r, c)}
          />,
        );
      }
      rows.push(
        <View key={r} style={styles.row}>
          {cells}
        </View>,
      );
    }
    return <View>{rows}</View>;
  };

  return (
    <View style={styles.container}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text style={styles.title}>Assigned Planogram</Text>
        {!!(schema?.rows > 0 && schema?.cols > 0) && (
          <TouchableOpacity onPress={() => setFullscreen(true)}>
            <Text style={styles.link}>View Fullscreen</Text>
          </TouchableOpacity>
        )}
      </View>
      {!assignedPlanogramId && (
        <Text style={styles.muted}>No planogram set for this location.</Text>
      )}
      {!!planogram?.image_url && (
        <Image source={{ uri: planogram.image_url }} style={styles.image} />
      )}
      {schema?.rows > 0 && schema?.cols > 0 && (
        <ScrollView horizontal style={{ marginTop: 8 }}>
          {renderGrid()}
        </ScrollView>
      )}

      {/* Full-screen modal for zooming */}
      <Modal
        visible={fullscreen}
        animationType="slide"
        onRequestClose={() => setFullscreen(false)}
      >
        <View style={{ flex: 1, backgroundColor: "#fff" }}>
          <View
            style={{
              padding: 12,
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              borderBottomWidth: 1,
              borderColor: "#E5E7EB",
            }}
          >
            <Text style={{ fontSize: 16, fontWeight: "600" }}>Planogram</Text>
            <TouchableOpacity onPress={() => setFullscreen(false)}>
              <Text style={styles.link}>Close</Text>
            </TouchableOpacity>
          </View>
          {!!planogram?.image_url && (
            <Image
              source={{ uri: planogram.image_url }}
              style={{ width: "100%", height: 220 }}
            />
          )}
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
  title: { fontSize: 16, fontWeight: "600", color: "#111827" },
  muted: { marginTop: 4, color: "#6B7280", fontSize: 12 },
  link: { color: "#3B82F6", fontSize: 12 },
  image: {
    marginTop: 8,
    width: "100%",
    height: 160,
    borderRadius: 8,
    backgroundColor: "#F3F4F6",
  },
  row: { flexDirection: "row", borderBottomWidth: 1, borderColor: "#E5E7EB" },
  cell: { width: 120, padding: 6, borderRightWidth: 1, borderColor: "#E5E7EB" },
  cellFilled: { backgroundColor: "#ECFDF5" },
  cellLabel: { fontSize: 10, color: "#6B7280" },
  cellProduct: { fontSize: 12, color: "#111827" },
  cellQty: { fontSize: 12, color: "#111827" },
  cellCheck: { fontSize: 12, color: "#059669", fontWeight: "700" },
});
