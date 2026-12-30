import { SALES_TAB_ENABLED } from "./featureLocks";
/**
 * Staff tab gating for the v1 Technician app.
 * Visibility comes from GET /v1/me (role, permissions) plus GET /v1/bootstrap
 * feature flags. The Schedule tab always ships hidden. DSD / Scanner entry
 * points stay behind the `dsd` flag. Customer routes are out of this build.
 */

export const TAB_NAMES = [
  "home",
  "jobs",
  "schedule",
  "photos",
  "settings",
  "sales",
  "scanner",
];

const ROLE_ALIASES = {
  technician: "technician",
  tech: "technician",
  "dsd driver": "dsd driver",
  dsd: "dsd driver",
  "dsd-driver": "dsd driver",
  dsd_driver: "dsd driver",
  "sales manager": "sales manager",
  sales: "sales manager",
  sales_manager: "sales manager",
  "sales-manager": "sales manager",
  admin: "admin",
  administrator: "admin",
  "super admin": "super admin",
  "warehouse manager": "warehouse manager",
};

// Roles allowed by EXACT name only (Bryan, Dec 1: Dispatch Manager and Billing Manager may use the
// app). Matched on the raw role string after trimming ASCII space/tab/CR/LF only: no case folding,
// no inner-whitespace collapsing, no Unicode normalisation, no substring/prefix. 'dispatch manager',
// 'Dispatch  Manager', 'Dispatch Manager2', NBSP/zero-width/homoglyph look-alikes all fail closed.
// Canonical ids are camelCase so no lower-cased input can ever equal one.
const EXACT_ROLES = Object.freeze({
  "Dispatch Manager": "dispatchManager",
  "Billing Manager": "billingManager",
});

const DEFAULT_TABS_BY_ROLE = {
  technician: ["home", "jobs", "photos", "settings"],
  "dsd driver": ["home", "jobs", "photos", "settings", "scanner"],
  // Legacy roles, view-only since Dec 4 (QA Low; see roleCapabilities.js LEGACY_VIEW_ONLY).
  "sales manager": ["home", "jobs", "settings"],
  // "Office Dispatcher" / "dispatcher" are NOT API roles (the manual's "Office dispatcher" is the seed
  // Dispatch Manager). Since Dec 4 they have no entry here, so they fail closed to the lockout screen like
  // any unknown role. They are never mapped to Dispatch Manager (exact-match rule).
  admin: ["home", "jobs", "photos", "sales", "settings", "scanner"],
  // Super Admin: every tab (global feature locks still apply). Warehouse Manager: DSD Driver view;
  // Scanner is the inventory / truck stock tab.
  "super admin": [...TAB_NAMES],
  "warehouse manager": ["home", "jobs", "photos", "settings", "scanner"],
  // View-only office roles: no Photos (capture), Sales (off), Scanner. See roleCapabilities.js.
  dispatchManager: ["home", "jobs", "settings"],
  billingManager: ["home", "jobs", "settings"],
};

// View-only roles (QA Low / Security R3): their tabs are exactly DEFAULT_TABS_BY_ROLE. /v1/me permission
// strings (photos.*, dsd.*, scanner.*, sales.*) never ADD a tab for them, because those tabs only lead to
// writes the role may not make (see roleCapabilities.js; a test keeps the two lists in step).
export const VIEW_ONLY_ROLES = Object.freeze(
  new Set(["dispatchManager", "billingManager", "sales manager"]),
);

// Fail closed: only roles in DEFAULT_TABS_BY_ROLE are staff. A missing, empty,
// unknown or inactive role string (for example "Inactive", "pending") shows no
// tabs and routes to /sign-in-required. The server still authorizes every call;
// this gate only decides what the UI shows.

export function normalizeRole(role) {
  if (role && typeof role === "object") {
    return normalizeRole(role.name ?? role.role ?? role.title);
  }
  if (role == null || role === "") {
    return null;
  }
  if (typeof role === "string") {
    const exact = role.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
    if (Object.prototype.hasOwnProperty.call(EXACT_ROLES, exact)) return EXACT_ROLES[exact];
  }
  const raw = String(role).trim().toLowerCase();
  const spaced = raw.replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  const own = (k) => Object.prototype.hasOwnProperty.call(ROLE_ALIASES, k);
  if (own(raw)) return ROLE_ALIASES[raw];
  if (own(spaced)) return ROLE_ALIASES[spaced];
  return spaced;
}

export function isCustomerRole(role) {
  return normalizeRole(role) === "customer";
}

export function isStaffRole(role) {
  const normalized = normalizeRole(role);
  if (!normalized || normalized === "customer") {
    return false;
  }
  return Object.prototype.hasOwnProperty.call(DEFAULT_TABS_BY_ROLE, normalized);
}

function permissionList(permissions) {
  if (!Array.isArray(permissions)) {
    return [];
  }
  return permissions
    .map((item) => {
      if (typeof item === "string") return item.toLowerCase();
      if (item && typeof item === "object") {
        const name = item.name ?? item.key ?? item.permission ?? item.code;
        return name ? String(name).toLowerCase() : null;
      }
      return null;
    })
    .filter(Boolean);
}

function hasPermission(permissions, prefixes) {
  return permissionList(permissions).some((name) =>
    prefixes.some((prefix) => name === prefix || name.startsWith(`${prefix}.`)),
  );
}

/**
 * Returns a map of tab key -> visible (boolean).
 * `jobs` is the (tabs)/index route. `schedule` is always false.
 * `scanner` is on only when dsdEnabled is true and the role or permissions
 * allow a DSD entry point.
 */
export function getVisibleStaffTabs({
  role,
  permissions = [],
  dsdEnabled = false,
} = {}) {
  const visible = Object.fromEntries(TAB_NAMES.map((name) => [name, false]));
  if (!isStaffRole(role)) {
    return visible;
  }

  const normalized = normalizeRole(role);
  const base = DEFAULT_TABS_BY_ROLE[normalized];
  for (const name of base) {
    visible[name] = true;
  }

  const permissionTabs = !VIEW_ONLY_ROLES.has(normalized);
  if (permissionTabs && hasPermission(permissions, ["sales"])) {
    visible.sales = true;
  }
  if (permissionTabs && hasPermission(permissions, ["photos"])) {
    visible.photos = true;
  }
  if (permissionTabs && hasPermission(permissions, ["dsd", "scanner"])) {
    visible.scanner = true;
  }

  // Sales has no /v1 routes in contract v1.2.6, so it stays off (featureLocks).
  if (!SALES_TAB_ENABLED) {
    visible.sales = false;
  }

  // Schedule ships switched off for v1, even if a permission would allow it.
  visible.schedule = false;

  // DSD / Scanner entry points stay hidden unless the server turns `dsd` on.
  if (!dsdEnabled) {
    visible.scanner = false;
  }

  visible.settings = true;
  visible.home = true;
  visible.jobs = true;
  return visible;
}

export function isTabVisible(visible, tabName) {
  return Boolean(visible?.[tabName]);
}

export function getDefaultStaffHref(visible) {
  if (visible?.home) return "/(tabs)/home";
  if (visible?.jobs) return "/(tabs)";
  if (visible?.settings) return "/(tabs)/settings";
  return "/sign-in-required";
}

export function getTabHrefOption(visible, tabName) {
  return isTabVisible(visible, tabName) ? undefined : null;
}
