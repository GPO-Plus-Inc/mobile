// Prominent location disclosure (Google Play background-location policy). It is shown before the
// app asks the OS for location permission, and only when foreground + background ("Allow all the
// time") are not both granted yet. Continue resolves true (the caller goes on to the OS prompts);
// Not now, or dismissing the dialog, resolves false and the caller must not ask the OS for anything.
// Plain JS (React Native Alert): no new native module.
import { Alert } from "react-native";
import * as Location from "expo-location";
import {
  LOCATION_DISCLOSURE_TITLE,
  LOCATION_DISCLOSURE_BODY,
  LOCATION_DISCLOSURE_CONTINUE,
  LOCATION_DISCLOSURE_NOT_NOW,
} from "@/constants/locationDisclosure";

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
  if (await hasFullLocationGrant()) return true;
  return showLocationDisclosure();
}

export function __resetLocationDisclosureForTests() {
  pending = null;
}
