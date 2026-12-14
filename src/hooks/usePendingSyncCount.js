import { useEffect, useState } from "react";
import { onQueueChange, readStoredOps } from "@/api/offlineQueueStore";
import { dropRetiredOps } from "@/api/offlineQueue";

// Offline-first: number of changes waiting to sync (the stored queue, minus retired ops), live.
export function pendingCountOf(ops) {
  return dropRetiredOps(Array.isArray(ops) ? ops : []).kept.length;
}

export function usePendingSyncCount() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    readStoredOps().then((ops) => alive && setCount(pendingCountOf(ops))).catch(() => {});
    const stop = onQueueChange((ops) => alive && setCount(pendingCountOf(ops)));
    return () => {
      alive = false;
      stop();
    };
  }, []);
  return count;
}
