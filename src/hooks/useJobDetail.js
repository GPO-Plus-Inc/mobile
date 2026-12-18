import { timelineFromJobDetail } from "@/utils/jobTimeline";
import { useState, useEffect, useCallback } from "react";
import { v1 } from "@/api/v1";
import { useAuthStore } from "@/utils/auth/store";
import { apiOrigin } from "@/api/offlineQueue";
import { getApiBaseUrl } from "@/api/config";
import { getSessionEpoch } from "@/utils/sessionReset";
import { readCachedJobDetail, writeCachedJobDetail } from "@/utils/jobDetailCache";
import { reportRequestOutcome } from "@/utils/networkState";
import { onServerRefresh } from "@/utils/syncRefresh";

// Offline-first: the session identity the detail cache is bound to (user, org, API origin).
export function detailCacheOwner(user = useAuthStore.getState().user) {
  if (!user || user.id == null) return null;
  return {
    userId: String(user.id),
    orgId: user.organizationId ?? user.org_id ?? user.organization_id ?? null,
    origin: apiOrigin(getApiBaseUrl),
  };
}

export function useJobDetail(id) {
  const [job, setJob] = useState(null);
  const [checklist, setChecklist] = useState(null);
  const [attachments, setAttachments] = useState([]);
  const [signatures, setSignatures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  // Offline-first: true while the screen shows the saved copy; lastUpdated = when it was fetched.
  const [fromCache, setFromCache] = useState(false);
  // Device Farm vc7 fix: the activity timeline comes from this same response (activity / timeline).
  const [timeline, setTimeline] = useState([]);
  const [lastUpdated, setLastUpdated] = useState(null);

  // One GET /v1/jobs/{jobId} carries the checklist, photos and signature.
  const fetchJobDetail = useCallback(async () => {
    if (!id) return;

    const owner = detailCacheOwner();
    const epoch = getSessionEpoch();
    const apply = (data) => {
      setJob(data.job);
      setChecklist(data.checklist);
      setAttachments(data.attachments || []);
      setSignatures(data.signatures || []);
      setTimeline(timelineFromJobDetail(data));
    };
    // Only when the server could not be asked (network) or failed (5xx): a 403/404 is an answer, and the
    // saved copy of a job the caller may no longer see is never shown.
    const fallBackToCache = async () => {
      const cached = await readCachedJobDetail(owner, id);
      if (cached && epoch === getSessionEpoch()) {
        apply(cached.data);
        setFromCache(true);
        setLastUpdated(cached.savedAt ? new Date(cached.savedAt) : null);
      }
    };
    try {
      const { ok, data, status } = await v1.getJob(id);
      reportRequestOutcome(status);
      if (ok) {
        apply(data);
        setFromCache(false);
        setLastUpdated(new Date());
        await writeCachedJobDetail(owner, id, data, { epoch });
      } else if (status >= 500) {
        await fallBackToCache();
      }
    } catch (error) {
      // No signal: show the last saved copy of this job (same user, org and API only).
      reportRequestOutcome(error);
      console.error("Failed to fetch job details");
      await fallBackToCache();
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [id]);

  useEffect(() => {
    fetchJobDetail();
  }, [fetchJobDetail]);

  // After a sync (Sync Now / Settings) or a saved signature, reload this job from the server.
  useEffect(() => onServerRefresh(() => fetchJobDetail()), [fetchJobDetail]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    fetchJobDetail();
  }, [fetchJobDetail]);

  return {
    job,
    checklist,
    attachments,
    signatures,
    timeline,
    loading,
    refreshing,
    onRefresh,
    fetchJobDetail,
    setChecklist,
    fromCache,
    lastUpdated,
  };
}
