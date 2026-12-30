import { errorCodeOf } from "@/api/errorCode";
import { normalizeRole } from "./staffAccess";

/**
 * Hide-from-drivers flag on services (Bryan, Dec 7; widened to Technicians Dec 12).
 *
 * Each service may carry a boolean that Bryan sets in the web admin. A flagged service is hidden from
 * field roles: DSD Drivers and Technicians. Admin, Sales Manager, Dispatch Manager and Billing Manager
 * still see every service; unknown, null or missing roles are restricted too (Grokbot, Dec 14). Prism API also drops flagged services from what a field role gets back, so
 * this is defense in depth: the picker never shows a flagged service to a field role even if one
 * slips through.
 *
 * The field is hiddenFromDrivers, a strict boolean on each services-list item (Prism API #77,
 * contract 1.2.12). The name lives ONLY in this constant.
 */
export const SERVICE_HIDDEN_FROM_DRIVERS_FIELD = "hiddenFromDrivers";

// Allowlist, fail safe (QA L-1). For field roles (DSD Driver, Technician) a service is shown ONLY when
// it is positively visible:
//  - the field is absent: visible. The API default is false, and older servers may omit the field; an
//    absent field is the contract's "not hidden".
//  - the field is exactly boolean false: visible.
//  - anything else hides the service: boolean true, null, undefined stored on the key, strings
//    ("true", "false", ""), numbers (0, 1), objects, arrays, boxed booleans.
//  - a list entry that is not a plain object (null, undefined, a string, a number, an array) is hidden.
// Other roles are unchanged: they get the list as returned.
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isPlainObject = (o) => !!o && typeof o === "object" && !Array.isArray(o);

export function isServicePositivelyVisible(service) {
  if (!isPlainObject(service)) return false;
  if (!hasOwn(service, SERVICE_HIDDEN_FROM_DRIVERS_FIELD)) return true;
  return service[SERVICE_HIDDEN_FROM_DRIVERS_FIELD] === false;
}

// True when a field role must not see or change this service (it is not positively visible).
export function isServiceHiddenFromDrivers(service) {
  return !isServicePositivelyVisible(service);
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

// Allowlist of roles (Grokbot ruling, Dec 14): only the known office roles may see hidden services.
// Every other role is restricted and gets the same allowlist filter as Technician and DSD Driver:
// Technician, DSD Driver, and any unknown, null, missing or malformed role (fail closed).
// Roles are matched with the app's normalizeRole, so Dispatch Manager and Billing Manager count only
// with their exact names (the staff gate's exact-match rule); any other spelling is unrecognized.
const OFFICE_ROLES_SEEING_HIDDEN_SERVICES = Object.freeze(
  new Set(["admin", "super admin", "sales manager", "dispatchManager", "billingManager"]),
);

export function roleMaySeeHiddenServices(role) {
  const normalized = normalizeRole(role);
  return typeof normalized === "string" && OFFICE_ROLES_SEEING_HIDDEN_SERVICES.has(normalized);
}

// True when the role is restricted: Technician, DSD Driver, or any role not on the office allowlist.
export function roleHidesFlaggedServices(role) {
  return !roleMaySeeHiddenServices(role);
}

// Services a role may see in the services picker. Restricted roles (DSD Driver, Technician, and any
// unknown, null or missing role) get only the positively visible services; known office roles get the
// list unchanged. A non-array input gives [].
export function servicesVisibleToRole(services, role) {
  if (!Array.isArray(services)) return [];
  if (!roleHidesFlaggedServices(role)) return services;
  return services.filter((s) => isServicePositivelyVisible(s));
}

// Adding a service line (POST /v1/jobs/:id/line-items) can answer 404 with two codes (Prism API #77):
//  - SERVICE_UNAVAILABLE: used ONLY when the service is hidden from the caller's role
//    (hidden-from-drivers). An archived or unknown service is a 422 (unknown_service), not
//    SERVICE_UNAVAILABLE, and gets the generic "Failed to add service" error.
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

// #106 Low-2: an existing job line whose service is hidden from the caller. The line-items payload has
// no hidden flag today, so a line is locked for a field role when:
//  - the line (or a nested service object) carries the hidden field and it is not positively visible, or
//  - the server answered 404 SERVICE_UNAVAILABLE to a change or removal of that line (remembered by id).
// Locked lines stay visible but greyed out, with quantity and remove disabled and the fixed message below.
export const HIDDEN_LINE_LOCKED_MESSAGE =
  "This service can't be changed from the app. Ask the office for help.";

// A present hidden field that is not exactly false locks the line (same allowlist as the picker).
function flagLocks(obj) {
  return (
    isPlainObject(obj) &&
    hasOwn(obj, SERVICE_HIDDEN_FROM_DRIVERS_FIELD) &&
    obj[SERVICE_HIDDEN_FROM_DRIVERS_FIELD] !== false
  );
}

export function isHiddenLineLocked(line, role, lockedIds) {
  if (!roleHidesFlaggedServices(role)) return false;
  if (!isPlainObject(line)) return false;
  if (lockedIds && line.id !== undefined && line.id !== null && lockedIds.has(String(line.id))) return true;
  return flagLocks(line) || flagLocks(line.service);
}

// A 404 SERVICE_UNAVAILABLE answer (any body shape errorCodeOf reads). SERVICE_UNAVAILABLE is used only
// for services hidden from the caller's role.
export function isServiceUnavailableResponse(response) {
  return !!response && response.status === 404 && errorCodeOf(response) === SERVICE_UNAVAILABLE_CODE;
}
