import { useState, useEffect } from "react";
import { v1 } from "@/api/v1";
import { mockOnlyRoutesEnabled } from "@/utils/featureLocks";

export function useJobReports(jobId) {
  const [serviceReports, setServiceReports] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchReports = async () => {
    if (!jobId) return;
    // The lists exist only in the contract mock today: no call against a real server.
    if (!mockOnlyRoutesEnabled()) {
      setServiceReports([]);
      setInvoices([]);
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

      const inv = await v1.listInvoices(jobId);
      if (!inv.ok) {
        throw new Error(inv.data?.error || "Failed to fetch invoices");
      }
      setInvoices(inv.data.invoices);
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
    invoices,
    loading,
    error,
    refetch: fetchReports,
  };
}
