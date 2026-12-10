import { normalizeRole } from "./staffAccess";

/**
 * Hide-from-drivers flag on services (Bryan, Dec 7).
 *
 * Each service may carry a boolean that Bryan sets in the web admin. Prism API also drops flagged
 * services from what a DSD Driver gets back, so this is defense in depth only: the picker never shows a
 * flagged service to a DSD Driver even if one slips through.
 *
 * The field name is not confirmed by API yet. It lives ONLY in this constant; rename it here.
 */
export const SERVICE_HIDDEN_FROM_DRIVERS_FIELD = "hiddenFromDrivers";

// Only an explicit boolean true hides a service. Missing, null, false, "true", 1 and any other value
// mean visible (the API default is false).
export function isServiceHiddenFromDrivers(service) {
  if (!service || typeof service !== "object") return false;
  return service[SERVICE_HIDDEN_FROM_DRIVERS_FIELD] === true;
}

// The signed-in role is a DSD Driver (same normalization as tabs and capabilities: "DSD Driver",
// "dsd_driver", "dsd" ...). The admin demo view switch (the view-mode switch) is not the signed-in role.
export function isDsdDriverRole(role) {
  return normalizeRole(role) === "dsd driver";
}

// Services a role may see in the services picker. Only DSD Drivers are filtered; every other role gets
// the list unchanged. A non-array input gives [].
export function servicesVisibleToRole(services, role) {
  if (!Array.isArray(services)) return [];
  if (!isDsdDriverRole(role)) return services;
  return services.filter((s) => !isServiceHiddenFromDrivers(s));
}

// Not-found message for a service the server no longer returns (deleted, or hidden from this driver).
// Same title as the existing inventory not-found alerts.
export const SERVICE_NOT_FOUND_TITLE = "Item Not Found";
export const SERVICE_NOT_FOUND_MESSAGE = "This service is no longer available.";
