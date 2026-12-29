import { Play, CheckCircle, Pause, RotateCcw } from "lucide-react-native";
import { Alert } from "react-native";
import {
  canStartJob,
  getRoleCapabilities,
  jobAssigneeIds as assigneeIdsFromList,
} from "@/utils/roleCapabilities";
import { BLEND } from "@/constants/brand";

// Matches the server (completionProof.isChecklistComplete): sections never
// gate, and only a real boolean required === false is optional. A missing
// required flag still gates. An empty / missing checklist is complete here
// so the tech can still finish jobs that have no list (delivery exception).
export function checkChecklistComplete(checklist) {
  if (!checklist || !checklist.items || checklist.items.length === 0) {
    return true; // No checklist means we can complete
  }

  const gating = checklist.items.filter((item) => {
    if (!item) return false;
    if (item.type === "section") return false;
    if (item.required === false) return false;
    return true;
  });
  return gating.every((item) => item.completed === true);
}

// The status the server sends is lower_snake ("assigned", "in_progress"), but a stored
// "Assigned" or a padded value must still match. Trim and lowercase before switching.
export function normalizeJobStatus(status) {
  return typeof status === "string" ? status.trim().toLowerCase() : "";
}

// Ids of the people the job is assigned to. GET /v1/jobs/{jobId} returns
// assigned_technician: { id, name } (contract openapi.yaml, JobDetail); a list field is accepted
// too. Nothing else counts: no role, no name match.
export function jobAssigneeIds(job) {
  const ids = [];
  const one = job?.assigned_technician?.id;
  if (one !== undefined && one !== null && one !== "") ids.push(String(one));
  for (const key of ["assigned_technicians", "assignees"]) {
    if (Array.isArray(job?.[key])) {
      for (const a of job[key]) {
        const id = a && typeof a === "object" ? a.id : a;
        if (id !== undefined && id !== null && id !== "") ids.push(String(id));
      }
    }
  }
  return ids;
}

// Start is offered only to a signed-in user who is one of the job's assignees, whatever their
// role. Fails closed: a missing user id or missing assignees is "not an assignee". Whether other
// roles may start a job for someone else is a product and server question (not a client fallback).
export function isJobAssignee(job, userId) {
  if (userId === undefined || userId === null || userId === "") return false;
  const ids = jobAssigneeIds(job);
  if (ids.length === 0) return false;
  return ids.includes(String(userId));
}

// Is the signed-in user one of the job's assignees? Prefers the API #44 `assignee_ids` list when the
// server sends it (a malformed list is "not an assignee"); otherwise the older shapes read by
// isJobAssignee. Fails closed on a missing user id.
export function isAssignedToUser(job, userId) {
  if (job && job.assignee_ids !== undefined) {
    const listed = assigneeIdsFromList(job);
    if (listed === null) return false;
    if (userId === undefined || userId === null || userId === "") return false;
    return listed.includes(String(userId));
  }
  return isJobAssignee(job, userId);
}

// Whether "Start Job" is OFFERED on a pending/assigned/scheduled job. The role rules in
// canStartJob (#29) decide whenever the job carries API #44's `assignee_ids`:
//   - assignee + a role that may start/pause (technician, DSD driver, Admin): yes
//   - NO assignees + Admin or Dispatch Manager: yes (office start; the API logs the actor)
//   - anything else, including a missing role, user id or assignee data: no (fail closed)
// Until API #44 is on the server there is no `assignee_ids`: Dispatch Manager and Admin then see no
// Start on unassigned jobs and Dispatch stays on the assigned list. For those older responses the
// previous assignee-only rule applies, and only to roles that may start/pause at all.
export function canOfferStart(job, { userId, role } = {}) {
  if (!job) return false;
  // The #44 field is present (even if malformed or null): canStartJob decides and fails closed.
  if (job.assignee_ids !== undefined) {
    return canStartJob({ role, job, userId });
  }
  return getRoleCapabilities(role).startPauseJob === true && isJobAssignee(job, userId);
}

export function getStatusActions(job, checklist, updateJobStatus, { userId, role } = {}) {
  if (!job) return [];
  const status = normalizeJobStatus(job.status);
  const startable = canOfferStart(job, { userId, role });
  // Restart (completed -> in_progress) is a start by the assignee, never an office start.
  const assignee = isAssignedToUser(job, userId) && getRoleCapabilities(role).startPauseJob === true;

  // Add debugging to see what's happening
  console.log("Getting status actions for job status:", job.status);

  switch (status) {
    // "assigned" is the contract status (JobSummary.status enum) for a job given to a
    // technician, the normal state. "scheduled" is the legacy alias the app still sends on pause.
    case "pending":
    case "assigned":
    case "scheduled":
      if (!startable) return [];
      return [
        {
          label: "Start Job",
          color: BLEND.primary,
          icon: Play,
          action: () => updateJobStatus("in_progress"),
        },
      ];
    case "in_progress":
      return [
        {
          label: "Complete Job",
          color: BLEND.primary,
          icon: CheckCircle,
          action: () => {
            if (job?.proof?.missing?.includes("planogram")) {
              Alert.alert("Display cases incomplete", "Count and save every display case before completing this job.");
              return;
            }
            const isChecklistComplete = checkChecklistComplete(checklist);

            if (!isChecklistComplete) {
              Alert.alert(
                "Checklist Not Complete",
                "Please complete all required items in the checklist before marking this job as complete.",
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
      // Restart is a start (PUT in_progress): same assignee rule.
      if (!assignee) return [];
      return [
        {
          label: "Restart Job",
          color: BLEND.primary,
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
