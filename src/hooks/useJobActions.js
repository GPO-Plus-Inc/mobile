import { useState, useCallback } from "react";
import { Alert } from "react-native";

export function useJobActions(job, fetchJobDetail, controls = {}) {
  const [updating, setUpdating] = useState(false);
  const { startTimer, stopTimer, isClockedIn } = controls; // accept isClockedIn

  const updateJobStatus = useCallback(
    async (newStatus) => {
      if (!job) return;

      // Require clock-in before starting a job
      if (newStatus === "in_progress" && isClockedIn === false) {
        Alert.alert(
          "Clock In Required",
          "Please clock in from the Home screen before starting a job.",
        );
        return;
      }

      console.log("Updating job status from", job.status, "to", newStatus);
      setUpdating(true);
      try {
        const response = await fetch(`/api/jobs/${job.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status: newStatus,
            actual_start:
              newStatus === "in_progress"
                ? new Date().toISOString()
                : job.actual_start,
            actual_end:
              newStatus === "completed" ? new Date().toISOString() : null,
          }),
        });

        if (response.ok) {
          console.log("Job status update successful, refreshing job detail");
          await fetchJobDetail();

          // Automatically start timer when job starts
          if (newStatus === "in_progress" && startTimer) {
            try {
              console.log("Auto-starting timer for job start");
              await startTimer("Job started automatically");
              Alert.alert(
                "Job Started",
                "The job has been started and timer is now running.",
                [{ text: "OK" }],
              );
            } catch (timerError) {
              console.error("Failed to auto-start timer:", timerError);
              Alert.alert(
                "Job Started",
                "Job started successfully, but failed to start timer. You can start it manually if needed.",
                [{ text: "OK" }],
              );
            }
          }

          // Automatically stop timer when job completes
          if (newStatus === "completed" && stopTimer) {
            try {
              console.log("Auto-stopping timer for job completion");
              await stopTimer("Job completed automatically");
              Alert.alert(
                "Job Completed",
                "The job has been completed and timer has been stopped.",
                [{ text: "OK" }],
              );
            } catch (timerError) {
              console.error("Failed to auto-stop timer:", timerError);
              Alert.alert(
                "Job Completed",
                "Job completed successfully, but failed to stop timer. Please check your time tracking.",
                [{ text: "OK" }],
              );
            }
          }

          // Show simple confirmation for restart
          if (newStatus === "in_progress" && job.status === "completed") {
            Alert.alert(
              "Job Restarted",
              "The job has been restarted. Timer can be started manually if needed.",
              [{ text: "OK" }],
            );
          }
        }
      } catch (error) {
        console.error("Failed to update job status:", error);
        Alert.alert("Error", "Failed to update job status");
      } finally {
        setUpdating(false);
      }
    },
    [job, fetchJobDetail, startTimer, stopTimer, isClockedIn],
  );

  const toggleChecklistItem = async (itemIndex, checklist, setChecklist) => {
    if (!checklist) return;

    const updatedItems = [...checklist.items];
    updatedItems[itemIndex].completed = !updatedItems[itemIndex].completed;

    try {
      const response = await fetch(`/api/jobs/${job.id}/checklist`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: updatedItems }),
      });

      if (response.ok) {
        setChecklist({ ...checklist, items: updatedItems });
      }
    } catch (error) {
      console.error("Failed to update checklist:", error);
    }
  };

  return {
    updating,
    updateJobStatus,
    toggleChecklistItem,
  };
}
