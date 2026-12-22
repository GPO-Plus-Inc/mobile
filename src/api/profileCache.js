// vc19 startup hang fix: token-free cache of the last verified /v1/me profile, used ONLY to let
// startup finish early when the network stalls (see useAuth.initiate). It never holds tokens.
//
// Isolation rules:
// - Stored in SecureStore (same protection as the session) under a key suffixed per API environment,
//   and the record also carries the API origin it came from, so a stage profile is never read in
//   production (or on another origin) and vice versa.
// - Deleted on every session wipe (normal sign-out, forced sign-out, account deletion), see
//   tokenStorage.wipe().
// - Only a profile whose role passes isStaffRole is ever written or returned.
import * as SecureStore from "expo-secure-store";
import { getApiEnvironment, tokenKeySuffix } from "./environments";

const PROFILE_KEY = "prism.v1.cachedProfile";

export function cachedProfileKey(env = getApiEnvironment()) {
  return PROFILE_KEY + tokenKeySuffix(env);
}

// Both environments' cache keys, deleted by a full wipe (account deletion). Deliberately NOT part of
// tokenStorage.WIPE_KEYS, which is pinned by tests to the token pairs.
export const CACHED_PROFILE_WIPE_KEYS = Object.freeze(
  ["production", "stage"].map((env) => cachedProfileKey(env)),
);

function options() {
  const accessibility =
    SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY ?? SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY;
  return accessibility != null ? { keychainAccessible: accessibility } : {};
}

function pickProfile(profile) {
  if (!profile || typeof profile !== "object") return null;
  return {
    id: profile.id != null ? String(profile.id) : null,
    name: profile.name != null ? String(profile.name) : null,
    role: profile.role != null ? String(profile.role) : null,
    organizationId: profile.organizationId != null ? String(profile.organizationId) : null,
    permissions: Array.isArray(profile.permissions) ? profile.permissions : [],
  };
}

export async function saveCachedProfile(profile, origin, { isStaffRole } = {}) {
  try {
    const picked = pickProfile(profile);
    if (!picked || !origin) return false;
    if (typeof isStaffRole === "function" && !isStaffRole(picked.role)) {
      await clearCachedProfile();
      return false;
    }
    await SecureStore.setItemAsync(
      cachedProfileKey(),
      JSON.stringify({ v: 1, origin: String(origin), profile: picked }),
      options(),
    );
    return true;
  } catch {
    return false;
  }
}

export async function readCachedProfile(origin, { isStaffRole } = {}) {
  try {
    if (!origin) return null;
    const raw = await SecureStore.getItemAsync(cachedProfileKey(), options());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== 1 || parsed.origin !== String(origin)) return null;
    const picked = pickProfile(parsed.profile);
    if (!picked || !picked.id) return null;
    if (typeof isStaffRole === "function" && !isStaffRole(picked.role)) return null;
    return picked;
  } catch {
    return null;
  }
}

export async function clearCachedProfile({ allEnvironments = false } = {}) {
  const keys = new Set([cachedProfileKey(), ...(allEnvironments ? CACHED_PROFILE_WIPE_KEYS : [])]);
  for (const key of keys) {
    try {
      await SecureStore.deleteItemAsync(key, options());
    } catch {
      // best-effort
    }
  }
}
