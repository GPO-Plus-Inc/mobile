import { useState, useEffect, useCallback } from "react";

export function useJobDetail(id) {
  const [job, setJob] = useState(null);
  const [checklist, setChecklist] = useState(null);
  const [attachments, setAttachments] = useState([]);
  const [signatures, setSignatures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const fetchJobDetail = useCallback(async () => {
    if (!id) return;

    try {
      const [
        jobResponse,
        checklistResponse,
        attachmentsResponse,
        signaturesResponse,
      ] = await Promise.all([
        fetch(`/api/jobs/${id}`),
        fetch(`/api/jobs/${id}/checklist`),
        fetch(`/api/jobs/${id}/attachments`),
        fetch(`/api/jobs/${id}/signatures`),
      ]);

      if (jobResponse.ok) {
        const jobData = await jobResponse.json();
        setJob(jobData.job);
      }

      if (checklistResponse.ok) {
        const checklistData = await checklistResponse.json();
        setChecklist(checklistData.checklist);
      }

      if (attachmentsResponse.ok) {
        const attachmentsData = await attachmentsResponse.json();
        setAttachments(attachmentsData.attachments || []);
      }

      if (signaturesResponse.ok) {
        const signaturesData = await signaturesResponse.json();
        setSignatures(signaturesData.signatures || []);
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
