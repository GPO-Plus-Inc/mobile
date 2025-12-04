import { Play, CheckCircle, Pause, RotateCcw } from "lucide-react-native";
import { Alert } from "react-native";

function checkChecklistComplete(checklist) {
  if (!checklist || !checklist.items || checklist.items.length === 0) {
    return true; // No checklist means we can complete
  }

  return checklist.items.every((item) => item.completed === true);
}

export function getStatusActions(job, checklist, updateJobStatus) {
  if (!job) return [];

  // Add debugging to see what's happening
  console.log("Getting status actions for job status:", job.status);

  switch (job.status) {
    case "pending":
    case "scheduled":
      return [
        {
          label: "Start Job",
          color: "#3B82F6",
          icon: Play,
          action: () => updateJobStatus("in_progress"),
        },
      ];
    case "in_progress":
      return [
        {
          label: "Complete Job",
          color: "#10B981",
          icon: CheckCircle,
          action: () => {
            const isChecklistComplete = checkChecklistComplete(checklist);

            if (!isChecklistComplete) {
              Alert.alert(
                "Checklist Not Complete",
                "Please complete all items in the checklist before marking this job as complete.",
                [
                  {
                    text: "OK",
                    style: "default",
                  },
                ],
              );
              return;
            }

            updateJobStatus("completed");
          },
        },
        {
          label: "Pause Job",
          color: "#F59E0B",
          icon: Pause,
          action: () => updateJobStatus("scheduled"),
        },
      ];
    case "completed":
      console.log("Job is completed, showing restart button");
      return [
        {
          label: "Restart Job",
          color: "#3B82F6",
          icon: RotateCcw,
          action: () => updateJobStatus("in_progress"),
        },
      ];
    default:
      console.log("Unknown job status:", job.status);
      return [];
  }
}

export function categorizePhotos(attachments) {
  const beforePhotos = attachments.filter((att) =>
    att.caption?.includes("before"),
  );
  const afterPhotos = attachments.filter((att) =>
    att.caption?.includes("after"),
  );
  const otherPhotos = attachments.filter(
    (att) =>
      !att.caption?.includes("before") && !att.caption?.includes("after"),
  );

  return { beforePhotos, afterPhotos, otherPhotos };
}
