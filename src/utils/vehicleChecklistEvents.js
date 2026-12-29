// Session and change notifications shared by vehicle checklist storage, screens and app-level retry.
import { useAuthStore } from "@/utils/auth/store";
import { onSessionReset } from "@/utils/sessionReset";

let generation = 0;
const changes = new Set();
const endings = new Set();

export function vehicleChecklistOwnerKey(owner) {
  return owner
    ? JSON.stringify([
        String(owner.user_id || ""),
        String(owner.org_id || ""),
        String(owner.origin || ""),
      ])
    : "";
}

function authKey(state) {
  if (!state?.isAuthenticated || !state.user) return "";
  const u = state.user;
  return JSON.stringify([
    String(u.user_id ?? u.id ?? ""),
    String(u.org_id ?? u.organizationId ?? u.organization_id ?? ""),
  ]);
}

function notify(set, value) {
  for (const fn of [...set]) {
    try {
      fn(value);
    } catch {
      // Listeners must not interrupt storage or submission.
    }
  }
}

export function getVehicleChecklistGeneration() {
  return generation;
}

export function emitVehicleChecklistChange(event) {
  notify(changes, event);
}

export function onVehicleChecklistChange(fn) {
  changes.add(fn);
  return () => changes.delete(fn);
}

export function onVehicleChecklistSessionEnd(fn) {
  endings.add(fn);
  return () => endings.delete(fn);
}

export function endVehicleChecklistSession() {
  generation += 1;
  notify(endings, generation);
  notify(changes, { type: "session" });
}

useAuthStore.subscribe((state, prev) => {
  if (authKey(state) !== authKey(prev)) endVehicleChecklistSession();
});
onSessionReset(() => endVehicleChecklistSession());
