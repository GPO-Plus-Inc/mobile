// Per-user acknowledgement of the Play location disclosure (Security L-1 + QA I-1, mobile #51 follow-up).
//
// One SecureStore entry holds the id of the user who saw the disclosure, answered Continue, and then
// went through BOTH OS location prompts (foreground and background) in that same flow. It counts only
// for that user id, so a second technician signing in on a shared phone still sees the disclosure even
// when the install already holds the OS grants. Sign-out and the account-deletion wipe clear it.
// Nothing here goes to the server. Every call is best-effort and never throws: an unreadable entry
// counts as "not acknowledged", which fails toward showing the disclosure.
// expo-secure-store is already a dependency (tokens, deletion marker): no new native module.
import * as SecureStore from "expo-secure-store";

export const LOCATION_DISCLOSURE_ACK_KEY = "prism.v1.locationDisclosureAck";

const options = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

function idOf(userId) {
  if (userId === null || userId === undefined) return null;
  const s = String(userId);
  return s ? s : null;
}

export async function hasLocationDisclosureAck(userId) {
  const id = idOf(userId);
  if (!id) return false;
  try {
    const raw = await SecureStore.getItemAsync(LOCATION_DISCLOSURE_ACK_KEY, options);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Boolean(parsed) && parsed.u === id;
  } catch {
    return false;
  }
}

export async function saveLocationDisclosureAck(userId) {
  const id = idOf(userId);
  if (!id) return false;
  try {
    await SecureStore.setItemAsync(LOCATION_DISCLOSURE_ACK_KEY, JSON.stringify({ u: id }), options);
    return true;
  } catch {
    return false;
  }
}

export async function clearLocationDisclosureAck() {
  try {
    await SecureStore.deleteItemAsync(LOCATION_DISCLOSURE_ACK_KEY, options);
    return true;
  } catch {
    return false;
  }
}
