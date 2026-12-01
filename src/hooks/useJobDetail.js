import { useState, useEffect, useCallback } from "react";
import { v1 } from "@/api/v1";

export function useJobDetail(id) {
  const [job, setJob] = useState(null);
  const [checklist, setChecklist] = useState(null);
  const [attachments, setAttachments] = useState([]);
  const [signatures, setSignatures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // One GET /v1/jobs/{jobId} carries the checklist, photos and signature.
  const fetchJobDetail = useCallback(async () => {
    if (!id) return;

    try {
      const { ok, data } = await v1.getJob(id);
      if (ok) {
        setJob(data.job);
        setChecklist(data.checklist);
        setAttachments(data.attachments || []);
        setSignatures(data.signatures || []);
      }
    } catch (error) {
      console.error("Failed to fetch job details:", error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [id]);

  useEffect(() => {
    fetchJobDetail();
  }, [fetchJobDetail]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    fetchJobDetail();
  }, [fetchJobDetail]);

  return {
    job,
    checklist,
    attachments,
    signatures,
    loading,
    refreshing,
    onRefresh,
    fetchJobDetail,
    setChecklist,
  };
}
