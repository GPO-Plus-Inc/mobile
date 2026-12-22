import { useState, useCallback, useContext } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { queryClient as sharedQueryClient } from "@/utils/queryClient";
import { Alert } from "react-native";
import {
  v1,
  putChecklistAndRecover,
  checklistConflictMessage,
  checklistReadOnlyMessage,
  checklistItemServerId,
  toggleChecklistItemsById,
  errorCodeOf,
} from "@/api/v1";
import { isNetworkError } from "@/utils/offlineCapture";
import { CLOCK_OUT, CLOCK_UNKNOWN, CLOCK_IN } from "@/utils/workSession";
import { isNotClockedInResult, showClockInPrompt } from "@/utils/clockInPrompt";
import { offlineStatusQueueEnabled } from "@/utils/featureLocks";
import { SAVED_OFFLINE_MESSAGE } from "@/utils/offlineCapture";
import { completionFailureMessage } from "@/utils/noInventoryRequired";
import { normalizeJobStatus } from "@/utils/jobStatusActions";
import { showToast } from "@/utils/toast";
import { recordConfirmedJobStatus, refreshJobsLists } from "@/utils/jobsListSync";

// Offline-first (item 64, flag-gated): the status changes that may be queued while offline.
// QA #61 M-1: Pause is "scheduled" on the job screen (jobStatusActions); "assigned" kept for other callers.
const QUEUEABLE = new Set(["in_progress", "scheduled", "assigned", "completed"]);

const REFETCH_AFTER_REJECT = new Set([403, 404, 409, 422]);

// Start refusals that must not be retried or replayed (Prism API #44 planned contract).
export function isFinalStartRefusal(response) {
  if (!response || response.ok) return false;
  return (
    response.status === 403 ||
    (response.status === 409 &&
      errorCodeOf(response) === "INVALID_STATUS_TRANSITION")
  );
}

export function startRefusalMessage(response, { isRestart = false } = {}) {
  if (isRestart) {
    return response?.status === 403
      ? "You don't have permission to restart this job."
      : "This job can no longer be restarted. It has been refreshed.";
  }
  return response?.status === 403
    ? "You don't have permission to start this job."
    : "This job can no longer be started. It has been refreshed.";
}

export function useJobActions(job, fetchJobDetail, controls = {}) {
  const [updating, setUpdating] = useState(false);
  const {
    startTimer,
    stopTimer,
    isClockedIn,
    clockStatus,
    refetchWorkStatus,
    markClockedOut,
    onClockInRequired,
    isOnline,
    queueChecklistUpdate,
    officeStart, // Admin / Dispatch Manager starting an UNASSIGNED job: no clock-in gate, no timer (#29)
    onChecklistReadOnly, // called when the server says this checklist can no longer be written (JOB_CLOSED / 403)
    queueJobStatus, // useOfflineSync.queueJobStatus; used only when the offline status queue flag is on
    statusQueueEnabled = offlineStatusQueueEnabled(),
    // "No inventory required" (PM-41): a getter the job screen passes, read at tap time so the latest
    // checkbox value is sent. Only a strict true adds no_inventory_required: true to the completion.
    getNoInventoryRequired,
  } = controls;
  // vc20: the shared jobs lists (Home "Next Job", Jobs tab) learn about a confirmed status change.
  // Read the provider client when there is one (the app always provides the shared client);
  // hook-level tests that render useJobActions without a provider fall back to the shared client.
  const queryClient = useContext(QueryClientContext) || sharedQueryClient;
  // Flag off (default): never queue a status change; behavior is exactly the online-only flow.
  const canQueueStatus = (s) => statusQueueEnabled === true && typeof queueJobStatus === "function" && QUEUEABLE.has(s);
  // PR #73 L-1: a completion queued offline carries the "No inventory required" choice read at tap time
  // (strict true only), so the replay sends it the same way the online completion does.
  const noInventoryRequiredFor = (s) =>
    s === "completed" && typeof getNoInventoryRequired === "function" && getNoInventoryRequired() === true;
  const queueStatus = async (s) => {
    try {
      await queueJobStatus({
        jobId: job.id || job._id,
        status: s,
        ...(noInventoryRequiredFor(s) ? { noInventoryRequired: true } : {}),
      });
      showToast("Saved offline. " + SAVED_OFFLINE_MESSAGE);
      return true;
    } catch {
      Alert.alert("Not saved", "That change couldn't be saved on this phone. Try again when you're back online.");
      return false;
    }
  };

  const updateJobStatus = useCallback(
    async (newStatus) => {
      if (!job) return;

      // Require clock-in before starting a job. The state comes from GET /v1/work-sessions
      // (isClockedIn). Only an explicit isClockedIn === false is "Clock In Required"; a missing or
      // malformed answer (route not served, offline, error) is unknown, not clocked out.
      if (newStatus === "in_progress" && !officeStart) {
        // Fail closed: only an explicit "in" starts a job. Callers that pass just the boolean
        // map true -> in, false -> out; anything else is unknown, never clocked in.
        const clock =
          clockStatus ??
          (isClockedIn === true ? CLOCK_IN : isClockedIn === false ? CLOCK_OUT : CLOCK_UNKNOWN);
        if (clock === CLOCK_OUT) {
          Alert.alert(
            "Clock In Required",
            "Please clock in from the Home screen before starting a job.",
          );
          return;
        }
        if (clock === CLOCK_UNKNOWN) {
          Alert.alert(
            "Can't check your clock-in status",
            "Make sure you're clocked in on the Home screen, then try again.",
          );
          if (refetchWorkStatus) refetchWorkStatus();
          return;
        }
      }

      console.log("Updating job status from", job.status, "to", newStatus);
      if (isOnline === false && canQueueStatus(newStatus)) {
        await queueStatus(newStatus);
        return;
      }
      setUpdating(true);
      try {
        // The server rejects completion while a timer is open (TIME_ENTRY_OPEN),
        // so stop the timer first. A "nothing to stop" result is fine.
        if (newStatus === "completed" && stopTimer) {
          try {
            await stopTimer("Job completed automatically");
          } catch (timerError) {
            console.error(
              "Failed to stop timer before completion:",
              timerError,
            );
          }
        }
        const noInventoryRequired =
          newStatus === "completed" &&
          typeof getNoInventoryRequired === "function" &&
          getNoInventoryRequired() === true;
        const response = await v1.updateJobStatus(job.id, {
          status: newStatus,
          actual_start:
            newStatus === "in_progress"
              ? new Date().toISOString()
              : job.actual_start,
          actual_end:
            newStatus === "completed" ? new Date().toISOString() : null,
          ...(noInventoryRequired ? { no_inventory_required: true } : {}),
        });

        const isRestart = normalizeJobStatus(job.status) === "completed";

        // #44 contract: a Start/Restart the server refuses (403 for a role that may not start it, or
        // 409 INVALID_STATUS_TRANSITION when the job is no longer startable, e.g. someone else
        // started it) is final: short message, refetch the job, no retry and nothing queued.
        if (
          !response.ok &&
          newStatus === "in_progress" &&
          isFinalStartRefusal(response)
        ) {
          Alert.alert(
            isRestart ? "Can't restart this job" : "Can't start this job",
            startRefusalMessage(response, { isRestart }),
          );
          try {
            await fetchJobDetail();
          } catch {}
          if (refetchWorkStatus) refetchWorkStatus();
          return;
        }

        if (!response.ok && isNotClockedInResult(response)) {
          // 409 NOT_CLOCKED_IN: nothing changed on the server. Mark the cached state clocked out,
          // refetch the job and the work session, and prompt to clock in. No retry, no queueing.
          if (markClockedOut) markClockedOut();
          try {
            await fetchJobDetail();
          } catch {
            // the prompt below still explains it
          }
          if (refetchWorkStatus) refetchWorkStatus();
          showClockInPrompt(onClockInRequired);
          return;
        }

        if (!response.ok) {
          // Security N1: a rejected start (403/404/409/422: not assigned, cancelled, changed,
          // not active) must not leave a stale Start button. Refetch the job (and the clock
          // state) once; the write itself is never retried.
          if (REFETCH_AFTER_REJECT.has(response.status)) {
            try {
              await fetchJobDetail();
            } catch {
              // the alert below still explains the rejection
            }
            if (refetchWorkStatus) refetchWorkStatus();
          }
          // PM-41: a refused completion shows fixed copy keyed on the error code and the named gaps
          // (never the server's own message text). Other status changes keep their existing alert.
          if (newStatus === "completed") {
            const code = errorCodeOf(response);
            Alert.alert(
              code === "PROOF_MISSING" || code === "COMPLETION_REQUIREMENTS_UNMET"
                ? "Finish required steps"
                : "Can't complete this job",
              completionFailureMessage(response),
            );
            return;
          }
          const gaps = (response.data?.errorDetails || [])
            .map((d) => `• ${d.message}`)
            .join("\n");
          Alert.alert(
            errorCodeOf(response) === "PROOF_MISSING"
              ? "Finish required steps"
              : "Error",
            [response.data?.error || "Failed to update job status", gaps]
              .filter(Boolean)
              .join("\n"),
          );
          return;
        }

        if (response.ok) {
          console.log("Job status update successful, refreshing job detail");
          // vc20: the server accepted this status change. Show it on the Home "Next Job" card and
          // the Jobs tab right away, and refetch the jobs lists in the background.
          recordConfirmedJobStatus(job.id ?? job._id, newStatus);
          refreshJobsLists(queryClient);
          await fetchJobDetail();

          // Automatically start timer when job starts (not on restart: timer is manual on restart)
          if (newStatus === "in_progress" && !isRestart && startTimer) {
            try {
              console.log("Auto-starting timer for job start");
              await startTimer("Job started automatically");
              showToast("Job started. The timer is now running.");
            } catch (timerError) {
              console.error("Failed to auto-start timer:", timerError);
              showToast("Job started.");
            }
          }

          if (newStatus === "completed") {
            showToast("Job completed.");
          }

          // Show simple confirmation for restart
          if (newStatus === "in_progress" && isRestart) {
            showToast("Job restarted.");
          }
        }
      } catch (error) {
        if (isNetworkError(error) && canQueueStatus(newStatus)) {
          await queueStatus(newStatus);
          return;
        }
        console.error("Failed to update job status:", error);
        Alert.alert("Error", "Failed to update job status");
      } finally {
        setUpdating(false);
      }
    },
    [job, fetchJobDetail, startTimer, stopTimer, isClockedIn, clockStatus, refetchWorkStatus, markClockedOut, onClockInRequired, officeStart, isOnline, queueJobStatus, statusQueueEnabled, getNoInventoryRequired, queryClient],
  );

  // PM-7 (3): an offline tick that could not be queued (no signed-in identity, or storage failed) is rolled
  // back; say so, instead of silently un-ticking the box.
  const alertChecklistNotQueued = () => {
    Alert.alert(
      "Checklist not saved",
      "That change couldn't be saved while you're offline, so it was undone. Make sure you're signed in, then try again.",
    );
  };

  const toggleChecklistItem = async (itemId, checklist, setChecklist) => {
    if (!checklist) return;
    const id = itemId === undefined || itemId === null || itemId === "" ? undefined : itemId;
    if (id === undefined) return;
    const item = (checklist.items || []).find(
      (entry) => checklistItemServerId(entry) === id,
    );
    if (!item || item.type === "section") return;

    const updatedItems = toggleChecklistItemsById(checklist.items, id);
    const nextChecklist = { ...checklist, items: updatedItems };
    const jobId = job.id || job._id;

    const applyFresh = async (refreshed) => {
      if (refreshed?.ok && refreshed.data?.checklist) {
        setChecklist(refreshed.data.checklist);
        return;
      }
      if (typeof fetchJobDetail === "function") await fetchJobDetail();
    };

    if (isOnline === false && queueChecklistUpdate) {
      setChecklist(nextChecklist);
      try {
        await queueChecklistUpdate({ jobId, items: updatedItems });
      } catch (error) {
        console.error("Failed to queue checklist update");
        setChecklist(checklist);
        alertChecklistNotQueued();
      }
      return;
    }

    try {
      const { result, conflict, closed, forbidden, refreshed } = await putChecklistAndRecover(
        v1,
        jobId,
        updatedItems,
      );

      if (result.ok) {
        setChecklist(result.data?.items ? result.data : nextChecklist);
        return;
      }
      // #44 v3: 409 JOB_CLOSED (Completed/Cancelled job) or 403 (view-only role) is final.
      // Refetch (closed only), show the checklist read-only, no retry, nothing queued.
      if (closed || forbidden) {
        if (closed) await applyFresh(refreshed);
        if (typeof onChecklistReadOnly === "function") onChecklistReadOnly({ closed, forbidden });
        Alert.alert("Checklist is read-only", checklistReadOnlyMessage(result));
        return;
      }
      if (conflict) {
        await applyFresh(refreshed);
        Alert.alert("Checklist not saved", checklistConflictMessage(result));
        return;
      }
      console.error("Failed to update checklist");
    } catch (error) {
      if (isNetworkError(error) && queueChecklistUpdate) {
        setChecklist(nextChecklist);
        try {
          await queueChecklistUpdate({ jobId, items: updatedItems });
        } catch {
          setChecklist(checklist);
          console.error("Failed to queue checklist update");
          alertChecklistNotQueued();
        }
        return;
      }
      console.error("Failed to update checklist");
    }
  };

  return {
    updating,
    updateJobStatus,
    toggleChecklistItem,
  };
}
