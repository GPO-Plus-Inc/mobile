/**
 * Token-free session payload helpers.
 * Profile and feature flags never include access or refresh tokens.
 */

export function parseProfile(payload) {
  if (!payload || typeof payload !== "object") {
    return {
      id: null,
      name: null,
      role: null,
      organizationId: null,
      permissions: [],
    };
  }

  const nestedUser =
    payload.user && typeof payload.user === "object" ? payload.user : null;
  const src = nestedUser ? { ...payload, ...nestedUser } : payload;

  const id = src.id ?? src._id ?? null;
  const name = src.name ?? null;

  let role = null;
  if (typeof src.role === "string") {
    role = src.role;
  } else if (src.role && typeof src.role === "object") {
    role = src.role.name ?? null;
  } else if (payload.role && typeof payload.role === "object") {
    role = payload.role.name ?? null;
  } else if (typeof payload.role === "string") {
    role = payload.role;
  }

  const organizationId =
    src.organizationId ??
    src.organization_id ??
    payload.organization?.id ??
    payload.organization?._id ??
    null;

  const rawPermissions = payload.permissions ?? src.permissions ?? [];
  const permissions = Array.isArray(rawPermissions) ? rawPermissions : [];

  return {
    id: id != null ? String(id) : null,
    name: name != null ? String(name) : null,
    role: role != null ? String(role) : null,
    organizationId: organizationId != null ? String(organizationId) : null,
    permissions,
  };
}

function flagsFromList(list) {
  const flags = {};
  for (const item of list) {
    if (typeof item === "string") {
      flags[item] = true;
    } else if (item && typeof item === "object") {
      const key = item.name ?? item.key ?? item.flag;
      if (key) {
        flags[String(key)] = item.enabled ?? item.value ?? true;
      }
    }
  }
  return flags;
}

export function parseFeatureFlags(payload) {
  if (!payload || typeof payload !== "object") {
    return {};
  }
  const raw =
    payload.featureFlags ??
    payload.feature_flags ??
    payload.flags ??
    payload.features ??
    null;
  if (Array.isArray(raw)) {
    return flagsFromList(raw);
  }
  if (raw && typeof raw === "object") {
    return { ...raw };
  }
  return {};
}

export function isFeatureEnabled(flags, name) {
  if (!name) {
    return false;
  }
  const value = flags?.[name];
  return value === true || value === "on" || value === "true" || value === 1;
}

export const DEFAULT_ORG_TIMEZONE = "America/Los_Angeles";

// organization.timezone (v1.2.4, IANA name); unset or invalid reads as Los Angeles.
export function parseOrgTimezone(payload) {
  const tz = payload?.organization?.timezone ?? payload?.time_zone;
  if (typeof tz === "string" && tz) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return tz;
    } catch {}
  }
  return DEFAULT_ORG_TIMEZONE;
}
