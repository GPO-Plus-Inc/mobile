// Prominent location disclosure (Google Play background-location policy). It is shown before the
// app asks the OS for location permission. Continue resolves true (the caller goes on to the OS
// prompts); Not now, or dismissing the dialog, resolves false and the caller must not ask the OS for
// anything.
// When it is shown (ensureLocationDisclosure):
//  - Signed-in user (Security L-1, QA I-1): once per user. It is skipped only when THIS user has an
//    acknowledgement (src/utils/locationDisclosureAck.js) AND the foreground grant is still held. The
//    acknowledgement is saved only after this user answered Continue and both OS prompts (foreground,
//    background) were requested in that flow (recordLocationDisclosureAck, called by the hook). So no OS
//    prompt is ever requested for the first time without the disclosure before it, a foreground-only
//    user is not asked again on every clock-in, and a second user on a shared phone still sees it even
//    when the OS grants are already in place. Sign-out and the account-deletion wipe clear it.
//  - No user id known yet (cold start before GET /v1/me returns, or offline with /v1/me failing; Security
//    #53 L-1): fail closed. The disclosure is always shown, whatever the OS grants are, and no
//    acknowledgement is saved (recordLocationDisclosureAck needs a user id). Chosen over making the
//    hook wait for the profile because it needs no new state in the tracking effect and cannot leave a
//    clocked-in technician untracked when /v1/me never answers.
// Plain JS (React Native Alert): no new native module.
import { Alert } from "react-native";
import * as Location from "expo-location";
import {
  LOCATION_DISCLOSURE_TITLE,
  LOCATION_DISCLOSURE_BODY,
  LOCATION_DISCLOSURE_CONTINUE,
  LOCATION_DISCLOSURE_NOT_NOW,
} from "@/constants/locationDisclosure";
import { useAuthStore } from "@/utils/auth/store";
import { hasLocationDisclosureAck, saveLocationDisclosureAck } from "@/utils/locationDisclosureAck";

function currentUserId() {
  try {
    const id = useAuthStore.getState()?.user?.id;
    return id === null || id === undefined || id === "" ? null : String(id);
  } catch {
    return null;
  }
}

async function isGranted(getter) {
  try {
    const res = await getter?.();
    return res?.status === "granted";
  } catch {
    return false;
  }
}

// True only when both grants are already in place, so the disclosure can be skipped.
export async function hasFullLocationGrant() {
  const fg = await isGranted(Location.getForegroundPermissionsAsync);
  if (!fg) return false;
  return isGranted(Location.getBackgroundPermissionsAsync);
}

// Shows the disclosure dialog. Two hooks can ask at once (tabs layout + Settings): they share one
// dialog and one answer.
let pending = null;
export function showLocationDisclosure() {
  if (pending) return pending;
  pending = new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      pending = null;
      resolve(value);
    };
    Alert.alert(
      LOCATION_DISCLOSURE_TITLE,
      LOCATION_DISCLOSURE_BODY,
      [
        { text: LOCATION_DISCLOSURE_NOT_NOW, style: "cancel", onPress: () => done(false) },
        { text: LOCATION_DISCLOSURE_CONTINUE, onPress: () => done(true) },
      ],
      { cancelable: true, onDismiss: () => done(false) },
    );
  });
  return pending;
}

// Resolves true when the caller may go on to the OS permission prompts.
export async function ensureLocationDisclosure() {
  const userId = currentUserId();
  if (userId) {
    if ((await hasLocationDisclosureAck(userId)) && (await isGranted(Location.getForegroundPermissionsAsync))) {
      return true;
    }
    return showLocationDisclosure();
  }
  // Security #53 L-1: no user id, so consent cannot be tied to anyone. Never skip on OS grants alone.
  return showLocationDisclosure();
}

// The user id the dialog is being shown to. The hook captures it BEFORE ensureLocationDisclosure opens the
// dialog and passes it to recordLocationDisclosureAck (Security #53 N-2).
export function captureLocationDisclosureUserId() {
  return currentUserId();
}

// Called by the hook after Continue led to both OS requests (foreground granted, background asked,
// whatever its answer). Saves the acknowledgement against the id captured when the dialog opened, never
// against whoever is current at save time (Security #53 N-2). No id captured: nothing is saved. Never throws.
export async function recordLocationDisclosureAck(userId) {
  if (userId === null || userId === undefined || userId === "") return false;
  return saveLocationDisclosureAck(String(userId));
}

export function __resetLocationDisclosureForTests() {
  pending = null;
}
