// Truck stock and recent movements, read-only (GET /v1/dsd/stock, GET /v1/dsd/movements). Stage only, DSD flag on.
import { useCallback, useEffect, useState } from "react";
import { View, Text } from "react-native";
import { v1 as defaultApi } from "@/api/v1";
import { describeDsdReadFailure, DSD_MOVEMENTS_LIMIT } from "@/api/dsd";
import { Button, C, Card, Notice } from "./ui";

export const MOVEMENT_LABELS = Object.freeze({
  load: "Loaded",
  deliver: "Delivered",
  return: "Returned",
  transfer: "Transferred",
  adjust: "Adjusted",
});

function when(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString() + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function DsdStockView({ api = defaultApi }) {
  const [stock, setStock] = useState(null);
  const [movements, setMovements] = useState(null);
  const [stockError, setStockError] = useState(null);
  const [moveError, setMoveError] = useState(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setStock(null);
    setMovements(null);
    setStockError(null);
    setMoveError(null);
    const safe = (p) => p.then((r) => ({ r }), () => ({ threw: true }));
    (async () => {
      const [s, m] = await Promise.all([safe(api.dsdStock()), safe(api.dsdMovements({ limit: DSD_MOVEMENTS_LIMIT }))]);
      if (!live) return;
      if (s.r && s.r.ok) setStock(s.r.data || {});
      else {
        setStock({});
        setStockError(describeDsdReadFailure(s.r || null, { threw: Boolean(s.threw) }));
      }
      if (m.r && m.r.ok) setMovements(Array.isArray(m.r.data?.movements) ? m.r.data.movements : []);
      else {
        setMovements([]);
        setMoveError(describeDsdReadFailure(m.r || null, { threw: Boolean(m.threw) }));
      }
    })();
    return () => {
      live = false;
    };
  }, [api, tick]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const items = Array.isArray(stock?.items) ? stock.items : [];
  const names = new Map(items.map((i) => [String(i.inventoryItemId), i.name]));

  return (
    <View testID="dsd-stock-view">
      <Card testID="dsd-stock">
        <Text style={{ fontSize: 16, fontWeight: "600", color: C.text }}>{stock?.location?.name || "Truck stock"}</Text>
        {stock?.location?.type ? <Text style={{ fontSize: 12, color: C.muted, marginBottom: 8 }}>{stock.location.type}</Text> : null}
        <Notice message={stockError} testID="dsd-stock-error" />
        {stock === null ? <Text style={{ color: C.muted }}>Loading...</Text> : null}
        {stock !== null && !stockError && items.length === 0 ? <Text style={{ color: C.muted }}>No stock on hand.</Text> : null}
        {items.map((i) => (
          <View key={String(i.inventoryItemId)} testID={"dsd-stock-" + i.inventoryItemId} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.border }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: C.text, fontWeight: "600" }}>{i.name || "Item"}</Text>
              {i.sku ? <Text style={{ color: C.muted, fontSize: 12 }}>SKU {i.sku}</Text> : null}
            </View>
            <Text style={{ color: C.text, fontWeight: "600" }}>{String(i.quantity ?? "")}</Text>
          </View>
        ))}
      </Card>
      <Card testID="dsd-movements">
        <Text style={{ fontSize: 16, fontWeight: "600", color: C.text, marginBottom: 8 }}>Recent movements</Text>
        <Notice message={moveError} testID="dsd-movements-error" />
        {movements === null ? <Text style={{ color: C.muted }}>Loading...</Text> : null}
        {movements !== null && !moveError && movements.length === 0 ? <Text style={{ color: C.muted }}>No movements yet.</Text> : null}
        {(movements || []).map((m) => (
          <View key={String(m.id)} testID={"dsd-move-" + m.id} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.border }}>
            <Text style={{ color: C.text }}>
              {(MOVEMENT_LABELS[m.type] || "Moved") + " " + String(m.qty ?? "") + " \u00d7 " + (names.get(String(m.itemId)) || "Item")}
            </Text>
            <Text style={{ color: C.muted, fontSize: 12 }}>{when(m.createdAt)}</Text>
          </View>
        ))}
      </Card>
      <Button testID="dsd-stock-refresh" kind="secondary" label="Refresh" onPress={refresh} />
    </View>
  );
}
