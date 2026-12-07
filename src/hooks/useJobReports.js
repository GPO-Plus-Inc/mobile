import { useState, useEffect } from "react";
import { v1 } from "@/api/v1";
import { PDF_DOWNLOAD_ENABLED, mockOnlyRoutesEnabled } from "@/utils/featureLocks";

// Service reports for a job: GET /v1/jobs/:id/service-reports (a completed job has one, rendered on demand,
// with a signed pdf_url). Invoices have no served route (GET /v1/jobs/:id/invoices answers 404), so they are
// never requested. The list is only fetched where the app can show it: PDF_DOWNLOAD_ENABLED (Bryan's scope
// lock, off) or a dev/jest smoke run against the contract mock.
export function useJobReports(jobId) {
  const [serviceReports, setServiceReports] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchReports = async () => {
    if (!jobId) return;
    if (!PDF_DOWNLOAD_ENABLED && !mockOnlyRoutesEnabled()) {
      setServiceReports([]);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const reports = await v1.listServiceReports(jobId);
      if (!reports.ok) {
        throw new Error(reports.data?.error || "Failed to fetch service reports");
      }
      setServiceReports(reports.data.reports);
    } catch (err) {
      console.error("Error fetching reports:", err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchReports();
  }, [jobId]);

  return {
    serviceReports,
    loading,
    error,
    refetch: fetchReports,
  };
}
