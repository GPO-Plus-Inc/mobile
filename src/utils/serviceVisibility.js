import { normalizeRole } from "./staffAccess";

/**
 * Hide-from-drivers flag on services (Bryan, Dec 7; widened to Technicians Dec 12).
 *
 * Each service may carry a boolean that Bryan sets in the web admin. A flagged service is hidden from
 * field roles: DSD Drivers and Technicians. Admin, Sales Manager, Dispatch Manager and Billing Manager
 * still see every service. Prism API also drops flagged services from what a DSD Driver gets back, so for
 * DSD this is defense in depth: the picker never shows a flagged service to a field role even if one
 * slips through.
 *
 * The field is `hiddenFromDrivers`, a strict boolean on each services-list item (Prism API #77,
 * contract 1.2.12). The name lives ONLY in this constant.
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

// The signed-in role is a Technician ("Technician", "technician", "tech" ...), same normalization.
export function isTechnicianRole(role) {
  return normalizeRole(role) === "technician";
}

// Field roles that never see a flagged service (Bryan, Dec 12): DSD Driver and Technician.
export function roleHidesFlaggedServices(role) {
  return isDsdDriverRole(role) || isTechnicianRole(role);
}

// Services a role may see in the services picker. DSD Drivers and Technicians are filtered; every other
// role gets the list unchanged. A non-array input gives [].
export function servicesVisibleToRole(services, role) {
  if (!Array.isArray(services)) return [];
  if (!roleHidesFlaggedServices(role)) return services;
  return services.filter((s) => !isServiceHiddenFromDrivers(s));
}

// Adding a service line (POST /v1/jobs/:id/line-items) can answer 404 with two codes (Prism API #77):
//  - SERVICE_UNAVAILABLE: the service is hidden from the caller's role (hidden-from-drivers only). An
//    archived or unknown service is a 422 and gets the generic "Failed to add service" error.
//  - NOT_FOUND (or no code): something else is missing, for example the job itself (QA L-1 on #37).
export const SERVICE_UNAVAILABLE_CODE = "SERVICE_UNAVAILABLE";

// SERVICE_UNAVAILABLE only. Same title as the existing inventory not-found alerts.
export const SERVICE_NOT_FOUND_TITLE = "Item Not Found";
export const SERVICE_NOT_FOUND_MESSAGE = "This service is no longer available.";

// Any other 404: generic, because it may be the job that is gone, not the service.
export const GENERIC_NOT_FOUND_TITLE = "Not Found";
export const GENERIC_NOT_FOUND_MESSAGE = "This could not be found. It may have been removed. Refresh and try again.";

// The alert [title, message] for a 404 on adding a service, keyed on the API error code.
export function serviceAdd404Alert(code) {
  return code === SERVICE_UNAVAILABLE_CODE
    ? [SERVICE_NOT_FOUND_TITLE, SERVICE_NOT_FOUND_MESSAGE]
    : [GENERIC_NOT_FOUND_TITLE, GENERIC_NOT_FOUND_MESSAGE];
}
