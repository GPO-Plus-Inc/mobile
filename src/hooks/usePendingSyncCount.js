import { useEffect, useState } from "react";
import { onQueueChange, readStoredOps } from "@/api/offlineQueueStore";
import { dropRetiredOps } from "@/api/offlineQueue";
import { offlineStatusQueueEnabled } from "@/utils/featureLocks";
import { readStatusQueue, onStatusQueueChange } from "@/utils/statusQueue";
import { sessionOwner } from "@/hooks/usePendingStatusActions";

// Offline-first: number of changes waiting to sync (the stored queue, minus retired ops), live.
export function pendingCountOf(ops) {
  return dropRetiredOps(Array.isArray(ops) ? ops : []).kept.length;
}

// QA #61 L-4: the badge also counts queued status changes (flag on only; flag off reads nothing).
export function usePendingSyncCount() {
  const [general, setGeneral] = useState(0);
  const [status, setStatus] = useState(0);
  useEffect(() => {
    let alive = true;
    readStoredOps().then((ops) => alive && setGeneral(pendingCountOf(ops))).catch(() => {});
    const stop = onQueueChange((ops) => alive && setGeneral(pendingCountOf(ops)));
    let stopStatus = () => {};
    if (offlineStatusQueueEnabled()) {
      const refresh = () => {
        const owner = sessionOwner();
        if (!owner) return alive && setStatus(0);
        readStatusQueue(owner).then((items) => alive && setStatus(items.length)).catch(() => {});
      };
      refresh();
      stopStatus = onStatusQueueChange(refresh);
    }
    return () => {
      alive = false;
      stop();
      stopStatus();
    };
  }, []);
  return general + status;
}
