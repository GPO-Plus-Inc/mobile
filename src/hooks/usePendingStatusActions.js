import { useEffect, useState } from "react";
import { useAuthStore } from "@/utils/auth/store";
import { ownerFromProfile, apiOrigin } from "@/api/offlineQueue";
import { getApiBaseUrl } from "@/api/config";
import { offlineStatusQueueEnabled } from "@/utils/featureLocks";
import { readStatusQueue, onStatusQueueChange } from "@/utils/statusQueue";

const LABEL = Object.freeze({ in_progress: "Start", scheduled: "Pause", assigned: "Pause", completed: "Complete" });

// "Start waiting to sync" style label for the latest queued status change of this job, else null.
export function pendingStatusLabel(actions, jobId) {
  const mine = (actions || []).filter((a) => String(a.jobId) === String(jobId));
  if (mine.length === 0) return null;
  return (LABEL[mine[mine.length - 1].status] || "Status change") + " waiting to sync";
}

export export function sessionOwner() {
  const o = ownerFromProfile(useAuthStore.getState().user);
  if (!o) return null;
  const origin = apiOrigin(getApiBaseUrl);
  return origin ? { ...o, origin } : o;
}

// Live pending label for one job (flag off: always null, nothing is read).
export function usePendingStatusLabel(jobId) {
  const [label, setLabel] = useState(null);
  useEffect(() => {
    if (!offlineStatusQueueEnabled()) return undefined;
    let alive = true;
    const refresh = () => {
      const owner = sessionOwner();
      if (!owner) return setLabel(null);
      readStatusQueue(owner).then((items) => alive && setLabel(pendingStatusLabel(items, jobId))).catch(() => {});
    };
    refresh();
    const stop = onStatusQueueChange(refresh);
    return () => {
      alive = false;
      stop();
    };
  }, [jobId]);
  return label;
}
