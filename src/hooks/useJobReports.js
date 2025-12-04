import { useState, useEffect } from "react";

export function useJobReports(jobId) {
  const [serviceReports, setServiceReports] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchReports = async () => {
    if (!jobId) return;

    setLoading(true);
    setError(null);

    try {
      // Fetch service reports
      const reportsResponse = await fetch(`/api/jobs/${jobId}/service-reports`);
      if (!reportsResponse.ok) {
        throw new Error("Failed to fetch service reports");
      }
      const reportsData = await reportsResponse.json();
      setServiceReports(reportsData);

      // Fetch invoices
      const invoicesResponse = await fetch(`/api/jobs/${jobId}/invoices`);
      if (!invoicesResponse.ok) {
        throw new Error("Failed to fetch invoices");
      }
      const invoicesData = await invoicesResponse.json();
      setInvoices(invoicesData);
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
