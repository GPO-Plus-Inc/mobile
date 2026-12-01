import { Alert } from "react-native";

// POST /v1/jobs/{jobId} (Start) answers 409 NOT_CLOCKED_IN ("You are not clocked in.") when the
// technician has no open work session; nothing changed on the server. Same for a queued Start
// that replays after clock-out. Never retried, never queued.
export const NOT_CLOCKED_IN = "NOT_CLOCKED_IN";

export function isNotClockedInResult(result) {
  return result?.status === 409 && String(result?.data?.errorCode || "") === NOT_CLOCKED_IN;
}

export const CLOCK_IN_PROMPT = {
  title: "Clock in to start this job",
  message:
    "You need to be clocked in before you can start a job. Clock in on the Home screen, then try again.",
};

// onClockIn: opens the screen where the technician can clock in (Home).
export function showClockInPrompt(onClockIn) {
  Alert.alert(CLOCK_IN_PROMPT.title, CLOCK_IN_PROMPT.message, [
    { text: "Not now", style: "cancel" },
    { text: "Go to Home", onPress: () => onClockIn?.() },
  ]);
}
