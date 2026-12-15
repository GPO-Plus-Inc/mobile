import { isStaffRole, normalizeRole, VIEW_ONLY_ROLES } from "./staffAccess";

/**
 * DSD (load / deliver / return / truck stock) gating for the Scanner tab. Stage only.
 *
 * Off unless ALL of these hold:
 *  - bootstrap feature_flags.dsd is on (useFeatureFlag("dsd"); a missing or unknown flag is off),
 *  - the role is staff and is not Technician or a view-only office role,
 *  - /v1/me permissions hold the exact key the API route needs (Prism apps/api config/routePermissions.js):
 *      POST /v1/dsd/loads       stock.load
 *      POST /v1/dsd/deliveries  stock.deliver
 *      POST /v1/dsd/returns     stock.return
 *      GET  /v1/dsd/stock|movements  inventory.view.scoped or inventory.view
 * Seeded roles that pass: DSD Driver (exactly those keys) and Admin (every key). Technician holds none of them
 * and never sees a DSD action, even with the flag on. The server still authorizes every call (a 403 shows a
 * fixed message).
 */
export const DSD_PERMISSION_KEYS = Object.freeze({
  load: ["stock.load"],
  deliver: ["stock.deliver"],
  return: ["stock.return"],
  stock: ["inventory.view.scoped", "inventory.view"],
});

const NONE = Object.freeze({ load: false, deliver: false, return: false, stock: false, any: false });

function permissionKeys(permissions) {
  if (!Array.isArray(permissions)) return new Set();
  const out = new Set();
  for (const item of permissions) {
    let name = null;
    if (typeof item === "string") name = item;
    else if (item && typeof item === "object") name = item.name ?? item.key ?? item.permission ?? item.code ?? null;
    if (typeof name === "string" && name) out.add(name.trim().toLowerCase());
  }
  return out;
}

export function getDsdCapabilities({ role, permissions = [], dsdEnabled = false } = {}) {
  if (dsdEnabled !== true) return NONE;
  if (!isStaffRole(role)) return NONE;
  const normalized = normalizeRole(role);
  if (normalized === "technician" || VIEW_ONLY_ROLES.has(normalized)) return NONE;
  const keys = permissionKeys(permissions);
  const has = (list) => list.some((k) => keys.has(k));
  const caps = {
    load: has(DSD_PERMISSION_KEYS.load),
    deliver: has(DSD_PERMISSION_KEYS.deliver),
    return: has(DSD_PERMISSION_KEYS.return),
    stock: has(DSD_PERMISSION_KEYS.stock),
  };
  caps.any = caps.load || caps.deliver || caps.return || caps.stock;
  return Object.freeze(caps);
}

// The Scanner modes this user may open, in display order. "lookup" (the existing barcode lookup) is always first.
export function dsdModesFor(caps) {
  const modes = ["lookup"];
  if (caps?.load) modes.push("load");
  if (caps?.deliver) modes.push("deliver");
  if (caps?.return) modes.push("return");
  if (caps?.stock) modes.push("stock");
  return modes;
}
